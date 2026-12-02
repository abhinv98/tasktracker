import { v } from "convex/values";
import { query, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import {
  displayPerson,
  joiningDateOf,
  nameOf,
  requireRole,
  requireViewer,
  staffLine,
  visibleEmployeeIds,
  type StaffRow,
} from "./lib/hrms";
import { atLeast } from "./lib/hrmsRole";
import { addDays, indiaDate, monthRange, parseDateKey, toDateKey } from "./lib/hrDates";
import { employedOn, workingOn } from "./hrAttendance";
import { dueStatus } from "./hrChecklists";
import { activeLeaveTypes, readBalance } from "./hrLeaves";
import { probationEndOf } from "./hrJobs";
import { resolveShift } from "./hrShifts";

// The HRMS dashboard and the HR report. Both only read. `overview` is cut to
// what the caller may see; `report` is for HR and super admins. No pay data.

/** How far ahead HR is shown probations ending, exits and expiring documents. */
const AHEAD_DAYS = 30;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const left = (e: Doc<"employees">) => e.status === "resigned" || e.status === "terminated";

// ------------------------------------------------------------------- today

/** off: not a working day for them (their shift, a holiday they have, or a partner, who is not expected to check in). */
type DayState = "present" | "on_leave" | "absent" | "not_checked_in" | "off";

/** Where each of `people` stands today, for those employed today. */
async function todayBoard(ctx: QueryCtx, people: StaffRow[], today: string) {
  const [records, holidays] = await Promise.all([
    ctx.db
      .query("hrAttendance")
      .withIndex("by_date", (q) => q.eq("date", today))
      .collect(),
    ctx.db
      .query("hrHolidays")
      .withIndex("by_year", (q) => q.eq("year", Number(today.slice(0, 4))))
      .collect(),
  ]);
  const todays = holidays.filter((h) => h.date === today);
  const mandatory = todays.find((h) => !h.optional) ?? null;
  // An optional holiday is a day off only for those who picked it (as hrJobs.autoMarkAbsent).
  const elected = new Map<Id<"employees">, string>();
  for (const holiday of todays.filter((h) => h.optional)) {
    const elections = await ctx.db
      .query("hrHolidayElections")
      .withIndex("by_holiday", (q) => q.eq("holidayId", holiday._id))
      .collect();
    for (const e of elections) elected.set(e.employeeId, holiday.name);
  }
  const byEmployee = new Map(records.map((r) => [r.employeeId, r]));

  return await Promise.all(
    people
      .filter((e) => employedOn(e, today))
      .map(async (e) => {
        const record = byEmployee.get(e._id);
        const holidayName = mandatory?.name ?? elected.get(e._id) ?? null;
        let state: DayState;
        if (record) {
          state =
            record.status === "present" || record.status === "half_day"
              ? "present"
              : record.status === "on_leave"
                ? "on_leave"
                : record.status === "absent"
                  ? "absent"
                  : "off";
        } else {
          const off =
            holidayName !== null ||
            e.employmentType === "partner" ||
            !workingOn(await resolveShift(ctx, e), today);
          state = off ? "off" : "not_checked_in";
        }
        return {
          employeeId: e._id,
          name: nameOf(e.user),
          designation: e.user.designation ?? "",
          avatarUrl: e.user.avatarUrl ?? null,
          state,
          holidayName,
          status: record?.status ?? null,
          checkInAt: record?.checkInAt ?? null,
          checkOutAt: record?.checkOutAt ?? null,
          workedMinutes: record?.workedMinutes ?? null,
          lateMinutes: record?.lateMinutes ?? null,
        };
      }),
  );
}

type BoardRow = Awaited<ReturnType<typeof todayBoard>>[number];

function tally(rows: BoardRow[]) {
  const n = (state: DayState) => rows.filter((r) => r.state === state).length;
  return {
    total: rows.length,
    present: n("present"),
    onLeave: n("on_leave"),
    absent: n("absent"),
    notCheckedIn: n("not_checked_in"),
    off: n("off"),
    people: [...rows].sort((a, b) => a.name.localeCompare(b.name)),
  };
}

/**
 * What the signed-in person needs today. Everyone: their own day, leave
 * balances, the next holidays, announcements and their open checklist steps.
 * Someone with reports: also the team's day and what waits for them. HR and
 * super admins: also the company's day and everything waiting on HR.
 */
export const overview = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireViewer(ctx);
    const today = indiaDate();
    const year = Number(today.slice(0, 4));
    const isHR = atLeast(viewer.role, "hr");

    const line = await staffLine(ctx);
    const staff = new Map(line.map((e) => [e._id, e]));
    const scope = await visibleEmployeeIds(ctx, viewer);
    const visible = line.filter((e) => scope === "all" || scope.includes(e._id));
    const reportIds = new Set(line.filter((e) => e.managerId === viewer._id).map((e) => e._id));

    const board = await todayBoard(ctx, visible, today);
    const mine = board.find((r) => r.employeeId === viewer._id) ?? null;

    // ---- mine
    const types = await activeLeaveTypes(ctx);
    const balances = await Promise.all(
      types.map(async (t) => ({
        leaveTypeId: t._id,
        name: t.name,
        code: t.code,
        ...(await readBalance(ctx, viewer._id, t, year)),
      })),
    );

    const holidays = (
      await Promise.all(
        [year, year + 1].map((y) =>
          ctx.db
            .query("hrHolidays")
            .withIndex("by_year", (q) => q.eq("year", y))
            .collect(),
        ),
      )
    )
      .flat()
      .filter((h) => h.date >= today)
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(0, 5)
      .map((h) => ({ _id: h._id, name: h.name, date: h.date, optional: h.optional }));

    // As hrAnnouncements.list: HR and super admins every one, others company-wide
    // and their own department's, pinned first.
    const announcements = await Promise.all(
      (await ctx.db.query("hrAnnouncements").withIndex("by_publishedAt").order("desc").collect())
        .filter((a) => isHR || !a.departmentId || a.departmentId === viewer.departmentId)
        .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.publishedAt - a.publishedAt)
        .slice(0, 3)
        .map(async (a) => ({
          _id: a._id,
          title: a.title,
          body: a.body,
          pinned: a.pinned,
          publishedAt: a.publishedAt,
          authorName: (await displayPerson(ctx, staff, a.authorId)).name,
        })),
    );

    // Open steps assigned to the viewer (as hrChecklists.myOpenItems).
    const checklistItems = [];
    for (const item of await ctx.db
      .query("hrChecklistItems")
      .withIndex("by_assignee_open", (q) => q.eq("assigneeId", viewer._id).eq("done", false))
      .collect()) {
      const checklist = await ctx.db.get(item.checklistId);
      if (!checklist || checklist.status !== "open") continue;
      checklistItems.push({
        _id: item._id,
        checklistId: item.checklistId,
        title: item.title,
        dueDate: item.dueDate ?? null,
        due: dueStatus(item.dueDate, today),
        kind: checklist.kind,
        employeeId: item.employeeId,
        employeeName: (await displayPerson(ctx, staff, item.employeeId)).name,
      });
    }
    const rank = { overdue: 0, today: 1, upcoming: 2, none: 3 } as const;
    checklistItems.sort(
      (a, b) => rank[a.due] - rank[b.due] || (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999"),
    );

    // ---- waiting for the viewer. Never their own requests. Each count is the
    // one its screen shows: hrLeaves.teamRequests (myTurn),
    // hrRegularizations.pending and hrLeaves.pendingCredits.
    let waiting: { leave: number; corrections: number; compOff: number } | null = null;
    if (atLeast(viewer.role, "manager")) {
      const theirs = (id: Id<"employees">) => id !== viewer._id && (scope === "all" || scope.includes(id));
      const [leave, corrections, credits] = await Promise.all([
        ctx.db.query("hrLeaveRequests").withIndex("by_status", (q) => q.eq("status", "pending")).collect(),
        ctx.db.query("hrRegularizations").withIndex("by_status", (q) => q.eq("status", "pending")).collect(),
        ctx.db.query("hrLeaveCredits").withIndex("by_status", (q) => q.eq("status", "pending")).collect(),
      ]);
      waiting = {
        leave: leave.filter((r) => {
          if (!theirs(r.employeeId)) return false;
          const managerId = staff.get(r.employeeId)?.managerId;
          // With HR: HR's. With the reporting manager: theirs, or HR's when there is none.
          return r.stage === "hr" ? isHR : managerId === viewer._id || (isHR && !managerId);
        }).length,
        // Someone who left cannot have their request decided.
        corrections: corrections.filter((r) => theirs(r.employeeId) && staff.has(r.employeeId)).length,
        compOff: credits.filter((r) => theirs(r.employeeId) && staff.has(r.employeeId)).length,
      };
    }

    // ---- HR and super admins: the company
    let company = null;
    if (isHR) {
      const horizon = addDays(today, AHEAD_DAYS);
      const [changes, documents, checklists] = await Promise.all([
        ctx.db.query("hrChangeRequests").withIndex("by_status", (q) => q.eq("status", "pending")).collect(),
        // Expired ones too, until someone replaces them (as hrDocuments.expiringSoon).
        ctx.db
          .query("hrDocuments")
          .withIndex("by_expiry", (q) => q.gte("expiresOn", "0000").lte("expiresOn", horizon))
          .collect(),
        ctx.db.query("hrChecklists").withIndex("by_status", (q) => q.eq("status", "open")).collect(),
      ]);
      const dated = (e: StaffRow, date: string) => ({ employeeId: e._id, name: nameOf(e.user), date });
      company = {
        ...tally(board),
        changeRequests: changes.filter((r) => r.employeeId !== viewer._id && staff.has(r.employeeId)).length,
        documentsExpiring: await Promise.all(
          documents
            .sort((a, b) => a.expiresOn!.localeCompare(b.expiresOn!))
            .map(async (d) => ({
              _id: d._id,
              name: d.name,
              employeeId: d.employeeId,
              employeeName: (await displayPerson(ctx, staff, d.employeeId)).name,
              date: d.expiresOn!,
            })),
        ),
        openChecklists: checklists.length,
        // Overdue ones stay until HR confirms or extends.
        // Only where HR set a probation end or a joining date (hrJobs.probationEndOf).
        probationsEnding: line
          .filter((e) => e.status === "probation" && employedOn(e, today))
          .flatMap((e) => {
            const end = probationEndOf(e);
            return end ? [dated(e, end)] : [];
          })
          .filter((p) => p.date <= horizon)
          .sort((a, b) => a.date.localeCompare(b.date)),
        exitsComing: line
          .filter((e) => !!e.exitDate && e.exitDate >= today && e.exitDate <= horizon)
          .map((e) => dated(e, e.exitDate!))
          .sort((a, b) => a.date.localeCompare(b.date)),
      };
    }

    return {
      today,
      role: viewer.role,
      name: viewer.name,
      /** null when the viewer has not joined yet. */
      me: mine,
      balances,
      holidays,
      announcements,
      checklistItems,
      /** The people who report to the viewer. null when nobody does. */
      team: reportIds.size > 0 ? tally(board.filter((r) => reportIds.has(r.employeeId))) : null,
      waiting,
      company,
    };
  },
});

