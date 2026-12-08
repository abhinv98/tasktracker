import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { isFinished } from "./taskDone";

/**
 * BM/Super-Admin override: when a task is force-marked "done" by an
 * authorized manager, every non-rejected deliverable on that task and on
 * every descendant (via parentTaskId) is auto-approved end-to-end so it
 * stops haunting Team Lead / Brand Manager review queues.
 *
 * Rules:
 * - Only deliverables whose status is NOT "rejected" are touched.
 * - Sets `status: "approved"`, `teamLeadStatus: "approved"`,
 *   `passedToManagerAt`, `reviewedBy`, `teamLeadReviewedBy`, and an
 *   "Auto-approved via brand manager status override" review note (only
 *   when no review note already exists, so genuine human notes survive).
 * - Creative-slot tasks (N > 1) also get their unsubmitted slots filled in
 *   as approved deliverables credited to the assignee — see
 *   `fillCreativeSlotsForTask`.
 * - Recurses via `parentTaskId` exactly like cascadeDoneToChildren so the
 *   two helpers stay aligned.
 *
 * Returns the IDs of deliverables that were patched (idempotent on
 * already-approved deliverables: they are skipped).
 */
const OVERRIDE_NOTE = "Auto-approved via brand manager status override";
const FILLED_SLOT_MESSAGE = "Auto-completed via manager status override";

/**
 * How many creative slots a task carries. Server mirror of
 * `taskCreativesTarget` in src/lib/briefCreatives.ts: a per-task
 * `creativesRequired` wins, otherwise the brief supplies it (designing /
 * copywriting briefs, or single-task briefs that set a count).
 */
export function creativeSlotTarget(
  task: { creativesRequired?: number | null; handoffSourceTaskId?: unknown } | null,
  brief: { briefType?: string | null; creativesRequired?: number | null } | null
): number {
  if (task?.creativesRequired != null && task.creativesRequired >= 1) {
    return Math.min(99, Math.max(1, task.creativesRequired));
  }
  const bt = brief?.briefType;
  const usesSlots =
    bt === "designing" ||
    bt === "copywriting" ||
    (bt === "single_task" &&
      brief?.creativesRequired != null &&
      brief.creativesRequired >= 1);
  if (!usesSlots) return 1;
  return Math.min(99, Math.max(1, brief?.creativesRequired ?? 1));
}

/**
 * Fill the unsubmitted creative slots of a force-completed task with
 * already-approved placeholder deliverables credited to its assignee.
 *
 * Why: a task that needs 15 creatives but only ever had 1 submitted in-app
 * (the rest handed over off-tracker) stayed at "1 / 15 creatives submitted"
 * forever after a manager marked it done, and the assignee got credit for
 * one deliverable instead of fifteen. Marking done is the manager asserting
 * the work landed, so the remaining slots are closed out too.
 *
 * Only runs for tasks that actually use creative slots (target > 1) — an
 * ordinary one-deliverable task never gets a fabricated row. Handoff tasks
 * are skipped: they reference the original task's deliverables.
 */
export async function fillCreativeSlotsForTask(
  ctx: MutationCtx,
  taskId: Id<"tasks">,
  triggeredByUserId: Id<"users">
): Promise<Id<"deliverables">[]> {
  const task = await ctx.db.get(taskId);
  if (!task || task.handoffSourceTaskId) return [];

  const brief = await ctx.db.get(task.briefId);
  const target = creativeSlotTarget(task, brief);
  if (target <= 1) return [];

  const existing = await ctx.db
    .query("deliverables")
    .withIndex("by_task", (q) => q.eq("taskId", taskId))
    .collect();
  // Rejected / sent-back versions don't occupy a slot (same rule as walk()).
  const live = existing.filter(
    (d) =>
      d.status !== "rejected" &&
      d.teamLeadStatus !== "changes_requested" &&
      d.mainAssigneeStatus !== "changes_requested"
  );
  const missing = target - live.length;
  if (missing <= 0) return [];

  const now = Date.now();
  const created: Id<"deliverables">[] = [];
  for (let i = 0; i < missing; i++) {
    const id = await ctx.db.insert("deliverables", {
      taskId,
      submittedBy: task.assigneeId,
      message: FILLED_SLOT_MESSAGE,
      submittedAt: now,
      status: "approved",
      reviewedBy: triggeredByUserId,
      reviewedAt: now,
      reviewNote: OVERRIDE_NOTE,
      teamLeadStatus: "approved",
      teamLeadReviewedBy: triggeredByUserId,
      teamLeadReviewedAt: now,
      teamLeadReviewNote: OVERRIDE_NOTE,
      passedToManagerBy: triggeredByUserId,
      passedToManagerAt: now,
    });
    created.push(id);
  }
  return created;
}

