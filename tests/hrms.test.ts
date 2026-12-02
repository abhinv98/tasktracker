/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import schema from "../convex/schema";
import { api, internal } from "../convex/_generated/api";
import type { Doc, Id } from "../convex/_generated/dataModel";
import type { MutationCtx } from "../convex/_generated/server";
import { decideRegularization } from "../convex/hrRegularizations";

// Attendance, shifts, fixes and leave, brought across from the HRMS app's
// tests/workflows.test.ts, then the adapter's own cases at the end.
const modules = import.meta.glob("../convex/**/*.{ts,js}");

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-15T10:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

type Account = Pick<Doc<"users">, "role" | "isSuperAdmin" | "isHR" | "isFreelancer" | "isReviewer">;

/**
 * A person the task tracker's way: the account says who they are (super admin
 * = admin + isSuperAdmin, HR = admin + isHR, a manager is whoever others
 * report to) and the HR record hangs off it.
 */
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

async function setup() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const dept = await ctx.db.insert("hrDepartments", { name: "Design", code: "DES" });
    const hr = await person(ctx, "hr", { role: "admin", isHR: true }, { departmentId: dept });
    const manager = await person(ctx, "manager", {}, { departmentId: dept });
    const employee = await person(ctx, "employee", {}, { departmentId: dept, managerId: manager.employee });
    const other = await person(ctx, "other", {}, { departmentId: dept });
    const peer = await person(ctx, "peer", {}, { departmentId: dept, managerId: other.employee });
    const leaveType = await ctx.db.insert("hrLeaveTypes", {
      name: "Casual",
      code: "CL",
      annualQuota: 12,
      paid: true,
      active: true,
      allowHalfDay: true,
    });
    // Most tests here run the two-step chain (manager, then HR). The default,
    // where the reporting manager's approval is final, has its own tests at the end.
    await ctx.db.insert("hrSettings", { leaveApprovalSteps: 2 });
    return { dept, hr, manager, employee, other, peer, leaveType };
  });
  const as = (p: { user: Id<"users"> }) => t.withIdentity({ subject: `${p.user}|session`, email: "test@example.test" });
  return {
    t,
    ids,
    as,
    /** HR switches the nightly attendance jobs on from this India date. */
    start: (startsOn = "2026-01-01") => as(ids.hr).mutation(api.hrAttendance.setStartDate, { startsOn }),
    hr: as(ids.hr),
    manager: as(ids.manager),
    employee: as(ids.employee),
    other: as(ids.other),
    peer: as(ids.peer),
  };
}

describe("role boundaries and reversible approvals", () => {
  it("scopes attendance fixes to the reporting manager, blocks self approval, and undoes the row", async () => {
    const { t, ids, employee, manager, other, hr } = await setup();
    const requestId = await employee.mutation(api.hrRegularizations.request, {
      date: "2026-09-14",
      requestedCheckInAt: Date.parse("2026-09-14T04:00:00Z"),
      requestedCheckOutAt: Date.parse("2026-09-14T13:00:00Z"),
      reason: "Forgot to record the day",
    });
    await expect(employee.mutation(api.hrRegularizations.decide, { requestId, approve: true })).rejects.toThrow(
      /reporting manager or HR/,
    );
    await expect(other.mutation(api.hrRegularizations.decide, { requestId, approve: true })).rejects.toThrow(
      /reporting manager or HR/,
    );
    // The HRMS app asked its inbox here (inbox.list, inbox.decide). The inbox
    // is not brought across yet, so the module's own list and decide stand in.
    expect((await other.query(api.hrRegularizations.pending, {})).find((i) => i._id === requestId)).toBeUndefined();
    expect((await manager.query(api.hrRegularizations.pending, {})).map((i) => i._id)).toEqual([requestId]);
    await manager.mutation(api.hrRegularizations.decide, { requestId, approve: true });
    const row = await t.run((ctx) =>
      ctx.db
        .query("hrAttendance")
        .withIndex("by_employee_and_date", (q) => q.eq("employeeId", ids.employee.employee).eq("date", "2026-09-14"))
        .unique(),
    );
    expect(row).toMatchObject({ status: "present", workedMinutes: 540, source: "manual" });
    // Undo shows for the one who decided and for HR, never on the requester's own list.
    const undoFor = async (who: typeof manager, id = requestId) =>
      (await who.query(api.hrRegularizations.history, {})).find((r) => r._id === id)?.canUndo;
    expect(await undoFor(manager)).toBe(true);
    expect(await undoFor(hr)).toBe(true);
    expect((await employee.query(api.hrRegularizations.mine, {}))[0].canUndo).toBe(false);
    await manager.mutation(api.hrRegularizations.undoDecision, { requestId });
    expect(await t.run((ctx) => ctx.db.query("hrAttendance").collect())).toHaveLength(0);

    // HR's decision is HR's to undo: the manager sees no Undo and is refused.
    const second = await employee.mutation(api.hrRegularizations.request, {
      date: "2026-09-11",
      requestedStatus: "present",
      reason: "At a client site",
    });
    await hr.mutation(api.hrRegularizations.decide, { requestId: second, approve: false });
    expect(await undoFor(manager, second)).toBe(false);
    await expect(manager.mutation(api.hrRegularizations.undoDecision, { requestId: second })).rejects.toThrow(
      /approver or HR/,
    );
  });
});

describe("leave accounting", () => {
  it("excludes weekends, mandatory holidays and only elected optional holidays", async () => {
    const { t, ids, employee } = await setup();
    const optional = await t.run(async (ctx) => {
      await ctx.db.insert("hrHolidays", { name: "Company holiday", date: "2026-09-16", year: 2026, optional: false });
      return await ctx.db.insert("hrHolidays", {
        name: "Optional holiday",
        date: "2026-09-17",
        year: 2026,
        optional: true,
      });
    });
    const args = { leaveTypeId: ids.leaveType, startDate: "2026-09-14", endDate: "2026-09-20" };
    expect((await employee.query(api.hrLeaves.previewRequest, args)).days).toBe(4);
    await employee.mutation(api.hrLeaves.electHoliday, { holidayId: optional });
    expect((await employee.query(api.hrLeaves.previewRequest, args)).days).toBe(3);
    expect(
      (
        await employee.query(api.hrLeaves.previewRequest, {
          ...args,
          startDate: "2026-09-18",
          endDate: "2026-09-18",
          halfDay: "first_half",
        })
      ).days,
    ).toBe(0.5);
  });

  it("refuses a second approval when pending requests would overdraw the balance", async () => {
    const { ids, employee, hr, manager } = await setup();
    await hr.mutation(api.hrLeaves.setAllocation, {
      employeeId: ids.employee.employee,
      leaveTypeId: ids.leaveType,
      year: 2026,
      allocated: 1,
    });
    const one = await employee.mutation(api.hrLeaves.apply, {
      leaveTypeId: ids.leaveType,
      startDate: "2026-09-17",
      endDate: "2026-09-17",
      reason: "Personal",
    });
    const two = await employee.mutation(api.hrLeaves.apply, {
      leaveTypeId: ids.leaveType,
      startDate: "2026-09-18",
      endDate: "2026-09-18",
      reason: "Personal",
    });
    // The balance is drawn by the final yes, which is HR's (the manager's sends it on).
    await manager.mutation(api.hrLeaves.decide, { requestId: one, approve: true });
    await manager.mutation(api.hrLeaves.decide, { requestId: two, approve: true });
    await hr.mutation(api.hrLeaves.decide, { requestId: one, approve: true });
    await expect(hr.mutation(api.hrLeaves.decide, { requestId: two, approve: true })).rejects.toThrow(/balance/);
    await hr.mutation(api.hrLeaves.undoDecision, { requestId: one });
    expect(
      (await employee.query(api.hrLeaves.myBalances, {})).find((b) => b.leaveTypeId === ids.leaveType)?.remaining,
    ).toBe(1);
  });

  it("uses the IST date at the UTC day boundary", async () => {
    const { t, employee } = await setup();
    vi.setSystemTime(new Date("2026-09-15T19:00:00Z"));
    await employee.mutation(api.hrAttendance.checkIn, { mode: "remote" });
    expect((await t.run((ctx) => ctx.db.query("hrAttendance").collect()))[0].date).toBe("2026-09-16");
    expect((await employee.query(api.hrAttendance.today, {})).date).toBe("2026-09-16");
  });
});

describe("scheduled work", () => {
  it("auto absence is idempotent and skips partners, future joiners and elected holidays", async () => {
    const { t, ids, start } = await setup();
    await start();
    await t.run(async (ctx) => {
      await ctx.db.patch(ids.hr.employee, { employmentType: "partner" });
      await ctx.db.patch(ids.other.employee, { joiningDate: "2026-10-01" });
      const h = await ctx.db.insert("hrHolidays", { name: "Optional", date: "2026-09-15", year: 2026, optional: true });
      await ctx.db.insert("hrHolidayElections", { employeeId: ids.employee.employee, holidayId: h, year: 2026 });
    });
    const first = await t.mutation(internal.hrJobs.autoMarkAbsent, { date: "2026-09-15" });
    expect(first.marked).toBe(2);
    expect((await t.mutation(internal.hrJobs.autoMarkAbsent, { date: "2026-09-15" })).marked).toBe(0);
    expect(
      (await t.run((ctx) => ctx.db.query("hrAttendance").collect())).some(
        (a) => a.employeeId === ids.employee.employee,
      ),
    ).toBe(false);
  });
});

describe("release regression cases", () => {
  it("keeps approved half-day leave while checking in and restores attendance on cancellation", async () => {
    const { t, employee, manager, hr, ids } = await setup();
    const requestId = await employee.mutation(api.hrLeaves.apply, {
      leaveTypeId: ids.leaveType,
      startDate: "2026-09-15",
      endDate: "2026-09-15",
      halfDay: "first_half",
      reason: "Personal",
    });
    await manager.mutation(api.hrLeaves.decide, { requestId, approve: true });
    await hr.mutation(api.hrLeaves.decide, { requestId, approve: true });
    await employee.mutation(api.hrAttendance.checkIn, {});
    vi.advanceTimersByTime(5 * 60 * 60 * 1000);
    await employee.mutation(api.hrAttendance.checkOut, {});
    expect((await employee.query(api.hrAttendance.today, {})).record?.status).toBe("half_day");
    await employee.mutation(api.hrLeaves.cancel, { requestId });
    const row = (await t.run((ctx) => ctx.db.query("hrAttendance").collect()))[0];
    expect(row.status).toBe("present");
    expect(row.workedMinutes).toBe(300);
    expect(row.leaveRequestId).toBeUndefined();
  });
});

// ------------------------------------------------- the adapter's own cases

describe("who has HRMS", () => {
  it("refuses a freelancer, a portal client, a reviewer and a signed-out caller in every module", async () => {
    const { t, ids, as, hr, manager, employee, start } = await setup();
    // They keep an HR record from when they were staff; the account decides.
    const outsiders = await t.run(async (ctx) => [
      await person(ctx, "freelancer", { isFreelancer: true }),
      await person(ctx, "client", { role: "client" }),
      await person(ctx, "reviewer", { isReviewer: true }),
    ]);
    // A real decided request, so a refusal is about the caller and not the id.
    const requestId = await employee.mutation(api.hrLeaves.apply, {
      leaveTypeId: ids.leaveType,
      startDate: "2026-09-17",
      endDate: "2026-09-17",
      reason: "Personal",
    });
    await manager.mutation(api.hrLeaves.decide, { requestId, approve: false });
    for (const them of [...outsiders.map((o) => as(o)), t]) {
      await expect(them.query(api.hrShifts.myShift, {})).rejects.toThrow("Not authorized");
      await expect(them.query(api.hrAttendance.today, {})).rejects.toThrow("Not authorized");
      await expect(them.mutation(api.hrAttendance.checkIn, {})).rejects.toThrow("Not authorized");
      await expect(them.query(api.hrLeaves.myBalances, {})).rejects.toThrow("Not authorized");
      await expect(them.query(api.hrRegularizations.mine, {})).rejects.toThrow("Not authorized");
      await expect(them.query(api.hrDepartments.list, {})).rejects.toThrow("Not authorized");
      await expect(them.mutation(api.hrLeaves.decide, { requestId, approve: true })).rejects.toThrow("Not authorized");
      await expect(them.mutation(api.hrLeaves.undoDecision, { requestId })).rejects.toThrow("Not authorized");
    }
    expect(await t.run((ctx) => ctx.db.get(requestId))).toMatchObject({ status: "rejected" });
    expect(await t.run((ctx) => ctx.db.query("hrAttendance").collect())).toHaveLength(0);
    // And they are nobody's colleague: not on HR's roster, not marked absent.
    const roster = await hr.query(api.hrAttendance.rosterForDay, { date: "2026-09-15" });
    expect(roster.rows.map((r) => r.name)).toEqual(["employee", "hr", "manager", "other", "peer"]);
    await start();
    expect((await t.mutation(internal.hrJobs.autoMarkAbsent, { date: "2026-09-15" })).marked).toBe(5);
  });

  it("a manager sees reports only through the cleaned line", async () => {
    const { t, ids, as, hr, manager, other, employee } = await setup();
    const second = await t.run((ctx) =>
      person(ctx, "second", {}, { departmentId: ids.dept, managerId: ids.manager.employee }),
    );
    const names = async (who: typeof manager) =>
      (await who.query(api.hrAttendance.rosterForDay, { date: "2026-09-15" })).rows.map((r) => r.name);
    const month = { employeeId: ids.employee.employee, year: 2026, month: 9 };

    expect(await names(manager)).toEqual(["employee", "manager", "second"]);
    expect((await manager.query(api.hrAttendance.forEmployeeMonth, month)).days).toHaveLength(30);
    await expect(other.query(api.hrAttendance.forEmployeeMonth, month)).rejects.toThrow(/access/);
    expect(await names(other)).toEqual(["other", "peer"]);
    expect(await names(employee)).toEqual(["employee"]);
    expect(await names(hr)).toEqual(["employee", "hr", "manager", "other", "peer", "second"]);

    // A report who left (now a freelancer) is out of the manager's view.
    await t.run((ctx) => ctx.db.patch(second.user, { isFreelancer: true }));
    expect(await names(manager)).toEqual(["employee", "manager"]);
    await expect(
      manager.query(api.hrAttendance.forEmployeeMonth, { ...month, employeeId: second.employee }),
    ).rejects.toThrow(/access/);
    await expect(as(second).query(api.hrAttendance.today, {})).rejects.toThrow("Not authorized");

    // Someone whose only report left is no longer a manager.
    expect(await other.query(api.hrAttendance.departmentSummary, { year: 2026, month: 9 })).toHaveLength(1);
    await t.run((ctx) => ctx.db.patch(ids.peer.user, { isFreelancer: true }));
    expect(await other.query(api.hrAttendance.departmentSummary, { year: 2026, month: 9 })).toEqual([]);
    expect(await names(other)).toEqual(["other"]);

    // The manager leaves: the stored link still points at them, but it reads
    // as not set, so requests go to HR.
    await t.run((ctx) => ctx.db.patch(ids.manager.user, { isFreelancer: true }));
    const requestId = await employee.mutation(api.hrRegularizations.request, {
      date: "2026-09-14",
      requestedStatus: "present",
      reason: "At a client site",
    });
    expect((await t.run((ctx) => ctx.db.get(ids.employee.employee)))?.managerId).toBe(ids.manager.employee);
    const sent = await t.run((ctx) => ctx.db.query("notifications").collect());
    expect(sent.map((n) => n.recipientId)).toEqual([ids.hr.user]);
    const leave = await employee.mutation(api.hrLeaves.apply, {
      leaveTypeId: ids.leaveType,
      startDate: "2026-09-17",
      endDate: "2026-09-17",
      reason: "Personal",
    });
    expect(await t.run((ctx) => ctx.db.get(leave))).toMatchObject({ stage: "hr" });
    // Signing in is refused, being a freelancer now. And even handed in as the
    // viewer, past sign-in, the cleaned line does not count them as the manager.
    await expect(manager.mutation(api.hrRegularizations.decide, { requestId, approve: true })).rejects.toThrow(
      "Not authorized",
    );
    await expect(
      t.run(async (ctx) => {
        const row = (await ctx.db.get(ids.manager.employee))!;
        const user = (await ctx.db.get(ids.manager.user))!;
        await decideRegularization(ctx, { ...row, user, name: "manager", role: "manager" }, requestId, true);
      }),
    ).rejects.toThrow(/reporting manager or HR/);
    await hr.mutation(api.hrRegularizations.decide, { requestId, approve: true });
  });

  it("nobody is absent for days before their HR record existed", async () => {
    const { t, as, start } = await setup();
    await start();
    // Made today (Tue 15 Sep 2026, India time) with no joining date from HR.
    const fresh = await t.run((ctx) => person(ctx, "fresh", {}, { joiningDate: undefined }));
    const rowsFor = async () =>
      (await t.run((ctx) => ctx.db.query("hrAttendance").collect()))
        .filter((a) => a.employeeId === fresh.employee)
        .map((a) => a.date);

    expect((await t.mutation(internal.hrJobs.autoMarkAbsent, { date: "2026-09-14" })).marked).toBe(5);
    expect(await rowsFor()).toEqual([]);
    const { days } = await as(fresh).query(api.hrAttendance.forEmployeeMonth, { year: 2026, month: 9 });
    expect(days.find((d) => d.date === "2026-09-11")).toMatchObject({ status: null, outsideTenure: true });
    expect(days.find((d) => d.date === "2026-09-15")).toMatchObject({ status: "absent", outsideTenure: false });
    await expect(
      as(fresh).mutation(api.hrRegularizations.request, {
        date: "2026-09-14",
        requestedStatus: "present",
        reason: "Was working",
      }),
    ).rejects.toThrow(/joining date/);

    expect((await t.mutation(internal.hrJobs.autoMarkAbsent, { date: "2026-09-15" })).marked).toBe(6);
    expect(await rowsFor()).toEqual(["2026-09-15"]);
  });
});

