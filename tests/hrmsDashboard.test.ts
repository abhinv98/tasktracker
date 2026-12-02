/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";
import type { Doc, Id } from "../convex/_generated/dataModel";
import type { MutationCtx } from "../convex/_generated/server";

// The HRMS dashboard (hrDashboard.overview) and the HR report
// (hrDashboard.report). `person` and `setup` are the helpers of hrms.test.ts.
const modules = import.meta.glob("../convex/**/*.{ts,js}");

beforeEach(() => {
  vi.useFakeTimers();
  // Tuesday 15 September 2026, 15:30 in India.
  vi.setSystemTime(new Date("2026-09-15T10:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

type Account = Pick<Doc<"users">, "role" | "isSuperAdmin" | "isHR" | "isFreelancer" | "isReviewer" | "isDeactivated">;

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
    await ctx.db.insert("hrSettings", { leaveApprovalSteps: 2 });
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

const day = (employeeId: Id<"employees">, date: string, row: Partial<Doc<"hrAttendance">> = {}) => ({
  employeeId,
  date,
  status: "present" as const,
  source: "web" as const,
  ...row,
});

describe("overview: what each role gets", () => {
  it("an employee sees only their own, a manager their reports, HR everyone, and outsiders nothing", async () => {
    const { t, ids, as, hr, manager, employee, other, peer } = await setup();
    // Today: the employee is in, the peer is on leave, the rest have not checked in.
    await employee.mutation(api.hrAttendance.checkIn, {});
    await t.run(async (ctx) => {
      await ctx.db.insert("hrAttendance", day(ids.peer.employee, "2026-09-15", { status: "on_leave", source: "manual" }));
      await ctx.db.insert("hrHolidays", { name: "Gandhi Jayanti", date: "2026-10-02", year: 2026, optional: false });
      await ctx.db.insert("hrHolidays", { name: "Long gone", date: "2026-01-26", year: 2026, optional: false });
      await ctx.db.insert("hrHolidays", { name: "New Year", date: "2027-01-01", year: 2027, optional: false });
      await ctx.db.insert("hrAnnouncements", {
        title: "Office closed Friday",
        body: "Pest control.",
        authorId: ids.hr.employee,
        pinned: false,
        publishedAt: Date.now(),
      });
    });
    // Waiting: the employee's leave and attendance fix are with their manager;
    // the manager reports to nobody, so their leave is with HR.
    const leave = (who: typeof employee, date: string) =>
      who.mutation(api.hrLeaves.apply, { leaveTypeId: ids.leaveType, startDate: date, endDate: date, reason: "Personal" });
    await leave(employee, "2026-09-21");
    await leave(manager, "2026-09-22");
    await employee.mutation(api.hrRegularizations.request, {
      date: "2026-09-14",
      requestedStatus: "present",
      reason: "At a client site",
    });
    await employee.mutation(api.hrChangeRequests.create, { patch: { phone: "1234567890" } });

    // ---- the employee: their own day and nothing of anyone else
    const mine = await employee.query(api.hrDashboard.overview, {});
    expect(mine).toMatchObject({ today: "2026-09-15", role: "employee", team: null, waiting: null, company: null });
    expect(mine.me).toMatchObject({ employeeId: ids.employee.employee, state: "present", status: "present" });
    expect(mine.me?.checkInAt).toBe(Date.now());
    expect(mine.balances).toEqual([
      expect.objectContaining({ code: "CL", allocated: 12, used: 0, remaining: 12 }),
    ]);
    expect(mine.holidays.map((h) => h.name)).toEqual(["Gandhi Jayanti", "New Year"]);
    expect(mine.announcements.map((a) => [a.title, a.authorName])).toEqual([["Office closed Friday", "hr"]]);
    expect(mine.checklistItems).toEqual([]);
    for (const name of ["manager", "other", "peer"]) expect(JSON.stringify(mine)).not.toContain(`"${name}"`);

    // ---- the reporting manager: their report, and what waits for them
    const lead = await manager.query(api.hrDashboard.overview, {});
    expect(lead.role).toBe("manager");
    expect(lead.me).toMatchObject({ state: "not_checked_in", status: null });
    expect(lead.team).toMatchObject({ total: 1, present: 1, onLeave: 0, absent: 0, notCheckedIn: 0 });
    expect(lead.team?.people.map((p) => p.name)).toEqual(["employee"]);
    expect(lead.waiting).toEqual({ leave: 1, corrections: 1, compOff: 0 });
    expect(lead.company).toBeNull();
    expect(JSON.stringify(lead)).not.toContain('"peer"');
    // Another manager sees their own report, not this one's.
    const elsewhere = await other.query(api.hrDashboard.overview, {});
    expect(elsewhere.team).toMatchObject({ total: 1, present: 0, onLeave: 1 });
    expect(elsewhere.team?.people.map((p) => p.name)).toEqual(["peer"]);
    expect(elsewhere.waiting).toEqual({ leave: 0, corrections: 0, compOff: 0 });
    // Someone with a manager and no reports is an employee.
    expect(await peer.query(api.hrDashboard.overview, {})).toMatchObject({
      me: { state: "on_leave" },
      team: null,
      waiting: null,
      company: null,
    });

    // ---- HR: everyone, and what is HR's to settle
    const all = await hr.query(api.hrDashboard.overview, {});
    expect(all.role).toBe("hr");
    expect(all.team).toBeNull();
    expect(all.company).toMatchObject({
      total: 5,
      present: 1,
      onLeave: 1,
      absent: 0,
      notCheckedIn: 3,
      off: 0,
      changeRequests: 1,
      documentsExpiring: [],
      openChecklists: 0,
      probationsEnding: [],
      exitsComing: [],
    });
    expect(all.company?.people.map((p) => p.name)).toEqual(["employee", "hr", "manager", "other", "peer"]);
    // Leave: only the manager's, which is at HR's step. Fixes: HR may settle any.
    expect(all.waiting).toEqual({ leave: 1, corrections: 1, compOff: 0 });

    // ---- no HRMS, no dashboard
    const freelancer = await t.run((ctx) => person(ctx, "freelancer", { isFreelancer: true }));
    for (const them of [as(freelancer), t]) {
      await expect(them.query(api.hrDashboard.overview, {})).rejects.toThrow("Not authorized");
      await expect(them.query(api.hrDashboard.report, {})).rejects.toThrow("Not authorized");
    }
    // And a freelancer is not counted.
    expect((await hr.query(api.hrDashboard.overview, {})).company?.total).toBe(5);
  });

  it("shows HR what is coming up, the assignee their checklist steps, and a day off as a day off", async () => {
    const { t, ids, hr, manager, employee } = await setup();
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob(["passport"])));
    await t.run(async (ctx) => {
      // Probation: one ending in 10 days, one with no date that ran out long ago (joined 1 Jan, 90 days), one far off.
      await ctx.db.patch(ids.employee.employee, { status: "probation", probationEndDate: "2026-09-25" });
      await ctx.db.patch(ids.peer.employee, { status: "probation" });
      await ctx.db.patch(ids.other.employee, { status: "probation", probationEndDate: "2026-12-01" });
      for (const expiresOn of ["2026-09-01", "2026-10-10", "2026-12-25"]) {
        await ctx.db.insert("hrDocuments", {
          employeeId: ids.employee.employee,
          storageId,
          name: "Passport",
          kind: "id_proof",
          mimeType: "image/png",
          size: 8,
          expiresOn,
          uploadedBy: ids.hr.employee,
          createdAt: Date.now(),
        });
      }
      // Today is an optional holiday that only the manager picked.
      const holiday = await ctx.db.insert("hrHolidays", { name: "Onam", date: "2026-09-15", year: 2026, optional: true });
      await ctx.db.insert("hrHolidayElections", { employeeId: ids.manager.employee, holidayId: holiday, year: 2026 });
    });
    // Someone on notice, last day in ten days: the offboarding checklist starts.
    await hr.mutation(api.hrEmployees.markExit, {
      employeeId: ids.manager.employee,
      status: "notice_period",
      exitDate: "2026-09-25",
    });

    const all = await hr.query(api.hrDashboard.overview, {});
    expect(all.company?.probationsEnding.map((p) => [p.name, p.date])).toEqual([
      ["peer", "2026-04-01"],
      ["employee", "2026-09-25"],
    ]);
    expect(all.company?.exitsComing.map((p) => [p.name, p.date])).toEqual([["manager", "2026-09-25"]]);
    // The expired one and the one inside 30 days; not the one in December.
    expect(all.company?.documentsExpiring.map((d) => [d.name, d.employeeName, d.date])).toEqual([
      ["Passport", "employee", "2026-09-01"],
      ["Passport", "employee", "2026-10-10"],
    ]);
    expect(all.company?.openChecklists).toBe(1);
    expect(all.company).toMatchObject({ total: 5, off: 1, notCheckedIn: 4 });

    expect((await manager.query(api.hrDashboard.overview, {})).me).toMatchObject({ state: "off", holidayName: "Onam" });
    expect((await employee.query(api.hrDashboard.overview, {})).me).toMatchObject({
      state: "not_checked_in",
      holidayName: null,
    });

    // Every open step shows on its assignee's dashboard, and on nobody else's.
    const steps = await t.run((ctx) => ctx.db.query("hrChecklistItems").collect());
    expect(steps.length).toBeGreaterThan(0);
    for (const who of [ids.hr, ids.manager, ids.employee]) {
      const theirs = steps.filter((s) => s.assigneeId === who.employee).map((s) => s._id);
      const shown = (await t.withIdentity({ subject: `${who.user}|session` }).query(api.hrDashboard.overview, {}))
        .checklistItems;
      expect(shown.map((s) => s._id).sort()).toEqual(theirs.sort());
      for (const s of shown) expect(s).toMatchObject({ employeeName: "manager", kind: "offboarding" });
    }
  });
});

describe("report: HR and super admins only", () => {
  it("is refused below HR", async () => {
    const { t, as, hr, manager, employee } = await setup();
    await expect(employee.query(api.hrDashboard.report, {})).rejects.toThrow("Not authorized");
    await expect(manager.query(api.hrDashboard.report, {})).rejects.toThrow("Not authorized");
    const admin = await t.run((ctx) => person(ctx, "admin", { role: "admin", isSuperAdmin: true }));
    expect((await as(admin).query(api.hrDashboard.report, {})).headcount.total).toBe(6);
    expect((await hr.query(api.hrDashboard.report, {})).headcount.total).toBe(6);
  });

  it("agrees with the rows: headcount, joiners, leavers, attendance, lateness, leave, and the filters", async () => {
    const { t, ids, hr, manager, employee } = await setup();
    const tech = await t.run(async (ctx) => {
      const tech = await ctx.db.insert("hrDepartments", { name: "Tech", code: "TEC" });
      await ctx.db.patch(ids.other.employee, { departmentId: tech, employmentType: "contract" });
      await ctx.db.patch(ids.peer.employee, { departmentId: tech, employmentType: "full_time" });
      await ctx.db.patch(ids.employee.employee, { employmentType: "full_time" });
      // Joined this month; left this month; on notice, still here; never staff as far as HRMS knows.
      await person(ctx, "joiner", {}, { departmentId: tech, joiningDate: "2026-09-07", employmentType: "intern" });
      await person(
        ctx,
        "leaver",
        { isDeactivated: true },
        { departmentId: ids.dept, status: "resigned", exitDate: "2026-09-05", exitReason: "Moved city" },
      );
      await ctx.db.patch(ids.manager.employee, { status: "notice_period", exitDate: "2026-09-25" });
      const freelancer = await person(ctx, "freelancer", { isFreelancer: true }, { departmentId: tech });

      const e = ids.employee.employee;
      const rows = [
        day(e, "2026-08-31", { workedMinutes: 480 }), // before the range
        day(e, "2026-09-01", { workedMinutes: 480, lateMinutes: 20 }),
        day(e, "2026-09-02", { workedMinutes: 540 }),
        day(e, "2026-09-03", { status: "half_day", workedMinutes: 200 }),
        day(e, "2026-09-04", { status: "absent", source: "manual" }),
        day(e, "2026-09-08", { checkInAt: Date.parse("2026-09-08T04:00:00Z") }), // no check-out: no hours
        day(e, "2026-09-18", { status: "absent", source: "manual" }), // after today
        day(ids.peer.employee, "2026-09-01", { workedMinutes: 480, lateMinutes: 15 }),
        day(freelancer.employee, "2026-09-01", { workedMinutes: 480, lateMinutes: 60 }), // not staff
      ];
      for (const row of rows) await ctx.db.insert("hrAttendance", row);
      return tech;
    });
    // Leave the real way: two full days and a half day, approved by the manager, then HR.
    const takeLeave = async (startDate: string, endDate: string, halfDay?: "first_half") => {
      const requestId = await employee.mutation(api.hrLeaves.apply, {
        leaveTypeId: ids.leaveType,
        startDate,
        endDate,
        reason: "Personal",
        halfDay,
      });
      await manager.mutation(api.hrLeaves.decide, { requestId, approve: true });
      await hr.mutation(api.hrLeaves.decide, { requestId, approve: true });
    };
    await takeLeave("2026-09-10", "2026-09-11");
    await takeLeave("2026-09-14", "2026-09-14", "first_half");
    await takeLeave("2026-09-17", "2026-09-17"); // approved, but after today: not taken yet
    // Still open: one leave with the manager, one fix.
    await employee.mutation(api.hrLeaves.apply, {
      leaveTypeId: ids.leaveType,
      startDate: "2026-09-28",
      endDate: "2026-09-28",
      reason: "Personal",
    });
    await employee.mutation(api.hrRegularizations.request, {
      date: "2026-09-04",
      requestedStatus: "present",
      reason: "At a client site",
    });

    // ---- this month, by default
    const r = await hr.query(api.hrDashboard.report, {});
    expect(r).toMatchObject({ today: "2026-09-15", start: "2026-09-01", end: "2026-09-30" });
    // The five from setup and the joiner; not the leaver, not the freelancer.
    expect(r.headcount).toEqual({
      total: 6,
      byDepartment: [
        { key: "Design", count: 3 },
        { key: "Tech", count: 3 },
      ],
      byType: [
        { key: "not_set", count: 2 },
        { key: "full_time", count: 2 },
        { key: "contract", count: 1 },
        { key: "intern", count: 1 },
      ].sort((a, b) => b.count - a.count || a.key.localeCompare(b.key)),
    });
    expect(r.joiners).toEqual([
      expect.objectContaining({ name: "joiner", joiningDate: "2026-09-07", departmentName: "Tech", employmentType: "intern" }),
    ]);
    // Someone on notice has not left.
    expect(r.leavers).toEqual([
      expect.objectContaining({ name: "leaver", status: "resigned", exitDate: "2026-09-05", exitReason: "Moved city" }),
    ]);

    // Attendance up to today: 3 + 1 present, 1 + 1 half day (the half-day leave), 1 absent, 2 on leave.
    const employeeDays = {
      present: 3,
      halfDay: 2,
      absent: 1,
      onLeave: 2,
      lateCount: 1,
      lateMinutes: 20,
      averageHours: Math.round(((480 + 540 + 200) / 3 / 60) * 10) / 10,
    };
    expect(r.attendance.totals).toEqual({
      present: 4,
      halfDay: 2,
      absent: 1,
      onLeave: 2,
      lateCount: 2,
      lateMinutes: 35,
      averageHours: Math.round(((480 + 540 + 200 + 480) / 4 / 60) * 10) / 10,
    });
    expect(r.attendance.byDepartment).toEqual([
      { name: "Design", ...employeeDays },
      { name: "Tech", present: 1, halfDay: 0, absent: 0, onLeave: 0, lateCount: 1, lateMinutes: 15, averageHours: 8 },
    ]);
    const row = (name: string) => r.attendance.byPerson.find((p) => p.name === name);
    expect(row("employee")).toMatchObject(employeeDays);
    expect(row("peer")).toMatchObject({ present: 1, lateCount: 1, lateMinutes: 15, averageHours: 8 });
    expect(row("hr")).toMatchObject({ present: 0, halfDay: 0, absent: 0, onLeave: 0, lateCount: 0, averageHours: null });
    // The leaver was here for part of the range; the freelancer never.
    expect(r.attendance.byPerson.map((p) => p.name)).toEqual(["employee", "hr", "joiner", "leaver", "manager", "other", "peer"]);
    // The totals are the people's rows added up.
    for (const key of ["present", "halfDay", "absent", "onLeave", "lateCount", "lateMinutes"] as const) {
      expect(r.attendance.byPerson.reduce((sum, p) => sum + p[key], 0)).toBe(r.attendance.totals[key]);
    }

    // Leave taken up to today, and the balance HR's approval drew: 2 + 0.5 + 1 used.
    expect(r.leave.byType).toEqual([{ leaveTypeId: ids.leaveType, name: "Casual", code: "CL", days: 2.5, requests: 2 }]);
    expect(r.leave.balanceYear).toBe(2026);
    const balance = (name: string) => r.leave.byPerson.find((p) => p.name === name);
    expect(balance("employee")).toMatchObject({
      taken: 2.5,
      balances: [{ leaveTypeId: ids.leaveType, allocated: 12, used: 3.5, remaining: 8.5 }],
    });
    expect(balance("peer")).toMatchObject({ taken: 0, balances: [{ allocated: 12, used: 0, remaining: 12 }] });
    expect(r.leave.byPerson.map((p) => p.name)).toEqual(["employee", "hr", "joiner", "manager", "other", "peer"]);

    expect(r.pending).toEqual({ leaveWithManager: 1, leaveWithHr: 0, corrections: 1, compOff: 0, profileChanges: 0 });

    // The last twelve months, this one last. In August the leaver was still here and the joiner was not.
    expect(r.movement).toHaveLength(12);
    expect(r.movement[0].key).toBe("2025-10");
    expect(r.movement[10]).toEqual({ key: "2026-08", label: "Aug", joiners: 0, leavers: 0, headcount: 6 });
    expect(r.movement[11]).toEqual({ key: "2026-09", label: "Sep", joiners: 1, leavers: 1, headcount: 6 });
    // Setup joins everyone on 1 January: five of them and the leaver.
    expect(r.movement[3]).toMatchObject({ key: "2026-01", joiners: 6, headcount: 6 });
    expect(r.movement[2]).toMatchObject({ key: "2025-12", joiners: 0, headcount: 0 });

    // ---- another range: August has the one row, and nobody joined or left
    const august = await hr.query(api.hrDashboard.report, { start: "2026-08-01", end: "2026-08-31" });
    expect(august.attendance.totals).toMatchObject({ present: 1, halfDay: 0, absent: 0, onLeave: 0, lateCount: 0, averageHours: 8 });
    expect(august).toMatchObject({ joiners: [], leavers: [] });
    expect(august.leave.byType).toEqual([]);
    expect(august.headcount.total).toBe(6); // headcount is as of now
    // A range that ends after today still stops at today; one that starts after it has nothing.
    const later = await hr.query(api.hrDashboard.report, { start: "2026-09-16", end: "2026-09-30" });
    expect(later.attendance.totals).toMatchObject({ present: 0, absent: 0, onLeave: 0 });
    // One day.
    const first = await hr.query(api.hrDashboard.report, { start: "2026-09-01", end: "2026-09-01" });
    expect(first.attendance.totals).toMatchObject({ present: 2, lateCount: 2, lateMinutes: 35 });

    // ---- one department
    const t2 = await hr.query(api.hrDashboard.report, { departmentId: tech });
    expect(t2.headcount).toMatchObject({ total: 3, byDepartment: [{ key: "Tech", count: 3 }] });
    expect(t2.joiners.map((p) => p.name)).toEqual(["joiner"]);
    expect(t2.leavers).toEqual([]);
    expect(t2.attendance.totals).toMatchObject({ present: 1, halfDay: 0, absent: 0, onLeave: 0, lateCount: 1, lateMinutes: 15 });
    expect(t2.attendance.byPerson.map((p) => p.name)).toEqual(["joiner", "other", "peer"]);
    expect(t2.leave.byType).toEqual([]);
    expect(t2.pending).toMatchObject({ leaveWithManager: 0, corrections: 0 });
    expect(t2.movement[11]).toMatchObject({ joiners: 1, leavers: 0, headcount: 3 });
    const design = await hr.query(api.hrDashboard.report, { departmentId: ids.dept });
    expect(design.leavers.map((p) => p.name)).toEqual(["leaver"]);
    expect(design.leave.byType).toMatchObject([{ days: 2.5 }]);

    // ---- a range that makes no sense is refused
    await expect(hr.query(api.hrDashboard.report, { start: "2026-09-10", end: "2026-09-01" })).rejects.toThrow(/after the end/);
    await expect(hr.query(api.hrDashboard.report, { start: "10-09-2026" })).rejects.toThrow(/YYYY-MM-DD/);
    await expect(hr.query(api.hrDashboard.report, { start: "2026-02-30" })).rejects.toThrow(/YYYY-MM-DD/);
    await expect(hr.query(api.hrDashboard.report, { start: "2024-01-01", end: "2026-09-01" })).rejects.toThrow(/up to a year/);
  });

  it("no pay or private details leave in either query", async () => {
    const { t, ids, hr } = await setup();
    await t.run((ctx) =>
      ctx.db.patch(ids.employee.employee, {
        bankAccountNumber: "000111222333",
        panNumber: "ABCDE1234F",
        phone: "9999900000",
        address: "12 Private Lane",
      }),
    );
    for (const out of [await hr.query(api.hrDashboard.report, {}), await hr.query(api.hrDashboard.overview, {})]) {
      const text = JSON.stringify(out);
      for (const secret of ["000111222333", "ABCDE1234F", "9999900000", "12 Private Lane"]) {
        expect(text).not.toContain(secret);
      }
    }
  });
});

describe("days are India days", () => {
  it("half past midnight in India is the new day and the new month", async () => {
    // 19:00 UTC on 30 September is 00:30 on Thursday 1 October in India.
    vi.setSystemTime(new Date("2026-09-30T19:00:00Z"));
    const { hr, employee } = await setup();
    await employee.mutation(api.hrAttendance.checkIn, {});

    const mine = await employee.query(api.hrDashboard.overview, {});
    expect(mine.today).toBe("2026-10-01");
    expect(mine.me).toMatchObject({ state: "present" });
    const all = await hr.query(api.hrDashboard.overview, {});
    expect(all.company).toMatchObject({ total: 5, present: 1, notCheckedIn: 4 });

    const october = await hr.query(api.hrDashboard.report, {});
    expect(october).toMatchObject({ today: "2026-10-01", start: "2026-10-01", end: "2026-10-31" });
    expect(october.attendance.totals.present).toBe(1);
    expect(october.movement[11]).toMatchObject({ key: "2026-10", label: "Oct" });
    const september = await hr.query(api.hrDashboard.report, { start: "2026-09-01", end: "2026-09-30" });
    expect(september.attendance.totals.present).toBe(0);
  });
});
