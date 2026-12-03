import { v } from "convex/values";
import { mutation, query, MutationCtx, QueryCtx } from "./_generated/server";
import { Doc, Id } from "./_generated/dataModel";
import {
  canViewEmployee,
  diffFields,
  displayPerson,
  logAudit,
  nameOf,
  readSettings,
  refuseOwn,
  requireRole,
  requireViewer,
  staffLine,
  staffOne,
  visibleEmployeeIds,
  writeSettings,
  type StaffRow,
  type Viewer,
} from "./lib/hrms";
import { atLeast, firstStage, leaveDecision } from "./lib/hrmsRole";
import { eachDay, indiaDate, isWeekend } from "./lib/hrDates";
import { isWorkingDayOn, resolveShift } from "./hrShifts";
import { halfDayValidator } from "./lib/hrValidators";
import { hrRecipients, notify, notifyMany } from "./lib/hrNotify";
import { markStale } from "./hrPayroll";

type Ctx = QueryCtx | MutationCtx;
type HalfDay = "first_half" | "second_half";

/** How many optional holidays a person may elect per year. */
export const OPTIONAL_HOLIDAY_CAP = 2;
const UNDO_WINDOW_MS = 15 * 60_000;
const LEAVES_HREF = "/hrms/leave";
const APPROVALS_HREF = "/hrms/leave?tab=approvals";
const COMPOFF_HREF = "/hrms/leave?tab=compoff";

function fullName(e: { user: StaffRow["user"] } | null | undefined) {
  return e ? nameOf(e.user) : "Unknown";
}

function round2(n: number) {
  return Math.round(n * 100) / 100;
}

/**
 * Quota accrued by the end of `month` (1–12) of `year` for a monthly-accruing
 * type. Past years are fully accrued, future years not at all, and the
 * current year defaults to this month.
 */
export function accruedToDate(quota: number, year: number, month?: number) {
  const today = indiaDate();
  const currentYear = Number(today.slice(0, 4));
  const m =
    month ??
    (year < currentYear ? 12 : year > currentYear ? 0 : Number(today.slice(5, 7)));
  return Math.min(quota, round2((quota * m) / 12));
}

function initialAllocation(type: Doc<"hrLeaveTypes">, year: number) {
  return type.accrueMonthly
    ? accruedToDate(type.annualQuota, year)
    : type.annualQuota;
}

// ------------------------------------------------------------- leave types