describe("hrNotify", () => {
  it("writes a task tracker notification for the right account", async () => {
    const { t, ids, as, employee, manager, hr } = await setup();
    const admin = await t.run((ctx) => person(ctx, "admin", { role: "admin", isSuperAdmin: true }));
    const all = () => t.run((ctx) => ctx.db.query("notifications").collect());
    // A request: whoever has to act hears, from the person asking. For the
    // employee that is the reporting manager; for someone with nobody above
    // them it is HR and the super admin.
    const requestId = await employee.mutation(api.hrLeaves.apply, {
      leaveTypeId: ids.leaveType,
      startDate: "2026-09-17",
      endDate: "2026-09-17",
      reason: "Personal",
    });
    const requested = await all();
    expect(requested.map((n) => n.recipientId)).toEqual([ids.manager.user]);
    expect(requested[0]).toMatchObject({
      type: "hrms",
      kind: "leave.requested",
      title: "employee requested 1 day of Casual",
      message: "2026-09-17 · Personal",
      href: "/hrms/leave?tab=approvals",
      triggeredBy: ids.employee.user,
      read: false,
      createdAt: Date.now(),
    });
    await manager.mutation(api.hrLeaves.apply, {
      leaveTypeId: ids.leaveType,
      startDate: "2026-09-18",
      endDate: "2026-09-18",
      reason: "Personal",
    });
    const fromManager = (await all()).filter((n) => n.triggeredBy === ids.manager.user);
    expect(fromManager.map((n) => n.recipientId).sort()).toEqual([ids.hr.user, admin.user].sort());
    for (const n of fromManager) expect(n).toMatchObject({ type: "hrms", kind: "leave.requested", read: false });
    // It is an ordinary notification: the bell that is already there shows it.
    expect((await manager.query(api.notifications.getNotifications, {})).unreadCount).toBe(1);
    expect(await employee.query(api.notifications.getUnreadCount, {})).toBe(0);

    // The decision: the employee hears, from the super admin. No note reads as an empty message.
    await as(admin).mutation(api.hrLeaves.decide, { requestId, approve: true });
    const decided = (await all()).filter((n) => n.kind === "leave.decided");
    expect(decided).toHaveLength(1);
    expect(decided[0]).toMatchObject({ recipientId: ids.employee.user, triggeredBy: admin.user, message: "" });

    // Someone who is no longer staff is skipped without a fuss.
    await t.run((ctx) => ctx.db.patch(admin.user, { isFreelancer: true }));
    await employee.mutation(api.hrLeaves.cancel, { requestId });
    expect((await all()).filter((n) => n.kind === "leave.cancelled")).toEqual([]);

    // A job has no actor: the notification is from the person themselves.
    await hr.mutation(api.hrAttendance.setStartDate, { startsOn: "2026-09-15" });
    await t.mutation(internal.hrJobs.autoMarkAbsent, { date: "2026-09-15" });
    const absent = (await all()).filter((n) => n.kind === "attendance.auto_absent");
    expect(absent.map((n) => n.recipientId).sort()).toEqual(
      [ids.hr.user, ids.manager.user, ids.employee.user, ids.other.user, ids.peer.user].sort(),
    );
    for (const n of absent) expect(n.triggeredBy).toBe(n.recipientId);
  });

  it("reminds about a missing check-out once a day, whatever else is in the bell", async () => {
    const { t, ids, employee, peer, start } = await setup();
    await start();
    await employee.mutation(api.hrAttendance.checkIn, {});
    await peer.mutation(api.hrAttendance.checkIn, {});
    await peer.mutation(api.hrAttendance.checkOut, {});
    // An unrelated notification from the rest of the app, earlier today.
    await t.run((ctx) =>
      ctx.db.insert("notifications", {
        recipientId: ids.employee.user,
        type: "comment",
        title: "A comment",
        message: "",
        triggeredBy: ids.peer.user,
        read: false,
        createdAt: Date.now(),
      }),
    );
    expect(await t.mutation(internal.hrJobs.remindMissingCheckout, {})).toEqual({ date: "2026-09-15", reminded: 1 });
    expect((await t.mutation(internal.hrJobs.remindMissingCheckout, {})).reminded).toBe(0);
    const reminders = (await t.run((ctx) => ctx.db.query("notifications").collect())).filter(
      (n) => n.kind === "attendance.missing_checkout",
    );
    expect(reminders.map((n) => n.recipientId)).toEqual([ids.employee.user]);
  });
});

describe("shifts", () => {
  it("only HR sets shifts, and lateness is measured against the person's own", async () => {
    const { t, ids, employee, manager, hr } = await setup();
    const shift = {
      name: "Early",
      startTime: "07:00",
      endTime: "16:00",
      graceMinutes: 10,
      fullDayMinutes: 480,
      halfDayMinutes: 240,
      workingDays: [1, 2, 3, 4, 5],
      timezone: "Asia/Kolkata",
    };
    await expect(manager.mutation(api.hrShifts.create, shift)).rejects.toThrow("Not authorized");
    // Real times of day and real weekdays only.
    for (const bad of [{ startTime: "24:00" }, { endTime: "18:60" }, { startTime: "7:00" }]) {
      await expect(hr.mutation(api.hrShifts.create, { ...shift, ...bad })).rejects.toThrow(/00:00 to 23:59/);
    }
    for (const workingDays of [[1, 7], [-1, 2], [1.5]]) {
      await expect(hr.mutation(api.hrShifts.create, { ...shift, workingDays })).rejects.toThrow(/0 \(Sunday\) to 6/);
    }
    const shiftId = await hr.mutation(api.hrShifts.create, shift);
    await expect(hr.mutation(api.hrShifts.update, { shiftId, endTime: "25:00" })).rejects.toThrow(/00:00 to 23:59/);
    await hr.mutation(api.hrShifts.assign, { employeeId: ids.employee.employee, shiftId });
    expect(await employee.query(api.hrShifts.myShift, {})).toMatchObject({ name: "Early", assigned: true });
    expect((await hr.query(api.hrShifts.list, {})).map((s) => [s.name, s.headcount])).toEqual([["Early", 5]]);

    // 15:30 IST against a 07:00 start.
    await employee.mutation(api.hrAttendance.checkIn, {});
    expect((await employee.query(api.hrAttendance.today, {})).record?.lateMinutes).toBe(510);
    const told = (await t.run((ctx) => ctx.db.query("notifications").collect())).filter(
      (n) => n.kind === "shift.assigned",
    );
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ recipientId: ids.employee.user, triggeredBy: ids.hr.user });
    const audit = await t.run((ctx) => ctx.db.query("hrAuditLog").collect());
    expect(audit.map((a) => [a.action, a.entityTable, a.actorName])).toEqual([
      ["shift.create", "hrShifts", "hr"],
      ["shift.assign", "employees", "hr"],
    ]);
  });
});

describe("accrual and carry forward", () => {
  it("lifts balances to what the calendar says, once, and rolls the unused days up to the cap", async () => {
    const { t, ids } = await setup();
    const earned = await t.run((ctx) =>
      ctx.db.insert("hrLeaveTypes", {
        name: "Earned",
        code: "EL",
        annualQuota: 12,
        paid: true,
        active: true,
        accrueMonthly: true,
        carryForward: true,
        maxCarryForward: 5,
      }),
    );
    const balance = (year: number) =>
      t.run((ctx) =>
        ctx.db
          .query("hrLeaveBalances")
          .withIndex("by_employee_type_year", (q) =>
            q.eq("employeeId", ids.employee.employee).eq("leaveTypeId", earned).eq("year", year),
          )
          .unique(),
      );

    expect(await t.mutation(internal.hrJobs.accrueMonthly, { year: 2026, month: 9 })).toEqual({ updated: 5, types: 1 });
    expect(await balance(2026)).toMatchObject({ allocated: 9, used: 0 });
    expect((await t.mutation(internal.hrJobs.accrueMonthly, { year: 2026, month: 9 })).updated).toBe(0);

    // 9 accrued, 2 taken: 7 unused, 5 may roll over, on top of January's 1.
    const thisYear = (await balance(2026))!._id;
    await t.run((ctx) => ctx.db.patch(thisYear, { used: 2 }));
    expect(await t.mutation(internal.hrJobs.carryForwardYearEnd, { year: 2027 })).toEqual({ updated: 5, types: 1 });
    expect(await balance(2027)).toMatchObject({ allocated: 6, used: 0, carriedForward: 5 });
    expect((await t.mutation(internal.hrJobs.carryForwardYearEnd, { year: 2027 })).updated).toBe(0);
    // February's accrual keeps the carried days on top.
    await t.mutation(internal.hrJobs.accrueMonthly, { year: 2027, month: 2 });
    expect(await balance(2027)).toMatchObject({ allocated: 7, carriedForward: 5 });
  });
});

