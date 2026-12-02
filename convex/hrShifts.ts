import { v } from "convex/values";
import { mutation, query, MutationCtx, QueryCtx } from "./_generated/server";
import { Doc, Id } from "./_generated/dataModel";
import {
  diffFields,
  logAudit,
  nameOf,
  refuseOwn,
  requireRole,
  requireViewer,
  staffLine,
  staffOne,
} from "./lib/hrms";
import { notify } from "./lib/hrNotify";
import { parseDateKey } from "./lib/hrDates";
import { maySetManager } from "./lib/hrmsRole";

/**
 * Shifts describe the working pattern a person is measured against: when the
 * day starts (for lateness), how long it is (for overtime), and what counts
 * as a half day. One shift is the default for everyone without an explicit
 * assignment; it is seeded the first time anything needs it.
 */

export const DEFAULT_SHIFT = {
  name: "General",
  startTime: "09:30",
  endTime: "18:30",
  graceMinutes: 15,
  fullDayMinutes: 480,
  halfDayMinutes: 240,
  workingDays: [1, 2, 3, 4, 5],
  timezone: "Asia/Kolkata",
  isDefault: true,
  active: true,
};

/** A stored shift, or the built-in default before one has been seeded. */
export type ShiftLike = Omit<Doc<"hrShifts">, "_id" | "_creationTime"> & {
  _id: Id<"hrShifts"> | null;
};

const shiftFields = {
  name: v.string(),
  startTime: v.string(),
  endTime: v.string(),
  graceMinutes: v.number(),
  fullDayMinutes: v.number(),
  halfDayMinutes: v.number(),
  workingDays: v.array(v.number()),
  timezone: v.string(),
};

// ------------------------------------------------------------- time maths

/** Fallbacks for runtimes without ICU time-zone data. */
const FIXED_OFFSETS: Record<string, number> = {
  "Asia/Kolkata": 330,
  "Asia/Calcutta": 330,
  UTC: 0,
  "Etc/UTC": 0,
};

/** Minutes east of UTC that `timezone` is at the given instant. */
export function tzOffsetMinutes(ms: number, timezone: string): number {
  try {
    const dtf = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    const parts: Record<string, string> = {};
    for (const p of dtf.formatToParts(new Date(ms))) parts[p.type] = p.value;
    const asUtc = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour) % 24,
      Number(parts.minute),
      Number(parts.second),
    );
    return Math.round((asUtc - ms) / 60_000);
  } catch {
    return FIXED_OFFSETS[timezone] ?? 330;
  }
}

/** Minutes since local midnight in `timezone`. */
export function minuteOfDay(ms: number, timezone: string): number {
  const local = new Date(ms + tzOffsetMinutes(ms, timezone) * 60_000);
  return local.getUTCHours() * 60 + local.getUTCMinutes();
}

