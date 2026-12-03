import { v } from "convex/values";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import {
  displayPerson,
  logAudit,
  nameOf,
  requireRole,
  requireViewer,
  staffLine,
  staffOne,
  type StaffRow,
} from "./lib/hrms";
import { atLeast } from "./lib/hrmsRole";
import { addDays, dateLabel, eachDay, indiaDate, isDateKey } from "./lib/hrDates";
import { hrRecipients, notify, notifyMany } from "./lib/hrNotify";

/**
 * Working from home. The person asks for a day or a run of days (India dates,
 * today or later). HR or a super admin decides, never the person themselves;
 * the reporting manager is told but does not decide. On an approved day
 * check-in is remote, from anywhere, with no location needed
 * (hrAttendance.checkIn). A day already checked in stays as it was recorded
 * whatever happens to the request afterwards.
 */

const MAX_DAYS = 31;
const HREF = "/hrms/attendance?view=requests";

type Ctx = QueryCtx | MutationCtx;
type Request = Doc<"hrWorkFromHome">;

/** "28 Nov 2026", or "28 Nov 2026 to 2 Dec 2026". */
const spanLabel = (r: { startDate: string; endDate: string }) =>
  r.startDate === r.endDate ? dateLabel(r.startDate) : `${dateLabel(r.startDate)} to ${dateLabel(r.endDate)}`;

/**
 * Whether `date` is a remote day for this person: HR set them remote, or HR
 * approved a request covering it. Anything else, hybrid included, is office.
 */
export async function remoteDay(ctx: Ctx, employee: Doc<"employees">, date: string) {
  if (employee.workMode === "remote") return { remote: true, request: null };
  const rows = await ctx.db
    .query("hrWorkFromHome")
    .withIndex("by_employee", (q) => q.eq("employeeId", employee._id).lte("startDate", date))
    .collect();
  const request = rows.find((r) => r.status === "approved" && r.endDate >= date) ?? null;
  return { remote: request !== null, request };
}

/**
 * The days an approval can still be taken back from: all of them while the
 * first is ahead, else the ones after today (today and before stay approved).
 * Null when every day has started.
 */
function daysAhead(r: Request, today: string) {
  if (r.startDate > today) return { whole: true, startDate: r.startDate, endDate: r.endDate };
  if (r.endDate > today) return { whole: false, startDate: addDays(today, 1), endDate: r.endDate };
  return null;
}

async function decorate(ctx: QueryCtx, rows: Request[], staff: Map<Id<"employees">, StaffRow>) {
  return await Promise.all(
    rows.map(async (r) => ({
      ...r,
      employeeName: (await displayPerson(ctx, staff, r.employeeId)).name,
      decidedByName: r.decidedBy ? (await displayPerson(ctx, staff, r.decidedBy)).name : null,
    })),
  );
}

// ---------------------------------------------------------------- queries

/** The signed-in person's requests, newest first, with whether they can still cancel each. */
export const mine = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireViewer(ctx);
    const today = indiaDate();
    const rows = await ctx.db
      .query("hrWorkFromHome")
      .withIndex("by_employee", (q) => q.eq("employeeId", viewer._id))
      .collect();
    rows.sort((a, b) => b.createdAt - a.createdAt);
    const staff = new Map((await staffLine(ctx)).map((e) => [e._id, e]));
    return (await decorate(ctx, rows, staff)).map((r) => ({
      ...r,
      canCancel: r.status === "pending" || (r.status === "approved" && daysAhead(r, today) !== null),
    }));
  },
});

/**
 * Requests waiting for a decision, and approvals with days still ahead. HR and
 * super admins see everyone's but their own and decide; a reporting manager
 * sees their reports' and only reads.
 */