describe("leave approval chain", () => {
  const day = (d: string) => ({ startDate: d, endDate: d, reason: "Personal" });

  it("goes to the reporting manager, then HR, and only HR's yes draws the balance", async () => {
    const { t, ids, employee, manager, other, hr } = await setup();
    const requestId = await employee.mutation(api.hrLeaves.apply, { leaveTypeId: ids.leaveType, ...day("2026-09-17") });
    const stored = () => t.run((ctx) => ctx.db.get(requestId));
    expect(await stored()).toMatchObject({ status: "pending", stage: "manager" });
    // Only the manager hears at first; HR hears when it reaches them.
    const bell = (p: { user: Id<"users"> }) =>
      t.run(async (ctx) => (await ctx.db.query("notifications").collect()).filter((n) => n.recipientId === p.user && n.kind === "leave.requested").length);
    expect(await bell(ids.manager)).toBe(1);
    expect(await bell(ids.hr)).toBe(0);

    await expect(other.mutation(api.hrLeaves.decide, { requestId, approve: true })).rejects.toThrow(/reporting manager or HR/);
    await manager.mutation(api.hrLeaves.decide, { requestId, approve: true, note: "Fine by me" });
    expect(await stored()).toMatchObject({ status: "pending", stage: "hr", managerApprovedBy: ids.manager.employee, managerNote: "Fine by me" });
    expect(await bell(ids.hr)).toBe(1);
    const used = async () => (await employee.query(api.hrLeaves.myBalances, {})).find((b) => b.leaveTypeId === ids.leaveType)?.used;
    expect(await used()).toBe(0);
    // It is HR's turn now: the manager cannot decide twice.
    await expect(manager.mutation(api.hrLeaves.decide, { requestId, approve: false })).rejects.toThrow(/with HR/);
    const mine = (await manager.query(api.hrLeaves.teamRequests, {})).find((r) => r._id === requestId);
    expect(mine).toMatchObject({ myTurn: false, canUndo: true, stage: "hr", managerApprovedName: "manager" });
    expect((await hr.query(api.hrLeaves.teamRequests, {})).find((r) => r._id === requestId)).toMatchObject({ myTurn: true });

    await hr.mutation(api.hrLeaves.decide, { requestId, approve: true });
    expect(await stored()).toMatchObject({ status: "approved", approverId: ids.hr.employee });
    expect(await used()).toBe(1);
    // HR decided, so only HR sees Undo now: not the manager, not the requester.
    const row = async (who: typeof hr) => (await who.query(api.hrLeaves.teamRequests, {})).find((r) => r._id === requestId);
    expect((await row(manager))?.canUndo).toBe(false);
    await expect(manager.mutation(api.hrLeaves.undoDecision, { requestId })).rejects.toThrow(/approver or HR/);
    expect((await row(hr))?.canUndo).toBe(true);
    expect((await employee.query(api.hrLeaves.myRequests, {})).find((r) => r._id === requestId)?.canUndo).toBe(false);
    // HR's undo puts it back where it was: pending, still with HR.
    await hr.mutation(api.hrLeaves.undoDecision, { requestId });
    expect(await stored()).toMatchObject({ status: "pending", stage: "hr" });
    expect(await used()).toBe(0);
  });

  it("lets the manager take back their yes for 15 minutes, and makes their no final", async () => {
    const { t, ids, employee, manager } = await setup();
    const one = await employee.mutation(api.hrLeaves.apply, { leaveTypeId: ids.leaveType, ...day("2026-09-17") });
    await manager.mutation(api.hrLeaves.decide, { requestId: one, approve: true });
    await manager.mutation(api.hrLeaves.undoDecision, { requestId: one });
    const row = await t.run((ctx) => ctx.db.get(one));
    expect(row).toMatchObject({ status: "pending", stage: "manager" });
    expect(row?.managerApprovedBy).toBeUndefined();
    // The employee hears it is back with their manager.
    const told = (await t.run((ctx) => ctx.db.query("notifications").collect())).filter(
      (n) => n.recipientId === ids.employee.user && n.title === "Your Casual for 2026-09-17 is back with your reporting manager",
    );
    expect(told).toHaveLength(1);

    // Fifteen minutes on, the yes stands: no Undo, and taking it back is refused.
    await manager.mutation(api.hrLeaves.decide, { requestId: one, approve: true });
    const mine = async () => (await manager.query(api.hrLeaves.teamRequests, {})).find((r) => r._id === one);
    vi.advanceTimersByTime(15 * 60_000);
    expect((await mine())?.canUndo).toBe(true);
    vi.advanceTimersByTime(1);
    expect((await mine())?.canUndo).toBe(false);
    await expect(manager.mutation(api.hrLeaves.undoDecision, { requestId: one })).rejects.toThrow(/undo window/);

    const two = await employee.mutation(api.hrLeaves.apply, { leaveTypeId: ids.leaveType, ...day("2026-09-18") });
    await manager.mutation(api.hrLeaves.decide, { requestId: two, approve: false, note: "Launch week" });
    expect(await t.run((ctx) => ctx.db.get(two))).toMatchObject({ status: "rejected", approverId: ids.manager.employee });
  });

  it("skips the manager when there is none or they are on leave, and HR may settle at any step", async () => {
    const { t, ids, employee, manager, hr } = await setup();
    // The manager has nobody above them: straight to HR.
    const own = await manager.mutation(api.hrLeaves.apply, { leaveTypeId: ids.leaveType, ...day("2026-09-15") });
    expect(await t.run((ctx) => ctx.db.get(own))).toMatchObject({ stage: "hr" });
    await expect(manager.mutation(api.hrLeaves.decide, { requestId: own, approve: true })).rejects.toThrow(
      /reporting manager or HR/,
    );
    await hr.mutation(api.hrLeaves.decide, { requestId: own, approve: true });
    // Today the manager is away, so their report's request goes to HR.
    const away = await employee.mutation(api.hrLeaves.apply, { leaveTypeId: ids.leaveType, ...day("2026-09-17") });
    expect(await t.run((ctx) => ctx.db.get(away))).toMatchObject({ stage: "hr" });
    // Once they are back, a new one waits with them, and HR can still settle it there.
    // A half day off does not count as away.
    vi.setSystemTime(new Date("2026-09-16T10:00:00Z"));
    const half = await manager.mutation(api.hrLeaves.apply, {
      leaveTypeId: ids.leaveType,
      ...day("2026-09-16"),
      halfDay: "second_half",
    });
    await hr.mutation(api.hrLeaves.decide, { requestId: half, approve: true });
    const back = await employee.mutation(api.hrLeaves.apply, { leaveTypeId: ids.leaveType, ...day("2026-09-18") });
    expect(await t.run((ctx) => ctx.db.get(back))).toMatchObject({ stage: "manager" });
    await hr.mutation(api.hrLeaves.decide, { requestId: back, approve: true });
    expect(await t.run((ctx) => ctx.db.get(back))).toMatchObject({ status: "approved" });
    // Nobody approves their own leave, HR included.
    const hrs = await hr.mutation(api.hrLeaves.apply, { leaveTypeId: ids.leaveType, ...day("2026-09-21") });
    await expect(hr.mutation(api.hrLeaves.decide, { requestId: hrs, approve: true })).rejects.toThrow(/your own/);
  });

  it("with one step, the manager's yes is final; only HR changes the setting", async () => {
    const { t, ids, employee, manager, hr } = await setup();
    await expect(manager.mutation(api.hrLeaves.setApprovalSteps, { steps: 1 })).rejects.toThrow("Not authorized");
    expect(await employee.query(api.hrLeaves.approval, {})).toEqual({ steps: 2 });
    await hr.mutation(api.hrLeaves.setApprovalSteps, { steps: 1 });
    expect(await employee.query(api.hrLeaves.approval, {})).toEqual({ steps: 1 });
    const requestId = await employee.mutation(api.hrLeaves.apply, { leaveTypeId: ids.leaveType, ...day("2026-09-17") });
    await manager.mutation(api.hrLeaves.decide, { requestId, approve: true });
    expect(await t.run((ctx) => ctx.db.get(requestId))).toMatchObject({ status: "approved", approverId: ids.manager.employee });
  });

  it("does not ask an HR requester to approve their own leave", async () => {
    const { t, ids, hr, manager } = await setup();
    const admin = await t.run((ctx) => person(ctx, "admin", { role: "admin", isSuperAdmin: true }));
    await t.run((ctx) => ctx.db.patch(ids.hr.employee, { managerId: ids.manager.employee }));
    const requestId = await hr.mutation(api.hrLeaves.apply, { leaveTypeId: ids.leaveType, ...day("2026-09-17") });
    await manager.mutation(api.hrLeaves.decide, { requestId, approve: true });
    const sent = await t.run((ctx) => ctx.db.query("notifications").collect());
    expect(sent.filter((n) => n.title.endsWith("needs HR approval")).map((n) => n.recipientId)).toEqual([admin.user]);
    expect(sent.filter((n) => n.recipientId === ids.hr.user).map((n) => n.title)).toEqual([
      "Your Casual for 2026-09-17 was approved by manager and is with HR now",
    ]);
  });

  it("follows the reporting line as it is now when the manager changes mid-request", async () => {
    const { t, ids, employee, manager, other, hr } = await setup();
    const requestId = await employee.mutation(api.hrLeaves.apply, { leaveTypeId: ids.leaveType, ...day("2026-09-17") });
    await hr.mutation(api.hrms.setManager, { employeeId: ids.employee.employee, managerId: ids.other.employee });
    await expect(manager.mutation(api.hrLeaves.decide, { requestId, approve: true })).rejects.toThrow(
      /reporting manager or HR/,
    );
    expect((await other.query(api.hrLeaves.teamRequests, {})).find((r) => r._id === requestId)).toMatchObject({ myTurn: true });
    await other.mutation(api.hrLeaves.decide, { requestId, approve: true });
    expect(await t.run((ctx) => ctx.db.get(requestId))).toMatchObject({
      status: "pending",
      stage: "hr",
      managerApprovedBy: ids.other.employee,
    });
  });

  it("tells only the person, their manager and HR why someone is off", async () => {
    const { ids, employee, manager, hr, peer, other } = await setup();
    const requestId = await employee.mutation(api.hrLeaves.apply, {
      leaveTypeId: ids.leaveType,
      ...day("2026-09-17"),
      reason: "Medical",
    });
    await manager.mutation(api.hrLeaves.decide, { requestId, approve: true, note: "Get well" });
    await hr.mutation(api.hrLeaves.decide, { requestId, approve: true, note: "Approved" });
    const seen = async (who: typeof hr) => (await who.query(api.hrLeaves.upcoming, {})).find((r) => r._id === requestId);
    for (const who of [employee, manager, hr]) {
      expect(await seen(who)).toMatchObject({ reason: "Medical", managerNote: "Get well", decisionNote: "Approved" });
    }
    // A colleague, and a manager who is not theirs, see that they are off and nothing more.
    for (const who of [peer, other]) {
      const r = await seen(who);
      expect(r).toMatchObject({ employeeName: "employee", reason: "" });
      expect(r?.managerNote).toBeUndefined();
      expect(r?.decisionNote).toBeUndefined();
    }
    const calendar = await peer.query(api.hrLeaves.teamCalendar, { start: "2026-09-17", end: "2026-09-17" });
    expect(calendar.days[0].people.map((p) => p.name)).toEqual(["employee"]);
    expect(JSON.stringify(calendar)).not.toMatch(/Medical|Get well|Approved/);
  });

  it("asks for one request per year when leave runs into January", async () => {
    const { ids, employee } = await setup();
    const args = { leaveTypeId: ids.leaveType, startDate: "2026-12-30", endDate: "2027-01-02" };
    expect((await employee.query(api.hrLeaves.previewRequest, args)).errors).toEqual([
      "Leave cannot run into a new year. Make one request up to 31 December and another from 1 January.",
    ]);
    await expect(employee.mutation(api.hrLeaves.apply, { ...args, reason: "Holiday" })).rejects.toThrow(/new year/);
  });
});

describe("people who left", () => {
  it("keep their names in history, and their open requests leave every queue", async () => {
    const { t, ids, employee, manager, hr } = await setup();
    const compOff = await t.run((ctx) =>
      ctx.db.insert("hrLeaveTypes", { name: "Comp off", code: "CO", annualQuota: 0, paid: true, active: true, creditBased: true }),
    );
    const claim = (workedOn: string) =>
      employee.mutation(api.hrLeaves.requestCredit, { leaveTypeId: compOff, workedOn, days: 1, reason: "Launch weekend" });
    const granted = await claim("2026-09-12");
    await manager.mutation(api.hrLeaves.decideCredit, { creditId: granted, approve: true });
    await claim("2026-09-13");
    const fix = (date: string) =>
      employee.mutation(api.hrRegularizations.request, { date, requestedStatus: "present", reason: "At a client site" });
    const fixed = await fix("2026-09-14");
    await manager.mutation(api.hrRegularizations.decide, { requestId: fixed, approve: true });
    await fix("2026-09-11");
    const leave = await employee.mutation(api.hrLeaves.apply, {
      leaveTypeId: ids.leaveType,
      startDate: "2026-09-17",
      endDate: "2026-09-17",
      reason: "Personal",
    });
    await manager.mutation(api.hrLeaves.decide, { requestId: leave, approve: false });

    // The manager leaves: the employee still sees who granted and who decided.
    await t.run((ctx) => ctx.db.patch(ids.manager.user, { isFreelancer: true }));
    expect((await employee.query(api.hrLeaves.myCredits, { year: 2026 })).find((c) => c._id === granted)?.grantedByName).toBe(
      "manager",
    );
    expect((await employee.query(api.hrLeaves.myRequests, {})).find((r) => r._id === leave)?.approverName).toBe("manager");
    expect(await hr.query(api.hrLeaves.pendingCredits, {})).toHaveLength(1);
    expect(await hr.query(api.hrRegularizations.pending, {})).toHaveLength(1);

    // The employee leaves: HR's history keeps their name, and their open items go.
    await t.run((ctx) => ctx.db.patch(ids.employee.user, { isFreelancer: true }));
    const leaveRow = async () => (await hr.query(api.hrLeaves.teamRequests, {})).find((r) => r._id === leave);
    expect((await leaveRow())?.employeeName).toBe("employee");
    expect((await hr.query(api.hrRegularizations.history, {})).find((r) => r._id === fixed)?.employeeName).toBe("employee");
    expect(await hr.query(api.hrLeaves.pendingCredits, {})).toEqual([]);
    expect(await hr.query(api.hrRegularizations.pending, {})).toEqual([]);
    // Only an account that is gone reads as a former employee.
    await t.run((ctx) => ctx.db.delete(ids.employee.user));
    expect((await leaveRow())?.employeeName).toBe("Former employee");
  });
});

describe("attendance start date", () => {
  it("marks and reminds nobody until HR sets it, and nobody for days before it", async () => {
    const { t, employee, hr } = await setup();
    await employee.mutation(api.hrAttendance.checkIn, {});
    expect(await employee.query(api.hrAttendance.startDate, {})).toEqual({ startsOn: null });
    expect((await t.mutation(internal.hrJobs.autoMarkAbsent, { date: "2026-09-14" })).marked).toBe(0);
    expect((await t.mutation(internal.hrJobs.remindMissingCheckout, {})).reminded).toBe(0);

    await expect(employee.mutation(api.hrAttendance.setStartDate, { startsOn: "2026-09-15" })).rejects.toThrow(
      "Not authorized",
    );
    for (const bad of ["2026-9-15", "2026-02-30", "2026-13-01", "soon"]) {
      await expect(hr.mutation(api.hrAttendance.setStartDate, { startsOn: bad })).rejects.toThrow(/YYYY-MM-DD/);
    }
    await hr.mutation(api.hrAttendance.setStartDate, { startsOn: "2026-09-15" });
    expect(await employee.query(api.hrAttendance.startDate, {})).toEqual({ startsOn: "2026-09-15" });
    expect((await t.mutation(internal.hrJobs.autoMarkAbsent, { date: "2026-09-14" })).marked).toBe(0);
    // From the start date: everyone but the one who checked in, who is reminded instead.
    expect((await t.mutation(internal.hrJobs.autoMarkAbsent, { date: "2026-09-15" })).marked).toBe(4);
    expect((await t.mutation(internal.hrJobs.remindMissingCheckout, {})).reminded).toBe(1);

    // One settings row, shared with the approval steps; clearing it stops the jobs again.
    await hr.mutation(api.hrLeaves.setApprovalSteps, { steps: 1 });
    await hr.mutation(api.hrAttendance.setStartDate, { startsOn: null });
    const settings = await t.run((ctx) => ctx.db.query("hrSettings").collect());
    expect(settings).toHaveLength(1);
    expect(settings[0]).toMatchObject({ leaveApprovalSteps: 1 });
    expect(settings[0].attendanceStartsOn).toBeUndefined();
    expect((await t.mutation(internal.hrJobs.autoMarkAbsent, { date: "2026-09-16" })).marked).toBe(0);
  });
});