export function parseHHMM(value: string): number {
  const [h, m] = value.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

/** Whether `date` (YYYY-MM-DD) is a working day on this shift. */
export function isWorkingDayOn(
  shift: Pick<ShiftLike, "workingDays">,
  date: string,
) {
  return shift.workingDays.includes(parseDateKey(date).getUTCDay());
}

/**
 * Minutes after the shift start that a check-in landed, or 0 when it fell
 * inside the grace window. Lateness is measured from the start itself, not
 * the end of grace, so "late by 20 min" means what it says.
 */
export function lateMinutesFor(
  checkInAt: number,
  shift: Pick<ShiftLike, "startTime" | "graceMinutes" | "timezone">,
): number {
  const start = parseHHMM(shift.startTime);
  const at = minuteOfDay(checkInAt, shift.timezone);
  return at > start + shift.graceMinutes ? at - start : 0;
}

export function overtimeMinutesFor(
  workedMinutes: number,
  shift: Pick<ShiftLike, "fullDayMinutes">,
): number {
  return Math.max(0, workedMinutes - shift.fullDayMinutes);
}

// ------------------------------------------------------------- resolving

async function defaultShift(ctx: QueryCtx | MutationCtx) {
  return await ctx.db
    .query("hrShifts")
    .withIndex("by_default", (q) => q.eq("isDefault", true))
    .first();
}

/** Insert the built-in default shift if no shift exists yet. Idempotent. */
export async function ensureDefaultShift(
  ctx: MutationCtx,
): Promise<Doc<"hrShifts">> {
  const existing = await defaultShift(ctx);
  if (existing) return existing;
  const any = await ctx.db.query("hrShifts").first();
  if (any) {
    await ctx.db.patch(any._id, { isDefault: true });
    return (await ctx.db.get(any._id))!;
  }
  const id = await ctx.db.insert("hrShifts", DEFAULT_SHIFT);
  return (await ctx.db.get(id))!;
}

/** The shift a person is measured against: theirs, else the default. */
export async function resolveShift(
  ctx: QueryCtx | MutationCtx,
  employee: Doc<"employees">,
): Promise<ShiftLike> {
  if (employee.shiftId) {
    const own = await ctx.db.get(employee.shiftId);
    if (own) return own;
  }
  const fallback = await defaultShift(ctx);
  return fallback ?? { ...DEFAULT_SHIFT, _id: null };
}

// ---------------------------------------------------------------- queries

export const list = query({
  args: {},
  handler: async (ctx) => {
    await requireViewer(ctx);
    const [shifts, employees] = await Promise.all([
      ctx.db.query("hrShifts").collect(),
      staffLine(ctx),
    ]);
    const counts = new Map<Id<"hrShifts">, number>();
    let unassigned = 0;
    for (const e of employees) {
      if (e.status === "resigned" || e.status === "terminated") continue;
      if (e.shiftId) counts.set(e.shiftId, (counts.get(e.shiftId) ?? 0) + 1);
      else unassigned += 1;
    }
    return shifts
      .sort(
        (a, b) =>
          Number(b.isDefault) - Number(a.isDefault) ||
          Number(b.active) - Number(a.active) ||
          a.name.localeCompare(b.name),
      )
      .map((s) => ({
        ...s,
        // The default shift also covers everyone who was never assigned one.
        headcount: (counts.get(s._id) ?? 0) + (s.isDefault ? unassigned : 0),
      }));
  },
});

/** The signed-in person's shift, resolved to the default when unassigned. */
export const myShift = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireViewer(ctx);
    const shift = await resolveShift(ctx, viewer);
    return { ...shift, assigned: !!viewer.shiftId };
  },
});

// -------------------------------------------------------------- mutations

/** Seed the default shift. Safe to call from any client on mount. */
export const ensureDefault = mutation({
  args: {},
  handler: async (ctx) => {
    await requireViewer(ctx);
    const shift = await ensureDefaultShift(ctx);
    return shift._id;
  },
});

function validateShift(input: {
  name: string;
  startTime: string;
  endTime: string;
  graceMinutes: number;
  fullDayMinutes: number;
  halfDayMinutes: number;
  workingDays: number[];
}) {
  if (!input.name.trim()) throw new Error("Give the shift a name.");
  // A real time of day, 00:00 to 23:59.
  const time = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (!time.test(input.startTime) || !time.test(input.endTime)) {
    throw new Error("Times must be HH:MM, from 00:00 to 23:59.");
  }
  if (
    input.graceMinutes < 0 ||
    input.fullDayMinutes <= 0 ||
    input.halfDayMinutes <= 0
  ) {
    throw new Error("Minutes must be positive.");
  }
  if (input.halfDayMinutes >= input.fullDayMinutes) {
    throw new Error("A half day must be shorter than a full day.");
  }
  if (input.workingDays.length === 0)
    throw new Error("Pick at least one working day.");
  if (input.workingDays.some((d) => !Number.isInteger(d) || d < 0 || d > 6))
    throw new Error("Working days run from 0 (Sunday) to 6 (Saturday).");
}

export const create = mutation({
  args: { ...shiftFields, isDefault: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const viewer = await requireRole(ctx, "hr");
    validateShift(args);
    const others = await ctx.db.query("hrShifts").collect();
    const isDefault = args.isDefault || others.length === 0;
    if (isDefault) {
      for (const s of others)
        if (s.isDefault) await ctx.db.patch(s._id, { isDefault: false });
    }
    const id = await ctx.db.insert("hrShifts", {
      ...args,
      name: args.name.trim(),
      workingDays: [...new Set(args.workingDays)].sort(),
      isDefault,
      active: true,
    });
    await logAudit(ctx, viewer, {
      action: "shift.create",
      entityTable: "hrShifts",
      entityId: id,
      summary: `Created shift ${args.name.trim()} (${args.startTime}–${args.endTime})`,
      after: args,
    });
    return id;
  },
});