/** The leave types in use, by name: the order every screen lists them in. */
export async function activeLeaveTypes(ctx: Ctx) {
  return (await ctx.db.query("hrLeaveTypes").collect())
    .filter((t) => t.active)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export const listTypes = query({
  args: {},
  handler: async (ctx) => {
    await requireViewer(ctx);
    return await activeLeaveTypes(ctx);
  },
});

const typeFlags = {
  carryForward: v.optional(v.boolean()),
  maxCarryForward: v.optional(v.number()),
  accrueMonthly: v.optional(v.boolean()),
  creditBased: v.optional(v.boolean()),
  allowHalfDay: v.optional(v.boolean()),
};

export const createType = mutation({
  args: {
    name: v.string(),
    code: v.string(),
    annualQuota: v.number(),
    paid: v.boolean(),
    ...typeFlags,
  },
  handler: async (ctx, args) => {
    const viewer = await requireRole(ctx, "hr");
    const code = args.code.trim().toUpperCase();
    const existing = await ctx.db
      .query("hrLeaveTypes")
      .withIndex("by_code", (q) => q.eq("code", code))
      .unique();
    if (existing) throw new Error(`Leave type ${code} already exists.`);
    const id = await ctx.db.insert("hrLeaveTypes", {
      ...args,
      code,
      active: true,
    });
    await logAudit(ctx, viewer, {
      action: "leave.type.create",
      entityTable: "hrLeaveTypes",
      entityId: id,
      summary: `Added leave type ${args.name} (${code}), ${args.annualQuota}/yr`,
      after: { ...args, code },
    });
    return id;
  },
});

export const updateType = mutation({
  args: {
    leaveTypeId: v.id("hrLeaveTypes"),
    name: v.optional(v.string()),
    annualQuota: v.optional(v.number()),
    paid: v.optional(v.boolean()),
    ...typeFlags,
  },
  handler: async (ctx, { leaveTypeId, ...patch }) => {
    const viewer = await requireRole(ctx, "hr");
    const type = await ctx.db.get(leaveTypeId);
    if (!type) throw new Error("Unknown leave type.");
    const { before, after, changed } = diffFields(type, patch);
    if (changed.length === 0) return;
    await ctx.db.patch(leaveTypeId, patch);
    await logAudit(ctx, viewer, {
      action: "leave.type.update",
      entityTable: "hrLeaveTypes",
      entityId: leaveTypeId,
      summary: `Updated leave type ${type.name}`,
      before,
      after,
    });
  },
});

export const archiveType = mutation({
  args: { leaveTypeId: v.id("hrLeaveTypes") },
  handler: async (ctx, args) => {
    const viewer = await requireRole(ctx, "hr");
    const type = await ctx.db.get(args.leaveTypeId);
    await ctx.db.patch(args.leaveTypeId, { active: false });
    await logAudit(ctx, viewer, {
      action: "leave.type.archive",
      entityTable: "hrLeaveTypes",
      entityId: args.leaveTypeId,
      summary: `Archived leave type ${type?.name ?? ""}`.trim(),
    });
  },
});

// ---------------------------------------------------------------- balances

async function findBalance(
  ctx: Ctx,
  employeeId: Id<"employees">,
  leaveTypeId: Id<"hrLeaveTypes">,
  year: number,
) {
  return await ctx.db
    .query("hrLeaveBalances")
    .withIndex("by_employee_type_year", (q) =>
      q
        .eq("employeeId", employeeId)
        .eq("leaveTypeId", leaveTypeId)
        .eq("year", year),
    )
    .unique();
}

async function ensureBalance(
  ctx: MutationCtx,
  employeeId: Id<"employees">,
  leaveType: Doc<"hrLeaveTypes">,
  year: number,
): Promise<Doc<"hrLeaveBalances">> {
  const existing = await findBalance(ctx, employeeId, leaveType._id, year);
  if (existing) return existing;

  const id = await ctx.db.insert("hrLeaveBalances", {
    employeeId,
    leaveTypeId: leaveType._id,
    year,
    allocated: initialAllocation(leaveType, year),
    used: 0,
  });
  return (await ctx.db.get(id))!;
}

/** Read-only view of a balance; queries can't write, so unallocated types use the type's default. */
export async function readBalance(
  ctx: Ctx,
  employeeId: Id<"employees">,
  leaveType: Doc<"hrLeaveTypes">,
  year: number,
) {
  const row = await findBalance(ctx, employeeId, leaveType._id, year);
  const allocated = row?.allocated ?? initialAllocation(leaveType, year);
  const used = row?.used ?? 0;
  return {
    allocated,
    used,
    remaining: round2(allocated - used),
    carriedForward: row?.carriedForward ?? 0,
  };
}

export const myBalances = query({
  args: { year: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const year = args.year ?? Number(indiaDate().slice(0, 4));

    const types = await activeLeaveTypes(ctx);
    const requests = await ctx.db
      .query("hrLeaveRequests")
      .withIndex("by_employee", (q) => q.eq("employeeId", viewer._id))
      .collect();

    return await Promise.all(
      types.map(async (t) => {
        const balance = await readBalance(ctx, viewer._id, t, year);
        const pending = requests
          .filter(
            (r) =>
              r.leaveTypeId === t._id &&
              r.status === "pending" &&
              r.startDate.startsWith(String(year)),
          )
          .reduce((sum, r) => sum + r.days, 0);
        return {
          leaveTypeId: t._id,
          name: t.name,
          code: t.code,
          paid: t.paid,
          allowHalfDay: !!t.allowHalfDay,
          creditBased: !!t.creditBased,
          accrueMonthly: !!t.accrueMonthly,
          carryForward: !!t.carryForward,
          ...balance,
          pending: round2(pending),
        };
      }),
    );
  },
});

export const setAllocation = mutation({
  args: {
    employeeId: v.id("employees"),
    leaveTypeId: v.id("hrLeaveTypes"),
    year: v.number(),
    allocated: v.number(),
  },
  handler: async (ctx, args) => {
    const viewer = await requireRole(ctx, "hr");
    refuseOwn(viewer, args.employeeId, "leave balance");
    const leaveType = await ctx.db.get(args.leaveTypeId);
    if (!leaveType) throw new Error("Unknown leave type.");
    const balance = await ensureBalance(
      ctx,
      args.employeeId,
      leaveType,
      args.year,
    );
    await ctx.db.patch(balance._id, { allocated: args.allocated });
    await logAudit(ctx, viewer, {
      action: "leave.allocation.set",
      entityTable: "hrLeaveBalances",
      entityId: balance._id,
      employeeId: args.employeeId,
      summary: `Set ${leaveType.name} ${args.year} allocation to ${args.allocated}`,
      before: { allocated: balance.allocated },
      after: { allocated: args.allocated },
    });
  },
});

// ----------------------------------------------------------- calendar maths

async function holidaysBetween(ctx: Ctx, start: string, end: string) {
  const years = new Set<number>();
  for (let y = Number(start.slice(0, 4)); y <= Number(end.slice(0, 4)); y++)
    years.add(y);
  const lists = await Promise.all(
    [...years].map((year) =>
      ctx.db
        .query("hrHolidays")
        .withIndex("by_year", (q) => q.eq("year", year))
        .collect(),
    ),
  );
  return new Map(
    lists
      .flat()
      .filter((h) => !h.optional)
      .map((h) => [h.date, h.name]),
  );
}

/** Dates in the range that count as leave: the person's working days, not holidays. */
async function leaveDates(
  ctx: Ctx,
  start: string,
  end: string,
  employeeId?: Id<"employees">,
) {
  const holidays = await holidaysBetween(ctx, start, end);
  if (employeeId) {
    const elections = await ctx.db
      .query("hrHolidayElections")
      .withIndex("by_employee_year", (q) => q.eq("employeeId", employeeId))
      .collect();
    for (const election of elections) {
      const holiday = await ctx.db.get(election.holidayId);
      if (holiday && holiday.date >= start && holiday.date <= end)
        holidays.set(holiday.date, holiday.name);
    }
  }
  // Working days come from the person's shift (the HR record is read only for
  // it); Saturday and Sunday are off only when there is no person to ask.
  const employee = employeeId ? await ctx.db.get(employeeId) : null;
  const shift = employee ? await resolveShift(ctx, employee) : null;
  const working = (d: string) => (shift ? isWorkingDayOn(shift, d) : !isWeekend(d));
  const dates = eachDay(start, end).filter(
    (d) => working(d) && !holidays.has(d),
  );
  const skipped = eachDay(start, end)
    .filter((d) => holidays.has(d) && working(d))
    .map((d) => ({ date: d, name: holidays.get(d)! }));
  return { dates, holidays: skipped };
}

function leaveNote(type: Doc<"hrLeaveTypes"> | null, halfDay?: HalfDay) {
  const name = type?.name ?? "Leave";
  return halfDay
    ? `${name} (${halfDay === "first_half" ? "first" : "second"} half)`
    : name;
}

/**
 * Approved leave going on or off the calendar changes a draft run for the
 * months it spans: unpaid leave is unpaid days, and leave over a day marked
 * absent or short takes that cost away.
 * ponytail: also marks a draft when paid leave changes nothing (future days),
 * costing one needless regenerate; compare the days' rows if that bites.
 */
const markLeaveStale = (ctx: MutationCtx, request: Doc<"hrLeaveRequests">) =>
  markStale(ctx, (p) => p >= request.startDate.slice(0, 7) && p <= request.endDate.slice(0, 7));

/** Block out the calendar for an approved request. */
async function markLeave(
  ctx: MutationCtx,
  request: Doc<"hrLeaveRequests">,
  type: Doc<"hrLeaveTypes"> | null,
) {
  const { dates } = await leaveDates(
    ctx,
    request.startDate,
    request.endDate,
    request.employeeId,
  );
  const status = request.halfDay
    ? ("half_day" as const)
    : ("on_leave" as const);
  const note = leaveNote(type, request.halfDay);
  for (const date of dates) {
    const existing = await ctx.db
      .query("hrAttendance")
      .withIndex("by_employee_and_date", (q) =>
        q.eq("employeeId", request.employeeId).eq("date", date),
      )
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, {
        status,
        note,
        leaveRequestId: request._id,
        beforeLeave: { status: existing.status, note: existing.note },
      });
    } else {
      await ctx.db.insert("hrAttendance", {
        employeeId: request.employeeId,
        date,
        status,
        source: "manual",
        note,
        leaveRequestId: request._id,
      });
    }
  }
}