describe("brought across from the HRMS app, fixed", () => {
  it("undoing a fix on a leave day keeps the leave on the row", async () => {
    const { t, ids, employee, manager, hr } = await setup();
    await employee.mutation(api.hrAttendance.checkIn, {});
    const leave = await employee.mutation(api.hrLeaves.apply, {
      leaveTypeId: ids.leaveType,
      startDate: "2026-09-15",
      endDate: "2026-09-15",
      halfDay: "second_half",
      reason: "Personal",
    });
    await hr.mutation(api.hrLeaves.decide, { requestId: leave, approve: true });
    const fix = await employee.mutation(api.hrRegularizations.request, {
      date: "2026-09-15",
      requestedCheckInAt: Date.parse("2026-09-15T04:00:00Z"),
      requestedCheckOutAt: Date.parse("2026-09-15T08:00:00Z"),
      reason: "In at 09:30 for the first half",
    });
    await manager.mutation(api.hrRegularizations.decide, { requestId: fix, approve: true });
    await manager.mutation(api.hrRegularizations.undoDecision, { requestId: fix });
    const day = () =>
      t.run((ctx) =>
        ctx.db
          .query("hrAttendance")
          .withIndex("by_employee_and_date", (q) => q.eq("employeeId", ids.employee.employee).eq("date", "2026-09-15"))
          .unique(),
      );
    expect(await day()).toMatchObject({ status: "half_day", leaveRequestId: leave, beforeLeave: { status: "present" } });
    // So cancelling the leave still finds its day and puts it back.
    await employee.mutation(api.hrLeaves.cancel, { requestId: leave });
    const after = await day();
    expect(after).toMatchObject({ status: "present" });
    expect(after?.leaveRequestId).toBeUndefined();
  });

  it("takes this year and month from the India date, not UTC", async () => {
    const { t, ids, employee } = await setup();
    const earned = await t.run((ctx) =>
      ctx.db.insert("hrLeaveTypes", { name: "Earned", code: "EL", annualQuota: 12, paid: true, active: true, accrueMonthly: true }),
    );
    // 01:30 on 1 October in India, still 30 September in UTC.
    vi.setSystemTime(new Date("2026-09-30T20:00:00Z"));
    expect((await employee.query(api.hrLeaves.myBalances, {})).find((b) => b.leaveTypeId === earned)?.allocated).toBe(10);
    await t.mutation(internal.hrJobs.accrueMonthly, {});
    const row = await t.run((ctx) =>
      ctx.db
        .query("hrLeaveBalances")
        .withIndex("by_employee_type_year", (q) =>
          q.eq("employeeId", ids.employee.employee).eq("leaveTypeId", earned).eq("year", 2026),
        )
        .unique(),
    );
    expect(row?.allocated).toBe(10);
    // 01:30 on 1 January in India: the new year's holidays.
    vi.setSystemTime(new Date("2026-12-31T20:00:00Z"));
    await t.run(async (ctx) => {
      await ctx.db.insert("hrHolidays", { name: "Christmas", date: "2026-12-25", year: 2026, optional: false });
      await ctx.db.insert("hrHolidays", { name: "Republic Day", date: "2027-01-26", year: 2027, optional: false });
    });
    expect((await employee.query(api.hrLeaves.listHolidays, {})).map((h) => h.name)).toEqual(["Republic Day"]);
  });

  it("takes working days from each person's shift in every view, the leave count and the absence job", async () => {
    const { t, ids, employee, hr, start } = await setup();
    const shift = {
      startTime: "09:30",
      endTime: "18:30",
      graceMinutes: 15,
      fullDayMinutes: 480,
      halfDayMinutes: 240,
      timezone: "Asia/Kolkata",
    };
    await hr.mutation(api.hrShifts.create, { ...shift, name: "General", workingDays: [1, 2, 3, 4, 5] });
    const sundayFirst = await hr.mutation(api.hrShifts.create, { ...shift, name: "Sunday to Thursday", workingDays: [0, 1, 2, 3, 4] });
    await hr.mutation(api.hrShifts.assign, { employeeId: ids.employee.employee, shiftId: sundayFirst });

    // Friday 18 to Sunday 20 September: only the Sunday is a working day for them.
    const preview = await employee.query(api.hrLeaves.previewRequest, {
      leaveTypeId: ids.leaveType,
      startDate: "2026-09-18",
      endDate: "2026-09-20",
    });
    expect(preview).toMatchObject({ days: 1, workingDates: ["2026-09-20"] });

    // Friday 11 to Sunday 13 September, nobody checked in.
    const month = await employee.query(api.hrAttendance.forEmployeeMonth, { year: 2026, month: 9 });
    expect(["2026-09-11", "2026-09-12", "2026-09-13"].map((d) => month.days.find((x) => x.date === d)?.status)).toEqual([
      "weekend",
      "weekend",
      "absent",
    ]);
    const matrix = await hr.query(api.hrAttendance.rangeMatrix, { start: "2026-09-11", end: "2026-09-13" });
    const cells = (name: string) => matrix.rows.find((r) => r.name === name)?.cells.map((c) => c.status);
    expect(cells("employee")).toEqual(["weekend", "weekend", "absent"]);
    expect(cells("peer")).toEqual(["absent", "weekend", "weekend"]);
    const sunday = await hr.query(api.hrAttendance.rosterForDay, { date: "2026-09-13" });
    expect(sunday.rows.filter((r) => r.status === "absent").map((r) => r.name)).toEqual(["employee"]);

    await start();
    expect((await t.mutation(internal.hrJobs.autoMarkAbsent, { date: "2026-09-13" })).marked).toBe(1);
  });
});

describe("the default: the reporting manager approves in one click", () => {
  const day = (d: string) => ({ startDate: d, endDate: d, reason: "Personal" });
  async function oneStep() {
    const s = await setup();
    // No setting saved is the real starting point.
    await s.t.run(async (ctx) => {
      for (const row of await ctx.db.query("hrSettings").collect()) await ctx.db.delete(row._id);
    });
    const admin = await s.t.run((ctx) => person(ctx, "admin", { role: "admin", isSuperAdmin: true }));
    return { ...s, admin };
  }

  it("settles the leave, draws the balance, and tells HR and the super admins", async () => {
    const { t, ids, employee, manager, admin } = await oneStep();
    expect(await employee.query(api.hrLeaves.approval, {})).toEqual({ steps: 1 });
    const bell = (user: Id<"users">, kind: string) =>
      t.run(async (ctx) => (await ctx.db.query("notifications").collect()).filter((n) => n.recipientId === user && n.kind === kind));
    const requestId = await employee.mutation(api.hrLeaves.apply, { leaveTypeId: ids.leaveType, ...day("2026-09-17") });
    // Only the reporting manager is asked.
    expect(await bell(ids.manager.user, "leave.requested")).toHaveLength(1);
    expect(await bell(ids.hr.user, "leave.requested")).toHaveLength(0);
    expect(await bell(admin.user, "leave.requested")).toHaveLength(0);

    await manager.mutation(api.hrLeaves.decide, { requestId, approve: true });
    expect(await t.run((ctx) => ctx.db.get(requestId))).toMatchObject({ status: "approved", approverId: ids.manager.employee });
    expect((await employee.query(api.hrLeaves.myBalances, {})).find((b) => b.leaveTypeId === ids.leaveType)?.used).toBe(1);
    for (const user of [ids.hr.user, admin.user]) {
      const told = await bell(user, "leave.approved_by_manager");
      expect(told).toHaveLength(1);
      expect(told[0]).toMatchObject({ title: "manager approved employee's Casual", message: "2026-09-17", triggeredBy: ids.manager.user });
    }
    expect(await bell(ids.employee.user, "leave.approved_by_manager")).toHaveLength(0);
  });

  it("says nothing more when the manager refuses, or when HR decides", async () => {
    const { t, ids, employee, manager, hr } = await oneStep();
    const told = () => t.run(async (ctx) => (await ctx.db.query("notifications").collect()).filter((n) => n.kind === "leave.approved_by_manager").length);
    const one = await employee.mutation(api.hrLeaves.apply, { leaveTypeId: ids.leaveType, ...day("2026-09-17") });
    await manager.mutation(api.hrLeaves.decide, { requestId: one, approve: false });
    const two = await employee.mutation(api.hrLeaves.apply, { leaveTypeId: ids.leaveType, ...day("2026-09-18") });
    await hr.mutation(api.hrLeaves.decide, { requestId: two, approve: true });
    expect(await told()).toBe(0);
  });

  it("someone with no reporting manager goes to HR and the super admins", async () => {
    const { t, ids, manager, hr, admin } = await oneStep();
    const requestId = await manager.mutation(api.hrLeaves.apply, { leaveTypeId: ids.leaveType, ...day("2026-09-17") });
    expect(await t.run((ctx) => ctx.db.get(requestId))).toMatchObject({ stage: "hr" });
    const asked = await t.run(async (ctx) => (await ctx.db.query("notifications").collect()).filter((n) => n.kind === "leave.requested").map((n) => n.recipientId));
    expect(asked.sort()).toEqual([ids.hr.user, admin.user].sort());
    await hr.mutation(api.hrLeaves.decide, { requestId, approve: true });
    expect(await t.run((ctx) => ctx.db.get(requestId))).toMatchObject({ status: "approved" });
  });
});

describe("HR does not change their own record", () => {
  it("refuses their own balance, attendance and undo, and allows everyone else's", async () => {
    const { t, ids, as, hr, employee } = await setup();
    const admin = await t.run((ctx) => person(ctx, "admin", { role: "admin", isSuperAdmin: true }));
    const balance = (employeeId: Id<"employees">) => ({ employeeId, leaveTypeId: ids.leaveType, year: 2026, allocated: 20 });
    const present = (employeeId: Id<"employees">) => ({ employeeId, date: "2026-09-14", status: "present" as const });
    await expect(hr.mutation(api.hrLeaves.setAllocation, balance(ids.hr.employee))).rejects.toThrow(/your own leave balance/);
    await expect(hr.mutation(api.hrAttendance.upsertManual, present(ids.hr.employee))).rejects.toThrow(/your own attendance/);
    await hr.mutation(api.hrLeaves.setAllocation, balance(ids.employee.employee));
    await hr.mutation(api.hrAttendance.upsertManual, present(ids.employee.employee));
    // A super admin sets HR's, and may set their own: somebody has to be able to.
    await as(admin).mutation(api.hrLeaves.setAllocation, balance(ids.hr.employee));
    await as(admin).mutation(api.hrLeaves.setAllocation, balance(admin.employee));
    // HR's own leave, refused by the super admin: HR cannot reopen it themselves.
    const requestId = await hr.mutation(api.hrLeaves.apply, { leaveTypeId: ids.leaveType, startDate: "2026-09-17", endDate: "2026-09-17", reason: "Personal" });
    await as(admin).mutation(api.hrLeaves.decide, { requestId, approve: false });
    await expect(hr.mutation(api.hrLeaves.undoDecision, { requestId })).rejects.toThrow(/your own request/);
    await as(admin).mutation(api.hrLeaves.undoDecision, { requestId });
    // The same for a fix to their own day.
    const fix = await hr.mutation(api.hrRegularizations.request, { date: "2026-09-11", requestedStatus: "present", reason: "Was in" });
    await as(admin).mutation(api.hrRegularizations.decide, { requestId: fix, approve: false });
    await expect(hr.mutation(api.hrRegularizations.undoDecision, { requestId: fix })).rejects.toThrow(/your own request/);
    void employee;
  });
});

describe("a switched-off login", () => {
  it("reads as signed out everywhere, ends the sessions, and comes back on", async () => {
    const { t, ids, employee, manager, hr } = await setup();
    const { setLoginOff } = await import("../convex/lib/hrms");
    const session = await t.run(async (ctx) => {
      const sessionId = await ctx.db.insert("authSessions", { userId: ids.employee.user, expirationTime: Date.now() + 1e9 });
      await ctx.db.insert("authRefreshTokens", { sessionId, expirationTime: Date.now() + 1e9 });
      await ctx.db.insert("authSessions", { userId: ids.manager.user, expirationTime: Date.now() + 1e9 });
      return sessionId;
    });
    expect(await employee.query(api.hrms.me, {})).toMatchObject({ role: "employee" });
    await t.run((ctx) => setLoginOff(ctx, ids.employee.user, true));

    // HRMS, the task tracker's own functions and the guards all refuse them.
    expect(await employee.query(api.hrms.me, {})).toBeNull();
    await expect(employee.mutation(api.hrAttendance.checkIn, {})).rejects.toThrow(/Not authorized/);
    expect(await employee.query(api.users.listEmployees, {})).toEqual([]);
    expect(await employee.query(api.notifications.getUnreadCount, {})).toBe(0);
    // The layout still learns who they are, to say the login is off.
    expect(await employee.query(api.users.getCurrentUser, {})).toMatchObject({ isDeactivated: true });
    // Their sessions are gone; nobody else's are touched.
    expect(await t.run((ctx) => ctx.db.get(session))).toBeNull();
    expect(await t.run((ctx) => ctx.db.query("authRefreshTokens").collect())).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("authSessions").collect())).toHaveLength(1);
    // They leave the staff list and the pickers, and their manager is a plain employee again.
    expect((await hr.query(api.hrAttendance.rosterForDay, { date: "2026-09-15" })).rows.map((r) => r.name)).not.toContain("employee");
    expect((await hr.query(api.users.listEmployees, {})).map((u) => u.name)).not.toContain("employee");
    expect(await manager.query(api.hrms.me, {})).toMatchObject({ role: "employee", reports: [] });

    await t.run((ctx) => setLoginOff(ctx, ids.employee.user, false));
    expect(await employee.query(api.hrms.me, {})).toMatchObject({ role: "employee" });
    expect(await manager.query(api.hrms.me, {})).toMatchObject({ role: "manager" });
  });
});

// ---------------------------------------------------------------------------
// Profiles, departments, the org chart, documents, checklists, announcements
// and people who leave. The first four are the HRMS app's own tests for these
// modules; the rest are the adapter's.

