import { v } from "convex/values";
import { internalMutation, MutationCtx } from "./_generated/server";
import { Doc, Id } from "./_generated/dataModel";
import { addDays, indiaDate, isWeekend, parseDateKey } from "./lib/hrDates";
import { joiningDateOf, logAudit, nameOf, readSettings, setLoginOff, staffLine, type StaffRow } from "./lib/hrms";
import { hrRecipients, notify, notifyMany } from "./lib/hrNotify";
import { accruedToDate } from "./hrLeaves";
import { markStale } from "./hrPayroll";
import { labelForKind } from "./hrDocuments";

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
      // Absent days are unpaid: a draft run for the month counts them only once generated again.
      await markStale(ctx, (p) => p === date.slice(0, 7));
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

// -------------------------------------------------------------- documents

const WINDOW_DAYS = 30;
const REMIND_EVERY_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Reminds the employee and HR about documents that expire within 30 days
 * (or already have, until they are replaced). Each document is mentioned at
 * most once a week. Cron: daily at 03:45 UTC (09:15 IST).
 */
export const notifyExpiringDocuments = internalMutation({
  args: {},
  handler: async (ctx) => {
    const today = indiaDate();
    const horizon = addDays(today, WINDOW_DAYS);
    const now = Date.now();

    const docs = await ctx.db
      .query("hrDocuments")
      .withIndex("by_expiry", (q) =>
        q.gte("expiresOn", "0000").lte("expiresOn", horizon),
      )
      .collect();

    const hr = await hrRecipients(ctx);
    const staff = new Map((await staffLine(ctx)).map((e) => [e._id, e]));
    let sent = 0;

    for (const doc of docs) {
      if (!doc.expiresOn) continue;
      if (doc.lastNotifiedAt && now - doc.lastNotifiedAt < REMIND_EVERY_MS)
        continue;

      const employee = staff.get(doc.employeeId);
      if (
        !employee ||
        employee.status === "resigned" ||
        employee.status === "terminated"
      ) {
        continue;
      }

      const expired = doc.expiresOn < today;
      const kind = labelForKind(doc.kind);
      const name = nameOf(employee.user);
      const when = expired
        ? `expired on ${doc.expiresOn}`
        : `expires on ${doc.expiresOn}`;

      await notify(ctx, {
        recipientId: doc.employeeId,
        kind: "document.expiring",
        title: `Your ${kind.toLowerCase()} "${doc.name}" ${when}`,
        body: expired
          ? "Upload a renewed copy to your documents."
          : "Please arrange a renewal and upload the new copy.",
        href: "/hrms/me?tab=documents",
      });
      await notifyMany(ctx, hr, {
        kind: "document.expiring",
        title: `${name}'s ${kind.toLowerCase()} "${doc.name}" ${when}`,
        href: `/hrms/people/${doc.employeeId}`,
      });

      await ctx.db.patch(doc._id, { lastNotifiedAt: now });
      sent += 1;
    }

    return { checked: docs.length, notified: sent };
  },
});

// ------------------------------------------------------------- checklists

/** Steps due today or earlier and still open: the assignee, or HR when nobody owns it, hears once a day. Cron: 03:50 UTC (09:20 IST). */
export const remindDue = internalMutation({
  args: {},
  handler: async (ctx) => {
    const today = indiaDate();
    const checklists = await ctx.db
      .query("hrChecklists")
      .withIndex("by_status", (q) => q.eq("status", "open"))
      .collect();
    const hr = await hrRecipients(ctx);
    let reminded = 0;
    for (const list of checklists) {
      const items = await ctx.db
        .query("hrChecklistItems")
        .withIndex("by_checklist", (q) => q.eq("checklistId", list._id))
        .collect();
      for (const item of items) {
        if (
          item.done ||
          !item.dueDate ||
          item.dueDate > today ||
          item.lastRemindedDate === today
        )
          continue;
        await notifyMany(ctx, item.assigneeId ? [item.assigneeId] : hr, {
          kind: "checklist.due",
          title: `Task due: ${item.title}`,
          body: `${list.name} - due ${item.dueDate}`,
          href: `/hrms/checklists?id=${list._id}`,
        });
        await ctx.db.patch(item._id, { lastRemindedDate: today });
        reminded++;
      }
    }
    return { reminded };
  },
});

// ----------------------------------------------------------------- people

/**
 * Daily people moments: the things a good manager remembers and a busy one
 * forgets. Idempotent: each event is sent once per person per day (probation
 * nudges once per ten days), so a re-run is a no-op.
 *
 * Cron: 09:00 IST = 03:30 UTC, daily.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const PROBATION_DEFAULT_DAYS = 90;

/**
 * When someone's probation ends: HR's date, else 90 days from the joining
 * date HR set. null when HR set neither: the day the HR record was made is
 * not a joining date, so nothing is worked out from it.
 */
export function probationEndOf(e: Pick<Doc<"employees">, "probationEndDate" | "joiningDate">) {
  return e.probationEndDate ?? (e.joiningDate ? addDays(e.joiningDate, PROBATION_DEFAULT_DAYS) : null);
}
const PROBATION_LOOKAHEAD_DAYS = 7;
const PROBATION_NUDGE_EVERY_DAYS = 10;

function prettyDate(key: string) {
  return parseDateKey(key).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
}

/**
 * Who hears about a person's moments: their manager and HR. The person
 * themselves is left out: nobody needs a notification about their own
 * birthday.
 */
function watchersOf(employee: StaffRow, hr: Id<"employees">[]) {
  const ids = new Set<Id<"employees">>(hr);
  if (employee.managerId) ids.add(employee.managerId);
  ids.delete(employee._id);
  return Array.from(ids);
}