// ------------------------------------------------------------------ report

function dateArg(value: string | undefined, fallback: string) {
  if (value === undefined) return fallback;
  const ms = parseDateKey(value).getTime();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(ms) || toDateKey(ms) !== value) {
    throw new Error("Give dates as YYYY-MM-DD.");
  }
  return value;
}

type Sum = {
  present: number;
  halfDay: number;
  absent: number;
  onLeave: number;
  lateCount: number;
  lateMinutes: number;
  workedMinutes: number;
  workedDays: number;
};
const noSum = (): Sum => ({
  present: 0,
  halfDay: 0,
  absent: 0,
  onLeave: 0,
  lateCount: 0,
  lateMinutes: 0,
  workedMinutes: 0,
  workedDays: 0,
});

function addRow(sum: Sum, r: Doc<"hrAttendance">) {
  if (r.status === "present") sum.present += 1;
  else if (r.status === "half_day") sum.halfDay += 1;
  else if (r.status === "absent") sum.absent += 1;
  else if (r.status === "on_leave") sum.onLeave += 1;
  if ((r.lateMinutes ?? 0) > 0) {
    sum.lateCount += 1;
    sum.lateMinutes += r.lateMinutes!;
  }
  // A day counts towards the average once it has a check-out.
  if (r.workedMinutes !== undefined) {
    sum.workedMinutes += r.workedMinutes;
    sum.workedDays += 1;
  }
}