export async function autoApproveDeliverablesForTaskTree(
  ctx: MutationCtx,
  rootTaskId: Id<"tasks">,
  triggeredByUserId: Id<"users">,
  // Placeholder slot rows are for manager force-done overrides only; a
  // normal approval must not invent approved creatives nobody submitted.
  opts: { fillSlots?: boolean } = {}
): Promise<Id<"deliverables">[]> {
  const fillSlots = opts.fillSlots ?? true;
  const touched: Id<"deliverables">[] = [];
  const now = Date.now();

  async function walk(taskId: Id<"tasks">) {
    const dels = await ctx.db
      .query("deliverables")
      .withIndex("by_task", (q) => q.eq("taskId", taskId))
      .collect();

    for (const d of dels) {
      // Rejected and sent-back versions are history, not pending work.
      if (
        d.status === "rejected" ||
        d.teamLeadStatus === "changes_requested" ||
        d.mainAssigneeStatus === "changes_requested"
      ) continue;
      if (
        d.status === "approved" &&
        d.teamLeadStatus === "approved" &&
        d.passedToManagerAt
      ) {
        continue; // already fully approved
      }

      const overrideNote = OVERRIDE_NOTE;

      await ctx.db.patch(d._id, {
        status: "approved",
        reviewedBy: d.reviewedBy ?? triggeredByUserId,
        reviewedAt: d.reviewedAt ?? now,
        reviewNote: d.reviewNote ?? overrideNote,
        teamLeadStatus: "approved",
        teamLeadReviewedBy: d.teamLeadReviewedBy ?? triggeredByUserId,
        teamLeadReviewedAt: d.teamLeadReviewedAt ?? now,
        teamLeadReviewNote: d.teamLeadReviewNote ?? overrideNote,
        passedToManagerBy: d.passedToManagerBy ?? triggeredByUserId,
        passedToManagerAt: d.passedToManagerAt ?? now,
        // Helper sub-task review: also bless if pending so the chain clears
        ...(d.mainAssigneeStatus === "pending"
          ? {
              mainAssigneeStatus: "approved" as const,
              mainAssigneeReviewedBy: triggeredByUserId,
              mainAssigneeReviewedAt: now,
              mainAssigneeReviewNote:
                d.mainAssigneeReviewNote ?? overrideNote,
            }
          : {}),
      });
      touched.push(d._id);
    }

    // Close out the creative slots nobody ever submitted against.
    if (fillSlots) {
      touched.push(...(await fillCreativeSlotsForTask(ctx, taskId, triggeredByUserId)));
    }

    const children = await ctx.db
      .query("tasks")
      .withIndex("by_parent", (q) => q.eq("parentTaskId", taskId))
      .collect();
    for (const c of children) await walk(c._id);
  }

  await walk(rootTaskId);
  return touched;
}

// ─── Changes requested ────────────────────────────

/**
 * "Changes requested and not yet answered": the one definition behind the
 * dashboard's Needs attention rows, the My Tasks mark, the task panel's
 * banner, the Deliverables page's split into open work and History, and the
 * sidebar badge. Check: npx tsx scripts/changeRequests.check.ts
 *
 * A deliverable carries a request for changes when it was sent back at any
 * gate: by the brand manager or assignor (status "rejected", which a redo, a
 * forward and a send-back after client feedback also set), by the team lead,
 * by the main assignee of a helper task, or by the client. The request is
 * answered once anything is submitted on the same task after it, or once the
 * task is done.
 */