/** Reverse `markLeave`. Rows with real times go back to present; the rest go. */
async function unmarkLeave(
  ctx: MutationCtx,
  request: Doc<"hrLeaveRequests">,
  type: Doc<"hrLeaveTypes"> | null,
) {
  const note = leaveNote(type, request.halfDay);
  for (const date of eachDay(request.startDate, request.endDate)) {
    const row = await ctx.db
      .query("hrAttendance")
      .withIndex("by_employee_and_date", (q) =>
        q.eq("employeeId", request.employeeId).eq("date", date),
      )
      .unique();
    if (!row) continue;
    const ours =
      row.leaveRequestId === request._id ||
      (!row.leaveRequestId &&
        (row.status === "on_leave" || row.status === "half_day") &&
        (row.note === note ||
          (row.status === "on_leave" && row.source === "manual")));
    if (!ours) continue;
    if (row.beforeLeave && !row.checkInAt) {
      await ctx.db.patch(row._id, {
        ...row.beforeLeave,
        leaveRequestId: undefined,
        beforeLeave: undefined,
      });
    } else if (row.checkInAt) {
      await ctx.db.patch(row._id, {
        status: row.beforeLeave?.status === "half_day" ? "half_day" : "present",
        note: row.beforeLeave?.note,
        leaveRequestId: undefined,
        beforeLeave: undefined,
      });
    } else {
      await ctx.db.delete(row._id);
    }
  }
}

/** Colleagues in the same department with leave overlapping a range. */
async function overlappingTeammates(
  ctx: Ctx,
  line: StaffRow[],
  employee: Doc<"employees">,
  start: string,
  end: string,
  excludeRequestId?: Id<"hrLeaveRequests">,
) {
  if (!employee.departmentId) return [];
  const colleagues = line.filter(
    (e) => e.departmentId === employee.departmentId && e._id !== employee._id,
  );
  const types = new Map(
    (await ctx.db.query("hrLeaveTypes").collect()).map((t) => [t._id, t.name]),
  );

  const out: {
    employeeId: Id<"employees">;
    name: string;
    avatarUrl: string | null;
    requestId: Id<"hrLeaveRequests">;
    startDate: string;
    endDate: string;
    days: number;
    status: "approved" | "pending";
    leaveTypeName: string;
  }[] = [];
  for (const c of colleagues) {
    const requests = await ctx.db
      .query("hrLeaveRequests")
      .withIndex("by_employee", (q) => q.eq("employeeId", c._id))
      .collect();
    for (const r of requests) {
      if (r._id === excludeRequestId) continue;
      if (r.status !== "approved" && r.status !== "pending") continue;
      if (r.startDate > end || r.endDate < start) continue;
      out.push({
        employeeId: c._id,
        name: fullName(c),
        avatarUrl: c.user.avatarUrl ?? null,
        requestId: r._id,
        startDate: r.startDate,
        endDate: r.endDate,
        days: r.days,
        status: r.status,
        leaveTypeName: types.get(r.leaveTypeId) ?? "Leave",
      });
    }
  }
  return out.sort((a, b) => a.startDate.localeCompare(b.startDate));
}

/**
 * Everything the Apply dialog and the `apply` mutation need to agree on:
 * working days, balance after, hard errors and soft warnings, and who else
 * is off. One code path so the preview never promises what apply refuses.
 */
async function computeRequest(
  ctx: Ctx,
  employee: Doc<"employees">,
  args: {
    leaveTypeId: Id<"hrLeaveTypes">;
    startDate: string;
    endDate: string;
    halfDay?: HalfDay;
  },
) {
  const errors: string[] = [];
  const warnings: string[] = [];
  const type = await ctx.db.get(args.leaveTypeId);
  if (!type) errors.push("Pick a leave type.");

  if (args.endDate < args.startDate)
    errors.push("The end date cannot be before the start date.");
  else if (args.startDate.slice(0, 4) !== args.endDate.slice(0, 4))
    errors.push("Leave cannot run into a new year. Make one request up to 31 December and another from 1 January.");
  const { dates, holidays } = await leaveDates(
    ctx,
    args.startDate,
    args.endDate < args.startDate ? args.startDate : args.endDate,
    employee._id,
  );

  let days = dates.length;
  if (args.halfDay) {
    if (type && !type.allowHalfDay)
      errors.push(`${type.name} cannot be taken as a half day.`);
    if (args.startDate !== args.endDate)
      errors.push("A half day is a single day.");
    days = dates.length > 0 ? 0.5 : 0;
  }
  if (days === 0 && args.endDate >= args.startDate) {
    errors.push("That range contains no working days.");
  }

  const own = await ctx.db
    .query("hrLeaveRequests")
    .withIndex("by_employee", (q) => q.eq("employeeId", employee._id))
    .collect();
  const clash = own.find(
    (r) =>
      (r.status === "pending" || r.status === "approved") &&
      r.startDate <= args.endDate &&
      r.endDate >= args.startDate,
  );
  if (clash)
    errors.push(
      `This overlaps your ${clash.startDate} – ${clash.endDate} request.`,
    );

  const year = Number(args.startDate.slice(0, 4));
  const balance = type
    ? await readBalance(ctx, employee._id, type, year)
    : { allocated: 0, used: 0, remaining: 0, carriedForward: 0 };
  const after = round2(balance.remaining - days);
  if (type && days > 0 && after < 0) {
    errors.push(
      `Only ${balance.remaining} day${balance.remaining === 1 ? "" : "s"} of ${type.name} left.`,
    );
  }
  const pendingDays = own
    .filter(
      (r) =>
        r.status === "pending" &&
        r.leaveTypeId === args.leaveTypeId &&
        r.startDate.startsWith(String(year)),
    )
    .reduce((s, r) => s + r.days, 0);
  if (pendingDays > 0 && after - pendingDays < 0) {
    warnings.push(
      `${pendingDays} day${pendingDays === 1 ? "" : "s"} already pending would take this below zero.`,
    );
  }
  if (args.startDate < indiaDate())
    warnings.push("This starts in the past.");
  if (holidays.length > 0) {
    warnings.push(
      `${holidays.map((h) => h.name).join(", ")} ${holidays.length === 1 ? "is" : "are"} a holiday and not counted.`,
    );
  }

  const teammates = await overlappingTeammates(
    ctx,
    await staffLine(ctx),
    employee,
    args.startDate,
    args.endDate,
  );

  return {
    type,
    dates,
    days,
    holidays,
    balance,
    after,
    errors,
    warnings,
    teammates,
  };
}

/** Live numbers for the Apply dialog as the dates change. */
export const previewRequest = query({
  args: {
    leaveTypeId: v.id("hrLeaveTypes"),
    startDate: v.string(),
    endDate: v.string(),
    halfDay: v.optional(halfDayValidator),
  },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const result = await computeRequest(ctx, viewer, args);
    return {
      ok: result.errors.length === 0,
      days: result.days,
      workingDates: result.dates,
      holidays: result.holidays,
      balance: result.balance,
      after: result.after,
      errors: result.errors,
      warnings: result.warnings,
      teammates: result.teammates,
      allowHalfDay: !!result.type?.allowHalfDay,
    };
  },
});

