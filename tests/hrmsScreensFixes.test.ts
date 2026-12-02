/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";
import type { Doc, Id } from "../convex/_generated/dataModel";
import type { MutationCtx } from "../convex/_generated/server";

// Fixes from the review of the people, dashboard and import screens.
const modules = import.meta.glob("../convex/**/*.{ts,js}");

beforeEach(() => {
  vi.useFakeTimers();
  // Tuesday 15 September 2026, 15:30 in India.
  vi.setSystemTime(new Date("2026-09-15T10:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

async function person(
  ctx: MutationCtx,
  name: string,
  account: Partial<Doc<"users">> = {},
  hrRecord: Partial<Doc<"employees">> = {},
) {
  const user = await ctx.db.insert("users", { name, email: `${name}@example.test`, role: "employee", ...account });
  const employee = await ctx.db.insert("employees", { userId: user, ...hrRecord });
  return { user, employee };
}

async function setup() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const hr = await person(ctx, "hr", { role: "admin", isHR: true }, { joiningDate: "2025-04-01" });
    const manager = await person(ctx, "manager", {}, { joiningDate: "2025-04-01" });
    // HR never set Fresh's joining date: the record was made today.
    const fresh = await person(ctx, "fresh", {}, { managerId: manager.employee });
    const peer = await person(ctx, "peer", {}, { joiningDate: "2026-01-05" });
    return { hr, manager, fresh, peer };
  });
  const as = (p: { user: Id<"users"> }) => t.withIdentity({ subject: `${p.user}|session`, email: "test@example.test" });
  return { t, ids, hr: as(ids.hr), manager: as(ids.manager), peer: as(ids.peer) };
}

describe("a joining date HR never set is not shown as one", () => {
  it("reads as null to those who may see it, is absent for others, and a set date is unchanged", async () => {
    const { ids, hr, manager, peer } = await setup();
    const fresh = ids.fresh.employee;

    expect((await hr.query(api.hrEmployees.get, { employeeId: fresh }))?.joiningDate).toBeNull();
    // The reporting manager may see work details: told it is not set.
    expect((await manager.query(api.hrEmployees.get, { employeeId: fresh }))?.joiningDate).toBeNull();
    // Other staff are not sent the field at all.
    expect(await peer.query(api.hrEmployees.get, { employeeId: fresh })).not.toHaveProperty("joiningDate");

    const listed = await hr.query(api.hrEmployees.list, {});
    expect(listed.find((e) => e._id === fresh)?.joiningDate).toBeNull();
    expect(listed.find((e) => e._id === ids.peer.employee)?.joiningDate).toBe("2026-01-05");

    // Nor on the ex-employee list.
    await hr.mutation(api.hrEmployees.markExit, { employeeId: fresh, status: "resigned", exitDate: "2026-09-14" });
    expect((await hr.query(api.hrEmployees.former, {})).find((p) => p._id === fresh)?.joiningDate).toBeNull();
  });
});

describe("leave types are listed by name", () => {
  it("on the dashboard, the report and the leave page, whatever order they were added in", async () => {
    const { t, hr } = await setup();
    await t.run(async (ctx) => {
      for (const [name, code] of [["Sick Leave", "SL"], ["Casual Leave", "CL"], ["Earned Leave", "EL"]]) {
        await ctx.db.insert("hrLeaveTypes", { name, code, annualQuota: 12, paid: true, active: true });
      }
    });
    const order = ["Casual Leave", "Earned Leave", "Sick Leave"];
    expect((await hr.query(api.hrDashboard.overview, {})).balances.map((b) => b.name)).toEqual(order);
    expect((await hr.query(api.hrDashboard.report, {})).leave.types.map((b) => b.name)).toEqual(order);
    expect((await hr.query(api.hrLeaves.myBalances, {})).map((b) => b.name)).toEqual(order);
  });
});
