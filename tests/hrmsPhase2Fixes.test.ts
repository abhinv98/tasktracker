/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";
import type { Doc, Id } from "../convex/_generated/dataModel";
import type { MutationCtx } from "../convex/_generated/server";

// Fixes from the review of the Phase 2 screens (76abbd4). The helpers are
// copied from tests/hrms.test.ts so the two files stay independent.
const modules = import.meta.glob("../convex/**/*.{ts,js}");

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-15T10:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

type Account = Pick<Doc<"users">, "role" | "isSuperAdmin" | "isHR" | "isFreelancer" | "isReviewer">;

async function person(
  ctx: MutationCtx,
  name: string,
  account: Account = {},
  hrRecord: Partial<Doc<"employees">> = {},
) {
  const user = await ctx.db.insert("users", {
    name,
    email: `${name}@example.test`,
    role: "employee",
    ...account,
  });
  const employee = await ctx.db.insert("employees", { userId: user, joiningDate: "2026-01-01", ...hrRecord });
  return { user, employee };
}

/** No settings row: the default, where the reporting manager's yes is final. */
async function setup() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const dept = await ctx.db.insert("hrDepartments", { name: "Design", code: "DES" });
    const hr = await person(ctx, "hr", { role: "admin", isHR: true }, { departmentId: dept });
    const admin = await person(ctx, "admin", { role: "admin", isSuperAdmin: true }, { departmentId: dept });
    const manager = await person(ctx, "manager", {}, { departmentId: dept });
    const employee = await person(ctx, "employee", {}, { departmentId: dept, managerId: manager.employee });
    const peer = await person(ctx, "peer", {}, { departmentId: dept });
    const leaveType = await ctx.db.insert("hrLeaveTypes", {
      name: "Casual",
      code: "CL",
      annualQuota: 12,
      paid: true,
      active: true,
    });
    return { dept, hr, admin, manager, employee, peer, leaveType };
  });
  const as = (p: { user: Id<"users"> }) => t.withIdentity({ subject: `${p.user}|session`, email: "test@example.test" });
  return {
    t,
    ids,
    as,
    hr: as(ids.hr),
    admin: as(ids.admin),
    manager: as(ids.manager),
    employee: as(ids.employee),
    peer: as(ids.peer),
  };
}

const day = (d: string) => ({ startDate: d, endDate: d, reason: "Personal" });

/** Who got a notification of this kind, sent by `from`. */
async function told(t: Awaited<ReturnType<typeof setup>>["t"], kind: string, from: Id<"users">) {
  const all = await t.run((ctx) => ctx.db.query("notifications").collect());
  return all.filter((n) => n.kind === kind && n.triggeredBy === from).map((n) => n.recipientId).sort();
}

describe("HR's own shift", () => {
  it("HR cannot put themselves on a shift; a super admin can, for HR and for themselves", async () => {
    const { ids, hr, admin } = await setup();
    const shiftId = await hr.mutation(api.hrShifts.create, {
      name: "Early",
      startTime: "07:00",
      endTime: "16:00",
      graceMinutes: 10,
      fullDayMinutes: 480,
      halfDayMinutes: 240,
      workingDays: [1, 2, 3, 4, 5],
      timezone: "Asia/Kolkata",
    });
    await expect(hr.mutation(api.hrShifts.assign, { employeeId: ids.hr.employee, shiftId })).rejects.toThrow(
      /your own shift/,
    );
    await hr.mutation(api.hrShifts.assign, { employeeId: ids.employee.employee, shiftId });
    await admin.mutation(api.hrShifts.assign, { employeeId: ids.hr.employee, shiftId });
    await admin.mutation(api.hrShifts.assign, { employeeId: ids.admin.employee, shiftId });
    expect(await hr.query(api.hrShifts.myShift, {})).toMatchObject({ name: "Early", assigned: true });
  });
});

describe("the reporting manager's yes tells HR and the super admins, whatever the manager's role", () => {
  it("a super admin who is the reporting manager: HR is told, not the requester or the approver", async () => {
    const { t, ids, employee, admin, hr } = await setup();
    await t.run((ctx) => ctx.db.patch(ids.employee.employee, { managerId: ids.admin.employee }));
    const requestId = await employee.mutation(api.hrLeaves.apply, { leaveTypeId: ids.leaveType, ...day("2026-09-17") });

    // The rows say who manages whom, and whose turn it is.
    const row = async (who: typeof hr) => (await who.query(api.hrLeaves.teamRequests, {})).find((r) => r._id === requestId);
    expect(await row(admin)).toMatchObject({ viewerIsManager: true, myTurn: true, canDecide: true });
    // With the reporting manager: not waiting for HR, though HR may still settle it.
    expect(await row(hr)).toMatchObject({ viewerIsManager: false, myTurn: false, canDecide: true });

    await admin.mutation(api.hrLeaves.decide, { requestId, approve: true });
    expect(await t.run((ctx) => ctx.db.get(requestId))).toMatchObject({ status: "approved", approverId: ids.admin.employee });
    expect(await told(t, "leave.approved_by_manager", ids.admin.user)).toEqual([ids.hr.user]);
  });

  it("an HR person who is the reporting manager: the super admins are told", async () => {
    const { t, ids, peer, hr } = await setup();
    await t.run((ctx) => ctx.db.patch(ids.peer.employee, { managerId: ids.hr.employee }));
    const requestId = await peer.mutation(api.hrLeaves.apply, { leaveTypeId: ids.leaveType, ...day("2026-09-17") });
    await hr.mutation(api.hrLeaves.decide, { requestId, approve: true });
    expect(await told(t, "leave.approved_by_manager", ids.hr.user)).toEqual([ids.admin.user]);
  });

  it("HR settling someone else's request is not a manager's yes: nobody more is told", async () => {
    const { t, ids, employee, hr } = await setup();
    const requestId = await employee.mutation(api.hrLeaves.apply, { leaveTypeId: ids.leaveType, ...day("2026-09-17") });
    await hr.mutation(api.hrLeaves.decide, { requestId, approve: true });
    expect(await told(t, "leave.approved_by_manager", ids.hr.user)).toEqual([]);
  });

  it("counts a request as HR's turn when the person has nobody to report to any more", async () => {
    const { t, ids, employee, hr } = await setup();
    const requestId = await employee.mutation(api.hrLeaves.apply, { leaveTypeId: ids.leaveType, ...day("2026-09-17") });
    // The manager leaves the staff: the request still reads as with the manager, but nobody is.
    await t.run((ctx) => ctx.db.patch(ids.manager.user, { isFreelancer: true }));
    expect((await hr.query(api.hrLeaves.teamRequests, {})).find((r) => r._id === requestId)).toMatchObject({
      stage: "manager",
      myTurn: true,
    });
  });
});

