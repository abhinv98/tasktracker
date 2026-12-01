import { v } from "convex/values";
import { internalMutation, MutationCtx } from "./_generated/server";
import { Doc, Id } from "./_generated/dataModel";
import { indiaDate, isWeekend, parseDateKey } from "./lib/hrDates";
import { joiningDateOf, logAudit, readSettings, staffLine, type StaffRow } from "./lib/hrms";
import { notify } from "./lib/hrNotify";
import { accruedToDate } from "./hrLeaves";

/**
 * The "nobody remembered" attendance events. Both are idempotent: run them
 * twice and the second run finds nothing left to do. Both do nothing until HR
 * sets the date attendance starts (hrSettings.attendanceStartsOn), and nothing
 * for days before it.
 *
 * Suggested crons (IST → UTC):
 *   remindMissingCheckout  19:30 IST = 14:00 UTC, Mon–Sat
 *   autoMarkAbsent         23:30 IST = 18:00 UTC, daily
 */

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/** Instant at which the given IST calendar day began. */
function istDayStart(key: string) {
  return parseDateKey(key).getTime() - IST_OFFSET_MS;
}

/** Same rule as hrAttendance.ts: tenure decides, not status. */
function employedOn(employee: Doc<"employees">, date: string) {
  if (joiningDateOf(employee) > date) return false;
  if (employee.exitDate) return employee.exitDate >= date;
  return employee.status !== "resigned" && employee.status !== "terminated";
}

/** Has this person already had a notification of this kind today? */
async function notifiedSince(
  ctx: MutationCtx,
  recipientId: Id<"employees">,
  kind: string,
  since: number,
) {
  // Notifications belong to the account and are shared with the rest of the
  // app, so look for the kind itself rather than through the day's first 200.
  const recipient = await ctx.db.get(recipientId);
  if (!recipient) return false;
  const sent = await ctx.db
    .query("notifications")
    .withIndex("by_recipient_time", (q) =>
      q.eq("recipientId", recipient.userId).gte("createdAt", since),
    )
    .filter((q) => q.eq(q.field("kind"), kind))
    .first();
  return sent !== null;
}

export const autoMarkAbsent = internalMutation({
  args: { date: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const date = args.date ?? indiaDate();
    const startsOn = (await readSettings(ctx))?.attendanceStartsOn;
    if (!startsOn || date < startsOn) {
      return { date, marked: 0, skipped: "attendance has not started" };
    }
    const year = Number(date.slice(0, 4));
    const weekday = parseDateKey(date).getUTCDay();

    const holidays = (
      await ctx.db
        .query("hrHolidays")
        .withIndex("by_year", (q) => q.eq("year", year))
        .collect()
    ).filter((h) => h.date === date);
    const mandatoryHoliday = holidays.find((h) => !h.optional);
    if (mandatoryHoliday) {
      return { date, marked: 0, skipped: `holiday: ${mandatoryHoliday.name}` };
    }

    // People who elected an optional holiday falling today are off.
    const electedOff = new Set<Id<"employees">>();
    for (const holiday of holidays.filter((h) => h.optional)) {
      const elections = await ctx.db
        .query("hrHolidayElections")
        .withIndex("by_holiday", (q) => q.eq("holidayId", holiday._id))
        .collect();
      for (const e of elections) electedOff.add(e.employeeId);
    }

    const [employees, shifts, todaysRows, approvedLeave] = await Promise.all([
      staffLine(ctx),
      ctx.db.query("hrShifts").collect(),
      ctx.db
        .query("hrAttendance")
        .withIndex("by_date", (q) => q.eq("date", date))
        .collect(),
      ctx.db
        .query("hrLeaveRequests")
        .withIndex("by_status", (q) => q.eq("status", "approved"))
        .collect(),
    ]);

    const shiftById = new Map(shifts.map((s) => [s._id, s]));
    const hasRow = new Set(todaysRows.map((r) => r.employeeId));
    const onLeave = new Set(
      approvedLeave
        .filter((r) => r.startDate <= date && r.endDate >= date)
        .map((r) => r.employeeId),
    );

    let marked = 0;
    for (const employee of employees) {
      if (employee.employmentType === "partner" || !employedOn(employee, date))
        continue;
      if (hasRow.has(employee._id)) continue;
      if (onLeave.has(employee._id)) continue;
      if (electedOff.has(employee._id)) continue;

      // A shift's working pattern wins; otherwise Mon–Fri.
      const shift =
        (employee.shiftId ? shiftById.get(employee.shiftId) : undefined) ??
        shifts.find((s) => s.isDefault && s.active);
      const working = shift
        ? shift.workingDays.includes(weekday)
        : !isWeekend(date);
      if (!working) continue;

      await ctx.db.insert("hrAttendance", {
        employeeId: employee._id,
        date,
        status: "absent",
        source: "manual",
        note: "Auto-marked",
      });
      marked += 1;

      await notify(ctx, {
        recipientId: employee._id,
        kind: "attendance.auto_absent",
        title: `You were marked absent on ${date}`,
        body: "No check-in was recorded. If you were working, request a fix from your attendance page.",
        href: "/hrms/attendance",
      });
    }

    if (marked > 0) {
      await logAudit(ctx, null, {
        action: "attendance.auto_absent",
        entityTable: "hrAttendance",
        entityId: date,
        summary: `Auto-marked ${marked} ${marked === 1 ? "person" : "people"} absent on ${date}`,
      });
    }
    return { date, marked, skipped: null };
  },
});