describe("brought across: profile changes, documents and checklists", () => {
  it("queues a profile change, restricts approval to HR, and restores on undo", async () => {
    const { t, ids, employee, hr, manager } = await setup();
    const { requestId } = await employee.mutation(api.hrChangeRequests.create, {
      patch: { phone: "1234567890" },
      reason: "New phone",
    });
    expect((await t.run((ctx) => ctx.db.get(ids.employee.employee)))?.phone).toBeUndefined();
    await expect(manager.mutation(api.hrChangeRequests.decide, { requestId, approve: true })).rejects.toThrow();
    await hr.mutation(api.hrChangeRequests.decide, { requestId, approve: true });
    expect((await t.run((ctx) => ctx.db.get(ids.employee.employee)))?.phone).toBe("1234567890");
    await hr.mutation(api.hrChangeRequests.undoDecision, { requestId });
    expect((await t.run((ctx) => ctx.db.get(ids.employee.employee)))?.phone).toBeUndefined();
    // The HRMS app asked notifications.mine and audit.forEmployee; here the bell is the task tracker's and the log is read directly.
    const bell = await employee.query(api.notifications.getNotifications, {});
    expect(bell.unreadCount).toBeGreaterThan(0);
    const audit = await t.run((ctx) => ctx.db.query("hrAuditLog").collect());
    expect(audit.filter((a) => a.employeeId === ids.employee.employee).length).toBeGreaterThan(0);
  });

  it("prevents employees from reading other people's documents, notifications or change requests", async () => {
    const { t, ids, employee, peer, hr } = await setup();
    await expect(peer.query(api.hrDocuments.listForEmployee, { employeeId: ids.employee.employee })).rejects.toThrow();
    // (The HRMS app also checked salaries and assistant conversations: not brought across.)
    const change = await employee.mutation(api.hrChangeRequests.create, { patch: { address: "Private address" } });
    expect(await t.run((ctx) => ctx.db.query("notifications").withIndex("by_recipient", (q) => q.eq("recipientId", ids.peer.user)).collect())).toEqual([]);
    await expect(peer.query(api.hrChangeRequests.get, { requestId: change.requestId })).rejects.toThrow();

    // Their own vault: ID proofs yes, letters no; nobody else's.
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob(["pan"])));
    const file = { storageId, name: "PAN card", mimeType: "image/png", size: 3 };
    await expect(
      employee.mutation(api.hrDocuments.attach, { ...file, kind: "offer_letter", employeeId: ids.employee.employee }),
    ).rejects.toThrow(/HR adds letters/);
    await expect(
      employee.mutation(api.hrDocuments.attach, { ...file, kind: "id_proof", employeeId: ids.peer.employee }),
    ).rejects.toThrow(/another person's vault/);
    const documentId = await employee.mutation(api.hrDocuments.attach, {
      ...file,
      kind: "id_proof",
      employeeId: ids.employee.employee,
      expiresOn: "2026-09-30",
    });
    const mine = await employee.query(api.hrDocuments.listForEmployee, { employeeId: ids.employee.employee });
    expect(mine).toMatchObject([{ name: "PAN card", uploadedByName: "employee", expiry: "soon" }]);
    expect(await hr.query(api.hrDocuments.expiringSoon, {})).toMatchObject([{ employeeName: "employee", expiry: "soon" }]);
    await expect(peer.mutation(api.hrDocuments.remove, { documentId })).rejects.toThrow(/Only HR and the person themselves/);
    // HR hears about it, with the profile link; the employee does not hear of their own upload.
    const added = (await t.run((ctx) => ctx.db.query("notifications").collect())).filter((n) => n.kind === "document.added");
    expect(added).toMatchObject([{ recipientId: ids.hr.user, href: `/hrms/people/${ids.employee.employee}` }]);

    // The expiry job tells the person and HR, once a week.
    expect(await t.mutation(internal.hrJobs.notifyExpiringDocuments, {})).toEqual({ checked: 1, notified: 1 });
    expect(await t.mutation(internal.hrJobs.notifyExpiringDocuments, {})).toEqual({ checked: 1, notified: 0 });
    const expiring = (await t.run((ctx) => ctx.db.query("notifications").collect())).filter((n) => n.kind === "document.expiring");
    expect(expiring.map((n) => [n.recipientId, n.href]).sort()).toEqual(
      [
        [ids.employee.user, "/hrms/me?tab=documents"],
        [ids.hr.user, `/hrms/people/${ids.employee.employee}`],
      ].sort(),
    );

    await hr.mutation(api.hrDocuments.update, { documentId, name: "PAN", expiresOn: null });
    expect(await hr.query(api.hrDocuments.listForEmployee, { employeeId: ids.employee.employee })).toMatchObject([
      { name: "PAN", expiry: "none" },
    ]);
    await employee.mutation(api.hrDocuments.remove, { documentId });
    expect(await t.run((ctx) => ctx.db.query("hrDocuments").collect())).toEqual([]);
  });

  it("documents are for HR and the person only, and a filed file cannot be filed again", async () => {
    const { t, ids, hr, manager, employee } = await setup();
    const employeeId = ids.employee.employee;
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob(["contract"])));
    const documentId = await hr.mutation(api.hrDocuments.attach, {
      storageId,
      name: "Contract",
      kind: "contract",
      mimeType: "application/pdf",
      size: 8,
      employeeId,
    });
    // Not the reporting manager: no list, no URL, no changes.
    await expect(manager.query(api.hrDocuments.listForEmployee, { employeeId })).rejects.toThrow(/Only HR and the person themselves/);
    await expect(manager.mutation(api.hrDocuments.update, { documentId, name: "x" })).rejects.toThrow(/Only HR and the person themselves/);
    expect(await employee.query(api.hrDocuments.listForEmployee, { employeeId })).toMatchObject([{ name: "Contract" }]);
    // The person sees the file's id; filing it again in their own vault to delete it is refused, and HR's copy stays.
    const again = { storageId, name: "Mine now", kind: "other" as const, mimeType: "application/pdf", size: 8 };
    await expect(employee.mutation(api.hrDocuments.attach, { ...again, employeeId })).rejects.toThrow(/already filed/);
    await expect(manager.mutation(api.hrDocuments.attach, { ...again, employeeId: ids.manager.employee })).rejects.toThrow(/already filed/);
    await expect(employee.mutation(api.hrDocuments.remove, { documentId })).rejects.toThrow(/Only HR or the person who uploaded/);
    expect(await t.run((ctx) => ctx.storage.getUrl(storageId))).not.toBeNull();
  });

  it("expiry is by India's date", async () => {
    const { t, ids, employee } = await setup();
    // 20:00 UTC on the 15th is 01:30 on the 16th in India: a document that ran to the 15th has expired.
    vi.setSystemTime(new Date("2026-09-15T20:00:00Z"));
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob(["passport"])));
    await employee.mutation(api.hrDocuments.attach, {
      storageId,
      name: "Passport",
      kind: "id_proof",
      mimeType: "image/png",
      size: 8,
      employeeId: ids.employee.employee,
      expiresOn: "2026-09-15",
    });
    expect(await employee.query(api.hrDocuments.listForEmployee, { employeeId: ids.employee.employee })).toMatchObject([{ expiry: "expired" }]);
    await t.mutation(internal.hrJobs.notifyExpiringDocuments, {});
    const told = (await t.run((ctx) => ctx.db.query("notifications").collect())).find((n) => n.kind === "document.expiring" && n.recipientId === ids.employee.user);
    expect(told?.title).toBe('Your id proof "Passport" expired on 2026-09-15');
  });

  it("starts one offboarding checklist per departure", async () => {
    const { ids, hr, t } = await setup();
    // (The HRMS app's test also tracked asset returns: assets are not brought across.)
    // The HRMS app set the status through update; here leaving is markExit's alone.
    await hr.mutation(api.hrEmployees.markExit, { employeeId: ids.employee.employee, status: "resigned", exitDate: "2026-09-15" });
    await hr.mutation(api.hrEmployees.markExit, { employeeId: ids.employee.employee, status: "resigned", exitDate: "2026-09-15" });
    const lists = await t.run((ctx) => ctx.db.query("hrChecklists").collect());
    expect(lists).toHaveLength(1);
    expect(lists[0]).toMatchObject({ kind: "offboarding", anchorDate: "2026-09-15", status: "open" });
    // Steps go to who owns them: HR's to HR, the manager's to the reporting manager.
    const items = await t.run((ctx) => ctx.db.query("hrChecklistItems").collect());
    expect(items.find((i) => i.owner === "hr")?.assigneeId).toBe(ids.hr.employee);
    expect(items.find((i) => i.owner === "manager")?.assigneeId).toBe(ids.manager.employee);
  });

  it("sends due checklist reminders once per day", async () => {
    const { t, hr, ids } = await setup();
    await hr.mutation(api.hrChecklists.startFor, { employeeId: ids.employee.employee, kind: "onboarding" });
    expect((await t.mutation(internal.hrJobs.remindDue, {})).reminded).toBeGreaterThan(0);
    expect((await t.mutation(internal.hrJobs.remindDue, {})).reminded).toBe(0);
  });

  it("lets the assignee, the reporting manager and HR work a checklist, and nobody else", async () => {
    const { hr, manager, employee, peer, ids } = await setup();
    const checklistId = await hr.mutation(api.hrChecklists.startFor, { employeeId: ids.employee.employee, kind: "onboarding" });
    const list = await manager.query(api.hrChecklists.get, { checklistId });
    expect(list).toMatchObject({ employeeName: "employee", canManage: true });
    // Someone who may not open it gets nothing, as for a checklist that is gone, so an old link does not break the page.
    expect(await peer.query(api.hrChecklists.get, { checklistId })).toBeNull();
    const managers = list!.items.find((i) => i.owner === "manager")!;
    expect(managers).toMatchObject({ assigneeName: "manager", due: "overdue" });
    expect((await manager.query(api.hrChecklists.myOpenItems, {}))[0]).toMatchObject({ href: `/hrms/checklists?id=${checklistId}` });
    await expect(peer.mutation(api.hrChecklists.toggleItem, { itemId: managers._id })).rejects.toThrow(/assignee, their manager or HR/);
    await expect(employee.mutation(api.hrChecklists.complete, { checklistId })).rejects.toThrow(/Only HR or the person's manager/);
    await manager.mutation(api.hrChecklists.toggleItem, { itemId: managers._id });
    const { ticked } = await hr.mutation(api.hrChecklists.complete, { checklistId });
    expect(ticked).toHaveLength(list!.items.length - 1);
    expect(await hr.query(api.hrChecklists.listOpen, {})).toEqual([]);
    await hr.mutation(api.hrChecklists.reopen, { checklistId, untick: ticked });
    expect(await hr.query(api.hrChecklists.listOpen, {})).toMatchObject([{ done: 1, status: "open" }]);
  });
});

describe("a profile, cut down to what the viewer may see", () => {
  const PRIVATE = {
    phone: "9000000001",
    dateOfBirth: "1998-09-15",
    gender: "female",
    address: "12 Hill Road",
    emergencyContactName: "Parent",
    emergencyContactPhone: "9000000002",
    bankName: "State Bank",
    bankAccountNumber: "0012345",
    ifscCode: "SBIN0000001",
    panNumber: "ABCDE1234F",
    exitReason: "Moving cities",
  };
  const WORK = {
    employmentType: "intern" as const,
    status: "probation" as const,
    joiningDate: "2026-01-01",
    probationEndDate: "2026-12-31",
    noticePeriodDays: 30,
    internshipStart: "2026-01-01",
    internshipEnd: "2026-12-31",
    workMode: "hybrid" as const,
    exitDate: "2026-12-31",
  };
  /** Neither listed as a work detail nor private: HR and the person only. */
  const UNLISTED = { timezone: "Asia/Kolkata" };

  async function profiled() {
    const s = await setup();
    await s.t.run(async (ctx) => {
      await ctx.db.patch(s.ids.employee.employee, { ...PRIVATE, ...WORK, ...UNLISTED, workLocation: "Mumbai", employeeCode: "ECU-0042" });
      await ctx.db.patch(s.ids.employee.user, { designation: "Designer", avatarUrl: "https://example.test/a.png" });
      await ctx.db.insert("hrAttendance", {
        employeeId: s.ids.employee.employee,
        date: "2026-09-15",
        status: "present",
        source: "manual",
        checkInAt: Date.parse("2026-09-15T04:00:00Z"),
      });
    });
    return s;
  }
  const DIRECTORY = {
    name: "employee",
    designation: "Designer",
    departmentName: "Design",
    managerName: "manager",
    avatarUrl: "https://example.test/a.png",
    workLocation: "Mumbai",
    email: "employee@example.test",
    employeeCode: "ECU-0042",
  };
  const hidden = (got: object, keys: string[]) => keys.filter((key) => key in got);

  it("the one function: HR and the person see all, the reporting manager the work details, the rest the directory", async () => {
    const { visibleTo } = await import("../convex/hrEmployees");
    const me = "me" as Id<"employees">;
    const boss = "boss" as Id<"employees">;
    const person = { _id: me, managerId: boss, ...DIRECTORY, ...WORK, ...PRIVATE, ...UNLISTED };
    for (const viewer of [
      { _id: "x" as Id<"employees">, role: "admin" as const },
      { _id: "x" as Id<"employees">, role: "hr" as const },
      { _id: me, role: "employee" as const },
    ]) {
      expect(visibleTo(viewer, person)).toEqual(person);
    }
    // The reporting manager, whatever else they are short of HR.
    const { _id, managerId } = person;
    expect(visibleTo({ _id: boss, role: "manager" }, person)).toEqual({ _id, managerId, ...DIRECTORY, ...WORK });
    // Anyone else: another employee, and a manager of other people.
    for (const role of ["employee", "manager"] as const) {
      expect(visibleTo({ _id: "x" as Id<"employees">, role }, person)).toEqual({ _id, managerId, ...DIRECTORY });
    }
  });

  it("holds in get, list, profileFor, the hover card and the chart, for each role", async () => {
    const { t, ids, as, hr, manager, employee, peer, other } = await profiled();
    const employeeId = ids.employee.employee;
    const all = { ...DIRECTORY, ...WORK, ...PRIVATE, ...UNLISTED };
    const fromList = async (who: typeof hr) => (await who.query(api.hrEmployees.list, {})).find((e) => e._id === employeeId)!;

    // HR and the person: everything.
    for (const who of [hr, employee]) {
      expect(await who.query(api.hrEmployees.get, { employeeId })).toMatchObject(all);
      expect(await fromList(who)).toMatchObject(all);
      expect(await who.query(api.hrEmployees.profileFor, { employeeId })).toMatchObject(all);
      expect(await who.query(api.hrOrg.cardFor, { employeeId })).toMatchObject({
        phone: PRIVATE.phone,
        email: "employee@example.test",
        status: "probation",
        workMode: "hybrid",
        todayStatus: "present",
        checkInAt: Date.parse("2026-09-15T04:00:00Z"),
      });
    }
    expect(await hr.query(api.hrEmployees.get, { employeeId })).toMatchObject({ canEdit: true, isSelf: false });
    expect(await employee.query(api.hrEmployees.get, { employeeId })).toMatchObject({ canEdit: false, isSelf: true });

    // The reporting manager: the work details, none of the private set, nothing unlisted.
    const off = [...Object.keys(PRIVATE), ...Object.keys(UNLISTED), "userId"];
    for (const got of [
      await manager.query(api.hrEmployees.get, { employeeId }),
      await fromList(manager),
      await manager.query(api.hrEmployees.profileFor, { employeeId }),
    ]) {
      expect(got).toMatchObject({ ...DIRECTORY, ...WORK });
      expect(hidden(got!, off)).toEqual([]);
    }
    expect(await manager.query(api.hrOrg.cardFor, { employeeId })).toMatchObject({
      ...{ name: "employee", department: "Design", managerName: "manager" },
      phone: null,
      email: "employee@example.test",
      status: "probation",
      workMode: "hybrid",
      todayStatus: "present",
    });

    // Other staff, a manager of other people among them: the directory only.
    for (const who of [peer, other]) {
      const got = await who.query(api.hrEmployees.get, { employeeId });
      expect(Object.keys(got!).sort()).toEqual(
        [...Object.keys(DIRECTORY), "_id", "departmentId", "managerId", "canEdit", "isSelf", "reports", "hasLeft", "loginOff"].sort(),
      );
      expect(got).toMatchObject({ ...DIRECTORY, canEdit: false, isSelf: false, reports: [], hasLeft: false, loginOff: false });
      const listed = await fromList(who);
      expect(Object.keys(listed).sort()).toEqual([...Object.keys(DIRECTORY), "_id", "departmentId", "managerId"].sort());
      await expect(who.query(api.hrEmployees.profileFor, { employeeId })).rejects.toThrow(/do not have access/);
      expect(await who.query(api.hrOrg.cardFor, { employeeId })).toEqual({
        _id: employeeId,
        name: "employee",
        designation: "Designer",
        department: "Design",
        managerId: ids.manager.employee,
        managerName: "manager",
        avatarUrl: "https://example.test/a.png",
        email: "employee@example.test",
        phone: null,
        status: null,
        workMode: null,
        todayStatus: null,
        checkInAt: null,
        checkOutAt: null,
      });
      // A filter never answers from a field they cannot see; the employee code is in the directory.
      expect((await who.query(api.hrEmployees.list, { status: "probation" })).map((e) => e.name)).toEqual([]);
      expect((await who.query(api.hrEmployees.list, { search: "ECU-0042" })).map((e) => e.name)).toEqual(["employee"]);
      expect((await who.query(api.hrEmployees.list, { search: "design" })).map((e) => e.name)).toContain("employee");
    }
    expect((await hr.query(api.hrEmployees.list, { status: "probation" })).map((e) => e.name)).toEqual(["employee"]);
    expect((await hr.query(api.hrEmployees.list, { search: "ECU-0042" })).map((e) => e.name)).toEqual(["employee"]);

    // The chart: everyone is on it; what is not theirs to see reads as null.
    const onChart = async (who: typeof hr) => (await who.query(api.hrOrg.chart, {})).people.find((p) => p._id === employeeId);
    expect(await onChart(hr)).toMatchObject({ email: "employee@example.test", role: "employee", status: "probation" });
    expect(await onChart(manager)).toMatchObject({ email: "employee@example.test", role: null, status: "probation", reportCount: 0 });
    expect(await onChart(peer)).toMatchObject({ ...{ name: "employee", departmentName: "Design" }, email: "employee@example.test", role: null, status: null });
    expect((await peer.query(api.hrOrg.chart, {})).people.find((p) => p._id === ids.manager.employee)).toMatchObject({ reportCount: 1 });

    // A freelancer and a signed-out caller get nothing.
    const freelancer = await t.run((ctx) => person(ctx, "freelancer", { isFreelancer: true }));
    for (const them of [as(freelancer), t]) {
      await expect(them.query(api.hrEmployees.get, { employeeId })).rejects.toThrow("Not authorized");
      await expect(them.query(api.hrEmployees.list, {})).rejects.toThrow("Not authorized");
      await expect(them.query(api.hrEmployees.options, {})).rejects.toThrow("Not authorized");
      await expect(them.query(api.hrEmployees.profileFor, { employeeId })).rejects.toThrow("Not authorized");
      await expect(them.query(api.hrEmployees.former, {})).rejects.toThrow("Not authorized");
      await expect(them.query(api.hrOrg.cardFor, { employeeId })).rejects.toThrow("Not authorized");
      await expect(them.query(api.hrOrg.chart, {})).rejects.toThrow("Not authorized");
    }
    // And the freelancer is in nobody's directory or picker.
    expect((await hr.query(api.hrEmployees.list, {})).map((e) => e.name)).toEqual(["employee", "hr", "manager", "other", "peer"]);
    expect((await peer.query(api.hrEmployees.options, {})).map((e) => e.name)).toEqual(["employee", "hr", "manager", "other", "peer"]);
  });
});