/** The counts as shown: average hours per day worked, one decimal; null when no day has a check-out. */
function shown({ workedMinutes, workedDays, ...counts }: Sum) {
  return {
    ...counts,
    averageHours: workedDays ? Math.round((workedMinutes / workedDays / 60) * 10) / 10 : null,
  };
}

function countBy<T>(list: T[], pick: (item: T) => string) {
  const map = new Map<string, number>();
  for (const item of list) map.set(pick(item), (map.get(pick(item)) ?? 0) + 1);
  return [...map.entries()]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}

/**
 * The HR report for a date range (default: this India month) and, if given,
 * one department. Headcount, balances and pending approvals are as of now;
 * joiners, leavers, attendance and leave are for the range. Attendance and
 * leave count recorded days up to today: an absence is a row the nightly job
 * or HR wrote, never a guess from a missing row. `movement` is always the
 * last twelve months.
 *
 * Expenses are not here: there is no reimbursements module yet. When there
 * is, add an optional `expenses` field.
 */
export const report = query({
  args: {
    start: v.optional(v.string()),
    end: v.optional(v.string()),
    departmentId: v.optional(v.id("hrDepartments")),
  },
  handler: async (ctx, args) => {
    await requireRole(ctx, "hr");
    const today = indiaDate();
    const thisYear = Number(today.slice(0, 4));
    const thisMonth = Number(today.slice(5, 7));
    const month = monthRange(thisYear, thisMonth);
    const start = dateArg(args.start, month.start);
    const end = dateArg(args.end, month.end);
    if (start > end) throw new Error("The start date is after the end date.");
    if (addDays(start, 366) < end) throw new Error("Pick a range of up to a year.");

    // ---- people. Current staff come from the line. People who left are no
    // longer in it, so they are read from `employees` directly, as
    // hrEmployees.former does. An account that stopped being staff any other
    // way (now a freelancer, say) is in neither.
    const line = await staffLine(ctx);
    const onStaff = new Map(line.map((e) => [e._id, e]));
    const departments = new Map((await ctx.db.query("hrDepartments").collect()).map((d) => [d._id, d.name]));
    const everyone: { row: Doc<"employees">; user: Doc<"users"> | null }[] = line.map(({ user, ...row }) => ({
      row,
      user,
    }));
    for (const row of await ctx.db.query("employees").collect()) {
      if (!onStaff.has(row._id) && left(row)) everyone.push({ row, user: await ctx.db.get(row.userId) });
    }
    const people = everyone
      .filter((p) => !args.departmentId || p.row.departmentId === args.departmentId)
      .map(({ row, user }) => ({
        row,
        employeeId: row._id,
        name: user ? nameOf(user) : "Former employee",
        designation: user?.designation ?? "",
        departmentName: (row.departmentId && departments.get(row.departmentId)) || "No department",
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const byId = new Map(people.map((p) => [p.employeeId, p]));
    const card = ({ employeeId, name, designation, departmentName }: (typeof people)[number]) => ({
      employeeId,
      name,
      designation,
      departmentName,
    });

    // ---- headcount now
    const current = people.filter((p) => onStaff.has(p.employeeId) && employedOn(p.row, today));
    const headcount = {
      total: current.length,
      byDepartment: countBy(current, (p) => p.departmentName),
      byType: countBy(current, (p) => p.row.employmentType ?? "not_set"),
    };

    // ---- joiners and leavers in the range. A joiner needs the joining date
    // HR set: the day an HR record was made is not the day someone joined.
    const between = (date: string | undefined, from: string, to: string) => !!date && date >= from && date <= to;
    const joiners = people
      .filter((p) => between(p.row.joiningDate, start, end))
      .map((p) => ({ ...card(p), employmentType: p.row.employmentType ?? null, joiningDate: p.row.joiningDate! }))
      .sort((a, b) => a.joiningDate.localeCompare(b.joiningDate));
    const leavers = people
      .filter((p) => left(p.row) && between(p.row.exitDate, start, end))
      .map((p) => ({
        ...card(p),
        status: p.row.status!,
        exitDate: p.row.exitDate!,
        exitReason: p.row.exitReason ?? null,
      }))
      .sort((a, b) => a.exitDate.localeCompare(b.exitDate));

    // ---- the last twelve months, oldest first
    const movement = Array.from({ length: 12 }, (_, i) => {
      const first = new Date(Date.UTC(thisYear, thisMonth - 12 + i, 1));
      const y = first.getUTCFullYear();
      const m = first.getUTCMonth() + 1;
      const range = monthRange(y, m);
      const asOf = range.end < today ? range.end : today;
      return {
        key: range.start.slice(0, 7),
        label: MONTHS[m - 1],
        joiners: people.filter((p) => between(p.row.joiningDate, range.start, range.end)).length,
        leavers: people.filter((p) => left(p.row) && between(p.row.exitDate, range.start, range.end)).length,
        headcount: people.filter((p) => employedOn(p.row, asOf)).length,
      };
    });

    // ---- attendance and leave: recorded days in the range, up to today
    const upTo = end < today ? end : today;
    const records =
      start > upTo
        ? []
        : (
            await ctx.db
              .query("hrAttendance")
              .withIndex("by_date", (q) => q.gte("date", start).lte("date", upTo))
              .collect()
          ).filter((r) => byId.has(r.employeeId));

    const totals = noSum();
    const personSum = new Map<Id<"employees">, Sum>();
    const departmentSum = new Map<string, Sum>();
    const leaveDays = new Map<Id<"employees">, number>();
    const typeOf = new Map<Id<"hrLeaveRequests">, Id<"hrLeaveTypes"> | null>();
    const typeSum = new Map<Id<"hrLeaveTypes">, { days: number; requests: Set<Id<"hrLeaveRequests">> }>();
    for (const r of records) {
      const person = byId.get(r.employeeId)!;
      if (!personSum.has(r.employeeId)) personSum.set(r.employeeId, noSum());
      if (!departmentSum.has(person.departmentName)) departmentSum.set(person.departmentName, noSum());
      for (const sum of [totals, personSum.get(r.employeeId)!, departmentSum.get(person.departmentName)!]) {
        addRow(sum, r);
      }
      // Leave taken: the days an approved request blocked out (hrLeaves markLeave), a half day as 0.5.
      const days = r.status === "on_leave" ? 1 : r.status === "half_day" ? 0.5 : 0;
      if (!r.leaveRequestId || days === 0) continue;
      if (!typeOf.has(r.leaveRequestId)) {
        typeOf.set(r.leaveRequestId, (await ctx.db.get(r.leaveRequestId))?.leaveTypeId ?? null);
      }
      const typeId = typeOf.get(r.leaveRequestId);
      if (!typeId) continue;
      leaveDays.set(r.employeeId, (leaveDays.get(r.employeeId) ?? 0) + days);
      const sum = typeSum.get(typeId) ?? { days: 0, requests: new Set() };
      sum.days += days;
      sum.requests.add(r.leaveRequestId);
      typeSum.set(typeId, sum);
    }

    // Everyone employed on a day of the range, and anyone else with a recorded day in it.
    const inRange = (row: Doc<"employees">) =>
      joiningDateOf(row) <= end && (row.exitDate ? row.exitDate >= start : !left(row));
    const attendance = {
      totals: shown(totals),
      byDepartment: [...departmentSum.entries()]
        .map(([name, sum]) => ({ name, ...shown(sum) }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      byPerson: people
        .filter((p) => personSum.has(p.employeeId) || inRange(p.row))
        .map((p) => ({ ...card(p), ...shown(personSum.get(p.employeeId) ?? noSum()) })),
    };

    // ---- leave: taken in the range by type, and what each person has left
    const leaveTypes = await ctx.db.query("hrLeaveTypes").collect();
    const activeTypes = await activeLeaveTypes(ctx);
    const balanceYear = Number(end.slice(0, 4));
    const leave = {
      /** Balances are for this year: the year the range ends in. */
      balanceYear,
      types: activeTypes.map((t) => ({ leaveTypeId: t._id, name: t.name, code: t.code })),
      byType: leaveTypes
        .filter((t) => typeSum.has(t._id))
        .map((t) => ({
          leaveTypeId: t._id,
          name: t.name,
          code: t.code,
          days: typeSum.get(t._id)!.days,
          requests: typeSum.get(t._id)!.requests.size,
        }))
        .sort((a, b) => b.days - a.days || a.name.localeCompare(b.name)),
      // ponytail: one balance read per person per leave type. Fine for tens of
      // people; read hrLeaveBalances once by year if the company grows.
      byPerson: await Promise.all(
        current.map(async (p) => ({
          ...card(p),
          taken: leaveDays.get(p.employeeId) ?? 0,
          balances: await Promise.all(
            activeTypes.map(async (t) => {
              const { allocated, used, remaining } = await readBalance(ctx, p.employeeId, t, balanceYear);
              return { leaveTypeId: t._id, allocated, used, remaining };
            }),
          ),
        })),
      ),
    };

    // ---- pending approvals now, by kind, for people on staff
    const counted = (id: Id<"employees">) => onStaff.has(id) && byId.has(id);
    const [pendingLeave, corrections, credits, changes] = await Promise.all([
      ctx.db.query("hrLeaveRequests").withIndex("by_status", (q) => q.eq("status", "pending")).collect(),
      ctx.db.query("hrRegularizations").withIndex("by_status", (q) => q.eq("status", "pending")).collect(),
      ctx.db.query("hrLeaveCredits").withIndex("by_status", (q) => q.eq("status", "pending")).collect(),
      ctx.db.query("hrChangeRequests").withIndex("by_status", (q) => q.eq("status", "pending")).collect(),
    ]);
    const openLeave = pendingLeave.filter((r) => counted(r.employeeId));
    // With HR: at HR's step, or the person has nobody to report to.
    const withHr = openLeave.filter((r) => r.stage === "hr" || !onStaff.get(r.employeeId)?.managerId).length;
    const pending = {
      leaveWithManager: openLeave.length - withHr,
      leaveWithHr: withHr,
      corrections: corrections.filter((r) => counted(r.employeeId)).length,
      compOff: credits.filter((r) => counted(r.employeeId)).length,
      profileChanges: changes.filter((r) => counted(r.employeeId)).length,
    };

    return { today, start, end, headcount, joiners, leavers, movement, attendance, leave, pending };
  },
});