/** Recipients in `ids` who have NOT already received (kind, title) since `since`. */
async function freshRecipients(
  ctx: MutationCtx,
  staff: Map<Id<"employees">, StaffRow>,
  ids: Id<"employees">[],
  kind: string,
  title: string,
  since: number,
) {
  const fresh: Id<"employees">[] = [];
  for (const id of ids) {
    // Notifications belong to the account (see notifiedSince above).
    const userId = staff.get(id)?.userId;
    if (!userId) continue;
    const sent = await ctx.db
      .query("notifications")
      .withIndex("by_recipient_time", (q) =>
        q.eq("recipientId", userId).gte("createdAt", since),
      )
      .filter((q) =>
        q.and(q.eq(q.field("kind"), kind), q.eq(q.field("title"), title)),
      )
      .first();
    if (!sent) fresh.push(id);
  }
  return fresh;
}

export const dailyPeopleEvents = internalMutation({
  args: { date: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const date = args.date ?? indiaDate();
    const monthDay = date.slice(5); // "MM-DD"
    const year = Number(date.slice(0, 4));
    const dayStart = istDayStart(date);
    const horizon = addDays(date, PROBATION_LOOKAHEAD_DAYS);

    const line = await staffLine(ctx);
    const staff = new Map(line.map((e) => [e._id, e]));
    const employees = line.filter((e) => employedOn(e, date));
    const hr = await hrRecipients(ctx);

    let birthdays = 0;
    let anniversaries = 0;
    let probation = 0;

    for (const employee of employees) {
      const name = nameOf(employee.user);
      const href = `/hrms/people/${employee._id}`;
      const watchers = watchersOf(employee, hr);
      if (watchers.length === 0) continue;

      // ---- birthday
      if (employee.dateOfBirth && employee.dateOfBirth.slice(5) === monthDay) {
        const kind = "people.birthday";
        const title = `It's ${name}'s birthday today`;
        const fresh = await freshRecipients(
          ctx,
          staff,
          watchers,
          kind,
          title,
          dayStart,
        );
        if (fresh.length > 0) {
          await notifyMany(ctx, fresh, {
            kind,
            title,
            body: `${employee.user.designation ?? ""} · a quick wish goes a long way.`,
            href,
          });
          birthdays += 1;
        }
      }

      // ---- work anniversary. Only from a joining date HR set: the day the
      // HR record was made is not an anniversary.
      const joinedYear = Number(employee.joiningDate?.slice(0, 4));
      if (
        employee.joiningDate &&
        employee.joiningDate.slice(5) === monthDay &&
        joinedYear < year
      ) {
        const years = year - joinedYear;
        const kind = "people.anniversary";
        const title = `${name} completes ${years} ${years === 1 ? "year" : "years"} today`;
        const fresh = await freshRecipients(
          ctx,
          staff,
          watchers,
          kind,
          title,
          dayStart,
        );
        if (fresh.length > 0) {
          await notifyMany(ctx, fresh, {
            kind,
            title,
            body: `Joined on ${prettyDate(employee.joiningDate)} ${joinedYear}.`,
            href,
          });
          anniversaries += 1;
        }
      }

      // ---- probation ending
      const endDate = employee.status === "probation" ? probationEndOf(employee) : null;
      if (endDate) {
        if (endDate <= horizon) {
          const overdue = endDate < date;
          const kind = "people.probation_ending";
          const title = overdue
            ? `${name}'s probation ended on ${prettyDate(endDate)} and is still open`
            : `${name}'s probation ends on ${prettyDate(endDate)}`;
          const fresh = await freshRecipients(
            ctx,
            staff,
            watchers,
            kind,
            title,
            Date.now() - PROBATION_NUDGE_EVERY_DAYS * DAY_MS,
          );
          if (fresh.length > 0) {
            await notifyMany(ctx, fresh, {
              kind,
              title,
              body: overdue
                ? "Confirm them or extend the probation so their status is right."
                : "Decide whether to confirm or extend before the date passes.",
              href,
            });
            probation += 1;
          }
        }
      }
    }

    return { date, birthdays, anniversaries, probation };
  },
});

// ---------------------------------------------------------------- leaving

/**
 * The day after someone's last working day: notice period becomes resigned
 * and their login goes off (lib/hrms setLoginOff). Idempotent, and it never
 * touches a row without an exit date. Cron: 00:05 IST = 18:35 UTC, daily.
 */
export const processExits = internalMutation({
  args: { date: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const date = args.date ?? indiaDate();
    // People who left are no longer in staffLine, so this reads `employees`
    // directly, as hrEmployees.former does. Nothing else about people should.
    let processed = 0;
    for (const e of await ctx.db.query("employees").collect()) {
      if (!e.exitDate || e.exitDate >= date) continue;
      if (
        e.status !== "notice_period" &&
        e.status !== "resigned" &&
        e.status !== "terminated"
      )
        continue;
      const user = await ctx.db.get(e.userId);
      const servedNotice = e.status === "notice_period";
      const loginOn = !!user && user.isDeactivated !== true;
      if (!servedNotice && !loginOn) continue; // already done
      if (servedNotice) await ctx.db.patch(e._id, { status: "resigned" });
      await setLoginOff(ctx, e.userId, true);
      await logAudit(ctx, null, {
        action: "employee.exit_processed",
        entityTable: "employees",
        entityId: e._id,
        employeeId: e._id,
        summary: `Last working day ${e.exitDate} has passed for ${nameOf(user)}: ${[
          servedNotice ? "notice period closed as resigned" : null,
          loginOn ? "login switched off" : null,
        ]
          .filter(Boolean)
          .join(", ")}`,
      });
      processed += 1;
    }
    return { date, processed };
  },
});