describe("who may edit a profile", () => {
  it("a person changes only their own contact details; the rest is HR's", async () => {
    const { t, ids, employee, manager, hr } = await setup();
    const employeeId = ids.employee.employee;
    await employee.mutation(api.hrEmployees.update, {
      employeeId,
      patch: { phone: "9000000001", address: "12 Hill Road", emergencyContactName: "Parent", emergencyContactPhone: "9000000002" },
    });
    expect(await t.run((ctx) => ctx.db.get(employeeId))).toMatchObject({ phone: "9000000001", address: "12 Hill Road" });
    for (const patch of [{ bankName: "State Bank" }, { dateOfBirth: "1998-09-15" }, { name: "Someone Else" }, { designation: "Director" }, { status: "active" as const }, { noticePeriodDays: 0 }]) {
      await expect(employee.mutation(api.hrEmployees.update, { employeeId, patch })).rejects.toThrow(/You cannot change/);
    }
    await expect(employee.mutation(api.hrEmployees.update, { employeeId: ids.peer.employee, patch: { phone: "1" } })).rejects.toThrow(/Only HR/);
    // Not their reporting manager either.
    await expect(manager.mutation(api.hrEmployees.update, { employeeId, patch: { phone: "1" } })).rejects.toThrow(/Only HR/);

    // HR: the HR-held fields, with name and designation written to the account.
    await hr.mutation(api.hrEmployees.update, {
      employeeId,
      patch: { name: " Asha Rao ", designation: "Senior Designer", bankName: "State Bank", noticePeriodDays: 60, internshipEnd: "2026-12-31", employeeCode: "ECU-0042" },
    });
    expect(await t.run((ctx) => ctx.db.get(ids.employee.user))).toMatchObject({ name: "Asha Rao", designation: "Senior Designer", email: "employee@example.test" });
    const row = await t.run((ctx) => ctx.db.get(employeeId));
    expect(row).toMatchObject({ bankName: "State Bank", noticePeriodDays: 60, internshipEnd: "2026-12-31", employeeCode: "ECU-0042" });
    expect(row).not.toHaveProperty("name");
    expect(row).not.toHaveProperty("designation");
    const audit = (await t.run((ctx) => ctx.db.query("hrAuditLog").collect())).at(-1);
    expect(audit).toMatchObject({ action: "employee.update", actorName: "hr", before: { name: "employee" }, after: { name: "Asha Rao", bankName: "State Bank" } });
  });

  it("HR does not change their own HR-held fields, and only a super admin changes a super admin's", async () => {
    const { t, ids, as, hr } = await setup();
    const admin = await t.run((ctx) => person(ctx, "admin", { role: "admin", isSuperAdmin: true }));
    const hr2 = await t.run((ctx) => person(ctx, "hr2", { role: "admin", isHR: true }));
    const mine = ids.hr.employee;
    await expect(hr.mutation(api.hrEmployees.update, { employeeId: mine, patch: { bankName: "Mine" } })).rejects.toThrow(/your own HR details/);
    await expect(hr.mutation(api.hrEmployees.update, { employeeId: mine, patch: { phone: "1", joiningDate: "2020-01-01" } })).rejects.toThrow(/your own HR details/);
    await expect(hr.mutation(api.hrEmployees.bulkUpdate, { employeeIds: [ids.peer.employee, mine], patch: { employmentType: "partner" } })).rejects.toThrow(/your own HR details/);
    // Their contact details are theirs, like anyone's; another HR person does the rest.
    await hr.mutation(api.hrEmployees.update, { employeeId: mine, patch: { phone: "9000000003" } });
    await as(hr2).mutation(api.hrEmployees.update, { employeeId: mine, patch: { bankName: "State Bank" } });
    expect(await t.run((ctx) => ctx.db.get(mine))).toMatchObject({ phone: "9000000003", bankName: "State Bank" });
    expect((await t.run((ctx) => ctx.db.get(ids.peer.employee)))?.employmentType).toBeUndefined();
    expect(await hr.query(api.hrEmployees.get, { employeeId: mine })).toMatchObject({ canEdit: false, isSelf: true });

    // A super admin's record, contact details included, is a super admin's to change.
    for (const patch of [{ bankName: "X" }, { phone: "1" }, { designation: "Intern" }]) {
      await expect(hr.mutation(api.hrEmployees.update, { employeeId: admin.employee, patch })).rejects.toThrow(/Only a super admin/);
    }
    await expect(hr.mutation(api.hrEmployees.bulkUpdate, { employeeIds: [admin.employee], patch: { status: "terminated" } })).rejects.toThrow(/Only a super admin/);
    await expect(hr.mutation(api.hrEmployees.markExit, { employeeId: admin.employee, status: "terminated", exitDate: "2026-09-01" })).rejects.toThrow(/Only a super admin/);
    expect(await hr.query(api.hrEmployees.get, { employeeId: admin.employee })).toMatchObject({ canEdit: false });
    expect(await t.run((ctx) => ctx.db.get(admin.user))).not.toHaveProperty("isDeactivated");
    // The super admin changes their own, and anyone's.
    await as(admin).mutation(api.hrEmployees.update, { employeeId: admin.employee, patch: { bankName: "State Bank", designation: "Founder" } });
    expect(await as(admin).query(api.hrEmployees.get, { employeeId: admin.employee })).toMatchObject({ bankName: "State Bank", designation: "Founder", canEdit: true });
    expect(await as(admin).mutation(api.hrEmployees.bulkUpdate, { employeeIds: [mine, ids.peer.employee, mine], patch: { employmentType: "full_time" } })).toBe(2);
  });

  it("never takes the reporting manager, the email or the role", async () => {
    const { t, ids, hr } = await setup();
    const admin = await t.run((ctx) => person(ctx, "admin", { role: "admin", isSuperAdmin: true }));
    const employeeId = ids.employee.employee;
    for (const who of [hr, t.withIdentity({ subject: `${admin.user}|session` })]) {
      for (const extra of [{ managerId: ids.other.employee }, { email: "new@example.test" }, { role: "admin" }, { isSuperAdmin: true }, { exitReason: "x" }, { avatarUrl: "x" }]) {
        // None of these is in the arguments at all: the whole patch is refused.
        await expect(who.mutation(api.hrEmployees.update, { employeeId, patch: { phone: "1", ...extra } })).rejects.toThrow(/Unexpected field/);
      }
      // @ts-expect-error not in the arguments at all
      await expect(who.mutation(api.hrEmployees.bulkUpdate, { employeeIds: [employeeId], patch: { managerId: ids.other.employee } })).rejects.toThrow(/Unexpected field/);
    }
    expect(await t.run((ctx) => ctx.db.get(employeeId))).toMatchObject({ managerId: ids.manager.employee });
    expect(await t.run((ctx) => ctx.db.get(employeeId))).not.toHaveProperty("phone");
    expect(await t.run((ctx) => ctx.db.get(ids.employee.user))).toMatchObject({ email: "employee@example.test", role: "employee" });
  });

  it("an employee code belongs to one person, people who left included", async () => {
    const { t, ids, hr } = await setup();
    await hr.mutation(api.hrEmployees.update, { employeeId: ids.employee.employee, patch: { employeeCode: " ECU-0042 " } });
    expect((await t.run((ctx) => ctx.db.get(ids.employee.employee)))?.employeeCode).toBe("ECU-0042");
    // Setting it again on the same person is fine.
    await hr.mutation(api.hrEmployees.update, { employeeId: ids.employee.employee, patch: { employeeCode: "ECU-0042" } });
    await expect(hr.mutation(api.hrEmployees.update, { employeeId: ids.peer.employee, patch: { employeeCode: "ECU-0042" } })).rejects.toThrow(
      /ECU-0042 is already someone else's/,
    );
    await hr.mutation(api.hrEmployees.markExit, { employeeId: ids.employee.employee, status: "resigned", exitDate: "2026-09-01" });
    await expect(hr.mutation(api.hrEmployees.update, { employeeId: ids.peer.employee, patch: { employeeCode: "ECU-0042 " } })).rejects.toThrow(
      /already someone else's/,
    );
    await hr.mutation(api.hrEmployees.update, { employeeId: ids.peer.employee, patch: { employeeCode: "ECU-0043" } });
    expect((await t.run((ctx) => ctx.db.get(ids.peer.employee)))?.employeeCode).toBe("ECU-0043");
  });

  it("somebody else decides a change request, also when HR asks", async () => {
    const { t, ids, as, hr, employee } = await setup();
    const admin = await t.run((ctx) => person(ctx, "admin", { role: "admin", isSuperAdmin: true }));
    const hr2 = await t.run((ctx) => person(ctx, "hr2", { role: "admin", isHR: true }));
    const { requestId } = await hr.mutation(api.hrChangeRequests.create, { patch: { panNumber: "ABCDE1234F" } });
    // The other HR person and the super admin are asked, with the queue's link.
    const asked = (await t.run((ctx) => ctx.db.query("notifications").collect())).filter((n) => n.kind === "change_request.submitted");
    expect(asked.map((n) => n.recipientId).sort()).toEqual([hr2.user, admin.user].sort());
    expect(asked[0].href).toBe("/hrms/people?view=requests");
    await expect(hr.mutation(api.hrChangeRequests.decide, { requestId, approve: true })).rejects.toThrow(/your own profile/);
    // It is not in their own queue; it is in the other HR person's.
    expect(await hr.query(api.hrChangeRequests.pending, {})).toEqual([]);
    expect((await as(hr2).query(api.hrChangeRequests.pending, {})).map((r) => r._id)).toEqual([requestId]);
    await as(hr2).mutation(api.hrChangeRequests.decide, { requestId, approve: true });
    expect((await t.run((ctx) => ctx.db.get(ids.hr.employee)))?.panNumber).toBe("ABCDE1234F");
    expect((await hr.query(api.hrChangeRequests.mine, {})).history[0]).toMatchObject({ status: "approved", decidedByName: "hr2" });
    await expect(hr.mutation(api.hrChangeRequests.undoDecision, { requestId })).rejects.toThrow(/your own request/);
    await as(hr2).mutation(api.hrChangeRequests.undoDecision, { requestId });
    expect((await t.run((ctx) => ctx.db.get(ids.hr.employee)))?.panNumber).toBeUndefined();

    // A super admin's request is a super admin's to decide.
    const theirs = await as(admin).mutation(api.hrChangeRequests.create, { patch: { bankName: "State Bank" } });
    await expect(hr.mutation(api.hrChangeRequests.decide, { requestId: theirs.requestId, approve: true })).rejects.toThrow(/Only a super admin/);
    // An employee is told, with the link to their own profile; a second edit joins the open request.
    const first = await employee.mutation(api.hrChangeRequests.create, { patch: { bankName: "State Bank" } });
    const second = await employee.mutation(api.hrChangeRequests.create, { patch: { ifscCode: "SBIN0000001" } });
    expect(second.requestId).toBe(first.requestId);
    await hr.mutation(api.hrChangeRequests.decide, { requestId: first.requestId, approve: false, note: "Send the cheque" });
    const decided = (await t.run((ctx) => ctx.db.query("notifications").collect())).filter((n) => n.kind === "change_request.decided" && n.recipientId === ids.employee.user);
    expect(decided).toMatchObject([{ href: "/hrms/me", message: "Send the cheque", title: "Your bank, ifsc update was not approved" }]);
  });
});