export type ChangeRequest = {
  deliverableId: Id<"deliverables">;
  /** The reviewer; null when the client asked. */
  by: Id<"users"> | null;
  fromClient: boolean;
  at: number;
  note: string;
};

type Deliverable = Doc<"deliverables">;
type Task = Doc<"tasks">;

/** The request for changes a deliverable carries, or null. */
export function changeRequestOf(d: Deliverable): ChangeRequest | null {
  const base = { deliverableId: d._id };
  if (d.status === "rejected") {
    // A send-back after client feedback keeps the client's words; a review
    // made after the client's (a redo) carries the reviewer's.
    if (d.clientNote && (d.clientReviewedAt ?? 0) >= (d.reviewedAt ?? 0)) {
      return { ...base, by: null, fromClient: true, at: d.clientReviewedAt ?? d.submittedAt, note: d.clientNote };
    }
    return { ...base, by: d.reviewedBy ?? null, fromClient: false, at: d.reviewedAt ?? d.submittedAt, note: d.reviewNote ?? "" };
  }
  if (d.clientStatus === "client_changes_requested") {
    return { ...base, by: null, fromClient: true, at: d.clientReviewedAt ?? d.submittedAt, note: d.clientNote ?? "" };
  }
  if (d.teamLeadStatus === "changes_requested") {
    return { ...base, by: d.teamLeadReviewedBy ?? null, fromClient: false, at: d.teamLeadReviewedAt ?? d.submittedAt, note: d.teamLeadReviewNote ?? "" };
  }
  if (d.mainAssigneeStatus === "changes_requested") {
    return { ...base, by: d.mainAssigneeReviewedBy ?? null, fromClient: false, at: d.mainAssigneeReviewedAt ?? d.submittedAt, note: d.mainAssigneeReviewNote ?? "" };
  }
  return null;
}

/**
 * The task's requests that no submission has answered yet. Each submission
 * answers one request made before it: oldest request first, each taking the
 * earliest unused submission after it, so on a task with several creatives one
 * resubmission answers one request, not all of them. Deliverables carry no
 * creative-slot number, so requests and submissions pair by time alone.
 */
function unansweredRequests(taskDeliverables: Deliverable[]): ChangeRequest[] {
  const requests = taskDeliverables
    .map(changeRequestOf)
    .filter((r): r is ChangeRequest => r !== null)
    .sort((a, b) => a.at - b.at);
  const submittedAt = taskDeliverables.map((d) => d.submittedAt).sort((a, b) => a - b);
  const used = new Set<number>();
  const open: ChangeRequest[] = [];
  for (const r of requests) {
    const i = submittedAt.findIndex((t, j) => !used.has(j) && t > r.at);
    if (i === -1) open.push(r);
    else used.add(i);
  }
  return open;
}

/** The task's latest request for changes that nobody has answered yet, or null. */
export function openChangeRequest(task: Task | null, taskDeliverables: Deliverable[]): ChangeRequest | null {
  if (!task || isFinished(task.status)) return null;
  const open = unansweredRequests(taskDeliverables);
  return open.length ? open[open.length - 1] : null;
}

/**
 * Who has to rework it: the task's assignee, and also whoever submitted the
 * work when that is someone else still on it. A task given to someone new
 * after the submission (a forward, a send-back after client feedback, a
 * reassignment) leaves the earlier submitter out.
 */
export function reworkerIds(task: Task, d: Deliverable): Id<"users">[] {
  const handedOn = task.assignedAt !== undefined && task.assignedAt > d.submittedAt;
  return d.submittedBy === task.assigneeId || handedOn ? [task.assigneeId] : [task.assigneeId, d.submittedBy];
}

/**
 * Settled: nothing more will happen to this deliverable, so the Deliverables
 * page shows it under History. Approved work on an internal task, work the
 * client approved, work sent back and since resubmitted (or, for `viewer`,
 * sent back to someone else to rework), and anything on a task that is done
 * or gone, or on a brief that is archived or gone (when `brief` is given).
 */