export const remindMissingCheckout = internalMutation({
  args: { date: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const date = args.date ?? indiaDate();
    const startsOn = (await readSettings(ctx))?.attendanceStartsOn;
    if (!startsOn || date < startsOn) return { date, reminded: 0 };
    const since = istDayStart(date);

    const rows = await ctx.db
      .query("hrAttendance")
      .withIndex("by_date", (q) => q.eq("date", date))
      .collect();

    let reminded = 0;
    for (const row of rows) {
      if (!row.checkInAt || row.checkOutAt) continue;
      if (
        await notifiedSince(
          ctx,
          row.employeeId,
          "attendance.missing_checkout",
          since,
        )
      ) {
        continue;
      }
      await notify(ctx, {
        recipientId: row.employeeId,
        kind: "attendance.missing_checkout",
        title: "You have not checked out today",
        body: "Check out now so your hours are recorded. If you already left, request a fix tomorrow.",
        href: "/hrms/attendance",
      });
      reminded += 1;
    }
    return { date, reminded };
  },
});

// ------------------------------------------------------------------ leave

/**
 * Scheduled leave bookkeeping. Both jobs are idempotent: running them twice
 * in the same month/year is a no-op, and a missed month is caught up on the
 * next run because targets are computed from the calendar, not incremented.
 *
 * Suggested crons (UTC):
 *   accrueMonthly        "30 0 1 * *"   (06:00 IST on the 1st of every month)
 *   carryForwardYearEnd  "15 0 1 1 *"   (05:45 IST on 1 January, before accrual)
 */

function activeEmployees(rows: StaffRow[]) {
  return rows.filter(
    (e) =>
      e.status !== "resigned" &&
      e.status !== "terminated" &&
      e.employmentType !== "partner" &&
      joiningDateOf(e) <= indiaDate(),
  );
}

/**
 * For every accrue-monthly type, lift each person's allocation to what the
 * calendar says has accrued so far this year (carried-forward days on top).
 */
