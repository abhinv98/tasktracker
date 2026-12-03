import { v } from "convex/values";
import { mutation, query, MutationCtx, QueryCtx } from "./_generated/server";
import { Doc, Id } from "./_generated/dataModel";
import {
  displayPerson,
  joiningDateOf,
  logAudit,
  nameOf,
  requireViewer,
  staffLine,
  staffOne,
  visibleEmployeeIds,
  type StaffRow,
  type Viewer,
} from "./lib/hrms";
import { atLeast } from "./lib/hrmsRole";
import { toDateKey } from "./lib/hrDates";
import { hrRecipients, notify, notifyMany } from "./lib/hrNotify";
import { markDayStale } from "./hrPayroll";
import { logMarkedLeave, markedFields } from "./hrAttendance";
import {
  isWorkingDayOn,
  lateMinutesFor,
  overtimeMinutesFor,
  resolveShift,
} from "./hrShifts";

/**
 * "Fix this day": an employee asks for a past day to be corrected: forgot to
 * check out, the badge did not register, marked absent while working from a
 * client site. The reporting manager or HR approves, which patches the
 * attendance row as a manual entry, and either side can be undone for a
 * quarter of an hour.
 */

const UNDO_WINDOW_MS = 15 * 60_000;
const REQUESTS_HREF = "/hrms/attendance?view=requests";

const requestedStatusValidator = v.union(
  v.literal("present"),
  v.literal("half_day"),
  v.literal("on_leave"),
);

function fullName(e: { user: StaffRow["user"] } | null | undefined) {
  return e ? nameOf(e.user) : "Unknown";
}

async function attendanceOn(
  ctx: QueryCtx | MutationCtx,
  employeeId: Id<"employees">,
  date: string,
) {
  return await ctx.db
    .query("hrAttendance")
    .withIndex("by_employee_and_date", (q) =>
      q.eq("employeeId", employeeId).eq("date", date),
    )
    .unique();
}

/** Manager of the person, or HR/admin. Never the requester. */
async function canDecide(
  ctx: QueryCtx | MutationCtx,
  viewer: Viewer,
  employee: StaffRow,
) {
  if (employee._id === viewer._id) return false;
  if (atLeast(viewer.role, "hr")) return true;
  return employee.managerId === viewer._id;
}

/** Why `viewer` may not undo this decision now, or null. undoDecision and the Undo flag both ask here. */
function undoError(
  r: Doc<"hrRegularizations">,
  viewer: Pick<Viewer, "_id" | "role">,
  now: number,
): string | null {
  if (r.status !== "approved" && r.status !== "rejected") return "Only a decided request can be undone.";
  if (r.employeeId === viewer._id) return "Someone else has to undo a decision on your own request.";
  if (r.decidedBy !== viewer._id && !atLeast(viewer.role, "hr")) return "Only the approver or HR can undo this.";
  if (!r.decidedAt || now - r.decidedAt > UNDO_WINDOW_MS) return "The undo window has passed.";
  return null;
}

async function decorate(
  ctx: QueryCtx,
  rows: Doc<"hrRegularizations">[],
  // canUndo is for this viewer; without one it is false.
  viewer?: Viewer,
) {
  const departments = new Map(
    (await ctx.db.query("hrDepartments").collect()).map((d) => [d._id, d.name]),
  );
  const staff = new Map((await staffLine(ctx)).map((e) => [e._id, e]));
  const now = Date.now();
  return await Promise.all(
    rows.map(async (r) => {
      const employee = staff.get(r.employeeId) ?? null;
      const person = await displayPerson(ctx, staff, r.employeeId);
      const current = await attendanceOn(ctx, r.employeeId, r.date);
      return {
        ...r,
        employeeName: person.name,
        employeeAvatar: person.avatarUrl,
        departmentName: employee?.departmentId
          ? (departments.get(employee.departmentId) ?? null)
          : null,
        decidedByName: r.decidedBy ? (await displayPerson(ctx, staff, r.decidedBy)).name : null,
        canUndo: !!viewer && undoError(r, viewer, now) === null,
        current: current
          ? {
              status: current.status,
              checkInAt: current.checkInAt ?? null,
              checkOutAt: current.checkOutAt ?? null,
              workedMinutes: current.workedMinutes ?? null,
              note: current.note ?? null,
              source: current.source,
            }
          : null,
      };
    }),
  );
}