export function isDeliverableSettled(
  d: Deliverable,
  task: Task | null,
  taskDeliverables: Deliverable[],
  viewer?: Id<"users">,
  brief?: Doc<"briefs"> | null
): boolean {
  if (!task || isFinished(task.status)) return true;
  if (brief === null || brief?.status === "archived") return true;
  const r = changeRequestOf(d);
  if (r) {
    const answered = !unansweredRequests(taskDeliverables).some((o) => o.deliverableId === d._id);
    return answered || (viewer !== undefined && !reworkerIds(task, d).includes(viewer));
  }
  if (d.status !== "approved") return false;
  return !task.clientFacing || d.clientStatus === "client_approved";
}

/** The name to show for who asked for the changes. */
export async function requesterName(ctx: QueryCtx, r: ChangeRequest): Promise<string> {
  if (r.fromClient) return "The client";
  const u = r.by ? await ctx.db.get(r.by) : null;
  return u?.name ?? u?.email ?? "A reviewer";
}

/**
 * The open requests `userId` has to rework, newest first. Reads their
 * tasks (tasks.by_assignee), each open task's deliverables
 * (deliverables.by_task), and their newest 200 submissions
 * (deliverables.by_submittedBy) for work they handed in on someone else's
 * task. No whole-table reads.
 */
export async function myOpenChangeRequests(ctx: QueryCtx, userId: Id<"users">) {
  const tasks = new Map<Id<"tasks">, Task>();
  const assigned = await ctx.db
    .query("tasks")
    .withIndex("by_assignee", (q) => q.eq("assigneeId", userId))
    .collect();
  for (const t of assigned) if (!isFinished(t.status)) tasks.set(t._id, t);
  // ponytail: newest 200 submissions only; an open request on an older one, on a
  // task someone else holds, is missed. Index (submittedBy, submittedAt) if it matters.
  const submitted = await ctx.db
    .query("deliverables")
    .withIndex("by_submittedBy", (q) => q.eq("submittedBy", userId))
    .order("desc")
    .take(200);
  for (const d of submitted) {
    if (tasks.has(d.taskId) || !changeRequestOf(d)) continue;
    const t = await ctx.db.get(d.taskId);
    if (t && !isFinished(t.status)) tasks.set(t._id, t);
  }

  const out: { task: Task; brief: Doc<"briefs">; request: ChangeRequest }[] = [];
  for (const task of tasks.values()) {
    const dels = await ctx.db
      .query("deliverables")
      .withIndex("by_task", (q) => q.eq("taskId", task._id))
      .collect();
    const request = openChangeRequest(task, dels);
    if (!request) continue;
    const d = dels.find((x) => x._id === request.deliverableId)!;
    if (!reworkerIds(task, d).includes(userId)) continue;
    const brief = await ctx.db.get(task.briefId);
    // A paused brief takes no resubmission (approvals.submitDeliverable), so nothing to do there yet.
    if (!brief || brief.status === "archived" || brief.status === "on_hold") continue;
    out.push({ task, brief, request });
  }
  return out.sort((a, b) => b.request.at - a.request.at);
}

/**
 * The tasks whose sent-back work `userId` handed in and still has to rework:
 * exactly the open "Changes requested" deliverables on their My Deliverables
 * (one per task), for the sidebar badge. Reads their submissions
 * (deliverables.by_submittedBy, as that page does) and, for the sent-back
 * ones only, the task, its brief and its deliverables (deliverables.by_task).
 */
export async function myReworkTaskIds(ctx: QueryCtx, userId: Id<"users">): Promise<Set<Id<"tasks">>> {
  const mine = await ctx.db
    .query("deliverables")
    .withIndex("by_submittedBy", (q) => q.eq("submittedBy", userId))
    .collect();
  const out = new Set<Id<"tasks">>();
  for (const d of mine) {
    if (out.has(d.taskId) || !changeRequestOf(d)) continue;
    const task = await ctx.db.get(d.taskId);
    if (!task || isFinished(task.status)) continue;
    const brief = await ctx.db.get(task.briefId);
    const dels = await ctx.db
      .query("deliverables")
      .withIndex("by_task", (q) => q.eq("taskId", task._id))
      .collect();
    if (!isDeliverableSettled(d, task, dels, userId, brief)) out.add(d.taskId);
  }
  return out;
}