describe("taking back a reporting manager's yes", () => {
  it("tells HR and the super admins, who were told about the yes", async () => {
    const { t, ids, employee, manager } = await setup();
    const requestId = await employee.mutation(api.hrLeaves.apply, { leaveTypeId: ids.leaveType, ...day("2026-09-17") });
    await manager.mutation(api.hrLeaves.decide, { requestId, approve: true });
    expect(await told(t, "leave.approved_by_manager", ids.manager.user)).toEqual([ids.hr.user, ids.admin.user].sort());
    await manager.mutation(api.hrLeaves.undoDecision, { requestId });
    expect(await told(t, "leave.approval_taken_back", ids.manager.user)).toEqual([ids.hr.user, ids.admin.user].sort());
    expect(await t.run((ctx) => ctx.db.get(requestId))).toMatchObject({ status: "pending", stage: "manager" });
  });

  it("when HR takes it back, the others are told and HR is not told of their own act", async () => {
    const { t, ids, employee, manager, hr } = await setup();
    const requestId = await employee.mutation(api.hrLeaves.apply, { leaveTypeId: ids.leaveType, ...day("2026-09-17") });
    await manager.mutation(api.hrLeaves.decide, { requestId, approve: true });
    await hr.mutation(api.hrLeaves.undoDecision, { requestId });
    expect(await told(t, "leave.approval_taken_back", ids.hr.user)).toEqual([ids.admin.user]);
  });

  it("says nothing more for a no, or for a yes HR gave", async () => {
    const { t, ids, employee, manager, hr } = await setup();
    const no = await employee.mutation(api.hrLeaves.apply, { leaveTypeId: ids.leaveType, ...day("2026-09-17") });
    await manager.mutation(api.hrLeaves.decide, { requestId: no, approve: false });
    await manager.mutation(api.hrLeaves.undoDecision, { requestId: no });
    const hrs = await employee.mutation(api.hrLeaves.apply, { leaveTypeId: ids.leaveType, ...day("2026-09-18") });
    await hr.mutation(api.hrLeaves.decide, { requestId: hrs, approve: true });
    await hr.mutation(api.hrLeaves.undoDecision, { requestId: hrs });
    const all = await t.run((ctx) => ctx.db.query("notifications").collect());
    expect(all.filter((n) => n.kind === "leave.approval_taken_back")).toEqual([]);
  });
});

describe("HR's attendance edit", () => {
  it("refuses a check-out before, or at, the check-in", async () => {
    const { ids, hr } = await setup();
    const at = (hhmm: string) => Date.parse(`2026-09-14T${hhmm}:00+05:30`);
    const edit = (checkInAt: number, checkOutAt: number) =>
      hr.mutation(api.hrAttendance.upsertManual, {
        employeeId: ids.employee.employee,
        date: "2026-09-14",
        status: "present",
        checkInAt,
        checkOutAt,
      });
    await expect(edit(at("18:00"), at("09:30"))).rejects.toThrow("Check-out must be after check-in.");
    await expect(edit(at("09:30"), at("09:30"))).rejects.toThrow("Check-out must be after check-in.");
    await edit(at("09:30"), at("18:00"));
  });
});

describe("HR's own reporting manager", () => {
  it("HR cannot set who they report to; a super admin sets it, and may set their own", async () => {
    const { ids, hr, admin } = await setup();
    const mine = { employeeId: ids.hr.employee, managerId: ids.manager.employee };
    await expect(hr.mutation(api.hrms.setManager, mine)).rejects.toThrow(/your own reporting manager/);
    const row = async (viewer: typeof hr, employeeId: Id<"employees">) =>
      (await viewer.query(api.hrms.people, {}))?.find((p) => p.employeeId === employeeId);
    // The People list locks HR's own row for them, and no one else's below a super admin.
    expect(await row(hr, ids.hr.employee)).toMatchObject({ canEdit: false, managerId: null });
    expect(await row(hr, ids.employee.employee)).toMatchObject({ canEdit: true });
    await hr.mutation(api.hrms.setManager, { employeeId: ids.peer.employee, managerId: ids.manager.employee });
    await admin.mutation(api.hrms.setManager, { employeeId: ids.hr.employee, managerId: ids.admin.employee });
    expect(await row(hr, ids.hr.employee)).toMatchObject({ canEdit: false, managerId: ids.admin.employee });
    expect(await row(admin, ids.admin.employee)).toMatchObject({ canEdit: true });
    await admin.mutation(api.hrms.setManager, { employeeId: ids.admin.employee, managerId: ids.manager.employee });
  });
});