describe("people who leave", () => {
  it("markExit with a day still to come: the notice is recorded, the checklist starts, the login stays on", async () => {
    const { t, ids, as, hr, manager, employee, other } = await setup();
    const employeeId = ids.employee.employee;
    for (const who of [manager, employee, other]) {
      await expect(who.mutation(api.hrEmployees.markExit, { employeeId, status: "resigned", exitDate: "2026-09-30" })).rejects.toThrow("Not authorized");
    }
    // Nobody marks their own exit, a super admin neither.
    await expect(hr.mutation(api.hrEmployees.markExit, { employeeId: ids.hr.employee, status: "resigned", exitDate: "2026-09-30" })).rejects.toThrow(/your own exit/);
    const admin = await t.run((ctx) => person(ctx, "admin", { role: "admin", isSuperAdmin: true }));
    await expect(as(admin).mutation(api.hrEmployees.markExit, { employeeId: admin.employee, status: "resigned", exitDate: "2026-09-01" })).rejects.toThrow(/your own exit/);
    expect(await t.run((ctx) => ctx.db.get(admin.user))).not.toHaveProperty("isDeactivated");
    await expect(hr.mutation(api.hrEmployees.markExit, { employeeId, status: "resigned", exitDate: "30/09/2026" })).rejects.toThrow(/YYYY-MM-DD/);
    await hr.mutation(api.hrEmployees.markExit, { employeeId, status: "notice_period", exitDate: "2026-10-15", exitReason: " Moving cities " });
    expect(await t.run((ctx) => ctx.db.get(employeeId))).toMatchObject({ status: "notice_period", exitDate: "2026-10-15", exitReason: "Moving cities" });
    expect(await t.run((ctx) => ctx.db.query("hrChecklists").collect())).toMatchObject([{ kind: "offboarding", employeeId, anchorDate: "2026-10-15" }]);
    expect((await t.run((ctx) => ctx.db.query("hrAuditLog").collect())).find((a) => a.action === "employee.exit")).toMatchObject({
      actorName: "hr",
      employeeId,
      before: {},
      after: { status: "notice_period", exitDate: "2026-10-15", exitReason: "Moving cities" },
    });
    // Still staff, still signed in. Today as the last day is not "passed" either.
    expect(await employee.query(api.hrms.me, {})).toMatchObject({ role: "employee" });
    await hr.mutation(api.hrEmployees.markExit, { employeeId, status: "resigned", exitDate: "2026-09-15" });
    expect(await t.run((ctx) => ctx.db.get(ids.employee.user))).not.toHaveProperty("isDeactivated");
    expect(await t.run((ctx) => ctx.db.get(employeeId))).not.toHaveProperty("exitReason");
    // One checklist per departure, however often the date moves.
    expect(await t.run((ctx) => ctx.db.query("hrChecklists").collect())).toHaveLength(1);
    // Their reporting manager sees that they are leaving and when, not why.
    const seen = await manager.query(api.hrEmployees.get, { employeeId });
    expect(seen).toMatchObject({ status: "resigned", exitDate: "2026-09-15" });
    expect(seen).not.toHaveProperty("exitReason");
  });

  it("leaving is markExit's and coming back is reinstate's: update and bulkUpdate refuse both", async () => {
    const { t, ids, hr } = await setup();
    const employeeId = ids.employee.employee;
    for (const patch of [{ status: "resigned" as const }, { status: "terminated" as const }, { status: "notice_period" as const }, { exitDate: "30/09/2026" }]) {
      await expect(hr.mutation(api.hrEmployees.update, { employeeId, patch })).rejects.toThrow(/Mark exit/);
      await expect(hr.mutation(api.hrEmployees.bulkUpdate, { employeeIds: [employeeId], patch })).rejects.toThrow(/Mark exit/);
    }
    expect(await t.run((ctx) => ctx.db.get(employeeId))).not.toHaveProperty("exitDate");
    expect(await t.run((ctx) => ctx.db.query("hrChecklists").collect())).toEqual([]);
    // Someone on notice is not made active again with their last day still set.
    await hr.mutation(api.hrEmployees.markExit, { employeeId, status: "notice_period", exitDate: "2026-10-15" });
    await expect(hr.mutation(api.hrEmployees.update, { employeeId, patch: { status: "active" } })).rejects.toThrow(/Reinstate/);
    // Bulk Status skips them and says how many it changed, so the rest of a selection still goes through.
    expect(await hr.mutation(api.hrEmployees.bulkUpdate, { employeeIds: [employeeId, ids.peer.employee], patch: { status: "probation" } })).toBe(1);
    expect(await t.run((ctx) => ctx.db.get(ids.peer.employee))).toMatchObject({ status: "probation" });
    expect(await t.run((ctx) => ctx.db.get(employeeId))).toMatchObject({ status: "notice_period" });
    // Other HR fields still change while they serve their notice.
    await hr.mutation(api.hrEmployees.update, { employeeId, patch: { workLocation: "Pune" } });
    expect(await t.run((ctx) => ctx.db.get(employeeId))).toMatchObject({ status: "notice_period", exitDate: "2026-10-15", workLocation: "Pune" });
  });

  it("markExit corrects the day or the reason without a reinstate, also once the login is off", async () => {
    const { t, ids, hr, employee } = await setup();
    const employeeId = ids.employee.employee;
    // A notice period whose day has already gone is over at once, so they are in the ex-employee list now.
    await hr.mutation(api.hrEmployees.markExit, { employeeId, status: "notice_period", exitDate: "2026-09-10", exitReason: "Moving" });
    expect(await t.run((ctx) => ctx.db.get(employeeId))).toMatchObject({ status: "resigned", exitDate: "2026-09-10" });
    expect((await hr.query(api.hrEmployees.former, {})).map((f) => f.name)).toEqual(["employee"]);
    expect(await t.run((ctx) => ctx.db.get(ids.employee.user))).toMatchObject({ isDeactivated: true });
    // The team finishes the checklist; the reason is then corrected with the login off: no second checklist.
    const [list] = await t.run((ctx) => ctx.db.query("hrChecklists").collect());
    await hr.mutation(api.hrChecklists.complete, { checklistId: list._id });
    await hr.mutation(api.hrEmployees.markExit, { employeeId, status: "resigned", exitDate: "2026-09-10", exitReason: "Moving cities" });
    expect(await t.run((ctx) => ctx.db.get(employeeId))).toMatchObject({ exitReason: "Moving cities" });
    expect(await t.run((ctx) => ctx.db.query("hrChecklists").collect())).toHaveLength(1);
    expect(await employee.query(api.hrms.me, {})).toBeNull();
    // The day was wrong: it is still to come, so the login follows it back on until then.
    await hr.mutation(api.hrEmployees.markExit, { employeeId, status: "notice_period", exitDate: "2026-09-30" });
    expect(await employee.query(api.hrms.me, {})).toMatchObject({ role: "employee" });
    expect(await t.mutation(internal.hrJobs.processExits, { date: "2026-10-01" })).toMatchObject({ processed: 1 });
    expect(await employee.query(api.hrms.me, {})).toBeNull();
    // Still not for someone who never left: a login switched off for another reason is not reached.
    const { setLoginOff } = await import("../convex/lib/hrms");
    await t.run((ctx) => setLoginOff(ctx, ids.peer.user, true));
    await expect(hr.mutation(api.hrEmployees.markExit, { employeeId: ids.peer.employee, status: "resigned", exitDate: "2026-09-01" })).rejects.toThrow(/Employee not found/);
  });

  it("reinstate leaves nothing to switch the login off later", async () => {
    const { t, ids, hr, employee } = await setup();
    const employeeId = ids.employee.employee;
    await hr.mutation(api.hrEmployees.markExit, { employeeId, status: "notice_period", exitDate: "2026-09-20" });
    await hr.mutation(api.hrEmployees.reinstate, { employeeId });
    expect(await t.run((ctx) => ctx.db.get(employeeId))).toMatchObject({ status: "active" });
    expect(await t.run((ctx) => ctx.db.get(employeeId))).not.toHaveProperty("exitDate");
    expect((await t.mutation(internal.hrJobs.processExits, { date: "2026-09-25" })).processed).toBe(0);
    expect(await employee.query(api.hrms.me, {})).toMatchObject({ role: "employee" });
  });

  it("markExit with a day already gone switches the login off at once", async () => {
    const { t, ids, as, hr, employee, manager } = await setup();
    const employeeId = ids.employee.employee;
    const session = await t.run((ctx) => ctx.db.insert("authSessions", { userId: ids.employee.user, expirationTime: Date.now() + 1e9 }));
    await hr.mutation(api.hrEmployees.markExit, { employeeId, status: "terminated", exitDate: "2026-09-14", exitReason: "Misconduct" });
    expect(await t.run((ctx) => ctx.db.get(ids.employee.user))).toMatchObject({ isDeactivated: true });
    expect(await t.run((ctx) => ctx.db.get(session))).toBeNull();
    expect(await employee.query(api.hrms.me, {})).toBeNull();
    await expect(employee.query(api.hrEmployees.list, {})).rejects.toThrow("Not authorized");
    // Out of the directory, the pickers and the chart; the checklist is there for those who own its steps.
    expect((await hr.query(api.hrEmployees.list, {})).map((e) => e.name)).toEqual(["hr", "manager", "other", "peer"]);
    expect((await hr.query(api.hrEmployees.options, {})).map((e) => e.name)).not.toContain("employee");
    expect((await hr.query(api.hrOrg.chart, {})).people.map((p) => p.name)).not.toContain("employee");
    // HR and above still open their profile, marked as gone; nobody else gets anything.
    const left = { name: "employee", status: "terminated", exitDate: "2026-09-14", exitReason: "Misconduct", hasLeft: true, loginOff: true };
    expect(await hr.query(api.hrEmployees.get, { employeeId })).toMatchObject({ ...left, canEdit: false, isSelf: false, reports: [] });
    expect(await hr.query(api.hrEmployees.profileFor, { employeeId })).toMatchObject(left);
    const admin = await t.run((ctx) => person(ctx, "admin", { role: "admin", isSuperAdmin: true }));
    expect(await as(admin).query(api.hrEmployees.profileFor, { employeeId })).toMatchObject(left);
    expect(await manager.query(api.hrEmployees.get, { employeeId })).toBeNull();
    await expect(manager.query(api.hrEmployees.profileFor, { employeeId })).rejects.toThrow(/do not have access/);
    expect(await as(ids.peer).query(api.hrEmployees.get, { employeeId })).toBeNull();
    // Someone still on staff reads as not gone.
    expect(await hr.query(api.hrEmployees.get, { employeeId: ids.peer.employee })).toMatchObject({ hasLeft: false, loginOff: false });
    expect(await hr.query(api.hrChecklists.listOpen, {})).toMatchObject([{ employeeName: "employee", kind: "offboarding", anchorDate: "2026-09-14" }]);
    expect((await manager.query(api.hrChecklists.myOpenItems, {})).map((i) => i.employeeName)).toContain("employee");
    // HR still files their letters and reads their vault.
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob(["letter"])));
    await hr.mutation(api.hrDocuments.attach, { storageId, name: "Experience letter", kind: "experience_letter", mimeType: "application/pdf", size: 6, employeeId });
    expect(await hr.query(api.hrDocuments.listForEmployee, { employeeId })).toMatchObject([{ name: "Experience letter", uploadedByName: "hr" }]);
  });

  it("processExits switches off only those whose last day has passed, closes notice periods, and is idempotent", async () => {
    const { t, ids, hr } = await setup();
    const p = await t.run(async (ctx) => ({
      served: await person(ctx, "served", {}, { status: "notice_period", exitDate: "2026-09-14" }),
      resigned: await person(ctx, "resigned", {}, { status: "resigned", exitDate: "2026-08-31" }),
      terminated: await person(ctx, "terminated", {}, { status: "terminated", exitDate: "2026-09-01" }),
      lastDayToday: await person(ctx, "lastDayToday", {}, { status: "resigned", exitDate: "2026-09-15" }),
      onNotice: await person(ctx, "onNotice", {}, { status: "notice_period", exitDate: "2026-10-15" }),
      noDate: await person(ctx, "noDate", {}, { status: "resigned" }),
      noDateNotice: await person(ctx, "noDateNotice", {}, { status: "notice_period" }),
      // A date left on someone who is not leaving: not this job's to act on.
      stayed: await person(ctx, "stayed", {}, { status: "active", exitDate: "2026-01-31" }),
      noStatus: await person(ctx, "noStatus", {}, { exitDate: "2026-01-31" }),
    }));
    const state = () =>
      t.run(async (ctx) => {
        const out: Record<string, [string | null, boolean]> = {};
        for (const [name, who] of Object.entries({ ...p, employee: ids.employee })) {
          out[name] = [(await ctx.db.get(who.employee))?.status ?? null, (await ctx.db.get(who.user))?.isDeactivated === true];
        }
        return out;
      });
    const session = await t.run((ctx) => ctx.db.insert("authSessions", { userId: p.served.user, expirationTime: Date.now() + 1e9 }));
    const kept = await t.run((ctx) => ctx.db.insert("authSessions", { userId: p.onNotice.user, expirationTime: Date.now() + 1e9 }));

    expect(await t.mutation(internal.hrJobs.processExits, {})).toEqual({ date: "2026-09-15", processed: 3 });
    const after = await state();
    expect(after).toEqual({
      served: ["resigned", true],
      resigned: ["resigned", true],
      terminated: ["terminated", true],
      lastDayToday: ["resigned", false],
      onNotice: ["notice_period", false],
      noDate: ["resigned", false],
      noDateNotice: ["notice_period", false],
      stayed: ["active", false],
      noStatus: [null, false],
      employee: [null, false],
    });
    expect(await t.run((ctx) => ctx.db.get(session))).toBeNull();
    expect(await t.run((ctx) => ctx.db.get(kept))).not.toBeNull();
    const logged = () => t.run(async (ctx) => (await ctx.db.query("hrAuditLog").collect()).filter((a) => a.action === "employee.exit_processed").length);
    expect(await logged()).toBe(3);

    // Again: nothing left to do, nothing written.
    expect(await t.mutation(internal.hrJobs.processExits, {})).toEqual({ date: "2026-09-15", processed: 0 });
    expect(await state()).toEqual(after);
    expect(await logged()).toBe(3);
    // The next night, the one whose last day was the 15th.
    expect(await t.mutation(internal.hrJobs.processExits, { date: "2026-09-16" })).toEqual({ date: "2026-09-16", processed: 1 });
    expect((await state()).lastDayToday).toEqual(["resigned", true]);
    // A login someone switched back on by hand goes off again while the record says they left.
    await t.run((ctx) => ctx.db.patch(p.resigned.user, { isDeactivated: undefined }));
    expect((await t.mutation(internal.hrJobs.processExits, {})).processed).toBe(1);
    expect((await hr.query(api.hrEmployees.list, {})).map((e) => e.name)).not.toContain("resigned");
  });

  it("former lists them, and reinstate brings one back into the staff line with the login on", async () => {
    const { t, ids, as, hr, manager, employee } = await setup();
    const admin = await t.run((ctx) => person(ctx, "admin", { role: "admin", isSuperAdmin: true }));
    const employeeId = ids.employee.employee;
    await t.run(async (ctx) => {
      await ctx.db.patch(ids.employee.user, { designation: "Designer" });
      await ctx.db.patch(employeeId, { employmentType: "full_time" });
    });
    await expect(manager.query(api.hrEmployees.former, {})).rejects.toThrow("Not authorized");
    expect(await hr.query(api.hrEmployees.former, {})).toEqual([]);
    await hr.mutation(api.hrEmployees.markExit, { employeeId, status: "resigned", exitDate: "2026-09-10", exitReason: "Moving cities" });
    // On notice is not yet former; resigned on their last day (today) is, with the login still on.
    await hr.mutation(api.hrEmployees.markExit, { employeeId: ids.peer.employee, status: "notice_period", exitDate: "2026-10-15" });
    // A last day still to come is a notice period, never resigned or terminated.
    for (const status of ["resigned", "terminated"] as const) {
      await expect(
        hr.mutation(api.hrEmployees.markExit, { employeeId: ids.other.employee, status, exitDate: "2026-09-30" }),
      ).rejects.toThrow(/notice period/);
    }
    await hr.mutation(api.hrEmployees.markExit, { employeeId: ids.other.employee, status: "resigned", exitDate: "2026-09-15" });
    expect(await hr.query(api.hrEmployees.former, {})).toEqual([
      expect.objectContaining({ name: "other", exitDate: "2026-09-15", exitReason: null, loginOff: false }),
      {
        _id: employeeId,
        canReinstate: true,
        name: "employee",
        designation: "Designer",
        avatarUrl: null,
        departmentName: "Design",
        employmentType: "full_time",
        status: "resigned",
        joiningDate: "2026-01-01",
        exitDate: "2026-09-10",
        exitReason: "Moving cities",
        loginOff: true,
      },
    ]);
    const inLine = async () => {
      const { staffLine } = await import("../convex/lib/hrms");
      return (await t.run((ctx) => staffLine(ctx))).some((e) => e._id === employeeId);
    };
    expect(await inLine()).toBe(false);
    expect(await manager.query(api.hrms.me, {})).toMatchObject({ role: "employee", reports: [] });

    await expect(manager.mutation(api.hrEmployees.reinstate, { employeeId })).rejects.toThrow("Not authorized");
    await expect(hr.mutation(api.hrEmployees.reinstate, { employeeId: ids.manager.employee })).rejects.toThrow(/has not left/);
    await hr.mutation(api.hrEmployees.reinstate, { employeeId });
    const row = await t.run((ctx) => ctx.db.get(employeeId));
    expect(row).toMatchObject({ status: "active", managerId: ids.manager.employee });
    expect(row).not.toHaveProperty("exitDate");
    expect(row).not.toHaveProperty("exitReason");
    expect(await t.run((ctx) => ctx.db.get(ids.employee.user))).not.toHaveProperty("isDeactivated");
    expect(await inLine()).toBe(true);
    expect(await employee.query(api.hrms.me, {})).toMatchObject({ role: "employee" });
    expect(await manager.query(api.hrms.me, {})).toMatchObject({ role: "manager" });
    expect((await hr.query(api.hrEmployees.former, {})).map((f) => f.name)).toEqual(["other"]);
    expect((await t.run((ctx) => ctx.db.query("hrAuditLog").collect())).at(-1)).toMatchObject({ action: "employee.reinstate", employeeId });
    // The night job leaves them alone now: no exit date.
    expect((await t.mutation(internal.hrJobs.processExits, {})).processed).toBe(0);
    expect(await inLine()).toBe(true);

    // A super admin who left is a super admin's to bring back; HR does not undo their own exit.
    await as(admin).mutation(api.hrEmployees.markExit, { employeeId: ids.hr.employee, status: "notice_period", exitDate: "2026-10-15" });
    await expect(hr.mutation(api.hrEmployees.reinstate, { employeeId: ids.hr.employee })).rejects.toThrow(/your own HR details/);
    const hr2 = await t.run((ctx) => person(ctx, "hr2", { role: "admin", isHR: true }));
    const admin2 = await t.run((ctx) => person(ctx, "admin2", { role: "admin", isSuperAdmin: true }));
    await as(admin).mutation(api.hrEmployees.markExit, { employeeId: admin2.employee, status: "resigned", exitDate: "2026-09-01" });
    await expect(as(hr2).mutation(api.hrEmployees.reinstate, { employeeId: admin2.employee })).rejects.toThrow(/Only a super admin/);
    await as(admin).mutation(api.hrEmployees.reinstate, { employeeId: admin2.employee });
    expect(await as(admin2).query(api.hrms.me, {})).toMatchObject({ role: "admin" });
  });

  it("former says who may reinstate whom, by reinstate's own rule", async () => {
    const { t, ids, as, hr } = await setup();
    const admin = await t.run((ctx) => person(ctx, "admin", { role: "admin", isSuperAdmin: true }));
    const admin2 = await t.run((ctx) => person(ctx, "admin2", { role: "admin", isSuperAdmin: true }));
    const hr2 = await t.run((ctx) => person(ctx, "hr2", { role: "admin", isHR: true }));
    // HR leaving today (login still on), a super admin gone, an employee gone whose account was then removed.
    await as(admin).mutation(api.hrEmployees.markExit, { employeeId: ids.hr.employee, status: "resigned", exitDate: "2026-09-15" });
    await as(admin).mutation(api.hrEmployees.markExit, { employeeId: admin2.employee, status: "resigned", exitDate: "2026-09-01" });
    await hr.mutation(api.hrEmployees.markExit, { employeeId: ids.peer.employee, status: "terminated", exitDate: "2026-09-02" });
    await hr.mutation(api.hrEmployees.markExit, { employeeId: ids.other.employee, status: "resigned", exitDate: "2026-09-03" });
    await t.run((ctx) => ctx.db.delete(ids.other.user));
    const can = async (who: typeof hr) =>
      Object.fromEntries((await who.query(api.hrEmployees.former, {})).map((f) => [f._id, f.canReinstate]));
    const rows = { hr: ids.hr.employee, admin2: admin2.employee, peer: ids.peer.employee, other: ids.other.employee };
    const expected = {
      hr: { hr: false, admin2: false, peer: true, other: false },
      hr2: { hr: true, admin2: false, peer: true, other: false },
      admin: { hr: true, admin2: true, peer: true, other: false },
    };
    for (const [name, who] of [["hr", hr], ["hr2", as(hr2)], ["admin", as(admin)]] as const) {
      const got = await can(who);
      expect(Object.fromEntries(Object.entries(rows).map(([k, id]) => [k, got[id]]))).toEqual(expected[name]);
    }
    // And the mutation agrees where it says no.
    await expect(hr.mutation(api.hrEmployees.reinstate, { employeeId: ids.hr.employee })).rejects.toThrow(/your own HR details/);
    await expect(as(hr2).mutation(api.hrEmployees.reinstate, { employeeId: admin2.employee })).rejects.toThrow(/Only a super admin/);
    await expect(as(admin).mutation(api.hrEmployees.reinstate, { employeeId: ids.other.employee })).rejects.toThrow(/Employee not found/);
  });
});