// ---------------------------------------------------------------- queries

/** The signed-in person's own requests, newest first. */
export const mine = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireViewer(ctx);
    const rows = await ctx.db
      .query("hrRegularizations")
      .withIndex("by_employee", (q) => q.eq("employeeId", viewer._id))
      .collect();
    rows.sort((a, b) => b.createdAt - a.createdAt);
    return await decorate(ctx, rows);
  },
});

/** Requests awaiting the viewer: their reports' (manager) or everyone's (HR). */
export const pending = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireViewer(ctx);
    if (!atLeast(viewer.role, "manager")) return [];
    const scope = await visibleEmployeeIds(ctx, viewer);
    // Only people still on staff: a request from someone who left cannot be decided.
    const onStaff = new Set((await staffLine(ctx)).map((e) => e._id));
    const rows = (
      await ctx.db
        .query("hrRegularizations")
        .withIndex("by_status", (q) => q.eq("status", "pending"))
        .collect()
    ).filter(
      (r) =>
        r.employeeId !== viewer._id &&
        onStaff.has(r.employeeId) &&
        (scope === "all" || scope.includes(r.employeeId)),
    );
    rows.sort((a, b) => a.createdAt - b.createdAt);
    return await decorate(ctx, rows, viewer);
  },
});

/** Recently decided requests in the viewer's scope, so an undo is reachable. */
export const history = query({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    if (!atLeast(viewer.role, "manager")) return [];
    const scope = await visibleEmployeeIds(ctx, viewer);
    const rows = (await ctx.db.query("hrRegularizations").collect())
      .filter(
        (r) =>
          r.status !== "pending" &&
          r.employeeId !== viewer._id &&
          (scope === "all" || scope.includes(r.employeeId)),
      )
      .sort(
        (a, b) => (b.decidedAt ?? b.createdAt) - (a.decidedAt ?? a.createdAt),
      )
      .slice(0, args.limit ?? 20);
    return await decorate(ctx, rows, viewer);
  },
});

// -------------------------------------------------------------- mutations

export const request = mutation({
  args: {
    date: v.string(),
    requestedCheckInAt: v.optional(v.number()),
    requestedCheckOutAt: v.optional(v.number()),
    requestedStatus: v.optional(requestedStatusValidator),
    reason: v.string(),
  },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const today = toDateKey(Date.now() + 19_800_000);
    if (args.date > today)
      throw new Error("Only past days can be regularized.");
    if (args.date < joiningDateOf(viewer)) {
      throw new Error("That day is before your joining date.");
    }
    const reason = args.reason.trim();
    if (!reason) throw new Error("Say what happened, briefly.");
    if (
      !args.requestedStatus &&
      !args.requestedCheckInAt &&
      !args.requestedCheckOutAt
    ) {
      throw new Error("Give the correct times or a status.");
    }
    if (
      args.requestedCheckInAt &&
      args.requestedCheckOutAt &&
      args.requestedCheckOutAt <= args.requestedCheckInAt
    ) {
      throw new Error("Check-out must be after check-in.");
    }

    const existing = await ctx.db
      .query("hrRegularizations")
      .withIndex("by_employee", (q) =>
        q.eq("employeeId", viewer._id).eq("date", args.date),
      )
      .collect();
    if (existing.some((r) => r.status === "pending")) {
      throw new Error("You already have a pending request for this day.");
    }

    const id = await ctx.db.insert("hrRegularizations", {
      employeeId: viewer._id,
      date: args.date,
      requestedCheckInAt: args.requestedCheckInAt,
      requestedCheckOutAt: args.requestedCheckOutAt,
      requestedStatus: args.requestedStatus,
      reason,
      status: "pending",
      createdAt: Date.now(),
    });

    await logAudit(ctx, viewer, {
      action: "attendance.regularization.request",
      entityTable: "hrRegularizations",
      entityId: id,
      employeeId: viewer._id,
      summary: `Asked to fix ${args.date}: ${reason}`,
      after: {
        requestedStatus: args.requestedStatus,
        requestedCheckInAt: args.requestedCheckInAt,
        requestedCheckOutAt: args.requestedCheckOutAt,
      },
    });

    // The reporting manager decides; HR hears about it when there is none.
    const recipients = viewer.managerId
      ? [viewer.managerId]
      : await hrRecipients(ctx);
    await notifyMany(ctx, recipients, {
      actorId: viewer._id,
      kind: "attendance.regularization",
      title: `${fullName(viewer)} asked to fix ${args.date}`,
      body: reason,
      href: REQUESTS_HREF,
    });
    return id;
  },
});