// ---------------------------------------------------------------- requests

export const myRequests = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireViewer(ctx);
    const requests = await ctx.db
      .query("hrLeaveRequests")
      .withIndex("by_employee", (q) => q.eq("employeeId", viewer._id))
      .order("desc")
      .collect();
    // No viewer: nobody undoes a decision on their own request from here.
    return await decorateRequests(ctx, requests);
  },
});

/** Requests awaiting my decision, plus my team's history. */
export const teamRequests = query({
  args: { status: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    if (!atLeast(viewer.role, "manager")) return [];

    const scope = await visibleEmployeeIds(ctx, viewer);
    let requests = await ctx.db.query("hrLeaveRequests").order("desc").collect();

    requests = requests.filter(
      (r) =>
        (scope === "all" || scope.includes(r.employeeId)) &&
        r.employeeId !== viewer._id,
    );
    if (args.status) {
      requests = requests.filter((r) => r.status === args.status);
    }
    const isHR = atLeast(viewer.role, "hr");
    const managerOf = new Map((await staffLine(ctx)).map((e) => [e._id, e.managerId]));
    return (await decorateRequests(ctx, requests, { conflicts: true, viewer })).map((r) => {
      const pending = r.status === "pending";
      const managerId = managerOf.get(r.employeeId);
      const viewerIsManager = managerId === viewer._id;
      return {
        ...r,
        // The viewer is this person's reporting manager now: their yes tells
        // HR and the super admins (decide).
        viewerIsManager,
        // HR settles a request at any step; the manager only while it is with them.
        canDecide: pending && (isHR || r.stage !== "hr"),
        // Waiting for this viewer: with HR, HR's; with the reporting manager,
        // theirs, or HR's when the person has nobody to report to.
        myTurn: pending && (r.stage === "hr" ? isHR : viewerIsManager || (isHR && !managerId)),
      };
    });
  },
});

/** How many approvals leave needs: 2 is the reporting manager then HR, 1 is the manager alone. */
async function approvalSteps(ctx: Ctx): Promise<1 | 2> {
  return (await readSettings(ctx))?.leaveApprovalSteps === 2 ? 2 : 1;
}

export const approval = query({
  args: {},
  handler: async (ctx) => {
    await requireViewer(ctx);
    return { steps: await approvalSteps(ctx) };
  },
});

export const setApprovalSteps = mutation({
  args: { steps: v.union(v.literal(1), v.literal(2)) },
  handler: async (ctx, { steps }) => {
    const viewer = await requireRole(ctx, "hr");
    const before = await approvalSteps(ctx);
    if (before === steps) return;
    await writeSettings(ctx, { leaveApprovalSteps: steps });
    await logAudit(ctx, viewer, {
      action: "leave.approvalSteps",
      entityTable: "hrSettings",
      entityId: "leaveApprovalSteps",
      summary: steps === 2 ? "Leave now needs the reporting manager, then HR" : "Leave now needs the reporting manager only",
      before: { steps: before },
      after: { steps },
    });
  },
});

/** Is this person away on approved full-day leave on `date`? A half day is not away. */
async function onLeave(ctx: Ctx, employeeId: Id<"employees">, date: string) {
  const requests = await ctx.db
    .query("hrLeaveRequests")
    .withIndex("by_employee", (q) => q.eq("employeeId", employeeId))
    .collect();
  return requests.some((r) => r.status === "approved" && !r.halfDay && r.startDate <= date && date <= r.endDate);
}

/**
 * What `viewer` may undo on this request now, within 15 minutes: the manager
 * their own forward while it waits with HR, the approver or HR a decision.
 * undoDecision and the Undo flag both ask here.
 */
function undoRule(
  r: Doc<"hrLeaveRequests">,
  viewer: Pick<Viewer, "_id" | "role">,
  now: number,
): { undo: "forward" | "decision" } | { error: string } {
  const late = "The undo window has passed. Ask HR to adjust it.";
  if (r.status === "pending" && r.stage === "hr" && r.managerApprovedBy === viewer._id) {
    return r.managerApprovedAt && now - r.managerApprovedAt <= UNDO_WINDOW_MS ? { undo: "forward" } : { error: late };
  }
  if (r.status !== "approved" && r.status !== "rejected") return { error: "Only a decided request can be undone." };
  if (r.employeeId === viewer._id) return { error: "Someone else has to undo a decision on your own request." };
  if (r.approverId !== viewer._id && !atLeast(viewer.role, "hr")) return { error: "Only the approver or HR can undo this." };
  if (!r.decidedAt || now - r.decidedAt > UNDO_WINDOW_MS) return { error: late };
  return { undo: "decision" };
}

async function decorateRequests(
  ctx: QueryCtx,
  requests: Doc<"hrLeaveRequests">[],
  // canUndo is for this viewer; without one it is false.
  options: { conflicts?: boolean; viewer?: Viewer } = {},
) {
  const line = await staffLine(ctx);
  const staff = new Map(line.map((e) => [e._id, e]));
  const now = Date.now();
  return await Promise.all(
    requests.map(async (r) => {
      const employee = staff.get(r.employeeId) ?? null;
      const person = await displayPerson(ctx, staff, r.employeeId);
      const type = await ctx.db.get(r.leaveTypeId);
      // Conflicts only matter while a decision is still open.
      const conflicts =
        options.conflicts && employee && r.status === "pending"
          ? await overlappingTeammates(
              ctx,
              line,
              employee,
              r.startDate,
              r.endDate,
              r._id,
            )
          : [];
      return {
        ...r,
        employeeName: person.name,
        employeeAvatar: person.avatarUrl,
        leaveTypeName: type?.name ?? "Leave",
        leaveTypeCode: type?.code ?? "",
        approverName: r.approverId ? (await displayPerson(ctx, staff, r.approverId)).name : null,
        // Legacy rows without a stage read as waiting for the manager.
        stage: r.stage ?? ("manager" as const),
        managerApprovedName: r.managerApprovedBy ? (await displayPerson(ctx, staff, r.managerApprovedBy)).name : null,
        canUndo: !!options.viewer && "undo" in undoRule(r, options.viewer, now),
        conflicts,
      };
    }),
  );
}

