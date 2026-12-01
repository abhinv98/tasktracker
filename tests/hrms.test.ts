/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import schema from "../convex/schema";
import { api, internal } from "../convex/_generated/api";
import type { Doc, Id } from "../convex/_generated/dataModel";
import type { MutationCtx } from "../convex/_generated/server";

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
    return { dept, hr, manager, employee, other, peer, leaveType };
  });
  const as = (p: { user: Id<"users"> }) => t.withIdentity({ subject: `${p.user}|session`, email: "test@example.test" });
  return {
    t,
    ids,
    as,
    hr: as(ids.hr),
    manager: as(ids.manager),
    employee: as(ids.employee),
    other: as(ids.other),
    peer: as(ids.peer),
  };
}

describe("role boundaries and reversible approvals", () => {
  it("scopes attendance fixes to the reporting manager, blocks self approval, and undoes the row", async () => {
    const { t, ids, employee, manager, other } = await setup();
    const requestId = await employee.mutation(api.hrRegularizations.request, {
      date: "2026-09-14",
      requestedCheckInAt: Date.parse("2026-09-14T04:00:00Z"),
      requestedCheckOutAt: Date.parse("2026-09-14T13:00:00Z"),
      reason: "Forgot to record the day",
    });
    await expect(employee.mutation(api.hrRegularizations.decide, { requestId, approve: true })).rejects.toThrow();
    await expect(other.mutation(api.hrRegularizations.decide, { requestId, approve: true })).rejects.toThrow();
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
    await manager.mutation(api.hrRegularizations.undoDecision, { requestId });
    expect(await t.run((ctx) => ctx.db.query("hrAttendance").collect())).toHaveLength(0);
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
    const { t, ids } = await setup();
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
  it("refuses a freelancer and a portal client in every module", async () => {
    const { t, as, hr } = await setup();
    // Both keep an HR record from when they were staff; the account decides.
    const outsiders = await t.run(async (ctx) => [
      await person(ctx, "freelancer", { isFreelancer: true }),
      await person(ctx, "client", { role: "client" }),
    ]);
    for (const outsider of outsiders) {
      const them = as(outsider);
      await expect(them.query(api.hrShifts.myShift, {})).rejects.toThrow("Not authorized");
      await expect(them.query(api.hrAttendance.today, {})).rejects.toThrow("Not authorized");
      await expect(them.mutation(api.hrAttendance.checkIn, {})).rejects.toThrow("Not authorized");
      await expect(them.query(api.hrLeaves.myBalances, {})).rejects.toThrow("Not authorized");
      await expect(them.query(api.hrRegularizations.mine, {})).rejects.toThrow("Not authorized");
    }
    expect(await t.run((ctx) => ctx.db.query("hrAttendance").collect())).toHaveLength(0);
    // And they are nobody's colleague: not on HR's roster, not marked absent.
    const roster = await hr.query(api.hrAttendance.rosterForDay, { date: "2026-09-15" });
    expect(roster.rows.map((r) => r.name)).toEqual(["employee", "hr", "manager", "other", "peer"]);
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
    // as not set, so the request goes to HR and the old manager is refused.
    await t.run((ctx) => ctx.db.patch(ids.manager.user, { isFreelancer: true }));
    const requestId = await employee.mutation(api.hrRegularizations.request, {
      date: "2026-09-14",
      requestedStatus: "present",
      reason: "At a client site",
    });
    expect((await t.run((ctx) => ctx.db.get(ids.employee.employee)))?.managerId).toBe(ids.manager.employee);
    const sent = await t.run((ctx) => ctx.db.query("notifications").collect());
    expect(sent.map((n) => n.recipientId)).toEqual([ids.hr.user]);
    await expect(manager.mutation(api.hrRegularizations.decide, { requestId, approve: true })).rejects.toThrow(
      "Not authorized",
    );
    await hr.mutation(api.hrRegularizations.decide, { requestId, approve: true });
  });

  it("nobody is absent for days before their HR record existed", async () => {
    const { t, as } = await setup();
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
    // One approval step, so everyone who may decide is told at once (with two,
    // HR hears when the manager sends it on: see "leave approval chain").
    await hr.mutation(api.hrLeaves.setApprovalSteps, { steps: 1 });

    // A request: the reporting manager, HR and the super admin hear, from the employee.
    const requestId = await employee.mutation(api.hrLeaves.apply, {
      leaveTypeId: ids.leaveType,
      startDate: "2026-09-17",
      endDate: "2026-09-17",
      reason: "Personal",
    });
    const requested = await all();
    expect(requested.map((n) => n.recipientId).sort()).toEqual([ids.manager.user, ids.hr.user, admin.user].sort());
    for (const n of requested) {
      expect(n).toMatchObject({
        type: "hrms",
        kind: "leave.requested",
        title: "employee requested 1 day of Casual",
        message: "2026-09-17 · Personal",
        href: "/hrms/leave?tab=approvals",
        triggeredBy: ids.employee.user,
        read: false,
        createdAt: Date.now(),
      });
    }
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
    await t.mutation(internal.hrJobs.autoMarkAbsent, { date: "2026-09-15" });
    const absent = (await all()).filter((n) => n.kind === "attendance.auto_absent");
    expect(absent.map((n) => n.recipientId).sort()).toEqual(
      [ids.hr.user, ids.manager.user, ids.employee.user, ids.other.user, ids.peer.user].sort(),
    );
    for (const n of absent) expect(n.triggeredBy).toBe(n.recipientId);
  });

  it("reminds about a missing check-out once a day, whatever else is in the bell", async () => {
    const { t, ids, employee, peer } = await setup();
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
    const shiftId = await hr.mutation(api.hrShifts.create, shift);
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
    // HR's undo puts it back where it was: pending, still with HR.
    await hr.mutation(api.hrLeaves.undoDecision, { requestId });
    expect(await stored()).toMatchObject({ status: "pending", stage: "hr" });
    expect(await used()).toBe(0);
  });

  it("lets the manager take back their yes, and makes their no final", async () => {
    const { t, ids, employee, manager } = await setup();
    const one = await employee.mutation(api.hrLeaves.apply, { leaveTypeId: ids.leaveType, ...day("2026-09-17") });
    await manager.mutation(api.hrLeaves.decide, { requestId: one, approve: true });
    await manager.mutation(api.hrLeaves.undoDecision, { requestId: one });
    const row = await t.run((ctx) => ctx.db.get(one));
    expect(row).toMatchObject({ status: "pending", stage: "manager" });
    expect(row?.managerApprovedBy).toBeUndefined();
    await manager.mutation(api.hrLeaves.decide, { requestId: one, approve: false, note: "Launch week" });
    expect(await t.run((ctx) => ctx.db.get(one))).toMatchObject({ status: "rejected", approverId: ids.manager.employee });
  });

  it("skips the manager when there is none or they are on leave, and HR may settle at any step", async () => {
    const { t, ids, employee, manager, hr } = await setup();
    // The manager has nobody above them: straight to HR.
    const own = await manager.mutation(api.hrLeaves.apply, { leaveTypeId: ids.leaveType, ...day("2026-09-15") });
    expect(await t.run((ctx) => ctx.db.get(own))).toMatchObject({ stage: "hr" });
    await expect(manager.mutation(api.hrLeaves.decide, { requestId: own, approve: true })).rejects.toThrow();
    await hr.mutation(api.hrLeaves.decide, { requestId: own, approve: true });
    // Today the manager is away, so their report's request goes to HR.
    const away = await employee.mutation(api.hrLeaves.apply, { leaveTypeId: ids.leaveType, ...day("2026-09-17") });
    expect(await t.run((ctx) => ctx.db.get(away))).toMatchObject({ stage: "hr" });
    // Once they are back, a new one waits with them, and HR can still settle it there.
    vi.setSystemTime(new Date("2026-09-16T10:00:00Z"));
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
    await expect(manager.mutation(api.hrLeaves.setApprovalSteps, { steps: 1 })).rejects.toThrow();
    expect(await employee.query(api.hrLeaves.approval, {})).toEqual({ steps: 2 });
    await hr.mutation(api.hrLeaves.setApprovalSteps, { steps: 1 });
    expect(await employee.query(api.hrLeaves.approval, {})).toEqual({ steps: 1 });
    const requestId = await employee.mutation(api.hrLeaves.apply, { leaveTypeId: ids.leaveType, ...day("2026-09-17") });
    await manager.mutation(api.hrLeaves.decide, { requestId, approve: true });
    expect(await t.run((ctx) => ctx.db.get(requestId))).toMatchObject({ status: "approved", approverId: ids.manager.employee });
  });
});