/**
 * Approve or reject one request. Exported plainly so the central Inbox can
 * dispatch to it; `decide` below is the client-facing wrapper.
 */
export async function decideRegularization(
  ctx: MutationCtx,
  viewer: Viewer,
  requestId: Id<"hrRegularizations">,
  approve: boolean,
  note?: string,
) {
  const req = await ctx.db.get(requestId);
  if (!req) throw new Error("Request not found.");
  if (req.status !== "pending") {
    throw new Error("This request has already been decided.");
  }
  const employee = await staffOne(ctx, req.employeeId);
  if (!employee) throw new Error("Employee not found.");
  if (!(await canDecide(ctx, viewer, employee))) {
    throw new Error("Only the reporting manager or HR can decide this.");
  }

  const decision = {
    status: approve ? ("approved" as const) : ("rejected" as const),
    decidedBy: viewer._id,
    decidedAt: Date.now(),
    decisionNote: note?.trim() || undefined,
  };

  if (approve) {
    const shift = await resolveShift(ctx, employee);
    const current = await attendanceOn(ctx, req.employeeId, req.date);
    const checkInAt = req.requestedCheckInAt ?? current?.checkInAt;
    const checkOutAt = req.requestedCheckOutAt ?? current?.checkOutAt;
    const workedMinutes =
      checkInAt && checkOutAt
        ? Math.round((checkOutAt - checkInAt) / 60_000)
        : current?.workedMinutes;
    const status: Doc<"hrAttendance">["status"] =
      (req.requestedStatus === "present" ||
      req.requestedStatus === "half_day" ||
      req.requestedStatus === "on_leave"
        ? req.requestedStatus
        : undefined) ??
      (workedMinutes !== undefined
        ? workedMinutes < shift.halfDayMinutes
          ? "half_day"
          : "present"
        : current?.status === "absent" || !current
          ? "present"
          : current.status);
    const timed = status === "present" || status === "half_day";
    const patch = {
      status,
      checkInAt: timed ? checkInAt : undefined,
      checkOutAt: timed ? checkOutAt : undefined,
      workedMinutes: timed ? workedMinutes : undefined,
      lateMinutes:
        timed && checkInAt && isWorkingDayOn(shift, req.date)
          ? lateMinutesFor(checkInAt, shift)
          : undefined,
      overtimeMinutes:
        timed && workedMinutes !== undefined
          ? overtimeMinutesFor(workedMinutes, shift)
          : undefined,
      note: `Regularized: ${req.reason}`,
      source: "manual" as const,
      // A reporting manager may mark a past day on leave this way; it draws no balance and is recorded.
      ...markedFields(viewer, status),
    };
    // A draft run for the month counts the day as it was.
    await markDayStale(ctx, req.date, current, { ...current, ...patch });

    if (current) {
      await ctx.db.patch(current._id, patch);
      await ctx.db.patch(requestId, {
        ...decision,
        previous: {
          status: current.status,
          checkInAt: current.checkInAt,
          checkOutAt: current.checkOutAt,
          workedMinutes: current.workedMinutes,
          lateMinutes: current.lateMinutes,
          overtimeMinutes: current.overtimeMinutes,
          note: current.note,
          source: current.source,
          markedBy: current.markedBy,
          markedOn: current.markedOn,
        },
        createdRow: false,
      });
      if (status === "on_leave") await logMarkedLeave(ctx, viewer, current._id, employee, req.date);
    } else {
      const rowId = await ctx.db.insert("hrAttendance", {
        employeeId: req.employeeId,
        date: req.date,
        ...patch,
      });
      await ctx.db.patch(requestId, {
        ...decision,
        previous: undefined,
        createdRow: true,
      });
      if (status === "on_leave") await logMarkedLeave(ctx, viewer, rowId, employee, req.date);
    }
  } else {
    await ctx.db.patch(requestId, decision);
  }

  await logAudit(ctx, viewer, {
    action: approve
      ? "attendance.regularization.approve"
      : "attendance.regularization.reject",
    entityTable: "hrRegularizations",
    entityId: requestId,
    employeeId: req.employeeId,
    summary: `${approve ? "Approved" : "Rejected"} ${fullName(employee)}'s fix for ${req.date}${
      note?.trim() ? ` — ${note.trim()}` : ""
    }`,
  });
  await notify(ctx, {
    recipientId: req.employeeId,
    actorId: viewer._id,
    kind: "attendance.regularization.decided",
    title: `Your fix for ${req.date} was ${approve ? "approved" : "rejected"}`,
    body: note?.trim() || undefined,
    href: REQUESTS_HREF,
  });
}