export const apply = mutation({
  args: {
    leaveTypeId: v.id("hrLeaveTypes"),
    startDate: v.string(),
    endDate: v.string(),
    reason: v.string(),
    halfDay: v.optional(halfDayValidator),
  },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const result = await computeRequest(ctx, viewer, args);
    if (result.errors.length > 0) throw new Error(result.errors[0]);
    const leaveType = result.type!;
    const year = Number(args.startDate.slice(0, 4));
    await ensureBalance(ctx, viewer._id, leaveType, year);

    // With the reporting manager first; straight to HR when there is none or
    // they are on leave today, so a request never waits on someone away.
    const managerAway = viewer.managerId
      ? await onLeave(ctx, viewer.managerId, indiaDate())
      : false;
    const stage = firstStage(!!viewer.managerId, managerAway);
    const id = await ctx.db.insert("hrLeaveRequests", {
      employeeId: viewer._id,
      leaveTypeId: args.leaveTypeId,
      startDate: args.startDate,
      endDate: args.endDate,
      days: result.days,
      reason: args.reason,
      status: "pending",
      stage,
      halfDay: args.halfDay,
      appliedAt: Date.now(),
    });

    const span =
      args.startDate === args.endDate
        ? args.startDate
        : `${args.startDate} – ${args.endDate}`;
    await logAudit(ctx, viewer, {
      action: "leave.apply",
      entityTable: "hrLeaveRequests",
      entityId: id,
      employeeId: viewer._id,
      summary: `Applied for ${result.days} day${result.days === 1 ? "" : "s"} of ${leaveType.name} (${span})`,
    });
    // Whoever has to act hears now: the reporting manager, or HR and the
    // super admins when it starts with them. They hear again when the manager
    // approves (decide).
    const recipients =
      stage === "manager" && viewer.managerId ? [viewer.managerId] : await hrRecipients(ctx);
    await notifyMany(ctx, recipients, {
      actorId: viewer._id,
      kind: "leave.requested",
      title: `${fullName(viewer)} requested ${result.days} day${result.days === 1 ? "" : "s"} of ${leaveType.name}`,
      body: `${span}${args.reason ? ` · ${args.reason}` : ""}`,
      href: APPROVALS_HREF,
    });
    return id;
  },
});

/** HR and the super admins, less the person asking and whoever acted. */
async function hrOthers(ctx: MutationCtx, request: Doc<"hrLeaveRequests">, actorId: Id<"employees">) {
  return (await hrRecipients(ctx)).filter((id) => id !== request.employeeId && id !== actorId);
}

export const decide = mutation({
  args: {
    requestId: v.id("hrLeaveRequests"),
    approve: v.boolean(),
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const request = await ctx.db.get(args.requestId);
    if (!request) throw new Error("Request not found.");
    if (request.status !== "pending") {
      throw new Error("This request has already been decided.");
    }

    const employee = await staffOne(ctx, request.employeeId);
    const verdict = leaveDecision({
      stage: request.stage ?? "manager",
      steps: await approvalSteps(ctx),
      isManager: employee?.managerId === viewer._id,
      isHR: atLeast(viewer.role, "hr"),
      approve: args.approve,
    });
    if ("error" in verdict) throw new Error(verdict.error);
    if (request.employeeId === viewer._id) {
      throw new Error("You cannot approve your own leave.");
    }

    if (verdict.outcome === "forward") {
      // The manager's yes: the request goes on to HR, still pending.
      await ctx.db.patch(args.requestId, {
        stage: "hr",
        managerApprovedBy: viewer._id,
        managerApprovedAt: Date.now(),
        managerNote: args.note,
      });
      const type = await ctx.db.get(request.leaveTypeId);
      const dates =
        request.startDate === request.endDate ? request.startDate : `${request.startDate} – ${request.endDate}`;
      await logAudit(ctx, viewer, {
        action: "leave.forward",
        entityTable: "hrLeaveRequests",
        entityId: args.requestId,
        employeeId: request.employeeId,
        summary: `Approved ${fullName(employee)}'s ${type?.name ?? "leave"} (${dates}) as reporting manager; it is with HR now`,
      });
      // A requester who is HR hears below as the requester, not as an approver.
      const hr = (await hrRecipients(ctx)).filter((id) => id !== request.employeeId);
      await notifyMany(ctx, hr, {
        actorId: viewer._id,
        kind: "leave.requested",
        title: `${fullName(employee)}'s ${type?.name ?? "leave"} needs HR approval`,
        body: `${dates} · approved by ${fullName(viewer)}`,
        href: APPROVALS_HREF,
      });
      await notify(ctx, {
        recipientId: request.employeeId,
        actorId: viewer._id,
        kind: "leave.decided",
        title: `Your ${type?.name ?? "leave"} for ${dates} was approved by ${fullName(viewer)} and is with HR now`,
        body: args.note,
        href: LEAVES_HREF,
      });
      return;
    }

    await ctx.db.patch(args.requestId, {
      status: args.approve ? "approved" : "rejected",
      approverId: viewer._id,
      decidedAt: Date.now(),
      decisionNote: args.note,
    });

    const leaveType = await ctx.db.get(request.leaveTypeId);
    if (args.approve) {
      // Draw down the balance and block out the calendar.
      const year = Number(request.startDate.slice(0, 4));
      if (leaveType) {
        const balance = await ensureBalance(
          ctx,
          request.employeeId,
          leaveType,
          year,
        );
        if (balance.allocated - balance.used < request.days)
          throw new Error(
            "The available leave balance has changed. Review the request before approving.",
          );
        await ctx.db.patch(balance._id, {
          used: round2(balance.used + request.days),
        });
      }
      await markLeave(ctx, request, leaveType);
      await markLeaveStale(ctx, request);
    }

    const span =
      request.startDate === request.endDate
        ? request.startDate
        : `${request.startDate} – ${request.endDate}`;
    await logAudit(ctx, viewer, {
      action: args.approve ? "leave.approve" : "leave.reject",
      entityTable: "hrLeaveRequests",
      entityId: args.requestId,
      employeeId: request.employeeId,
      summary: `${args.approve ? "Approved" : "Rejected"} ${fullName(employee)}'s ${leaveType?.name ?? "leave"} (${span})${
        args.note ? ` — ${args.note}` : ""
      }`,
    });
    await notify(ctx, {
      recipientId: request.employeeId,
      actorId: viewer._id,
      kind: "leave.decided",
      title: `Your ${leaveType?.name ?? "leave"} for ${span} was ${args.approve ? "approved" : "rejected"}`,
      body: args.note,
      href: LEAVES_HREF,
    });
    // A reporting manager's approval settles it in one click; HR and the
    // super admins are told, so they know who is off. That holds whatever the
    // manager's own role: a super admin or HR person can manage people too.
    if (args.approve && employee?.managerId === viewer._id) {
      await notifyMany(
        ctx,
        await hrOthers(ctx, request, viewer._id),
        {
          actorId: viewer._id,
          kind: "leave.approved_by_manager",
          title: `${fullName(viewer)} approved ${fullName(employee)}'s ${leaveType?.name ?? "leave"}`,
          body: `${span}${args.note ? ` · ${args.note}` : ""}`,
          href: APPROVALS_HREF,
        },
      );
    }
  },
});