export const update = mutation({
  args: {
    shiftId: v.id("hrShifts"),
    name: v.optional(v.string()),
    startTime: v.optional(v.string()),
    endTime: v.optional(v.string()),
    graceMinutes: v.optional(v.number()),
    fullDayMinutes: v.optional(v.number()),
    halfDayMinutes: v.optional(v.number()),
    workingDays: v.optional(v.array(v.number())),
    timezone: v.optional(v.string()),
  },
  handler: async (ctx, { shiftId, ...patch }) => {
    const viewer = await requireRole(ctx, "hr");
    const shift = await ctx.db.get(shiftId);
    if (!shift) throw new Error("Shift not found.");
    const next = { ...shift, ...patch };
    validateShift(next);
    const { before, after, changed } = diffFields(shift, {
      ...patch,
      workingDays: patch.workingDays
        ? [...new Set(patch.workingDays)].sort()
        : undefined,
    });
    if (changed.length === 0 && !patch.workingDays) return;
    await ctx.db.patch(shiftId, {
      ...patch,
      workingDays: patch.workingDays
        ? [...new Set(patch.workingDays)].sort()
        : undefined,
    });
    await logAudit(ctx, viewer, {
      action: "shift.update",
      entityTable: "hrShifts",
      entityId: shiftId,
      summary: `Updated shift ${shift.name}`,
      before,
      after,
    });
  },
});

export const setDefault = mutation({
  args: { shiftId: v.id("hrShifts") },
  handler: async (ctx, args) => {
    const viewer = await requireRole(ctx, "hr");
    const shift = await ctx.db.get(args.shiftId);
    if (!shift) throw new Error("Shift not found.");
    if (!shift.active)
      throw new Error("Restore the shift before making it the default.");
    for (const s of await ctx.db.query("hrShifts").collect()) {
      if (s.isDefault && s._id !== args.shiftId)
        await ctx.db.patch(s._id, { isDefault: false });
    }
    await ctx.db.patch(args.shiftId, { isDefault: true });
    await logAudit(ctx, viewer, {
      action: "shift.setDefault",
      entityTable: "hrShifts",
      entityId: args.shiftId,
      summary: `Made ${shift.name} the default shift`,
    });
  },
});

export const setActive = mutation({
  args: { shiftId: v.id("hrShifts"), active: v.boolean() },
  handler: async (ctx, args) => {
    const viewer = await requireRole(ctx, "hr");
    const shift = await ctx.db.get(args.shiftId);
    if (!shift) throw new Error("Shift not found.");
    if (!args.active && shift.isDefault) {
      throw new Error("Pick another default shift first.");
    }
    await ctx.db.patch(args.shiftId, { active: args.active });
    await logAudit(ctx, viewer, {
      action: args.active ? "shift.restore" : "shift.archive",
      entityTable: "hrShifts",
      entityId: args.shiftId,
      summary: `${args.active ? "Restored" : "Archived"} shift ${shift.name}`,
    });
  },
});

/** Put a person on a shift, or back on the default by passing no shiftId. */
export const assign = mutation({
  args: { employeeId: v.id("employees"), shiftId: v.optional(v.id("hrShifts")) },
  handler: async (ctx, args) => {
    const viewer = await requireRole(ctx, "hr");
    // A shift decides lateness, half days and which days count: HR's own is
    // set by another HR person or a super admin.
    refuseOwn(viewer, args.employeeId, "shift");
    const employee = await staffOne(ctx, args.employeeId);
    if (!employee) throw new Error("Employee not found.");
    if (!maySetManager(viewer.role, employee.user)) {
      throw new Error("Only a super admin can change a super admin's shift.");
    }
    const shift = args.shiftId ? await ctx.db.get(args.shiftId) : null;
    if (args.shiftId && !shift) throw new Error("Shift not found.");
    if (shift && !shift.active) throw new Error("That shift is archived.");
    if ((employee.shiftId ?? null) === (args.shiftId ?? null)) return;

    const previous = employee.shiftId
      ? await ctx.db.get(employee.shiftId)
      : null;
    await ctx.db.patch(args.employeeId, { shiftId: args.shiftId });
    const label = shift ? shift.name : "the default shift";
    await logAudit(ctx, viewer, {
      action: "shift.assign",
      entityTable: "employees",
      entityId: args.employeeId,
      employeeId: args.employeeId,
      summary: `Moved ${nameOf(employee.user)} to ${label}`,
      before: { shift: previous?.name ?? null },
      after: { shift: shift?.name ?? null },
    });
    await notify(ctx, {
      recipientId: args.employeeId,
      actorId: viewer._id,
      kind: "shift.assigned",
      title: `Your shift is now ${label}`,
      body: shift
        ? `${shift.startTime}–${shift.endTime}, grace ${shift.graceMinutes} min.`
        : undefined,
      href: "/hrms/attendance",
    });
  },
});