export const decide = mutation({
  args: {
    requestId: v.id("hrRegularizations"),
    approve: v.boolean(),
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    await decideRegularization(
      ctx,
      viewer,
      args.requestId,
      args.approve,
      args.note,
    );
  },
});

export const cancel = mutation({
  args: { requestId: v.id("hrRegularizations") },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const req = await ctx.db.get(args.requestId);
    if (!req) throw new Error("Request not found.");
    if (req.employeeId !== viewer._id && !atLeast(viewer.role, "hr")) {
      throw new Error("You can only withdraw your own requests.");
    }
    if (req.status !== "pending") {
      throw new Error("Only a pending request can be withdrawn.");
    }
    await ctx.db.patch(args.requestId, { status: "cancelled" });
    await logAudit(ctx, viewer, {
      action: "attendance.regularization.cancel",
      entityTable: "hrRegularizations",
      entityId: args.requestId,
      employeeId: req.employeeId,
      summary: `Withdrew the fix request for ${req.date}`,
    });
  },
});

/** Reverse a decision made in the last 15 minutes, restoring the day as it was. */
export const undoDecision = mutation({
  args: { requestId: v.id("hrRegularizations") },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const req = await ctx.db.get(args.requestId);
    if (!req) throw new Error("Request not found.");
    const error = undoError(req, viewer, Date.now());
    if (error) throw new Error(error);

    if (req.status === "approved") {
      const row = await attendanceOn(ctx, req.employeeId, req.date);
      if (row && req.createdRow) {
        await ctx.db.delete(row._id);
        await markDayStale(ctx, req.date, row, null);
      } else if (row && req.previous) {
        const p = req.previous;
        await markDayStale(ctx, req.date, row, { ...row, status: p.status as Doc<"hrAttendance">["status"] });
        // Put back only what approval changed (undefined clears a field). The
        // rest of the row, its leave and where they checked in, stays.
        await ctx.db.patch(row._id, {
          status: p.status as Doc<"hrAttendance">["status"],
          checkInAt: p.checkInAt,
          checkOutAt: p.checkOutAt,
          workedMinutes: p.workedMinutes,
          lateMinutes: p.lateMinutes,
          overtimeMinutes: p.overtimeMinutes,
          note: p.note,
          source: (p.source as Doc<"hrAttendance">["source"]) ?? "web",
          markedBy: p.markedBy,
          markedOn: p.markedOn,
        });
      }
    }

    await ctx.db.patch(args.requestId, {
      status: "pending",
      decidedBy: undefined,
      decidedAt: undefined,
      decisionNote: undefined,
      previous: undefined,
      createdRow: undefined,
    });
    await logAudit(ctx, viewer, {
      action: "attendance.regularization.undo",
      entityTable: "hrRegularizations",
      entityId: args.requestId,
      employeeId: req.employeeId,
      summary: `Reopened the fix request for ${req.date}`,
    });
    await notify(ctx, {
      recipientId: req.employeeId,
      actorId: viewer._id,
      kind: "attendance.regularization.decided",
      title: `The decision on your fix for ${req.date} was reopened`,
      href: REQUESTS_HREF,
    });
  },
});