export const team = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireViewer(ctx);
    if (!atLeast(viewer.role, "manager")) return [];
    const isHR = atLeast(viewer.role, "hr");
    const today = indiaDate();
    const staff = new Map((await staffLine(ctx)).map((e) => [e._id, e]));
    const theirs = (r: Request) => {
      const e = staff.get(r.employeeId);
      return !!e && e._id !== viewer._id && (isHR || e.managerId === viewer._id);
    };
    const [pending, approved] = await Promise.all(
      (["pending", "approved"] as const).map((status) =>
        ctx.db
          .query("hrWorkFromHome")
          .withIndex("by_status", (q) => q.eq("status", status))
          .collect(),
      ),
    );
    const rows = [...pending, ...approved.filter((r) => r.endDate > today)]
      .filter(theirs)
      .sort((a, b) => a.startDate.localeCompare(b.startDate));
    return (await decorate(ctx, rows, staff)).map((r) => ({
      ...r,
      canDecide: isHR && r.status === "pending",
      canUndo: isHR && r.status === "approved",
    }));
  },
});

// -------------------------------------------------------------- mutations

export const request = mutation({
  args: { startDate: v.string(), endDate: v.string(), reason: v.string() },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    if (!isDateKey(args.startDate) || !isDateKey(args.endDate)) {
      throw new Error("Give the dates as YYYY-MM-DD.");
    }
    if (args.startDate < indiaDate()) throw new Error("Ask for today or a later day.");
    if (args.endDate < args.startDate) throw new Error("The last day must be on or after the first.");
    if (eachDay(args.startDate, args.endDate).length > MAX_DAYS) {
      throw new Error(`Ask for up to ${MAX_DAYS} days at a time.`);
    }
    const reason = args.reason.trim();
    if (!reason) throw new Error("Say why, briefly.");
    if (viewer.workMode === "remote") {
      throw new Error("HR has set you as working remotely, so there is nothing to ask for.");
    }
    const mine = await ctx.db
      .query("hrWorkFromHome")
      .withIndex("by_employee", (q) => q.eq("employeeId", viewer._id))
      .collect();
    if (
      mine.some(
        (r) =>
          (r.status === "pending" || r.status === "approved") &&
          r.startDate <= args.endDate &&
          args.startDate <= r.endDate,
      )
    ) {
      throw new Error("You already asked to work from home on some of these days.");
    }

    const id = await ctx.db.insert("hrWorkFromHome", {
      employeeId: viewer._id,
      startDate: args.startDate,
      endDate: args.endDate,
      reason,
      status: "pending",
      createdAt: Date.now(),
    });
    const span = spanLabel(args);
    await logAudit(ctx, viewer, {
      action: "attendance.wfh.request",
      entityTable: "hrWorkFromHome",
      entityId: id,
      employeeId: viewer._id,
      summary: `Asked to work from home on ${span}: ${reason}`,
    });
    // HR decides; the reporting manager is told.
    await notifyMany(
      ctx,
      [...(viewer.managerId ? [viewer.managerId] : []), ...(await hrRecipients(ctx))],
      {
        actorId: viewer._id,
        kind: "attendance.wfh",
        title: `${viewer.name} asked to work from home on ${span}`,
        body: reason,
        href: HREF,
      },
    );
    return id;
  },
});

/** HR or a super admin approves or rejects. Nobody decides their own request, a super admin included. */
export const decide = mutation({
  args: {
    requestId: v.id("hrWorkFromHome"),
    approve: v.boolean(),
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const viewer = await requireRole(ctx, "hr");
    const r = await ctx.db.get(args.requestId);
    if (!r) throw new Error("Request not found.");
    if (r.employeeId === viewer._id) throw new Error("Someone else has to decide your own request.");
    if (r.status !== "pending") throw new Error("This request has already been decided.");
    const employee = await staffOne(ctx, r.employeeId);
    if (!employee) throw new Error("Employee not found.");
    if (args.approve && r.endDate < indiaDate()) throw new Error("Every day of this request has passed.");

    const note = args.note?.trim() || undefined;
    const word = args.approve ? "approved" : "rejected";
    await ctx.db.patch(r._id, {
      status: word,
      decidedBy: viewer._id,
      decidedAt: Date.now(),
      decisionNote: note,
    });
    const span = spanLabel(r);
    await logAudit(ctx, viewer, {
      action: args.approve ? "attendance.wfh.approve" : "attendance.wfh.reject",
      entityTable: "hrWorkFromHome",
      entityId: r._id,
      employeeId: r.employeeId,
      summary: `${args.approve ? "Approved" : "Rejected"} ${nameOf(employee.user)} working from home on ${span}${
        note ? ` — ${note}` : ""
      }`,
    });
    await told(ctx, viewer._id, employee, {
      own: `Your request to work from home on ${span} was ${word}`,
      manager: `${nameOf(employee.user)}'s request to work from home on ${span} was ${word}`,
      body: note,
    });
  },
});