describe("announcements", () => {
  it("reach the bell of everyone they are for, and not the author", async () => {
    const { t, ids, hr, manager, employee, peer } = await setup();
    const { setLoginOff } = await import("../convex/lib/hrms");
    const sales = await t.run(async (ctx) => {
      const dept = await ctx.db.insert("hrDepartments", { name: "Sales", code: "SAL" });
      const seller = await person(ctx, "seller", {}, { departmentId: dept });
      // Never told: not staff, login off, or already gone.
      await person(ctx, "freelancer", { isFreelancer: true }, { departmentId: dept });
      const gone = await person(ctx, "gone", {}, { departmentId: dept });
      await setLoginOff(ctx, gone.user, true);
      await person(ctx, "leaver", {}, { departmentId: dept, status: "resigned", exitDate: "2026-09-30" });
      return { dept, seller };
    });
    const bells = async (title: string) =>
      (await t.run((ctx) => ctx.db.query("notifications").collect())).filter((n) => n.kind === "announcement.posted" && n.title === title);

    await expect(employee.mutation(api.hrAnnouncements.create, { title: "Hello", body: "Hi", pinned: false })).rejects.toThrow("Not authorized");
    // A reporting manager posts to their own department only.
    await expect(manager.mutation(api.hrAnnouncements.create, { title: "All", body: "x", pinned: false })).rejects.toThrow(/your own department only/);
    await expect(manager.mutation(api.hrAnnouncements.create, { title: "Sales", body: "x", pinned: false, departmentId: sales.dept })).rejects.toThrow(/your own department only/);

    // Company wide, from HR: all staff but the author.
    await hr.mutation(api.hrAnnouncements.create, { title: "Office closed Friday", body: "x".repeat(200), pinned: false });
    const wide = await bells("Office closed Friday");
    expect(wide.map((n) => n.recipientId).sort()).toEqual(
      [ids.manager.user, ids.employee.user, ids.other.user, ids.peer.user, sales.seller.user].sort(),
    );
    expect(wide[0]).toMatchObject({ type: "hrms", href: "/hrms/announcements", triggeredBy: ids.hr.user, read: false });
    expect(wide[0].message).toHaveLength(158);

    // The manager's own department: the others in it.
    vi.advanceTimersByTime(1000);
    const lunch = await manager.mutation(api.hrAnnouncements.create, { title: "Team lunch", body: "Thu", pinned: false, departmentId: ids.dept });
    expect((await bells("Design: Team lunch")).map((n) => n.recipientId).sort()).toEqual(
      [ids.hr.user, ids.employee.user, ids.other.user, ids.peer.user].sort(),
    );
    // One department, from HR, who is not in it.
    vi.advanceTimersByTime(1000);
    const salesOnly = await hr.mutation(api.hrAnnouncements.create, { title: "Targets", body: "Q3", pinned: true, departmentId: sales.dept });
    expect((await bells("Sales: Targets")).map((n) => n.recipientId)).toEqual([sales.seller.user]);
    // Their own department, HR among them: the others in it, not HR.
    vi.advanceTimersByTime(1000);
    await hr.mutation(api.hrAnnouncements.create, { title: "Review", body: "Fri", pinned: false, departmentId: ids.dept });
    expect((await bells("Design: Review")).map((n) => n.recipientId).sort()).toEqual(
      [ids.manager.user, ids.employee.user, ids.other.user, ids.peer.user].sort(),
    );

    // Staff see company wide and their own department's, pinned first; HR and super admins see every one.
    expect((await peer.query(api.hrAnnouncements.list, {})).map((a) => [a.title, a.authorName, a.canManage])).toEqual([
      ["Review", "hr", false],
      ["Team lunch", "manager", false],
      ["Office closed Friday", "hr", false],
    ]);
    expect((await t.withIdentity({ subject: `${sales.seller.user}|session` }).query(api.hrAnnouncements.list, {})).map((a) => a.title)).toEqual([
      "Targets",
      "Office closed Friday",
    ]);
    expect((await hr.query(api.hrAnnouncements.list, {})).map((a) => [a.title, a.canManage])).toEqual([
      ["Targets", true],
      ["Review", true],
      ["Team lunch", true],
      ["Office closed Friday", true],
    ]);
    // Others remove only their own; HR removes any.
    await expect(peer.mutation(api.hrAnnouncements.remove, { announcementId: salesOnly })).rejects.toThrow(/your own announcements/);
    await expect(manager.mutation(api.hrAnnouncements.remove, { announcementId: salesOnly })).rejects.toThrow(/your own announcements/);
    await expect(manager.mutation(api.hrAnnouncements.togglePin, { announcementId: salesOnly })).rejects.toThrow("Not authorized");
    await hr.mutation(api.hrAnnouncements.remove, { announcementId: lunch });
    expect((await manager.query(api.hrAnnouncements.list, {})).map((a) => a.title)).toEqual(["Review", "Office closed Friday"]);
  });
});

describe("the hover card", () => {
  it("reads a day off from the person's shift, not from the calendar", async () => {
    const { t, ids, hr } = await setup();
    // 15 Sept 2026 is a Tuesday. A shift that works Wednesday to Sunday has it off; the default works it.
    await t.run(async (ctx) => {
      const shiftId = await ctx.db.insert("hrShifts", {
        name: "Weekend crew",
        startTime: "09:30",
        endTime: "18:30",
        graceMinutes: 15,
        fullDayMinutes: 480,
        halfDayMinutes: 240,
        workingDays: [0, 3, 4, 5, 6],
        timezone: "Asia/Kolkata",
        isDefault: false,
        active: true,
      });
      await ctx.db.patch(ids.employee.employee, { shiftId });
    });
    expect(await hr.query(api.hrOrg.cardFor, { employeeId: ids.employee.employee })).toMatchObject({ todayStatus: "weekend" });
    expect(await hr.query(api.hrOrg.cardFor, { employeeId: ids.peer.employee })).toMatchObject({ todayStatus: null });
  });
});

describe("departments", () => {
  it("HR adds and edits them; one with people in it cannot be removed", async () => {
    const { t, ids, as, hr, manager } = await setup();
    const admin = await t.run((ctx) => person(ctx, "admin", { role: "admin", isSuperAdmin: true }));
    await expect(manager.mutation(api.hrDepartments.create, { name: "Sales", code: "SAL" })).rejects.toThrow("Not authorized");
    await expect(hr.mutation(api.hrDepartments.create, { name: "Design 2", code: " des " })).rejects.toThrow(/DES is already used/);
    const sales = await hr.mutation(api.hrDepartments.create, { name: "Sales", code: "sal" });
    await hr.mutation(api.hrDepartments.update, { departmentId: sales, name: "Sales & Growth", headId: ids.other.employee });
    expect((await manager.query(api.hrDepartments.list, {})).map((d) => [d.name, d.code, d.headName, d.headcount])).toEqual([
      ["Design", "DES", null, 5],
      ["Sales & Growth", "SAL", "other", 0],
    ]);

    // Removing is a super admin's, as in the HRMS app, and only once it is empty.
    await expect(hr.mutation(api.hrDepartments.remove, { departmentId: sales })).rejects.toThrow("Not authorized");
    await expect(as(admin).mutation(api.hrDepartments.remove, { departmentId: ids.dept })).rejects.toThrow(/Move the 5 employee\(s\)/);
    await hr.mutation(api.hrEmployees.bulkUpdate, {
      employeeIds: [ids.manager.employee, ids.employee.employee, ids.other.employee, ids.peer.employee],
      patch: { departmentId: sales },
    });
    await expect(as(admin).mutation(api.hrDepartments.remove, { departmentId: ids.dept })).rejects.toThrow(/Move the 1 employee\(s\)/);
    await as(admin).mutation(api.hrEmployees.update, { employeeId: ids.hr.employee, patch: { departmentId: sales } });
    await as(admin).mutation(api.hrDepartments.remove, { departmentId: ids.dept });
    expect((await hr.query(api.hrDepartments.list, {})).map((d) => [d.name, d.headcount])).toEqual([["Sales & Growth", 5]]);
  });
});

describe("people milestones", () => {
  it("tells the reporting manager and HR about a birthday, a work anniversary and a probation ending, once", async () => {
    const { t, ids } = await setup();
    await t.run(async (ctx) => {
      await ctx.db.patch(ids.employee.employee, { dateOfBirth: "1998-09-15", joiningDate: "2024-09-15", status: "probation", probationEndDate: "2026-09-20" });
      // No joining date from HR: the day the record was made is not an anniversary.
      await ctx.db.patch(ids.peer.employee, { joiningDate: undefined });
    });
    expect(await t.mutation(internal.hrJobs.dailyPeopleEvents, {})).toEqual({ date: "2026-09-15", birthdays: 1, anniversaries: 1, probation: 1 });
    const sent = (await t.run((ctx) => ctx.db.query("notifications").collect())).filter((n) => n.kind?.startsWith("people."));
    expect(sent.map((n) => n.recipientId).sort()).toEqual([ids.hr.user, ids.manager.user, ids.hr.user, ids.manager.user, ids.hr.user, ids.manager.user].sort());
    expect(sent.filter((n) => n.recipientId === ids.manager.user).map((n) => [n.kind, n.title, n.href])).toEqual([
      ["people.birthday", "It's employee's birthday today", `/hrms/people/${ids.employee.employee}`],
      ["people.anniversary", "employee completes 2 years today", `/hrms/people/${ids.employee.employee}`],
      ["people.probation_ending", "employee's probation ends on 20 Sept", `/hrms/people/${ids.employee.employee}`],
    ]);
    expect(await t.mutation(internal.hrJobs.dailyPeopleEvents, {})).toEqual({ date: "2026-09-15", birthdays: 0, anniversaries: 0, probation: 0 });
    // A year on from the day the record was made, for someone with no joining date: nothing.
    vi.setSystemTime(new Date("2027-09-15T10:00:00Z"));
    expect((await t.mutation(internal.hrJobs.dailyPeopleEvents, {})).anniversaries).toBe(1);
  });
});