/**
 * Reverse a decision made in the last 15 minutes, so approvers can act fast
 * and fix a slip without asking HR. Restores the balance and clears the
 * calendar rows the approval created.
 */
export const undoDecision = mutation({
  args: { requestId: v.id("hrLeaveRequests") },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const request = await ctx.db.get(args.requestId);
    if (!request) throw new Error("Request not found.");
    const rule = undoRule(request, viewer, Date.now());
    if ("error" in rule) throw new Error(rule.error);
    if (rule.undo === "forward") {
      await ctx.db.patch(args.requestId, {
        stage: "manager",
        managerApprovedBy: undefined,
        managerApprovedAt: undefined,
        managerNote: undefined,
      });
      await logAudit(ctx, viewer, {
        action: "leave.undo",
        entityTable: "hrLeaveRequests",
        entityId: args.requestId,
        employeeId: request.employeeId,
        summary: "Took back the reporting manager's approval before HR decided",
      });
      const type = await ctx.db.get(request.leaveTypeId);
      const dates =
        request.startDate === request.endDate ? request.startDate : `${request.startDate} – ${request.endDate}`;
      await notify(ctx, {
        recipientId: request.employeeId,
        actorId: viewer._id,
        kind: "leave.decided",
        title: `Your ${type?.name ?? "leave"} for ${dates} is back with your reporting manager`,
        href: LEAVES_HREF,
      });
      return;
    }

    const leaveType = await ctx.db.get(request.leaveTypeId);
    if (request.status === "approved") {
      const year = Number(request.startDate.slice(0, 4));
      if (leaveType) {
        const balance = await ensureBalance(
          ctx,
          request.employeeId,
          leaveType,
          year,
        );
        await ctx.db.patch(balance._id, {
          used: Math.max(0, round2(balance.used - request.days)),
        });
      }
      await unmarkLeave(ctx, request, leaveType);
      await markLeaveStale(ctx, request);
    }

    const wasApproved = request.status === "approved";
    await ctx.db.patch(args.requestId, {
      status: "pending",
      approverId: undefined,
      decidedAt: undefined,
      decisionNote: undefined,
    });
    await logAudit(ctx, viewer, {
      action: "leave.undo",
      entityTable: "hrLeaveRequests",
      entityId: args.requestId,
      employeeId: request.employeeId,
      summary: `Reopened a ${wasApproved ? "approved" : "rejected"} ${leaveType?.name ?? "leave"} request`,
    });
    await notify(ctx, {
      recipientId: request.employeeId,
      actorId: viewer._id,
      kind: "leave.decided",
      title: `The decision on your ${leaveType?.name ?? "leave"} request was reopened`,
      href: LEAVES_HREF,
    });
    // HR and the super admins were told about a reporting manager's approval
    // (decide); tell them it was taken back. The line is read as it is now:
    // the undo window is 15 minutes, so it is the line the approval went up.
    const employee = await staffOne(ctx, request.employeeId);
    if (wasApproved && request.approverId && employee?.managerId === request.approverId) {
      const span =
        request.startDate === request.endDate ? request.startDate : `${request.startDate} – ${request.endDate}`;
      await notifyMany(ctx, await hrOthers(ctx, request, viewer._id), {
        actorId: viewer._id,
        kind: "leave.approval_taken_back",
        title: `${fullName(viewer)} took back the approval of ${fullName(employee)}'s ${leaveType?.name ?? "leave"}`,
        body: `${span} · it is waiting for a decision again`,
        href: APPROVALS_HREF,
      });
    }
  },
});

export const cancel = mutation({
  args: { requestId: v.id("hrLeaveRequests") },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const request = await ctx.db.get(args.requestId);
    if (!request) throw new Error("Request not found.");
    if (request.employeeId !== viewer._id && !atLeast(viewer.role, "hr")) {
      throw new Error("You can only cancel your own requests.");
    }
    if (request.status === "cancelled") return;

    const leaveType = await ctx.db.get(request.leaveTypeId);
    if (request.status === "approved") {
      const year = Number(request.startDate.slice(0, 4));
      const balance = await findBalance(
        ctx,
        request.employeeId,
        request.leaveTypeId,
        year,
      );
      if (balance) {
        await ctx.db.patch(balance._id, {
          used: Math.max(0, round2(balance.used - request.days)),
        });
      }
      await unmarkLeave(ctx, request, leaveType);
      await markLeaveStale(ctx, request);
    }

    const wasApproved = request.status === "approved";
    await ctx.db.patch(args.requestId, { status: "cancelled" });
    await logAudit(ctx, viewer, {
      action: "leave.cancel",
      entityTable: "hrLeaveRequests",
      entityId: args.requestId,
      employeeId: request.employeeId,
      summary: `Cancelled ${wasApproved ? "an approved" : "a"} ${leaveType?.name ?? "leave"} request (${request.startDate} – ${request.endDate})`,
    });
    // An approver should hear when leave they signed off is cancelled.
    if (wasApproved && request.approverId) {
      await notify(ctx, {
        recipientId: request.approverId,
        actorId: viewer._id,
        kind: "leave.cancelled",
        title: `${fullName(viewer)} cancelled approved ${leaveType?.name ?? "leave"}`,
        body: `${request.startDate} – ${request.endDate}`,
        href: APPROVALS_HREF,
      });
    }
  },
});

/** Who is off over the next fortnight, shown on the dashboard. */
export const upcoming = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireViewer(ctx);
    const today = indiaDate();
    const requests = await ctx.db
      .query("hrLeaveRequests")
      .withIndex("by_status", (q) => q.eq("status", "approved"))
      .collect();

    const soon = requests
      .filter((r) => r.endDate >= today)
      .sort((a, b) => a.startDate.localeCompare(b.startDate))
      .slice(0, 8);
    // Why someone is off is for them, their reporting manager and HR only.
    return await Promise.all(
      (await decorateRequests(ctx, soon, { viewer })).map(async (r) =>
        (await canViewEmployee(ctx, viewer, r.employeeId))
          ? r
          : { ...r, reason: "", decisionNote: undefined, managerNote: undefined },
      ),
    );
  },
});

/**
 * Per-day roster of who is off. Managers and HR see their scope; everyone
 * also sees their own department, since that is who covers for them.
 */