export const accrueMonthly = internalMutation({
  args: { year: v.optional(v.number()), month: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const today = indiaDate();
    const year = args.year ?? Number(today.slice(0, 4));
    const month = args.month ?? Number(today.slice(5, 7));

    const types = (await ctx.db.query("hrLeaveTypes").collect()).filter(
      (t) => t.active && t.accrueMonthly,
    );
    if (types.length === 0) return { updated: 0, types: 0 };

    const employees = activeEmployees(await staffLine(ctx));
    let updated = 0;

    for (const type of types) {
      const target = accruedToDate(type.annualQuota, year, month);
      for (const employee of employees) {
        const balance = await ctx.db
          .query("hrLeaveBalances")
          .withIndex("by_employee_type_year", (q) =>
            q
              .eq("employeeId", employee._id)
              .eq("leaveTypeId", type._id)
              .eq("year", year),
          )
          .unique();
        const base = balance?.carriedForward ?? 0;
        const wanted = Math.round((base + target) * 100) / 100;
        if (!balance) {
          await ctx.db.insert("hrLeaveBalances", {
            employeeId: employee._id,
            leaveTypeId: type._id,
            year,
            allocated: wanted,
            used: 0,
          });
          updated += 1;
        } else if (balance.allocated < wanted) {
          await ctx.db.patch(balance._id, { allocated: wanted });
          updated += 1;
        }
      }
    }

    if (updated > 0) {
      await logAudit(ctx, null, {
        action: "leave.accrue",
        entityTable: "hrLeaveBalances",
        entityId: `${year}-${String(month).padStart(2, "0")}`,
        summary: `Monthly accrual for ${year}-${String(month).padStart(2, "0")}: ${updated} balance(s) updated`,
      });
    }
    return { updated, types: types.length };
  },
});

/**
 * On 1 January, roll unused days of carry-forward types into the new year:
 * allocated = quota (or the January accrual) + min(unused, maxCarryForward).
 * Skips anyone whose new-year balance already carries a `carriedForward`.
 */
export const carryForwardYearEnd = internalMutation({
  args: { year: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const year = args.year ?? Number(indiaDate().slice(0, 4));
    const previous = year - 1;

    const types = (await ctx.db.query("hrLeaveTypes").collect()).filter(
      (t) => t.active && t.carryForward,
    );
    if (types.length === 0) return { updated: 0, types: 0 };

    const employees = activeEmployees(await staffLine(ctx));
    let updated = 0;

    for (const type of types) {
      const cap = type.maxCarryForward ?? Number.POSITIVE_INFINITY;
      const baseAllocation = type.accrueMonthly
        ? accruedToDate(type.annualQuota, year, 1)
        : type.annualQuota;

      for (const employee of employees) {
        const old = await ctx.db
          .query("hrLeaveBalances")
          .withIndex("by_employee_type_year", (q) =>
            q
              .eq("employeeId", employee._id)
              .eq("leaveTypeId", type._id)
              .eq("year", previous),
          )
          .unique();
        if (!old) continue;
        const unused = Math.max(0, old.allocated - old.used);
        const carried = Math.round(Math.min(unused, cap) * 100) / 100;

        const fresh = await ctx.db
          .query("hrLeaveBalances")
          .withIndex("by_employee_type_year", (q) =>
            q
              .eq("employeeId", employee._id)
              .eq("leaveTypeId", type._id)
              .eq("year", year),
          )
          .unique();
        if (fresh?.carriedForward !== undefined) continue; // already rolled

        if (fresh) {
          await ctx.db.patch(fresh._id, {
            allocated: Math.round((baseAllocation + carried) * 100) / 100,
            carriedForward: carried,
          });
        } else {
          await ctx.db.insert("hrLeaveBalances", {
            employeeId: employee._id,
            leaveTypeId: type._id,
            year,
            allocated: Math.round((baseAllocation + carried) * 100) / 100,
            used: 0,
            carriedForward: carried,
          });
        }
        updated += 1;
      }
    }

    if (updated > 0) {
      await logAudit(ctx, null, {
        action: "leave.carryForward",
        entityTable: "hrLeaveBalances",
        entityId: String(year),
        summary: `Carried forward ${previous} balances into ${year}: ${updated} balance(s)`,
      });
    }
    return { updated, types: types.length };
  },
});
