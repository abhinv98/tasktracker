/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import schema from "../convex/schema";
import { api, internal } from "../convex/_generated/api";
import type { Doc, Id } from "../convex/_generated/dataModel";
import type { MutationCtx } from "../convex/_generated/server";
import { csvCell } from "../src/lib/hrms/csv";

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

describe("probation ending comes only from dates HR set", () => {
  it("is not worked out from the day the HR record was made, on the dashboard or in the nightly notice", async () => {
    // Made on 20 June with no dates from HR: the old fallback put their end on 18 September.
    // (Creation times only move forward, so the clock is set back before anything is made.)
    vi.setSystemTime(new Date("2026-06-20T10:00:00Z"));
    const { t, hr } = await setup();
    await t.run((ctx) => person(ctx, "undated", {}, { status: "probation" }));
    vi.setSystemTime(new Date("2026-09-15T10:00:00Z"));
    await t.run(async (ctx) => {
      await person(ctx, "joined", {}, { status: "probation", joiningDate: "2026-06-20" });
      await person(ctx, "dated", {}, { status: "probation", probationEndDate: "2026-09-30" });
    });

    const { company } = await hr.query(api.hrDashboard.overview, {});
    expect(company?.probationsEnding.map((p) => [p.name, p.date])).toEqual([
      ["joined", "2026-09-18"],
      ["dated", "2026-09-30"],
    ]);
    // The nightly notice looks a week ahead: only "joined" is due.
    expect(await t.mutation(internal.hrJobs.dailyPeopleEvents, { date: "2026-09-15" })).toMatchObject({ probation: 1 });
    const titles = (await t.run((ctx) => ctx.db.query("notifications").collect())).map((n) => n.title);
    expect(titles.some((title) => title.includes("undated"))).toBe(false);
  });
});

describe("a super admin's shift is a super admin's to change", () => {
  it("HR is refused, as on the profile; the super admin is not", async () => {
    const { t, ids, hr } = await setup();
    const { admin, shift } = await t.run(async (ctx) => ({
      admin: await person(ctx, "admin", { role: "admin", isSuperAdmin: true }),
      shift: await ctx.db.insert("hrShifts", {
        name: "Late",
        startTime: "11:00",
        endTime: "20:00",
        graceMinutes: 15,
        fullDayMinutes: 480,
        halfDayMinutes: 240,
        workingDays: [1, 2, 3, 4, 5],
        timezone: "Asia/Kolkata",
        isDefault: false,
        active: true,
      }),
    }));
    const asAdmin = t.withIdentity({ subject: `${admin.user}|session`, email: "test@example.test" });
    await expect(hr.mutation(api.hrShifts.assign, { employeeId: admin.employee, shiftId: shift })).rejects.toThrow(/Only a super admin/);
    await hr.mutation(api.hrShifts.assign, { employeeId: ids.peer.employee, shiftId: shift });
    await asAdmin.mutation(api.hrShifts.assign, { employeeId: admin.employee, shiftId: shift });
    expect((await t.run((ctx) => ctx.db.get(admin.employee)))?.shiftId).toBe(shift);
  });
});

describe("the dashboard's announcements", () => {
  it("show HR every department's, as the announcements page does, and others only their own", async () => {
    const { t, ids, hr, peer } = await setup();
    await t.run(async (ctx) => {
      const sales = await ctx.db.insert("hrDepartments", { name: "Sales", code: "SAL" });
      await ctx.db.insert("hrAnnouncements", {
        title: "Sales offsite",
        body: "Friday.",
        authorId: ids.hr.employee,
        pinned: false,
        publishedAt: Date.now(),
        departmentId: sales,
      });
    });
    expect((await hr.query(api.hrDashboard.overview, {})).announcements.map((a) => a.title)).toEqual(["Sales offsite"]);
    expect((await peer.query(api.hrDashboard.overview, {})).announcements).toEqual([]);
  });
});

describe("CSV cells", () => {
  it("never start with something a spreadsheet would run as a formula", () => {
    expect(csvCell("=HYPERLINK(\"http://x\")")).toBe(`"'=HYPERLINK(""http://x"")"`);
    expect(["+91 98", "-1", "@SUM(A1)"].map(csvCell)).toEqual(["'+91 98", "'-1", "'@SUM(A1)"]);
    // Numbers stay numbers, plain text is untouched.
    expect([-5, 0, "Asha", null].map(csvCell)).toEqual(["-5", "0", "Asha", ""]);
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