export const teamCalendar = query({
  args: {
    start: v.string(),
    end: v.string(),
    departmentId: v.optional(v.id("hrDepartments")),
  },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const dates = eachDay(args.start, args.end);
    if (dates.length === 0 || dates.length > 42) {
      throw new Error("Pick a range of up to six weeks.");
    }
    const scope = await visibleEmployeeIds(ctx, viewer);
    const employees = (await staffLine(ctx)).filter(
      (e) =>
        (scope === "all" ||
          scope.includes(e._id) ||
          (!!viewer.departmentId && e.departmentId === viewer.departmentId)) &&
        (!args.departmentId || e.departmentId === args.departmentId) &&
        e.status !== "resigned" &&
        e.status !== "terminated",
    );
    const byId = new Map(employees.map((e) => [e._id, e]));
    const types = new Map(
      (await ctx.db.query("hrLeaveTypes").collect()).map((t) => [t._id, t.name]),
    );
    const holidays = await holidaysBetween(ctx, args.start, args.end);

    const [approved, pending] = await Promise.all([
      ctx.db
        .query("hrLeaveRequests")
        .withIndex("by_status", (q) => q.eq("status", "approved"))
        .collect(),
      ctx.db
        .query("hrLeaveRequests")
        .withIndex("by_status", (q) => q.eq("status", "pending"))
        .collect(),
    ]);
    const relevant = [...approved, ...pending].filter(
      (r) =>
        byId.has(r.employeeId) &&
        r.startDate <= args.end &&
        r.endDate >= args.start,
    );

    const days = dates.map((date) => {
      const people = relevant
        .filter((r) => r.startDate <= date && r.endDate >= date)
        .map((r) => {
          const e = byId.get(r.employeeId)!;
          return {
            employeeId: e._id,
            name: fullName(e),
            avatarUrl: e.user.avatarUrl ?? null,
            status: r.status as "approved" | "pending",
            leaveTypeName: types.get(r.leaveTypeId) ?? "Leave",
            halfDay: r.halfDay ?? null,
            requestId: r._id,
            startDate: r.startDate,
            endDate: r.endDate,
          };
        })
        .sort((a, b) =>
          a.status === b.status
            ? a.name.localeCompare(b.name)
            : a.status === "approved"
              ? -1
              : 1,
        );
      return {
        date,
        isWeekend: isWeekend(date),
        holidayName: holidays.get(date) ?? null,
        people,
      };
    });

    return { days, headcount: employees.length };
  },
});

// ---------------------------------------------------------------- comp-off

async function decorateCredits(ctx: QueryCtx, rows: Doc<"hrLeaveCredits">[]) {
  const staff = new Map((await staffLine(ctx)).map((e) => [e._id, e]));
  return await Promise.all(
    rows.map(async (c) => {
      const person = await displayPerson(ctx, staff, c.employeeId);
      const type = await ctx.db.get(c.leaveTypeId);
      return {
        ...c,
        employeeName: person.name,
        employeeAvatar: person.avatarUrl,
        leaveTypeName: type?.name ?? "Leave",
        grantedByName: c.grantedBy ? (await displayPerson(ctx, staff, c.grantedBy)).name : null,
      };
    }),
  );
}

export const myCredits = query({
  args: { year: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const year = args.year ?? Number(indiaDate().slice(0, 4));
    const rows = await ctx.db
      .query("hrLeaveCredits")
      .withIndex("by_employee_year", (q) =>
        q.eq("employeeId", viewer._id).eq("year", year),
      )
      .collect();
    rows.sort((a, b) => b.createdAt - a.createdAt);
    return await decorateCredits(ctx, rows);
  },
});

/** Credit requests awaiting the viewer (reports for managers, all for HR). */
export const pendingCredits = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireViewer(ctx);
    if (!atLeast(viewer.role, "manager")) return [];
    const scope = await visibleEmployeeIds(ctx, viewer);
    // Only people still on staff: a claim from someone who left cannot be decided.
    const onStaff = new Set((await staffLine(ctx)).map((e) => e._id));
    const rows = (
      await ctx.db
        .query("hrLeaveCredits")
        .withIndex("by_status", (q) => q.eq("status", "pending"))
        .collect()
    ).filter(
      (c) =>
        c.employeeId !== viewer._id &&
        onStaff.has(c.employeeId) &&
        (scope === "all" || scope.includes(c.employeeId)),
    );
    rows.sort((a, b) => a.createdAt - b.createdAt);
    return await decorateCredits(ctx, rows);
  },
});

export const requestCredit = mutation({
  args: {
    leaveTypeId: v.id("hrLeaveTypes"),
    workedOn: v.string(),
    days: v.number(),
    reason: v.string(),
  },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const type = await ctx.db.get(args.leaveTypeId);
    if (!type || !type.active) throw new Error("Unknown leave type.");
    if (!type.creditBased) throw new Error(`${type.name} is not credit-based.`);
    if (
      args.days !== 0.5 &&
      args.days !== 1 &&
      args.days !== 1.5 &&
      args.days !== 2
    ) {
      throw new Error(
        "Credits come in half-day steps, up to two days per request.",
      );
    }
    if (args.workedOn > indiaDate()) {
      throw new Error("You can only claim a day you have already worked.");
    }
    const reason = args.reason.trim();
    if (!reason) throw new Error("Say what you worked on.");

    const year = Number(args.workedOn.slice(0, 4));
    const existing = await ctx.db
      .query("hrLeaveCredits")
      .withIndex("by_employee_year", (q) =>
        q.eq("employeeId", viewer._id).eq("year", year),
      )
      .collect();
    if (
      existing.some(
        (c) => c.workedOn === args.workedOn && c.status !== "rejected",
      )
    ) {
      throw new Error("You already claimed that day.");
    }

    const id = await ctx.db.insert("hrLeaveCredits", {
      employeeId: viewer._id,
      leaveTypeId: args.leaveTypeId,
      year,
      days: args.days,
      reason,
      workedOn: args.workedOn,
      status: "pending",
      createdAt: Date.now(),
    });
    await logAudit(ctx, viewer, {
      action: "leave.credit.request",
      entityTable: "hrLeaveCredits",
      entityId: id,
      employeeId: viewer._id,
      summary: `Claimed ${args.days} day${args.days === 1 ? "" : "s"} of ${type.name} for ${args.workedOn}`,
    });
    const recipients = viewer.managerId
      ? [viewer.managerId]
      : await hrRecipients(ctx);
    await notifyMany(ctx, recipients, {
      actorId: viewer._id,
      kind: "leave.credit.requested",
      title: `${fullName(viewer)} claimed ${args.days} day${args.days === 1 ? "" : "s"} of ${type.name}`,
      body: `Worked on ${args.workedOn} · ${reason}`,
      href: COMPOFF_HREF,
    });
    return id;
  },
});