/**
 * The person withdraws a pending request, or cancels an approved one for the
 * days not yet started: all of it while the first day is ahead, else from
 * tomorrow on.
 */
export const cancel = mutation({
  args: { requestId: v.id("hrWorkFromHome") },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const r = await ctx.db.get(args.requestId);
    if (!r || r.employeeId !== viewer._id) throw new Error("Request not found.");
    const today = indiaDate();
    let span = spanLabel(r);
    if (r.status === "pending") {
      await ctx.db.patch(r._id, { status: "cancelled" });
    } else if (r.status === "approved") {
      const ahead = daysAhead(r, today);
      if (!ahead) throw new Error("Every day of this request has started.");
      span = spanLabel(ahead);
      if (ahead.whole) await ctx.db.patch(r._id, { status: "cancelled" });
      else await ctx.db.patch(r._id, { endDate: today });
    } else {
      throw new Error("Only a pending or approved request can be cancelled.");
    }
    await logAudit(ctx, viewer, {
      action: "attendance.wfh.cancel",
      entityTable: "hrWorkFromHome",
      entityId: r._id,
      employeeId: r.employeeId,
      summary: `Cancelled working from home on ${span}`,
    });
  },
});

/**
 * HR takes back an approval for the days not yet started: all of it goes
 * back to pending while the first day is ahead, else it ends today.
 */
export const undoApproval = mutation({
  args: { requestId: v.id("hrWorkFromHome") },
  handler: async (ctx, args) => {
    const viewer = await requireRole(ctx, "hr");
    const r = await ctx.db.get(args.requestId);
    if (!r) throw new Error("Request not found.");
    if (r.employeeId === viewer._id) throw new Error("Someone else has to undo a decision on your own request.");
    if (r.status !== "approved") throw new Error("Only an approved request can be undone.");
    const today = indiaDate();
    const ahead = daysAhead(r, today);
    if (!ahead) throw new Error("Every day of this request has started.");
    const employee = await staffOne(ctx, r.employeeId);
    if (!employee) throw new Error("Employee not found.");

    if (ahead.whole) {
      await ctx.db.patch(r._id, {
        status: "pending",
        decidedBy: undefined,
        decidedAt: undefined,
        decisionNote: undefined,
      });
    } else {
      await ctx.db.patch(r._id, { endDate: today });
    }
    const span = spanLabel(ahead);
    await logAudit(ctx, viewer, {
      action: "attendance.wfh.undo",
      entityTable: "hrWorkFromHome",
      entityId: r._id,
      employeeId: r.employeeId,
      summary: `Took back the approval of ${nameOf(employee.user)} working from home on ${span}`,
    });
    await told(ctx, viewer._id, employee, {
      own: `The approval to work from home on ${span} was taken back`,
      manager: `${nameOf(employee.user)}'s approval to work from home on ${span} was taken back`,
    });
  },
});

/** The person and their reporting manager hear about a decision. */
async function told(
  ctx: MutationCtx,
  actorId: Id<"employees">,
  employee: StaffRow,
  say: { own: string; manager: string; body?: string },
) {
  const base = { actorId, kind: "attendance.wfh.decided", body: say.body, href: HREF };
  await notify(ctx, { ...base, recipientId: employee._id, title: say.own });
  if (employee.managerId) await notify(ctx, { ...base, recipientId: employee.managerId, title: say.manager });
}