export const decideCredit = mutation({
  args: {
    creditId: v.id("hrLeaveCredits"),
    approve: v.boolean(),
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const credit = await ctx.db.get(args.creditId);
    if (!credit) throw new Error("Credit request not found.");
    if (credit.status !== "pending") throw new Error("Already decided.");
    const employee = await staffOne(ctx, credit.employeeId);
    if (!employee) throw new Error("Employee not found.");
    if (credit.employeeId === viewer._id)
      throw new Error("You cannot approve your own credit.");
    if (employee.managerId !== viewer._id && !atLeast(viewer.role, "hr")) {
      throw new Error("Only the reporting manager or HR can decide this.");
    }
    const type = await ctx.db.get(credit.leaveTypeId);

    await ctx.db.patch(args.creditId, {
      status: args.approve ? "approved" : "rejected",
      grantedBy: viewer._id,
      decidedAt: Date.now(),
      decisionNote: args.note?.trim() || undefined,
    });
    if (args.approve && type) {
      const balance = await ensureBalance(
        ctx,
        credit.employeeId,
        type,
        credit.year,
      );
      await ctx.db.patch(balance._id, {
        allocated: round2(balance.allocated + credit.days),
      });
    }
    await logAudit(ctx, viewer, {
      action: args.approve ? "leave.credit.approve" : "leave.credit.reject",
      entityTable: "hrLeaveCredits",
      entityId: args.creditId,
      employeeId: credit.employeeId,
      summary: `${args.approve ? "Granted" : "Declined"} ${credit.days} day${credit.days === 1 ? "" : "s"} of ${type?.name ?? "credit"} to ${fullName(employee)}`,
    });
    await notify(ctx, {
      recipientId: credit.employeeId,
      actorId: viewer._id,
      kind: "leave.credit.decided",
      title: `Your ${type?.name ?? "credit"} claim for ${credit.workedOn ?? "a worked day"} was ${args.approve ? "granted" : "declined"}`,
      body: args.note?.trim() || undefined,
      href: COMPOFF_HREF,
    });
  },
});

// ---------------------------------------------------------------- holidays

export const listHolidays = query({
  args: { year: v.optional(v.number()) },
  handler: async (ctx, args) => {
    await requireViewer(ctx);
    const year = args.year ?? Number(indiaDate().slice(0, 4));
    return (
      await ctx.db
        .query("hrHolidays")
        .withIndex("by_year", (q) => q.eq("year", year))
        .collect()
    ).sort((a, b) => a.date.localeCompare(b.date));
  },
});

export const addHoliday = mutation({
  args: {
    name: v.string(),
    date: v.string(),
    optional: v.boolean(),
  },
  handler: async (ctx, args) => {
    const viewer = await requireRole(ctx, "hr");
    const id = await ctx.db.insert("hrHolidays", {
      ...args,
      year: Number(args.date.slice(0, 4)),
    });
    await logAudit(ctx, viewer, {
      action: "holiday.add",
      entityTable: "hrHolidays",
      entityId: id,
      summary: `Added ${args.optional ? "optional " : ""}holiday ${args.name} on ${args.date}`,
    });
    return id;
  },
});

export const removeHoliday = mutation({
  args: { holidayId: v.id("hrHolidays") },
  handler: async (ctx, args) => {
    const viewer = await requireRole(ctx, "hr");
    const holiday = await ctx.db.get(args.holidayId);
    for (const election of await ctx.db
      .query("hrHolidayElections")
      .withIndex("by_holiday", (q) => q.eq("holidayId", args.holidayId))
      .collect()) {
      await ctx.db.delete(election._id);
    }
    await ctx.db.delete(args.holidayId);
    if (holiday) {
      await logAudit(ctx, viewer, {
        action: "holiday.remove",
        entityTable: "hrHolidays",
        entityId: args.holidayId,
        summary: `Removed holiday ${holiday.name} (${holiday.date})`,
      });
    }
  },
});

/** The year's holidays with the viewer's optional-holiday picks marked. */
export const myHolidayElections = query({
  args: { year: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const year = args.year ?? Number(indiaDate().slice(0, 4));
    const [holidays, elections] = await Promise.all([
      ctx.db
        .query("hrHolidays")
        .withIndex("by_year", (q) => q.eq("year", year))
        .collect(),
      ctx.db
        .query("hrHolidayElections")
        .withIndex("by_employee_year", (q) =>
          q.eq("employeeId", viewer._id).eq("year", year),
        )
        .collect(),
    ]);
    const elected = new Set(elections.map((e) => e.holidayId));
    const today = indiaDate();
    return {
      year,
      cap: OPTIONAL_HOLIDAY_CAP,
      used: elected.size,
      holidays: holidays
        .sort((a, b) => a.date.localeCompare(b.date))
        .map((h) => ({
          ...h,
          elected: elected.has(h._id),
          past: h.date < today,
        })),
    };
  },
});

export const electHoliday = mutation({
  args: { holidayId: v.id("hrHolidays") },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const holiday = await ctx.db.get(args.holidayId);
    if (!holiday) throw new Error("Holiday not found.");
    if (!holiday.optional)
      throw new Error("That holiday applies to everyone already.");
    if (holiday.date < indiaDate())
      throw new Error("That holiday has passed.");
    const mine = await ctx.db
      .query("hrHolidayElections")
      .withIndex("by_employee_year", (q) =>
        q.eq("employeeId", viewer._id).eq("year", holiday.year),
      )
      .collect();
    if (mine.some((e) => e.holidayId === args.holidayId)) return;
    if (mine.length >= OPTIONAL_HOLIDAY_CAP) {
      throw new Error(
        `You can pick up to ${OPTIONAL_HOLIDAY_CAP} optional holidays a year.`,
      );
    }
    const id = await ctx.db.insert("hrHolidayElections", {
      employeeId: viewer._id,
      holidayId: args.holidayId,
      year: holiday.year,
    });
    await logAudit(ctx, viewer, {
      action: "holiday.elect",
      entityTable: "hrHolidayElections",
      entityId: id,
      employeeId: viewer._id,
      summary: `Picked optional holiday ${holiday.name} (${holiday.date})`,
    });
  },
});

export const unelectHoliday = mutation({
  args: { holidayId: v.id("hrHolidays") },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const holiday = await ctx.db.get(args.holidayId);
    if (!holiday) throw new Error("Holiday not found.");
    if (holiday.date < indiaDate())
      throw new Error("That holiday has passed.");
    const mine = await ctx.db
      .query("hrHolidayElections")
      .withIndex("by_employee_year", (q) =>
        q.eq("employeeId", viewer._id).eq("year", holiday.year),
      )
      .collect();
    const row = mine.find((e) => e.holidayId === args.holidayId);
    if (!row) return;
    await ctx.db.delete(row._id);
    await logAudit(ctx, viewer, {
      action: "holiday.unelect",
      entityTable: "hrHolidayElections",
      entityId: row._id,
      employeeId: viewer._id,
      summary: `Dropped optional holiday ${holiday.name} (${holiday.date})`,
    });
  },
});
