import { getAuthUserId } from "./lib/internalAuth";
import { stopTaskTimers } from "./lib/stopTaskTimers";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { v } from "convex/values";
import { syncSingleTaskBriefStatus, syncMultiTaskBriefStatus, syncBriefStatusFromTasks, reopenBriefForNewTask } from "./lib/syncBriefStatus";
import { mergeUpstreamResourcesIntoTask } from "./lib/taskFlowResources";
import { cascadeDoneToChildren } from "./lib/cascadeTaskStatus";
import {
  autoApproveDeliverablesForTaskTree,
  changeRequestOf,
  creativeSlotTarget,
  isDeliverableSettled,
  myOpenChangeRequests,
  myReworkTaskIds,
  requesterName,
} from "./lib/autoApproveDeliverables";
import { resolveCalendarTaskTeam, saveSubmittedCopy } from "./contentCalendar";
import { canViewTask } from "./lib/guards";
import { tagForOversight } from "./lib/tagForOversight";
import type { Doc, Id } from "./_generated/dataModel";
import { isFinished } from "./lib/taskDone";

// One click is one review. A deliverable already sent back waits for its
// resubmission; reviewing it again would notify and count the change twice.
function assertNotSentBack(d: Doc<"deliverables">) {
  if (changeRequestOf(d)) throw new Error("Changes were already requested on this deliverable");
}

// Sent-back work is reworked from the note alone, so it is never empty.
function assertNote(note: string) {
  if (!note.trim()) throw new Error("Write what needs to change before sending it back");
}

// Client feedback the brand manager still has to send back: not on a done task,
// and a request for changes not yet answered by a newer submission (that one
// goes through review instead).
function openClientFeedback(d: Doc<"deliverables">, task: Doc<"tasks"> | null, taskDeliverables: Doc<"deliverables">[]) {
  if (d.status === "rejected" || !task || isFinished(task.status)) return false;
  if (d.clientStatus === "client_denied") return true;
  return d.clientStatus === "client_changes_requested" && !isDeliverableSettled(d, task, taskDeliverables);
}

/**
 * After a task's deliverables are all approved and the task is marked done,
 * propagate its deliverable resources to all downstream connected tasks.
 * This ensures the master brief route passes each task's deliverables
 * sequentially as resources to the next task in line.
 */
export async function propagateResourcesToDownstreamTasks(
  ctx: any,
  taskId: Id<"tasks">,
  briefId: Id<"briefs">
) {
  const downstreamConnections = await ctx.db
    .query("taskConnections")
    .withIndex("by_brief", (q: any) => q.eq("briefId", briefId))
    .collect();

  const targets = downstreamConnections.filter(
    (c: any) => c.sourceTaskId === taskId
  );

  for (const conn of targets) {
    await mergeUpstreamResourcesIntoTask(ctx, conn.targetTaskId, taskId);
  }
}

/**
 * Shared post-approval cascade: when a deliverable becomes status === "approved",
 * check whether all sibling deliverables on the task are approved and, if so,
 * mark the task done (or review for client-facing), cascade to children, auto-
 * approve descendant deliverables, and propagate resources downstream. Mirrors
 * the block at the tail of teamLeadAndManagerApprove / managerApproveFromTeamLead /
 * approveDeliverable so the new submission-auto-approve path stays consistent.
 */
async function finalizeApprovedDeliverable(
  ctx: any,
  taskId: Id<"tasks">,
  briefId: Id<"briefs">,
  triggeredByUserId: Id<"users">,
  now: number
) {
  const allTaskDeliverables = await ctx.db
    .query("deliverables")
    .withIndex("by_task", (q: any) => q.eq("taskId", taskId))
    .collect();
  // Rows sent back at any gate, the client's included, stay on the task after a
  // resubmission; they must not block completion forever. A task with creative
  // slots closes only once every slot has an approved deliverable.
  const live = allTaskDeliverables.filter((d: Doc<"deliverables">) => !changeRequestOf(d));
  const task = await ctx.db.get(taskId);
  const brief = task ? await ctx.db.get(task.briefId) : null;
  const slotTarget = task && !task.handoffSourceTaskId ? creativeSlotTarget(task, brief) : 1;
  const allApproved =
    live.length >= slotTarget && live.every((d: any) => d.status === "approved");

  if (allApproved) {
    if (task?.clientFacing) {
      await ctx.db.patch(taskId, { status: "review" });
      await syncSingleTaskBriefStatus(ctx, briefId, "review");
    } else {
      await ctx.db.patch(taskId, {
        status: "done",
        completedAt: now,
      });
      await stopTaskTimers(ctx, taskId);
      await syncSingleTaskBriefStatus(ctx, briefId, "done");
      await syncMultiTaskBriefStatus(ctx, briefId, taskId);

      await cascadeDoneToChildren(ctx, taskId, triggeredByUserId);
      await autoApproveDeliverablesForTaskTree(ctx, taskId, triggeredByUserId, { fillSlots: false });
    }
    await propagateResourcesToDownstreamTasks(ctx, taskId, briefId);
  }
  await syncBriefStatusFromTasks(ctx, briefId);
}

// ─── Helper: find team lead for a user ─────────────
async function findTeamLeadForUser(ctx: any, userId: string) {
  const userTeams = await ctx.db
    .query("userTeams")
    .withIndex("by_user", (q: any) => q.eq("userId", userId))
    .collect();
  if (userTeams.length === 0) return null;

  const teams = await Promise.all(
    userTeams.map((ut: any) => ctx.db.get(ut.teamId))
  );
  const team = teams.find((t: any) => t);
  return team ? { teamId: team._id, leadId: team.leadId, teamName: team.name } : null;
}

// ─── Helper: does leadId lead ANY of memberId's teams? ─────
// findTeamLeadForUser only sees the member's first team; the TL queue lists
// members of every team the caller leads, so the TL gates check all of them.
async function isTeamLeadOf(ctx: any, leadId: string, memberId: string) {
  const uts = await ctx.db
    .query("userTeams")
    .withIndex("by_user", (q: any) => q.eq("userId", memberId))
    .collect();
  for (const ut of uts) {
    const t = await ctx.db.get(ut.teamId);
    if (t?.leadId === leadId) return true;
  }
  return false;
}

// ─── Helper: who may submit a deliverable on a task ─────
// The assignee, an admin, or a brand manager of the brief's brand (the
// calendar Copy tab lets BMs submit copy they wrote). Closed tasks are
// reopened through Request Changes, never by a fresh submission.
async function assertCanSubmit(ctx: any, userId: Id<"users">, task: any, brief: any) {
  if (isFinished(task.status)) throw new Error("This task is already done");
  // Handed-in work goes to a team lead's queue, and team leads are not part of
  // hiring. Notes and files on the task itself stay among the people who are.
  if (brief?.briefType === "recruitment") {
    throw new Error("Recruitment tasks are not handed in. Put it in the task's discussion or files, and mark it done.");
  }
  if (task.assigneeId === userId) return;
  const me = await ctx.db.get(userId);
  if (me?.role === "admin") return;
  if (brief?.brandId && (await isBrandManager(ctx, userId, brief.brandId))) return;
  throw new Error("Only the task's assignee can submit a deliverable");
}

// ─── Helper: re-derive brief status after a task status change ─────
// Both calls are no-ops for the other brief type.
async function resyncBriefStatus(ctx: any, briefId: Id<"briefs">) {
  await syncSingleTaskBriefStatus(ctx, briefId);
  await syncBriefStatusFromTasks(ctx, briefId);
}

// ─── Helper: move a main-assignee-approved helper deliverable to the TL gate ──
// Called by mainAssigneeApprove so helper work never stalls between gates.
// Clears the TL gate itself when there is no reviewing lead (no team, or the
// lead is the helper or the main assignee who just approved) and hands the
// deliverable to the brand managers instead.
async function routeHelperDeliverableToTeamLead(
  ctx: any,
  deliverable: any,
  subTask: any,
  parentTask: any,
  reviewerId: any
) {
  if (deliverable.teamLeadStatus) return;
  const now = Date.now();
  const reviewer = await ctx.db.get(reviewerId);
  const reviewerName = reviewer?.name ?? "Main assignee";
  const teamInfo = await findTeamLeadForUser(ctx, deliverable.submittedBy);
  const leadId = teamInfo?.leadId;

  if (leadId && leadId !== deliverable.submittedBy && leadId !== reviewerId) {
    await ctx.db.patch(deliverable._id, { teamLeadStatus: "pending" });
    await ctx.db.insert("notifications", {
      recipientId: leadId,
      type: "deliverable_submitted",
      title: "Sub-task deliverable for review",
      message: `${reviewerName} passed a helper deliverable for "${subTask.title}" on "${parentTask.title}" for your review`,
      briefId: subTask.briefId,
      taskId: deliverable.taskId,
      triggeredBy: reviewerId,
      read: false,
      createdAt: now,
    });
    return;
  }

  await ctx.db.patch(deliverable._id, {
    teamLeadStatus: "approved",
    teamLeadReviewedBy: reviewerId,
    teamLeadReviewNote: leadId
      ? "Auto-cleared: the team lead already reviewed this as main assignee or submitter"
      : "Auto-cleared: helper has no team lead",
    teamLeadReviewedAt: now,
    passedToManagerBy: reviewerId,
    passedToManagerAt: now,
  });
  const brief = await ctx.db.get(subTask.briefId);
  if (!brief?.brandId) return;
  const bms = await ctx.db
    .query("brandManagers")
    .withIndex("by_brand", (q: any) => q.eq("brandId", brief.brandId))
    .collect();
  for (const bm of bms) {
    if (bm.managerId === reviewerId) continue;
    await ctx.db.insert("notifications", {
      recipientId: bm.managerId,
      type: "deliverable_submitted",
      title: "Deliverable ready for brand-manager review",
      message: `${reviewerName} approved a helper deliverable for "${subTask.title}" on "${parentTask.title}"`,
      briefId: subTask.briefId,
      taskId: deliverable.taskId,
      triggeredBy: reviewerId,
      read: false,
      createdAt: now,
    });
  }
}

// ─── Helper: content-calendar auto-handoff after a BM-level approval ──
// Shared by every path that lands a deliverable in "approved" so a normal
// BM approval of a calendar Copy task hands off to the next team too.
export async function autoHandoffIfNeeded(
  ctx: any,
  task: any,
  brief: any,
  deliverable: any,
  userId: Id<"users">,
  now: number
) {
  // When a content calendar task's deliverable is approved and the task
  // has handoffTargetTeamId set, the approved work flows to the NEXT
  // team in the entry's sequential chain. If that team already has a
  // linked task on the same entry (created via "+ Add team task"), the
  // deliverable is attached to it as an upstream resource; only when no
  // such task exists is a new handoff task created.
  if (
    brief?.briefType === "content_calendar" &&
    task.handoffTargetTeamId &&
    !task.clientFacing
  ) {
    const targetTeam = await ctx.db.get(task.handoffTargetTeamId);
    if (targetTeam) {
      // Find existing handoff task or create new one
      const existingHandoffs = await ctx.db
        .query("deliverableHandoffs")
        .withIndex("by_source_task", (q: any) =>
          q.eq("sourceTaskId", task._id)
        )
        .collect();
      const alreadyHandedOff = existingHandoffs.some(
        (h: any) => h.targetTeamId === task.handoffTargetTeamId
      );

      if (!alreadyHandedOff) {
        // Build note with creative copy + caption
        const handoffNote = [
          task.creativeCopy ? `Creative Copy:\n${task.creativeCopy}` : "",
          task.caption ? `Caption:\n${task.caption}` : "",
        ]
          .filter(Boolean)
          .join("\n\n");

        // Build reference links from deliverable
        const referenceLinks: string[] = [];
        if (deliverable.link) referenceLinks.push(deliverable.link);
        if (deliverable.fileIds) {
          for (const fid of deliverable.fileIds) {
            const url = await ctx.storage.getUrl(fid);
            if (url) referenceLinks.push(url);
          }
        }
        for (const key of deliverable.r2FileKeys ?? []) {
          referenceLinks.push(`/api/r2-file?key=${encodeURIComponent(key)}`);
        }

        // Look for the next team's EXISTING task on this entry: a
        // sibling (or child, when the source is the parent entry) that
        // belongs to the target team.
        const entryRootId = task.parentTaskId ?? task._id;
        const siblings = await ctx.db
          .query("tasks")
          .withIndex("by_parent", (q: any) =>
            q.eq("parentTaskId", entryRootId)
          )
          .collect();
        const allTeams = await ctx.db.query("teams").collect();
        let existingTarget: any = null;
        for (const sib of siblings.sort(
          (a: any, b: any) => a._creationTime - b._creationTime
        )) {
          if (sib._id === task._id) continue;
          const sibTeam = await resolveCalendarTaskTeam(ctx, sib, allTeams);
          if (sibTeam === task.handoffTargetTeamId) {
            existingTarget = sib;
            break;
          }
        }

        let handoffTaskId: Id<"tasks">;
        let notifyUserId: Id<"users">;

        if (existingTarget) {
          // Feed the existing next-in-line task: merge the approved
          // deliverable's links + upstream copy/caption onto it.
          const mergedLinks = Array.from(
            new Set([
              ...(existingTarget.referenceLinks ?? []),
              ...referenceLinks,
            ])
          );
          await ctx.db.patch(existingTarget._id, {
            handoffSourceTaskId: task._id,
            ...(mergedLinks.length > 0
              ? { referenceLinks: mergedLinks }
              : {}),
            ...(!existingTarget.creativeCopy && task.creativeCopy
              ? { creativeCopy: task.creativeCopy }
              : {}),
            ...(!existingTarget.caption && task.caption
              ? { caption: task.caption }
              : {}),
          });
          handoffTaskId = existingTarget._id;
          notifyUserId = existingTarget.assigneeId;
        } else {
          // No task for that team yet — create one, linked to the entry
          // so it shows up as a team card on the calendar sidebar.
          const targetAssigneeId = targetTeam.leadId;
          const existingTasks = await ctx.db
            .query("tasks")
            .withIndex("by_assignee_sort", (q: any) =>
              q.eq("assigneeId", targetAssigneeId)
            )
            .collect();
          const maxOrder = existingTasks.length
            ? Math.max(...existingTasks.map((t: any) => t.sortOrder))
            : 0;

          handoffTaskId = await ctx.db.insert("tasks", {
            briefId: task.briefId,
            title: `[${targetTeam.name}] ${task.title.replace(/^\[[^\]]+\]\s*/, "")}`,
            description:
              handoffNote || `${targetTeam.name} handoff for: ${task.title}`,
            assigneeId: targetAssigneeId,
            assignedBy: userId,
            status: "pending",
            sortOrder: maxOrder + 1000,
            parentTaskId: entryRootId,
            creativeCopy: task.creativeCopy,
            caption: task.caption,
            handoffSourceTaskId: task._id,
            ...(task.platform ? { platform: task.platform } : {}),
            ...(task.contentType ? { contentType: task.contentType } : {}),
            ...(task.postDate ? { postDate: task.postDate } : {}),
            ...(task.deadline ? { deadline: task.deadline } : {}),
            ...(referenceLinks.length > 0 ? { referenceLinks } : {}),
          });
          await tagForOversight(ctx, {
            taskId: handoffTaskId,
            briefId: task.briefId,
            assigneeId: targetAssigneeId,
            assignedBy: userId,
            source: "content_calendar",
          });
          await reopenBriefForNewTask(ctx, task.briefId);
          notifyUserId = targetAssigneeId;
        }

        // Record the handoff
        await ctx.db.insert("deliverableHandoffs", {
          sourceDeliverableId: deliverable._id,
          sourceTaskId: task._id,
          sourceBriefId: task.briefId,
          targetTaskId: handoffTaskId,
          targetBriefId: task.briefId,
          targetTeamId: task.handoffTargetTeamId,
          handedOffBy: userId,
          handedOffAt: now,
          note: handoffNote || undefined,
        });

        // Ensure target team is linked to brief
        const existingBriefTeams = await ctx.db
          .query("briefTeams")
          .withIndex("by_brief", (q: any) =>
            q.eq("briefId", task.briefId)
          )
          .collect();
        if (
          !existingBriefTeams.some(
            (bt: any) => bt.teamId === task.handoffTargetTeamId
          )
        ) {
          await ctx.db.insert("briefTeams", {
            briefId: task.briefId,
            teamId: task.handoffTargetTeamId!,
          });
        }

        // Notify the next team's assignee
        await ctx.db.insert("notifications", {
          recipientId: notifyUserId,
          type: "task_assigned",
          title: `${targetTeam.name} handoff received`,
          message: `Approved work for "${task.title}" has been passed to your task with its deliverable attached.`,
          briefId: task.briefId,
          taskId: handoffTaskId,
          triggeredBy: userId,
          read: false,
          createdAt: now,
        });
      }
    }
  }
}

// ─── Helper: a deliverable's files (Convex storage + R2 uploads) ──────
async function deliverableFiles(ctx: any, d: any): Promise<{ name: string; url: string }[]> {
  const convexFiles = await Promise.all(
    (d.fileIds ?? []).map(async (fileId: any, idx: number) => ({
      name: d.fileNames?.[idx] ?? "file",
      url: (await ctx.storage.getUrl(fileId)) ?? "",
    }))
  );
  const r2Files = (d.r2FileKeys ?? []).map((key: string, idx: number) => ({
    name: d.r2FileNames?.[idx] ?? "file",
    url: `/api/r2-file?key=${encodeURIComponent(key)}`,
  }));
  return [...convexFiles.filter((f) => f.url), ...r2Files];
}

// ─── Helper: "Send to Assignor" deliverables ────────
// A deliverable sent straight to the task's assignor carries this note. The
// assignor (if an admin) may approve or send it back even when they aren't a
// listed brand manager of the brand — that's the point of the route.
const ASSIGNOR_ROUTE_NOTE = "Sent directly to Assignor";
async function isAssignorReviewer(ctx: any, userId: any, deliverable: any, task: any) {
  if (deliverable?.teamLeadReviewNote !== ASSIGNOR_ROUTE_NOTE) return false;
  if (!task || task.assignedBy !== userId) return false;
  const user = await ctx.db.get(userId);
  return user?.role === "admin";
}

// ─── Helpers: who a deliverable waits on (the Deliverables tabs list these, the badges count them) ──
// A team lead: to review it, or, approved, to pass it on to the brand manager.
function awaitsTeamLead(d: Doc<"deliverables">) {
  return d.teamLeadStatus === "pending" || (d.teamLeadStatus === "approved" && !d.passedToManagerAt);
}

// A brand manager: passed by a team lead, not sent back, its task still open, and on one of their
// brands or sent straight to them as the task's assignor.
function forManager(
  d: Doc<"deliverables">,
  task: Doc<"tasks"> | null | undefined,
  brief: Doc<"briefs"> | null | undefined,
  userId: Id<"users">,
  myBrandIds: ReadonlySet<string>
) {
  if (d.submittedBy === userId || d.teamLeadStatus !== "approved" || d.status === "rejected") return false;
  if (!task || isFinished(task.status)) return false;
  const sentToMe = d.teamLeadReviewNote === ASSIGNOR_ROUTE_NOTE && task.assignedBy === userId;
  return !!(brief?.brandId && myBrandIds.has(brief.brandId)) || sentToMe;
}

// Team-lead-approved work no manager has decided yet (status pending or never set), read by index.
// With the team-lead-pending rows these are every row on either queue, bar approved ones.
async function approvedUndecided(ctx: QueryCtx) {
  return [
    ...(await ctx.db
      .query("deliverables")
      .withIndex("by_teamLeadStatus_status", (q) => q.eq("teamLeadStatus", "approved").eq("status", "pending"))
      .collect()),
    ...(await ctx.db
      .query("deliverables")
      .withIndex("by_teamLeadStatus_status", (q) => q.eq("teamLeadStatus", "approved").eq("status", undefined))
      .collect()),
  ];
}

// ─── The Deliverables page's review tabs, read by index ──
// Each tab lists its rows from these, and the sidebar badge, the dashboard and My Tasks count them, so a
// number never says something its list does not show.

// Team Approvals: their team members' work waiting on them to review or pass on, its task still open.
async function teamLeadTabRows(ctx: QueryCtx, userId: Id<"users">) {
  const teams = await ctx.db.query("teams").withIndex("by_lead", (q) => q.eq("leadId", userId)).collect();
  if (teams.length === 0) return [];
  const memberIds = new Set<string>();
  for (const t of teams) {
    for (const ut of await ctx.db.query("userTeams").withIndex("by_team", (q) => q.eq("teamId", t._id)).collect()) {
      memberIds.add(ut.userId);
    }
  }
  const waiting = [
    ...(await ctx.db
      .query("deliverables")
      .withIndex("by_teamLeadStatus_status", (q) => q.eq("teamLeadStatus", "pending"))
      .collect()),
    ...(await approvedUndecided(ctx)),
  ];
  const rows: Doc<"deliverables">[] = [];
  for (const d of waiting) {
    if (!awaitsTeamLead(d) || !memberIds.has(d.submittedBy) || d.submittedBy === userId) continue;
    if (!isFinished((await ctx.db.get(d.taskId))?.status)) rows.push(d);
  }
  return rows;
}

// Brand Deliverables: work a team lead passed on that no manager has decided, or approved and still to hand
// off (forManager); and on their brands, approved client work not yet sent to the client and client feedback
// still to send back to the team. `undecidedOnly`: just the work waiting on a manager's decision.
async function brandTabRows(ctx: QueryCtx, userId: Id<"users">, undecidedOnly = false) {
  const myBrandIds = new Set<string>(
    (await ctx.db.query("brandManagers").withIndex("by_manager", (q) => q.eq("managerId", userId)).collect()).map(
      (bm) => bm.brandId
    )
  );
  // Only the tasks and briefs behind these rows: reading whole tables here re-ran every admin's sidebar
  // badge on any task write anywhere.
  const tasks = new Map<string, Doc<"tasks"> | null>();
  const briefs = new Map<string, Doc<"briefs"> | null>();
  const place = async (d: Doc<"deliverables">) => {
    if (!tasks.has(d.taskId)) tasks.set(d.taskId, await ctx.db.get(d.taskId));
    const task = tasks.get(d.taskId) ?? null;
    if (task && !briefs.has(task.briefId)) briefs.set(task.briefId, await ctx.db.get(task.briefId));
    return { task, brief: task ? (briefs.get(task.briefId) ?? null) : null };
  };
  // With no brand of your own only work sent straight to you can be yours: the rest's tasks go unread.
  const maybeMine = (d: Doc<"deliverables">) => myBrandIds.size > 0 || d.teamLeadReviewNote === ASSIGNOR_ROUTE_NOTE;
  const onMyBrand = (brief: Doc<"briefs"> | null) => !!brief?.brandId && myBrandIds.has(brief.brandId);

  const passed: Doc<"deliverables">[] = [];
  const readyToSend: Doc<"deliverables">[] = [];
  const clientFeedback: Doc<"deliverables">[] = [];
  for (const d of await approvedUndecided(ctx)) {
    if (!maybeMine(d)) continue;
    const { task, brief } = await place(d);
    if (forManager(d, task, brief, userId, myBrandIds)) passed.push(d);
  }
  if (undecidedOnly) return { passed, readyToSend, clientFeedback };

  // ponytail: the newest 500 approved deliverables only; one approved before them and still waiting to go to
  // the client or to be handed off drops off the tab and the badge alike. Index (status, task open) if it matters.
  const approved = await ctx.db
    .query("deliverables")
    .withIndex("by_status", (q) => q.eq("status", "approved"))
    .order("desc")
    .take(500);
  for (const d of approved.reverse()) {
    if (!maybeMine(d)) continue;
    const { task, brief } = await place(d);
    if (!task) continue;
    // Client work goes to the client first; it is listed once, to be sent.
    if (task.clientFacing && (!d.clientStatus || d.clientStatus === "client_changes_requested") && onMyBrand(brief)) {
      readyToSend.push(d);
    } else if (forManager(d, task, brief, userId, myBrandIds)) {
      // Approved and still to hand off: its task has a handoff target, or handed some of its work off already.
      const handedOff = await ctx.db
        .query("deliverableHandoffs")
        .withIndex("by_source_deliverable", (q) => q.eq("sourceDeliverableId", d._id))
        .first();
      const taskHandedOff =
        !!task.handoffTargetTeamId ||
        !!(await ctx.db
          .query("deliverableHandoffs")
          .withIndex("by_source_task", (q) => q.eq("sourceTaskId", task._id))
          .first());
      if (!handedOff && taskHandedOff) passed.push(d);
    }
  }

  if (myBrandIds.size > 0) {
    for (const status of ["client_changes_requested", "client_denied"] as const) {
      for (const d of await ctx.db.query("deliverables").withIndex("by_clientStatus", (q) => q.eq("clientStatus", status)).collect()) {
        const { task, brief } = await place(d);
        if (!task || !onMyBrand(brief)) continue;
        const siblings =
          status === "client_changes_requested" && !isFinished(task.status)
            ? await ctx.db.query("deliverables").withIndex("by_task", (q) => q.eq("taskId", task._id)).collect()
            : [];
        if (openClientFeedback(d, task, siblings)) clientFeedback.push(d);
      }
    }
    clientFeedback.sort((a, b) => a._creationTime - b._creationTime);
  }
  return { passed, readyToSend, clientFeedback };
}

/** The tasks with work waiting on `userId`'s decision: their Helper Reviews, Team Approvals, and the Brand
 *  Deliverables no manager has decided yet. My Tasks' "Awaiting my review" and the dashboard count these. */
export async function tasksAwaitingMyReview(ctx: QueryCtx, userId: Id<"users">): Promise<Set<Id<"tasks">>> {
  const rows = [
    ...(await mainAssigneeTabRows(ctx, userId)),
    ...(await teamLeadTabRows(ctx, userId)),
    ...(await brandTabRows(ctx, userId, true)).passed,
  ];
  return new Set(rows.map((d) => d.taskId));
}

// ─── Helper: check if user is brand manager ────────
// Super Admins are treated as managers of every brand so they can approve
// or reject deliverables across the org without being explicitly listed in
// brandManagers (matches existing behaviour in scopedBriefs / dashboards).
async function isBrandManager(ctx: any, userId: string, brandId: string) {
  const user = await ctx.db.get(userId);
  if (user && (user as any).isSuperAdmin === true) return true;
  const bms = await ctx.db
    .query("brandManagers")
    .withIndex("by_brand", (q: any) => q.eq("brandId", brandId))
    .collect();
  return bms.some((bm: any) => bm.managerId === userId);
}

// Strict brand-manager check: ignores the super-admin shortcut.
// Used only by self-approval / TL-auto-skip detection so a super-admin who
// happens to submit a deliverable isn't auto-treated as a peer BM.
async function isExplicitBrandManager(ctx: any, userId: string, brandId: string) {
  const bms = await ctx.db
    .query("brandManagers")
    .withIndex("by_brand", (q: any) => q.eq("brandId", brandId))
    .collect();
  return bms.some((bm: any) => bm.managerId === userId);
}

// ─── Queries ────────────────────────────────────────

export const listDeliverables = query({
  args: { taskId: v.optional(v.id("tasks")) },
  handler: async (ctx, { taskId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];

    let deliverables;
    if (taskId) {
      // One task's deliverables: only for whoever may open that task (its panel's own rule, tasks.getTaskDetail).
      const [me, task] = await Promise.all([ctx.db.get(userId), ctx.db.get(taskId)]);
      if (!me || !task || !(await canViewTask(ctx, me, task))) return [];
      deliverables = await ctx.db
        .query("deliverables")
        .withIndex("by_task", (q) => q.eq("taskId", taskId))
        .collect();
    } else {
      deliverables = await ctx.db
        .query("deliverables")
        .withIndex("by_submittedBy", (q) => q.eq("submittedBy", userId))
        .collect();
    }

    const users = await ctx.db.query("users").collect();
    const allTeams = await ctx.db.query("teams").collect();
    // Fetch only the tasks and briefs these deliverables point at. Reading
    // both whole tables made every task window wait a second or more, and
    // re-run on any task change anywhere.
    const docCache = new Map<string, any>();
    const get = async (id: any): Promise<any> => {
      if (!id) return null;
      if (!docCache.has(id)) docCache.set(id, await ctx.db.get(id));
      return docCache.get(id);
    };
    // A sent-back deliverable is settled once its task has a newer submission,
    // so only those tasks' deliverables are read.
    const taskDeliverables = new Map<string, Doc<"deliverables">[]>();
    const siblingsOf = async (tid: Id<"tasks">) => {
      if (!taskDeliverables.has(tid)) {
        taskDeliverables.set(
          tid,
          taskId ? deliverables : await ctx.db.query("deliverables").withIndex("by_task", (q) => q.eq("taskId", tid)).collect()
        );
      }
      return taskDeliverables.get(tid)!;
    };

    const results = await Promise.all(
      deliverables.map(async (d) => {
        const submitter = users.find((u) => u._id === d.submittedBy);
        const reviewer = d.reviewedBy ? users.find((u) => u._id === d.reviewedBy) : null;
        const teamLeadReviewer = d.teamLeadReviewedBy ? users.find((u) => u._id === d.teamLeadReviewedBy) : null;
        const task = await get(d.taskId);
        const brief = task ? await get(task.briefId) : null;

        const files = await deliverableFiles(ctx, d);

        // Find submitter's team and lead
        let teamLeadName: string | null = null;
        let teamName: string | null = null;
        if (d.teamLeadReviewedBy) {
          teamLeadName = teamLeadReviewer?.name ?? teamLeadReviewer?.email ?? null;
          const submitterTeams = await ctx.db
            .query("userTeams")
            .withIndex("by_user", (q) => q.eq("userId", d.submittedBy))
            .collect();
          for (const ut of submitterTeams) {
            const team = allTeams.find((t) => t._id === ut.teamId);
            if (team && team.leadId === d.teamLeadReviewedBy) {
              teamName = team.name;
              break;
            }
          }
        }

        const isSubTask = !!task?.isHelper;
        let parentTaskTitle: string | null = null;
        let mainAssigneeName: string | null = null;
        const mainAssigneeReviewer = d.mainAssigneeReviewedBy
          ? users.find((u) => u._id === d.mainAssigneeReviewedBy)
          : null;
        if (isSubTask && task?.parentTaskId) {
          const parentTask = await get(task.parentTaskId);
          parentTaskTitle = parentTask?.title ?? null;
          const ma = parentTask ? users.find((u) => u._id === parentTask.assigneeId) : null;
          mainAssigneeName = ma?.name ?? ma?.email ?? null;
        }

        // Nothing more will happen to it: the Deliverables page shows it under
        // History. Still open and sent back to you: yours to rework. A done
        // task settles it without reading its other deliverables.
        const sentBack = !!changeRequestOf(d);
        const needSiblings = sentBack && !!task && !isFinished(task.status);
        const settled = isDeliverableSettled(d, task, needSiblings ? await siblingsOf(d.taskId) : [], userId, brief);

        return {
          ...d,
          submitterName: submitter?.name ?? submitter?.email ?? "Unknown",
          reviewerName: reviewer?.name ?? reviewer?.email,
          taskTitle: task?.title ?? "Unknown",
          taskDuration: task?.duration ?? "-",
          briefTitle: brief?.title ?? "Unknown",
          briefId: brief?._id,
          briefType: brief?.briefType ?? null,
          brandId: brief?.brandId,
          files,
          teamLeadReviewerName: teamLeadName,
          teamName,
          isSubTask,
          parentTaskTitle,
          mainAssigneeName,
          mainAssigneeReviewerName: mainAssigneeReviewer?.name ?? mainAssigneeReviewer?.email ?? null,
          /** Sent back at some gate (changeRequestOf). */
          sentBack,
          settled,
          needsRework: sentBack && !settled,
        };
      })
    );
    return results.sort((a, b) => b.submittedAt - a.submittedAt);
  },
});

/** Your work sent back for changes and not yet resubmitted: the dashboard's
 *  Needs attention rows, the My Tasks mark and the employee's task cards. */
export const listMyChangeRequests = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const open = await myOpenChangeRequests(ctx, userId);
    return await Promise.all(
      open.map(async ({ task, brief, request }) => ({
        taskId: task._id,
        taskTitle: task.title,
        briefTitle: brief.title,
        deliverableId: request.deliverableId,
        requestedBy: await requesterName(ctx, request),
        requestedAt: request.at,
        note: request.note,
      }))
    );
  },
});

export const listTeamLeadPendingApprovals = query({
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];

    // A closed (done) task is authoritative: teamLeadTabRows drops its deliverables too.
    const pending = await teamLeadTabRows(ctx, userId);
    if (pending.length === 0) return [];
    const allDeliverables = await ctx.db.query("deliverables").collect();
    const tasks = await ctx.db.query("tasks").collect();

    const users = await ctx.db.query("users").collect();
    const briefs = await ctx.db.query("briefs").collect();
    const brands = await ctx.db.query("brands").collect();

    const results = await Promise.all(
      pending.map(async (d) => {
        const submitter = users.find((u) => u._id === d.submittedBy);
        const task = tasks.find((t) => t._id === d.taskId);
        const brief = task ? briefs.find((b) => b._id === task.briefId) : null;
        const brand = brief?.brandId ? brands.find((b) => b._id === brief.brandId) : null;

        const brandManagerEntries = brief?.brandId
          ? await ctx.db
              .query("brandManagers")
              .withIndex("by_brand", (q) => q.eq("brandId", brief.brandId!))
              .collect()
          : [];
        const brandManagers = brandManagerEntries
          .map((bm) => {
            const mgr = users.find((u) => u._id === bm.managerId);
            return mgr ? { _id: mgr._id, name: mgr.name ?? mgr.email ?? "Unknown" } : null;
          })
          .filter(Boolean);

        const isAlsoBrandManager = brandManagerEntries.some(
          (bm) => bm.managerId === userId
        );

        const files = await deliverableFiles(ctx, d);

        const isSubTask = !!task?.isHelper;
        let mainAssigneeName: string | null = null;
        let parentTaskTitle: string | null = null;
        if (isSubTask && task?.parentTaskId) {
          const parentTask = tasks.find((t) => t._id === task.parentTaskId);
          parentTaskTitle = parentTask?.title ?? null;
          const mainAssignee = parentTask ? users.find((u) => u._id === parentTask.assigneeId) : null;
          mainAssigneeName = mainAssignee?.name ?? mainAssignee?.email ?? null;
        }
        const mainAssigneeReviewer = d.mainAssigneeReviewedBy
          ? users.find((u) => u._id === d.mainAssigneeReviewedBy)
          : null;

        // Task-level grouping info for creative-slot briefs
        const taskSiblings = allDeliverables.filter((s) => s.taskId === d.taskId);
        const taskDeliverableCount = taskSiblings.length;
        const taskApprovedByTLCount = taskSiblings.filter(
          (s) => s.teamLeadStatus === "approved"
        ).length;

        return {
          ...d,
          submitterName: submitter?.name ?? submitter?.email ?? "Unknown",
          taskTitle: task?.title ?? "Unknown",
          taskDuration: task?.duration ?? "-",
          briefTitle: brief?.title ?? "Unknown",
          briefId: brief?._id,
          brandName: brand?.name ?? "No Brand",
          brandId: brief?.brandId,
          brandManagers,
          isAlsoBrandManager,
          files,
          isSubTask,
          parentTaskTitle,
          mainAssigneeName,
          mainAssigneeApproved: d.mainAssigneeStatus === "approved",
          mainAssigneeReviewerName: mainAssigneeReviewer?.name ?? mainAssigneeReviewer?.email ?? null,
          taskDeliverableCount,
          taskApprovedByTLCount,
        };
      })
    );
    return results.sort((a, b) => b.submittedAt - a.submittedAt);
  },
});

export const listManagerDeliverables = query({
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];

    // The tab's rows (the sidebar badge counts the same): TL-approved work on your brands or sent straight
    // to you, waiting to be received, decided or handed off; client work to send; client feedback.
    const { passed, readyToSend, clientFeedback } = await brandTabRows(ctx, userId);
    if (passed.length + readyToSend.length + clientFeedback.length === 0) return [];

    const allDeliverables = await ctx.db.query("deliverables").collect();
    const tasks = await ctx.db.query("tasks").collect();
    const briefs = await ctx.db.query("briefs").collect();
    const users = await ctx.db.query("users").collect();
    const brands = await ctx.db.query("brands").collect();
    const allTeams = await ctx.db.query("teams").collect();

    // Pre-fetch all handoff records for checking handed-off status
    const allHandoffs = await ctx.db.query("deliverableHandoffs").collect();
    const handedOffDeliverableIds = new Set(allHandoffs.map((h: any) => h.sourceDeliverableId as string));

    const results = await Promise.all(
      passed.map(async (d) => {
        const submitter = users.find((u) => u._id === d.submittedBy);
        const teamLeadReviewer = d.teamLeadReviewedBy
          ? users.find((u) => u._id === d.teamLeadReviewedBy)
          : null;
        const task = tasks.find((t) => t._id === d.taskId);
        const brief = task ? briefs.find((b) => b._id === task.briefId) : null;
        const brand = brief?.brandId ? brands.find((b) => b._id === brief.brandId) : null;

        let teamName: string | null = null;
        if (d.teamLeadReviewedBy) {
          const submitterUserTeams = await ctx.db
            .query("userTeams")
            .withIndex("by_user", (q) => q.eq("userId", d.submittedBy))
            .collect();
          for (const ut of submitterUserTeams) {
            const team = allTeams.find((t) => t._id === ut.teamId);
            if (team && team.leadId === d.teamLeadReviewedBy) {
              teamName = team.name;
              break;
            }
          }
        }

        const files = await deliverableFiles(ctx, d);

        // Check if this deliverable has been handed off already
        const handoffs = await ctx.db
          .query("deliverableHandoffs")
          .withIndex("by_source_deliverable", (q) => q.eq("sourceDeliverableId", d._id))
          .collect();
        const isHandedOff = handoffs.length > 0;
        const handoffTargetTeamName = isHandedOff
          ? allTeams.find((t) => t._id === handoffs[0].targetTeamId)?.name ?? null
          : null;

        // Check if the task is marked for handoff
        const taskHasHandoffTarget = !!task?.handoffTargetTeamId;

        // Check if there are chain tasks (handoff tasks) from this source task that aren't done
        let hasIncompleteChainTasks = false;
        if (task) {
          const sourceHandoffs = await ctx.db
            .query("deliverableHandoffs")
            .withIndex("by_source_task", (q) => q.eq("sourceTaskId", task._id))
            .collect();
          if (sourceHandoffs.length > 0) {
            for (const h of sourceHandoffs) {
              const chainTask = await ctx.db.get(h.targetTaskId);
              if (chainTask && !isFinished(chainTask.status)) {
                hasIncompleteChainTasks = true;
                break;
              }
            }
          }
        }

        // Compute task-level grouping info for creative-slot briefs
        const taskSiblings = allDeliverables.filter((s) => s.taskId === d.taskId);
        const taskDeliverableCount = taskSiblings.length;
        const taskApprovedCount = taskSiblings.filter((s) => s.status === "approved").length;
        const allTaskDeliverablesHandedOff = taskSiblings.every((s) =>
          handedOffDeliverableIds.has(s._id as string)
        );

        return {
          ...d,
          submitterName: submitter?.name ?? submitter?.email ?? "Unknown",
          taskTitle: task?.title ?? "Unknown",
          taskDuration: task?.duration ?? "-",
          briefTitle: brief?.title ?? "Unknown",
          briefId: brief?._id,
          briefType: brief?.briefType ?? null,
          brandName: brand?.name ?? "No Brand",
          brandId: brief?.brandId,
          teamLeadReviewerName: teamLeadReviewer?.name ?? teamLeadReviewer?.email ?? null,
          teamName,
          files,
          taskClientFacing: task?.clientFacing ?? false,
          clientStatus: d.clientStatus,
          awaitingHandoff: !d.passedToManagerAt,
          isHandedOff,
          handoffTargetTeamName,
          taskHasHandoffTarget,
          hasIncompleteChainTasks,
          taskDeliverableCount,
          taskApprovedCount,
          allTaskDeliverablesHandedOff,
        };
      })
    );

    // Client feedback deliverables (changes requested or denied by client)
    const briefTeams = await ctx.db.query("briefTeams").collect();
    const allUserTeams = await ctx.db.query("userTeams").collect();

    const clientFeedbackResults = await Promise.all(
      clientFeedback.map(async (d) => {
        const task = tasks.find((t) => t._id === d.taskId);
        const brief = task ? briefs.find((b) => b._id === task.briefId) : null;
        const brand = brief?.brandId ? brands.find((b) => b._id === brief.brandId) : null;
        const submitter = users.find((u) => u._id === d.submittedBy);

        const bTeams = briefTeams.filter((bt) => bt.briefId === brief?._id);
        const teamMemberIds = new Set<string>();
        for (const bt of bTeams) {
          const members = allUserTeams.filter((ut) => ut.teamId === bt.teamId);
          for (const m of members) teamMemberIds.add(m.userId);
        }
        const teamMembersList = [...teamMemberIds].map((id) => {
          const u = users.find((usr) => usr._id === id);
          return u ? { _id: u._id, name: u.name ?? u.email ?? "Unknown" } : null;
        }).filter(Boolean);

        const files = await deliverableFiles(ctx, d);

        return {
          ...d,
          submitterName: submitter?.name ?? submitter?.email ?? "Unknown",
          taskTitle: task?.title ?? "Unknown",
          briefTitle: brief?.title ?? "Unknown",
          briefId: brief?._id,
          brandName: brand?.name ?? "No Brand",
          brandId: brief?.brandId,
          files,
          taskClientFacing: task?.clientFacing ?? false,
          clientStatus: d.clientStatus,
          clientNote: d.clientNote ?? null,
          teamMembers: teamMembersList,
          _clientFeedback: true as const,
        };
      })
    );

    const sendToClientResults = await Promise.all(
      readyToSend.map(async (d) => {
        const submitter = users.find((u) => u._id === d.submittedBy);
        const task = tasks.find((t) => t._id === d.taskId);
        const brief = task ? briefs.find((b) => b._id === task.briefId) : null;
        const brand = brief?.brandId ? brands.find((b) => b._id === brief.brandId) : null;
        const files = await deliverableFiles(ctx, d);
        return {
          ...d,
          submitterName: submitter?.name ?? submitter?.email ?? "Unknown",
          taskTitle: task?.title ?? "Unknown",
          taskDuration: task?.duration ?? "-",
          briefTitle: brief?.title ?? "Unknown",
          briefId: brief?._id,
          brandName: brand?.name ?? "No Brand",
          brandId: brief?.brandId,
          files,
          taskClientFacing: true as const,
          _sendToClient: true as const,
        };
      })
    );

    return [
      ...results.sort((a, b) => b.submittedAt - a.submittedAt),
      ...sendToClientResults,
      ...clientFeedbackResults,
    ];
  },
});

export const getTeamLeadPendingCount = query({
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return 0;
    return (await teamLeadTabRows(ctx, userId)).length;
  },
});

// ─── Approved Work Queries ──────────────────────────

export const listClientApprovedDeliverables = query({
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];

    const currentUser = await ctx.db.get(userId);
    if (!currentUser) return [];

    let allowedBrandIds: Set<string> | null = null;
    if (currentUser.role === "admin" && !currentUser.isSuperAdmin) {
      const brandManagerLinks = await ctx.db
        .query("brandManagers")
        .withIndex("by_manager", (q) => q.eq("managerId", userId))
        .collect();
      allowedBrandIds = new Set(brandManagerLinks.map((bm) => bm.brandId));
    }

    const allDeliverables = await ctx.db.query("deliverables").collect();
    const tasks = await ctx.db.query("tasks").collect();
    const tasksById = new Map(tasks.map((t) => [t._id, t]));

    // Approved Work covers two flavours of "shipped":
    //   1. Client-facing tasks where the client has explicitly approved
    //      (`clientStatus === "client_approved"`).
    //   2. Internal / non-client-facing tasks where the brand manager has
    //      approved the deliverable (`status === "approved"`) and there is
    //      no client review in flight. These never get a `clientStatus` so
    //      the old query hid them entirely — super admins were missing
    //      every brand whose work doesn't go through the JSR portal.
    const approved = allDeliverables.filter((d) => {
      if (d.clientStatus === "client_approved") return true;
      if (d.status !== "approved") return false;
      const task = tasksById.get(d.taskId);
      if (!task) return false;
      // Skip client-facing deliverables that have not yet earned a client
      // approval — those belong to "in flight" not "approved work".
      if (task.clientFacing) return false;
      return true;
    });
    if (approved.length === 0) return [];

    const briefs = await ctx.db.query("briefs").collect();
    const brands = await ctx.db.query("brands").collect();
    const users = await ctx.db.query("users").collect();
    // Pre-fetch team membership so we can attach team info per submitter
    // without N+1 queries inside the result loop.
    const allUserTeams = await ctx.db.query("userTeams").collect();
    const allTeams = await ctx.db.query("teams").collect();

    const results = await Promise.all(
      approved.map(async (d) => {
        const task = tasks.find((t) => t._id === d.taskId);
        const brief = task ? briefs.find((b) => b._id === task.briefId) : null;

        if (allowedBrandIds && (!brief?.brandId || !allowedBrandIds.has(brief.brandId))) {
          return null;
        }

        const brand = brief?.brandId
          ? brands.find((b) => b._id === brief.brandId)
          : null;
        const manager = brief?.assignedManagerId
          ? users.find((u) => u._id === brief.assignedManagerId)
          : null;
        const submitter = users.find((u) => u._id === d.submittedBy);

        // Resolve every team this submitter belongs to (for the filter
        // dropdown). Pick the first as the primary teamName label.
        const submitterTeamLinks = allUserTeams.filter(
          (ut) => ut.userId === d.submittedBy
        );
        const submitterTeams = submitterTeamLinks
          .map((ut) => allTeams.find((t) => t._id === ut.teamId))
          .filter((t): t is NonNullable<typeof t> => !!t)
          .map((t) => ({ id: t._id as string, name: t.name }));

        const files = await deliverableFiles(ctx, d);

        // Approval source: client (JSR) vs internal (BM only). Used by the
        // UI so internally-approved items don't claim a phantom client.
        const approvalSource: "client" | "internal" =
          d.clientStatus === "client_approved" ? "client" : "internal";
        const approvedAt =
          d.clientReviewedAt ?? d.reviewedAt ?? d.submittedAt;

        return {
          _id: d._id,
          taskTitle: task?.title ?? "Unknown",
          briefTitle: brief?.title ?? "Unknown",
          briefId: brief?._id,
          brandName: brand?.name ?? "No Brand",
          brandId: brief?.brandId,
          managerName: manager?.name ?? manager?.email ?? "Unknown",
          managerId: brief?.assignedManagerId,
          submitterName: submitter?.name ?? submitter?.email ?? "Unknown",
          submitterId: d.submittedBy,
          submitterTeams,
          submittedAt: d.submittedAt,
          clientReviewedAt: d.clientReviewedAt,
          clientNote: d.clientNote,
          approvalSource,
          approvedAt,
          message: d.message,
          link: d.link,
          files,
        };
      })
    );

    return results
      .filter((r): r is NonNullable<typeof r> => r !== null)
      .sort((a, b) => (b.approvedAt ?? 0) - (a.approvedAt ?? 0));
  },
});

export const getApprovedWorkStats = query({
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;

    const currentUser = await ctx.db.get(userId);
    if (!currentUser) return null;

    let allowedBrandIds: Set<string> | null = null;
    if (currentUser.role === "admin" && !currentUser.isSuperAdmin) {
      const brandManagerLinks = await ctx.db
        .query("brandManagers")
        .withIndex("by_manager", (q) => q.eq("managerId", userId))
        .collect();
      allowedBrandIds = new Set(brandManagerLinks.map((bm) => bm.brandId));
    }

    const allDeliverables = await ctx.db.query("deliverables").collect();
    const allBriefs = await ctx.db.query("briefs").collect();
    const allTasks = await ctx.db.query("tasks").collect();

    const scopedBriefs = allowedBrandIds
      ? allBriefs.filter((b) => b.brandId && allowedBrandIds!.has(b.brandId))
      : allBriefs;
    const scopedBriefIds = new Set(scopedBriefs.map((b) => b._id));
    const scopedTasks = allTasks.filter((t) => scopedBriefIds.has(t.briefId));
    const scopedTaskIds = new Set(scopedTasks.map((t) => t._id));
    const scopedDeliverables = allowedBrandIds
      ? allDeliverables.filter((d) => scopedTaskIds.has(d.taskId))
      : allDeliverables;

    const sentToClient = scopedDeliverables.filter(
      (d) => d.clientStatus !== undefined
    ).length;
    const clientApproved = scopedDeliverables.filter(
      (d) => d.clientStatus === "client_approved"
    ).length;
    // Total approved deliverables: client-approved OR BM-approved on a
    // non-client-facing task (matches listClientApprovedDeliverables).
    const tasksByIdForStats = new Map(scopedTasks.map((t) => [t._id, t]));
    const totalApproved = scopedDeliverables.filter((d) => {
      if (d.clientStatus === "client_approved") return true;
      if (d.status !== "approved") return false;
      const t = tasksByIdForStats.get(d.taskId);
      return !!t && !t.clientFacing;
    }).length;

    const totalBriefs = scopedBriefs.length;

    const clientFacingTaskBriefIds = new Set(
      scopedTasks.filter((t) => t.clientFacing).map((t) => t.briefId)
    );
    const clientBriefs = scopedBriefs.filter((b) =>
      clientFacingTaskBriefIds.has(b._id)
    ).length;
    const internalBriefs = totalBriefs - clientBriefs;

    return {
      sentToClient,
      clientApproved,
      totalApproved,
      totalBriefs,
      clientBriefs,
      internalBriefs,
    };
  },
});

// ─── Mutations ──────────────────────────────────────

export const submitDeliverable = mutation({
  args: {
    taskId: v.id("tasks"),
    message: v.string(),
    link: v.optional(v.string()),
    fileIds: v.optional(v.array(v.id("_storage"))),
    fileNames: v.optional(v.array(v.string())),
    r2FileKeys: v.optional(v.array(v.string())),
    r2FileNames: v.optional(v.array(v.string())),
    /** A calendar post's copy task hands its copy in with the deliverable (contentCalendar.saveSubmittedCopy). */
    creativeCopy: v.optional(v.string()),
    caption: v.optional(v.string()),
  },
  handler: async (ctx, { taskId, message, link, fileIds, fileNames, r2FileKeys, r2FileNames, creativeCopy, caption }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");

    const task = await ctx.db.get(taskId);
    if (!task) throw new Error("Task not found");

    const isSubTask = !!task.isHelper;
    let parentTask: any = null;
    if (isSubTask) {
      parentTask = await ctx.db.get(task.parentTaskId!);
    }

    // Resolve the submitter's role overlap with the gates this deliverable
    // would otherwise pass through. Any gate the submitter would own gets
    // auto-cleared with an audit note so nobody approves their own work.
    const brief = await ctx.db.get(task.briefId);
    if (brief?.status === "on_hold") {
      throw new Error("This brief is on hold. You cannot submit work until it is resumed.");
    }
    await assertCanSubmit(ctx, userId, task, brief);
    const brandId = brief?.brandId ?? null;
    const submitterIsMainAssignee = isSubTask && parentTask?.assigneeId === userId;
    const teamInfo = await findTeamLeadForUser(ctx, userId);
    const submitterIsTL = !!(teamInfo && teamInfo.leadId === userId);
    const peerBMs = brandId
      ? (await ctx.db
          .query("brandManagers")
          .withIndex("by_brand", (q) => q.eq("brandId", brandId))
          .collect()).filter((bm) => bm.managerId !== userId)
      : [];
    const submitterIsBM = brandId
      ? await isExplicitBrandManager(ctx, userId, brandId)
      : false;
    const submitterIsSoleBM = submitterIsBM && peerBMs.length === 0;

    const now = Date.now();
    const insert: Record<string, any> = {
      taskId,
      submittedBy: userId,
      message,
      link,
      submittedAt: now,
      status: "pending",
      ...(fileIds && fileIds.length > 0 ? { fileIds } : {}),
      ...(fileNames && fileNames.length > 0 ? { fileNames } : {}),
      ...(r2FileKeys && r2FileKeys.length > 0 ? { r2FileKeys } : {}),
      ...(r2FileNames && r2FileNames.length > 0 ? { r2FileNames } : {}),
    };

    // Layer the gates from innermost (sub-task main-assignee) outward.
    if (isSubTask) {
      if (submitterIsMainAssignee) {
        // Sub-task helper IS their own main assignee — clear that gate and
        // route straight to TL.
        insert.mainAssigneeStatus = "approved";
        insert.mainAssigneeReviewedBy = userId;
        insert.mainAssigneeReviewNote = "Auto-cleared: submitter is the main assignee";
        insert.mainAssigneeReviewedAt = now;
        insert.teamLeadStatus = "pending";
      } else {
        insert.mainAssigneeStatus = "pending";
      }
    } else {
      insert.teamLeadStatus = "pending";
    }

    // TL gate
    const tlGatePending = insert.teamLeadStatus === "pending";
    if (tlGatePending && submitterIsTL) {
      insert.teamLeadStatus = "approved";
      insert.teamLeadReviewedBy = userId;
      insert.teamLeadReviewNote = "Auto-cleared: submitter is the team lead";
      insert.teamLeadReviewedAt = now;
      insert.passedToManagerBy = userId;
      insert.passedToManagerAt = now;
    }

    // BM gate — only if the TL gate is now resolved (either by approval or auto-skip)
    // and the brief actually has a brand attached (matches teamLeadAndManagerApprove guard).
    const tlResolved = insert.teamLeadStatus === "approved";
    const fullAutoApprove = tlResolved && submitterIsBM && !!brandId;
    if (fullAutoApprove) {
      insert.status = "approved";
      insert.reviewedBy = userId;
      insert.reviewNote = submitterIsSoleBM
        ? "Auto-cleared: submitter is the sole BM for this brand"
        : "Auto-cleared: submitter is a brand manager";
      insert.reviewedAt = now;
    }

    const deliverableId = await ctx.db.insert("deliverables", insert as any);
    await saveSubmittedCopy(ctx, task, brief, userId, deliverableId, { creativeCopy, caption }, now);

    if (!isFinished(task.status) && task.status !== "review") {
      await ctx.db.patch(taskId, {
        status: "review",
        ...(!task.submittedForReviewAt ? { submittedForReviewAt: now } : {}),
      });
    } else if (!task.submittedForReviewAt) {
      await ctx.db.patch(taskId, { submittedForReviewAt: now });
    }

    // Run the shared post-approval cascade if we just landed in approved state.
    if (fullAutoApprove) {
      await finalizeApprovedDeliverable(ctx, taskId, task.briefId, userId, now);
      // The task as it is now: the copy just handed in goes on to the next team.
      await autoHandoffIfNeeded(ctx, await ctx.db.get(taskId), brief, await ctx.db.get(deliverableId), userId, now);
    } else {
      await resyncBriefStatus(ctx, task.briefId);
    }

    const user = await ctx.db.get(userId);
    const submitterName = user?.name ?? "Someone";

    // Notification routing depends on which gate is the "next" one.
    if (fullAutoApprove) {
      // Submission already fully approved. Tell the submitter so they have a record;
      // log activity for audit trail.
      await ctx.db.insert("notifications", {
        recipientId: userId,
        type: "deliverable_approved",
        title: "Deliverable auto-approved",
        message: `Your deliverable for "${task.title}" was auto-approved because you hold all review gates.`,
        briefId: task.briefId,
        taskId,
        triggeredBy: userId,
        read: false,
        createdAt: now,
      });
      await ctx.db.insert("activityLog", {
        briefId: task.briefId,
        taskId,
        userId,
        action: "deliverable_auto_approved_on_submission",
        details: JSON.stringify({
          taskTitle: task.title,
          briefTitle: brief?.title,
          reason: "submitter_holds_all_gates",
          soleBM: submitterIsSoleBM,
        }),
        timestamp: now,
      });
    } else if (tlResolved) {
      // TL gate auto-cleared. Notify peer BMs of the brand (excluding submitter).
      for (const bm of peerBMs) {
        await ctx.db.insert("notifications", {
          recipientId: bm.managerId,
          type: "deliverable_submitted",
          title: "Deliverable ready for brand-manager review",
          message: `${submitterName} submitted a deliverable for "${task.title}". Their team-lead gate auto-cleared.`,
          briefId: task.briefId,
          taskId,
          triggeredBy: userId,
          read: false,
          createdAt: now,
        });
      }
      if (submitterIsTL) {
        await ctx.db.insert("activityLog", {
          briefId: task.briefId,
          taskId,
          userId,
          action: "team_lead_auto_approved_on_submission",
          details: JSON.stringify({ taskTitle: task.title, briefTitle: brief?.title }),
          timestamp: now,
        });
      }
    } else if (isSubTask && parentTask) {
      // Standard sub-task path: notify parent task's main assignee.
      await ctx.db.insert("notifications", {
        recipientId: parentTask.assigneeId,
        type: "deliverable_submitted",
        title: "Helper deliverable for review",
        message: `${submitterName} submitted a deliverable for their sub-task on "${parentTask.title}"`,
        briefId: task.briefId,
        taskId,
        triggeredBy: userId,
        read: false,
        createdAt: now,
      });
    } else {
      // Standard top-level path: notify the submitter's TL and the assigner.
      if (teamInfo?.leadId) {
        await ctx.db.insert("notifications", {
          recipientId: teamInfo.leadId,
          type: "deliverable_submitted",
          title: "Deliverable submitted for review",
          message: `${submitterName} submitted a deliverable for "${task.title}"`,
          briefId: task.briefId,
          taskId,
          triggeredBy: userId,
          read: false,
          createdAt: now,
        });
      }

      if (task.assignedBy !== teamInfo?.leadId) {
        await ctx.db.insert("notifications", {
          recipientId: task.assignedBy,
          type: "deliverable_submitted",
          title: "Deliverable submitted",
          message: `${submitterName} submitted a deliverable for "${task.title}"`,
          briefId: task.briefId,
          taskId,
          triggeredBy: userId,
          read: false,
          createdAt: now,
        });
      }
    }

    return deliverableId;
  },
});

/**
 * Edit a deliverable's content (message, link, files) before any reviewer
 * has acted on it. Submitter-only; silent (no notifications fired).
 *
 * TODO: orphaned _storage / R2 file refs from replaced uploads accumulate —
 * no cleanup helper exists in the repo today. Add a lazy cleanup pass when
 * we have one.
 */
export const editDeliverable = mutation({
  args: {
    deliverableId: v.id("deliverables"),
    message: v.string(),
    link: v.optional(v.string()),
    fileIds: v.optional(v.array(v.id("_storage"))),
    fileNames: v.optional(v.array(v.string())),
    r2FileKeys: v.optional(v.array(v.string())),
    r2FileNames: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");

    const deliverable = await ctx.db.get(args.deliverableId);
    if (!deliverable) throw new Error("Deliverable not found");

    if (deliverable.submittedBy !== userId) {
      throw new Error("Only the submitter can edit this deliverable");
    }
    if (deliverable.status === "approved" || deliverable.status === "rejected") {
      throw new Error("This deliverable has already been reviewed");
    }
    const isSubTask = !!deliverable.mainAssigneeStatus;
    if (isSubTask) {
      if (
        deliverable.mainAssigneeStatus !== "pending" ||
        deliverable.mainAssigneeReviewedAt != null
      ) {
        throw new Error("Cannot edit. The main assignee has already acted.");
      }
    } else {
      if (
        deliverable.teamLeadStatus !== "pending" ||
        deliverable.teamLeadReviewedAt != null
      ) {
        throw new Error("Cannot edit. The team lead has already acted.");
      }
    }

    await ctx.db.patch(args.deliverableId, {
      message: args.message,
      link: args.link,
      fileIds: args.fileIds && args.fileIds.length > 0 ? args.fileIds : undefined,
      fileNames: args.fileNames && args.fileNames.length > 0 ? args.fileNames : undefined,
      r2FileKeys: args.r2FileKeys && args.r2FileKeys.length > 0 ? args.r2FileKeys : undefined,
      r2FileNames: args.r2FileNames && args.r2FileNames.length > 0 ? args.r2FileNames : undefined,
    });
  },
});

export const teamLeadApprove = mutation({
  args: {
    deliverableId: v.id("deliverables"),
    note: v.optional(v.string()),
  },
  handler: async (ctx, { deliverableId, note }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");

    const deliverable = await ctx.db.get(deliverableId);
    if (!deliverable) throw new Error("Deliverable not found");

    if (deliverable.submittedBy === userId) {
      throw new Error("You cannot review your own deliverable");
    }

    if (!(await isTeamLeadOf(ctx, userId, deliverable.submittedBy))) {
      throw new Error("Only the team lead can approve this deliverable");
    }
    assertNotSentBack(deliverable);
    if (deliverable.teamLeadStatus === "approved") throw new Error("This deliverable is already approved");

    const user = await ctx.db.get(userId);
    const task = await ctx.db.get(deliverable.taskId);
    const brief = task ? await ctx.db.get(task.briefId) : null;

    // The parent task is already closed (the AM/BM marked it done). The
    // AM's decision is authoritative — a late team-lead approval must NOT
    // re-inject this deliverable into the Brand Manager queue. Close the
    // deliverable straight through instead and stop here.
    if (task && isFinished(task.status)) {
      const closedNote =
        note ?? "Task already completed, auto-closed on team lead approval";
      await ctx.db.patch(deliverableId, {
        teamLeadStatus: "approved",
        teamLeadReviewedBy: userId,
        teamLeadReviewNote: closedNote,
        teamLeadReviewedAt: Date.now(),
        status: deliverable.status === "rejected" ? deliverable.status : "approved",
        reviewedBy: deliverable.reviewedBy ?? userId,
        reviewedAt: deliverable.reviewedAt ?? Date.now(),
        reviewNote: deliverable.reviewNote ?? closedNote,
        passedToManagerBy: deliverable.passedToManagerBy ?? userId,
        passedToManagerAt: deliverable.passedToManagerAt ?? Date.now(),
      });
      await ctx.db.insert("notifications", {
        recipientId: deliverable.submittedBy,
        type: "deliverable_approved",
        title: "Deliverable approved",
        message: `Your deliverable for "${task.title}" was approved (the task was already completed).`,
        briefId: task.briefId,
        taskId: deliverable.taskId,
        triggeredBy: userId,
        read: false,
        createdAt: Date.now(),
      });
      await ctx.db.insert("activityLog", {
        briefId: task.briefId,
        taskId: task._id,
        userId,
        action: "team_lead_approved",
        details: JSON.stringify({
          taskTitle: task.title,
          briefTitle: brief?.title,
          autoClosed: true,
        }),
        timestamp: Date.now(),
      });
      return;
    }

    await ctx.db.patch(deliverableId, {
      teamLeadStatus: "approved",
      teamLeadReviewedBy: userId,
      teamLeadReviewNote: note,
      teamLeadReviewedAt: Date.now(),
    });

    await ctx.db.insert("notifications", {
      recipientId: deliverable.submittedBy,
      type: "deliverable_approved",
      title: "Deliverable approved by team lead",
      message: `${user?.name ?? "Team lead"} approved your deliverable for "${task?.title ?? "a task"}"`,
      briefId: task?.briefId,
      taskId: deliverable.taskId,
      triggeredBy: userId,
      read: false,
      createdAt: Date.now(),
    });

    if (task) {
      await ctx.db.insert("activityLog", {
        briefId: task.briefId,
        taskId: task._id,
        userId,
        action: "team_lead_approved",
        details: JSON.stringify({ taskTitle: task.title, briefTitle: brief?.title }),
        timestamp: Date.now(),
      });
    }
  },
});

export const teamLeadReject = mutation({
  args: {
    deliverableId: v.id("deliverables"),
    note: v.string(),
  },
  handler: async (ctx, { deliverableId, note }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");

    const deliverable = await ctx.db.get(deliverableId);
    if (!deliverable) throw new Error("Deliverable not found");

    if (deliverable.submittedBy === userId) {
      throw new Error("You cannot review your own deliverable");
    }

    if (!(await isTeamLeadOf(ctx, userId, deliverable.submittedBy))) {
      throw new Error("Only the team lead can reject this deliverable");
    }
    assertNotSentBack(deliverable);
    assertNote(note);

    await ctx.db.patch(deliverableId, {
      teamLeadStatus: "changes_requested",
      teamLeadReviewedBy: userId,
      teamLeadReviewNote: note,
      teamLeadReviewedAt: Date.now(),
    });

    const task = await ctx.db.get(deliverable.taskId);
    if (task) {
      const updates: Record<string, any> = {
        changesCount: (task.changesCount ?? 0) + 1,
      };
      if (task.status === "review") {
        updates.status = "in-progress";
      }
      await ctx.db.patch(deliverable.taskId, updates);
      await resyncBriefStatus(ctx, task.briefId);
    }

    const user = await ctx.db.get(userId);
    await ctx.db.insert("notifications", {
      recipientId: deliverable.submittedBy,
      type: "deliverable_rejected",
      title: "Changes requested by team lead",
      message: `${user?.name ?? "Team lead"} requested changes on your deliverable for "${task?.title ?? "a task"}": ${note}`,
      briefId: task?.briefId,
      taskId: deliverable.taskId,
      triggeredBy: userId,
      read: false,
      createdAt: Date.now(),
    });
  },
});

export const passToManager = mutation({
  args: {
    deliverableId: v.id("deliverables"),
  },
  handler: async (ctx, { deliverableId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");

    const deliverable = await ctx.db.get(deliverableId);
    if (!deliverable) throw new Error("Deliverable not found");

    if (deliverable.submittedBy === userId) {
      throw new Error("You cannot review your own deliverable");
    }

    if (deliverable.teamLeadStatus !== "approved") {
      throw new Error("Deliverable must be approved by team lead first");
    }
    if (deliverable.passedToManagerAt) throw new Error("This deliverable was already passed on");

    const task = await ctx.db.get(deliverable.taskId);
    const brief = task ? await ctx.db.get(task.briefId) : null;

    const isTeamLead = await isTeamLeadOf(ctx, userId, deliverable.submittedBy);
    const isBm =
      brief?.brandId && (await isBrandManager(ctx, userId, brief.brandId));

    if (!isTeamLead && !isBm) {
      throw new Error(
        "Only the team lead or brand manager can pass this deliverable to the manager"
      );
    }

    await ctx.db.patch(deliverableId, {
      passedToManagerBy: userId,
      passedToManagerAt: Date.now(),
    });

    if (brief?.brandId) {
      const brandManagers = await ctx.db
        .query("brandManagers")
        .withIndex("by_brand", (q) => q.eq("brandId", brief.brandId!))
        .collect();

      const user = await ctx.db.get(userId);
      for (const bm of brandManagers) {
        await ctx.db.insert("notifications", {
          recipientId: bm.managerId,
          type: "deliverable_submitted",
          title: "Deliverable ready for review",
          message: `${user?.name ?? "Team lead"} passed a deliverable for "${task?.title ?? "a task"}" for your review`,
          briefId: task?.briefId,
          taskId: deliverable.taskId,
          triggeredBy: userId,
          read: false,
          createdAt: Date.now(),
        });
      }
    }
  },
});

/**
 * Submit deliverable directly to Brand Manager, bypassing Team Lead.
 * Used by the Content Calendar "Send to Brand Manager" flow.
 */
export const submitDeliverableDirectToManager = mutation({
  args: {
    taskId: v.id("tasks"),
    message: v.string(),
    link: v.optional(v.string()),
    fileIds: v.optional(v.array(v.id("_storage"))),
    fileNames: v.optional(v.array(v.string())),
    r2FileKeys: v.optional(v.array(v.string())),
    r2FileNames: v.optional(v.array(v.string())),
    /** A calendar post's copy task hands its copy in with the deliverable (contentCalendar.saveSubmittedCopy). */
    creativeCopy: v.optional(v.string()),
    caption: v.optional(v.string()),
  },
  handler: async (ctx, { taskId, message, link, fileIds, fileNames, r2FileKeys, r2FileNames, creativeCopy, caption }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");

    const task = await ctx.db.get(taskId);
    if (!task) throw new Error("Task not found");

    const brief = await ctx.db.get(task.briefId);
    if (!brief) throw new Error("Brief not found");
    await assertCanSubmit(ctx, userId, task, brief);

    // Create deliverable with TL auto-approved and already passed to manager
    const deliverableId = await ctx.db.insert("deliverables", {
      taskId,
      submittedBy: userId,
      message,
      link,
      submittedAt: Date.now(),
      status: "pending",
      teamLeadStatus: "approved" as const,
      teamLeadReviewedBy: userId,
      teamLeadReviewedAt: Date.now(),
      teamLeadReviewNote: "Sent directly to Brand Manager",
      passedToManagerBy: userId,
      passedToManagerAt: Date.now(),
      ...(fileIds && fileIds.length > 0 ? { fileIds } : {}),
      ...(fileNames && fileNames.length > 0 ? { fileNames } : {}),
      ...(r2FileKeys && r2FileKeys.length > 0 ? { r2FileKeys } : {}),
      ...(r2FileNames && r2FileNames.length > 0 ? { r2FileNames } : {}),
    });
    await saveSubmittedCopy(ctx, task, brief, userId, deliverableId, { creativeCopy, caption }, Date.now());

    // Move task to review
    if (!isFinished(task.status) && task.status !== "review") {
      await ctx.db.patch(taskId, {
        status: "review",
        ...(!task.submittedForReviewAt ? { submittedForReviewAt: Date.now() } : {}),
      });
    }

    // A BM can't approve their own work, so clear the BM gate the same way
    // submitDeliverable does (otherwise a sole BM's submission is stuck).
    if (brief.brandId && (await isExplicitBrandManager(ctx, userId, brief.brandId))) {
      const now = Date.now();
      await ctx.db.patch(deliverableId, {
        status: "approved",
        reviewedBy: userId,
        reviewNote: "Auto-cleared: submitter is a brand manager",
        reviewedAt: now,
      });
      await finalizeApprovedDeliverable(ctx, taskId, task.briefId, userId, now);
      await autoHandoffIfNeeded(ctx, await ctx.db.get(taskId), brief, await ctx.db.get(deliverableId), userId, now);
      return deliverableId;
    }
    await resyncBriefStatus(ctx, task.briefId);

    // Notify brand manager(s)
    const user = await ctx.db.get(userId);
    if (brief.brandId) {
      const brandManagers = await ctx.db
        .query("brandManagers")
        .withIndex("by_brand", (q) => q.eq("brandId", brief.brandId!))
        .collect();

      for (const bm of brandManagers) {
        await ctx.db.insert("notifications", {
          recipientId: bm.managerId,
          type: "deliverable_submitted",
          title: "Deliverable sent directly for review",
          message: `${user?.name ?? "Someone"} sent a deliverable for "${task.title}" directly for your review`,
          briefId: task.briefId,
          taskId,
          triggeredBy: userId,
          read: false,
          createdAt: Date.now(),
        });
      }
    }

    return deliverableId;
  },
});

/**
 * Sibling of `submitDeliverableDirectToManager` that routes the deliverable
 * straight to whoever assigned the task (`task.assignedBy`) instead of the
 * brand manager. Both the team-lead gate and the brand-manager gate are
 * auto-cleared so the assignor sees the deliverable immediately and can
 * approve/reject via the existing approval-action flow.
 */
export const submitDeliverableDirectToAssignor = mutation({
  args: {
    taskId: v.id("tasks"),
    message: v.string(),
    link: v.optional(v.string()),
    fileIds: v.optional(v.array(v.id("_storage"))),
    fileNames: v.optional(v.array(v.string())),
    r2FileKeys: v.optional(v.array(v.string())),
    r2FileNames: v.optional(v.array(v.string())),
    /** A calendar post's copy task hands its copy in with the deliverable (contentCalendar.saveSubmittedCopy). */
    creativeCopy: v.optional(v.string()),
    caption: v.optional(v.string()),
  },
  handler: async (ctx, { taskId, message, link, fileIds, fileNames, r2FileKeys, r2FileNames, creativeCopy, caption }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");

    const task = await ctx.db.get(taskId);
    if (!task) throw new Error("Task not found");

    if (!task.assignedBy) {
      throw new Error("This task has no assignor on record");
    }
    if (task.assignedBy === userId) {
      throw new Error("You are the assignor of this task. Submit through the normal flow.");
    }
    if (task.isHelper) throw new Error("Helpers submit to the main assignee. Use the normal flow.");
    const brief = await ctx.db.get(task.briefId);
    await assertCanSubmit(ctx, userId, task, brief);
    const assignor = await ctx.db.get(task.assignedBy);
    if (assignor?.role !== "admin") {
      throw new Error("The assignor can't review deliverables. Use the normal flow.");
    }

    const deliverableId = await ctx.db.insert("deliverables", {
      taskId,
      submittedBy: userId,
      message,
      link,
      submittedAt: Date.now(),
      status: "pending",
      teamLeadStatus: "approved" as const,
      teamLeadReviewedBy: userId,
      teamLeadReviewedAt: Date.now(),
      teamLeadReviewNote: ASSIGNOR_ROUTE_NOTE,
      passedToManagerBy: userId,
      passedToManagerAt: Date.now(),
      ...(fileIds && fileIds.length > 0 ? { fileIds } : {}),
      ...(fileNames && fileNames.length > 0 ? { fileNames } : {}),
      ...(r2FileKeys && r2FileKeys.length > 0 ? { r2FileKeys } : {}),
      ...(r2FileNames && r2FileNames.length > 0 ? { r2FileNames } : {}),
    });
    await saveSubmittedCopy(ctx, task, brief, userId, deliverableId, { creativeCopy, caption }, Date.now());

    if (!isFinished(task.status) && task.status !== "review") {
      await ctx.db.patch(taskId, {
        status: "review",
        ...(!task.submittedForReviewAt ? { submittedForReviewAt: Date.now() } : {}),
      });
    }
    await resyncBriefStatus(ctx, task.briefId);

    const submitter = await ctx.db.get(userId);
    await ctx.db.insert("notifications", {
      recipientId: task.assignedBy,
      type: "deliverable_submitted",
      title: "Deliverable sent directly to you",
      message: `${submitter?.name ?? "Someone"} sent a deliverable for "${task.title}" directly for your review`,
      briefId: task.briefId,
      taskId,
      triggeredBy: userId,
      read: false,
      createdAt: Date.now(),
    });
    // Brand managers can act on it too, so it never waits on one person.
    if (brief?.brandId) {
      const bms = await ctx.db
        .query("brandManagers")
        .withIndex("by_brand", (q) => q.eq("brandId", brief.brandId!))
        .collect();
      for (const bm of bms) {
        if (bm.managerId === task.assignedBy || bm.managerId === userId) continue;
        await ctx.db.insert("notifications", {
          recipientId: bm.managerId,
          type: "deliverable_submitted",
          title: "Deliverable ready for review",
          message: `${submitter?.name ?? "Someone"} sent "${task.title}" to ${assignor?.name ?? "the assignor"} for review`,
          briefId: task.briefId,
          taskId,
          triggeredBy: userId,
          read: false,
          createdAt: Date.now(),
        });
      }
    }

    return deliverableId;
  },
});

export const teamLeadAndManagerApprove = mutation({
  args: {
    deliverableId: v.id("deliverables"),
    note: v.optional(v.string()),
  },
  handler: async (ctx, { deliverableId, note }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");

    const deliverable = await ctx.db.get(deliverableId);
    if (!deliverable) throw new Error("Deliverable not found");

    if (deliverable.submittedBy === userId) {
      throw new Error("You cannot review your own deliverable");
    }

    if (!(await isTeamLeadOf(ctx, userId, deliverable.submittedBy))) {
      throw new Error("Only the team lead can approve this deliverable");
    }
    assertNotSentBack(deliverable);
    if (deliverable.status === "approved") throw new Error("This deliverable is already approved");

    const task = await ctx.db.get(deliverable.taskId);
    const brief = task ? await ctx.db.get(task.briefId) : null;

    if (!brief?.brandId) {
      throw new Error("Brief has no brand assigned, so brand manager approval is not possible");
    }

    const isManager = await isBrandManager(ctx, userId, brief.brandId);
    if (!isManager) {
      throw new Error("You are not the brand manager for this brief");
    }

    const now = Date.now();

    await ctx.db.patch(deliverableId, {
      teamLeadStatus: "approved",
      teamLeadReviewedBy: userId,
      teamLeadReviewNote: note,
      teamLeadReviewedAt: now,
      passedToManagerBy: userId,
      passedToManagerAt: now,
      status: "approved",
      reviewedBy: userId,
      reviewNote: note,
      reviewedAt: now,
    });

    if (task) {
      await finalizeApprovedDeliverable(ctx, task._id, task.briefId, userId, now);
    }

    const user = await ctx.db.get(userId);
    await ctx.db.insert("notifications", {
      recipientId: deliverable.submittedBy,
      type: "deliverable_approved",
      title: "Deliverable fully approved",
      message: `${user?.name ?? "Your manager"} approved your deliverable for "${task?.title ?? "a task"}" as both team lead and brand manager${task?.clientFacing ? " (pending client review)" : ""}`,
      briefId: task?.briefId,
      taskId: deliverable.taskId,
      triggeredBy: userId,
      read: false,
      createdAt: now,
    });

    if (task) {
      await ctx.db.insert("activityLog", {
        briefId: task.briefId,
        taskId: task._id,
        userId,
        action: "deliverable_approved_internally",
        details: JSON.stringify({
          taskTitle: task.title,
          briefTitle: brief?.title,
          clientFacing: task.clientFacing,
          dualRole: true,
        }),
        timestamp: now,
      });

      await autoHandoffIfNeeded(ctx, task, brief, deliverable, userId, now);
    }
  },
});

// ─── Sub-task: main assignee review queries & mutations ─────

export const managerApproveFromTeamLead = mutation({
  args: {
    deliverableId: v.id("deliverables"),
    note: v.optional(v.string()),
  },
  handler: async (ctx, { deliverableId, note }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");

    const deliverable = await ctx.db.get(deliverableId);
    if (!deliverable) throw new Error("Deliverable not found");

    if (deliverable.submittedBy === userId) {
      throw new Error("You cannot review your own deliverable");
    }

    if (deliverable.teamLeadStatus !== "approved") {
      throw new Error("Deliverable must be approved by team lead first");
    }
    if (deliverable.status === "approved") throw new Error("This deliverable is already approved");

    const task = await ctx.db.get(deliverable.taskId);
    const brief = task ? await ctx.db.get(task.briefId) : null;

    if (!brief?.brandId) {
      throw new Error("Brief has no brand assigned");
    }

    const isManager = await isBrandManager(ctx, userId, brief.brandId);
    if (!isManager) {
      throw new Error("You are not the brand manager for this brief");
    }

    const now = Date.now();

    await ctx.db.patch(deliverableId, {
      passedToManagerBy: userId,
      passedToManagerAt: now,
      status: "approved",
      reviewedBy: userId,
      reviewNote: note,
      reviewedAt: now,
    });

    if (task) {
      await finalizeApprovedDeliverable(ctx, task._id, task.briefId, userId, now);
    }

    const user = await ctx.db.get(userId);
    await ctx.db.insert("notifications", {
      recipientId: deliverable.submittedBy,
      type: "deliverable_approved",
      title: "Deliverable approved by brand manager",
      message: `${user?.name ?? "Brand manager"} approved your deliverable for "${task?.title ?? "a task"}"${task?.clientFacing ? " (pending client review)" : ""}`,
      briefId: task?.briefId,
      taskId: deliverable.taskId,
      triggeredBy: userId,
      read: false,
      createdAt: now,
    });

    if (task) {
      await ctx.db.insert("activityLog", {
        briefId: task.briefId,
        taskId: task._id,
        userId,
        action: "deliverable_approved_internally",
        details: JSON.stringify({
          taskTitle: task.title,
          briefTitle: brief?.title,
          clientFacing: task.clientFacing,
        }),
        timestamp: now,
      });

      await autoHandoffIfNeeded(ctx, task, brief, deliverable, userId, now);
    }
  },
});

export const listMainAssigneePendingReviews = query({
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];

    const myTasks = await ctx.db
      .query("tasks")
      .withIndex("by_assignee", (q) => q.eq("assigneeId", userId))
      .collect();
    const myTaskIds = new Set(myTasks.map((t) => t._id));

    const allDeliverables = await ctx.db.query("deliverables").collect();
    const subTaskDeliverables = allDeliverables.filter((d) => {
      const awaitingMain = d.mainAssigneeStatus === "pending";
      const stuckAfterMain = d.mainAssigneeStatus === "approved" && !d.teamLeadStatus;
      if (!awaitingMain && !stuckAfterMain) return false;
      if (d.submittedBy === userId) return false;
      // Sent back later in the chain (a brand manager's rejection clears the
      // team-lead fields): it waits for the helper's resubmission, not for you.
      if (changeRequestOf(d)) return false;
      return true;
    });

    const tasks = await ctx.db.query("tasks").collect();
    const users = await ctx.db.query("users").collect();
    const briefs = await ctx.db.query("briefs").collect();

    const results = await Promise.all(
      subTaskDeliverables.map(async (d) => {
        const subTask = tasks.find((t) => t._id === d.taskId);
        if (!subTask?.isHelper || !subTask.parentTaskId || !myTaskIds.has(subTask.parentTaskId)) return null;
        if (isFinished(subTask.status)) return null;

        const parentTask = tasks.find((t) => t._id === subTask.parentTaskId);
        const submitter = users.find((u) => u._id === d.submittedBy);
        const brief = subTask ? briefs.find((b) => b._id === subTask.briefId) : null;

        const files = await deliverableFiles(ctx, d);

        return {
          ...d,
          submitterName: submitter?.name ?? submitter?.email ?? "Unknown",
          subTaskTitle: subTask?.title ?? "Unknown",
          subTaskDescription: subTask?.description ?? "",
          parentTaskTitle: parentTask?.title ?? "Unknown",
          parentTaskId: subTask?.parentTaskId,
          briefTitle: brief?.title ?? "Unknown",
          briefId: brief?._id,
          files,
        };
      })
    );
    return results.filter(Boolean);
  },
});

export const getMainAssigneePendingCount = query({
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return 0;
    return (await mainAssigneeTabRows(ctx, userId)).length;
  },
});

/** Helper deliverables waiting on `userId` as the main task's assignee (the Helper Reviews tab). Each one's
 *  main task is read on its own, not every task `userId` ever had: those are rewritten all day, and every
 *  write re-ran this. */
async function mainAssigneeTabRows(ctx: QueryCtx, userId: Id<"users">) {
  // Awaiting the main assignee, or approved by them but never routed on.
  const candidates = [
    ...(await ctx.db
      .query("deliverables")
      .withIndex("by_mainAssigneeStatus_teamLeadStatus", (q) => q.eq("mainAssigneeStatus", "pending"))
      .collect()),
    ...(await ctx.db
      .query("deliverables")
      .withIndex("by_mainAssigneeStatus_teamLeadStatus", (q) =>
        q.eq("mainAssigneeStatus", "approved").eq("teamLeadStatus", undefined)
      )
      .collect()),
  ];
  const rows: Doc<"deliverables">[] = [];
  for (const d of candidates) {
    // Sent back later in the chain, it waits for the helper, not for you.
    if (d.submittedBy === userId || changeRequestOf(d)) continue;
    const subTask = await ctx.db.get(d.taskId);
    if (!subTask?.isHelper || isFinished(subTask.status) || !subTask.parentTaskId) continue;
    if ((await ctx.db.get(subTask.parentTaskId))?.assigneeId === userId) rows.push(d);
  }
  return rows;
}

export const mainAssigneeApprove = mutation({
  args: {
    deliverableId: v.id("deliverables"),
    note: v.optional(v.string()),
  },
  handler: async (ctx, { deliverableId, note }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");

    const deliverable = await ctx.db.get(deliverableId);
    if (!deliverable) throw new Error("Deliverable not found");

    if (deliverable.submittedBy === userId) {
      throw new Error("You cannot review your own deliverable");
    }

    const subTask = await ctx.db.get(deliverable.taskId);
    if (!subTask?.isHelper || !subTask.parentTaskId) throw new Error("Not a sub-task deliverable");

    const parentTask = await ctx.db.get(subTask.parentTaskId);
    if (!parentTask || parentTask.assigneeId !== userId) {
      throw new Error("Only the main task assignee can review this");
    }
    assertNotSentBack(deliverable);
    if (deliverable.mainAssigneeStatus === "approved") throw new Error("This deliverable is already approved");

    await ctx.db.patch(deliverableId, {
      mainAssigneeStatus: "approved",
      mainAssigneeReviewedBy: userId,
      mainAssigneeReviewNote: note,
      mainAssigneeReviewedAt: Date.now(),
    });
    await routeHelperDeliverableToTeamLead(ctx, deliverable, subTask, parentTask, userId);

    const user = await ctx.db.get(userId);
    await ctx.db.insert("notifications", {
      recipientId: deliverable.submittedBy,
      type: "deliverable_approved",
      title: "Deliverable approved by main assignee",
      message: `${user?.name ?? "Main assignee"} approved your deliverable for "${subTask.title}"`,
      briefId: subTask.briefId,
      taskId: deliverable.taskId,
      triggeredBy: userId,
      read: false,
      createdAt: Date.now(),
    });
  },
});

export const mainAssigneeReject = mutation({
  args: {
    deliverableId: v.id("deliverables"),
    note: v.string(),
  },
  handler: async (ctx, { deliverableId, note }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");

    const deliverable = await ctx.db.get(deliverableId);
    if (!deliverable) throw new Error("Deliverable not found");

    if (deliverable.submittedBy === userId) {
      throw new Error("You cannot review your own deliverable");
    }

    const subTask = await ctx.db.get(deliverable.taskId);
    if (!subTask?.isHelper || !subTask.parentTaskId) throw new Error("Not a sub-task deliverable");

    const parentTask = await ctx.db.get(subTask.parentTaskId);
    if (!parentTask || parentTask.assigneeId !== userId) {
      throw new Error("Only the main task assignee can review this");
    }
    assertNotSentBack(deliverable);
    assertNote(note);

    await ctx.db.patch(deliverableId, {
      mainAssigneeStatus: "changes_requested",
      mainAssigneeReviewedBy: userId,
      mainAssigneeReviewNote: note,
      mainAssigneeReviewedAt: Date.now(),
    });

    {
      const updates: Record<string, any> = {
        changesCount: (subTask.changesCount ?? 0) + 1,
      };
      if (subTask.status === "review") {
        updates.status = "in-progress";
      }
      await ctx.db.patch(deliverable.taskId, updates);
      await resyncBriefStatus(ctx, subTask.briefId);
    }

    const user = await ctx.db.get(userId);
    await ctx.db.insert("notifications", {
      recipientId: deliverable.submittedBy,
      type: "deliverable_rejected",
      title: "Changes requested by main assignee",
      message: `${user?.name ?? "Main assignee"} requested changes on your deliverable for "${subTask.title}": ${note}`,
      briefId: subTask.briefId,
      taskId: deliverable.taskId,
      triggeredBy: userId,
      read: false,
      createdAt: Date.now(),
    });
  },
});

export const passSubTaskToTeamLead = mutation({
  args: {
    deliverableId: v.id("deliverables"),
  },
  handler: async (ctx, { deliverableId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");

    const deliverable = await ctx.db.get(deliverableId);
    if (!deliverable) throw new Error("Deliverable not found");

    if (deliverable.submittedBy === userId) {
      throw new Error("You cannot review your own deliverable");
    }

    if (deliverable.mainAssigneeStatus !== "approved") {
      throw new Error("Deliverable must be approved by main assignee first");
    }

    const subTask = await ctx.db.get(deliverable.taskId);
    if (!subTask?.isHelper || !subTask.parentTaskId) throw new Error("Not a sub-task deliverable");

    const parentTask = await ctx.db.get(subTask.parentTaskId);
    if (!parentTask || parentTask.assigneeId !== userId) {
      throw new Error("Only the main task assignee can pass this to the team lead");
    }

    if (deliverable.teamLeadStatus) throw new Error("Already passed to the team lead");
    assertNotSentBack(deliverable);
    await routeHelperDeliverableToTeamLead(ctx, deliverable, subTask, parentTask, userId);
  },
});

export const approveDeliverable = mutation({
  args: {
    deliverableId: v.id("deliverables"),
    note: v.optional(v.string()),
  },
  handler: async (ctx, { deliverableId, note }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");

    const deliverable = await ctx.db.get(deliverableId);
    if (!deliverable) throw new Error("Deliverable not found");

    if (deliverable.submittedBy === userId) {
      throw new Error("You cannot review your own deliverable");
    }

    const task = await ctx.db.get(deliverable.taskId);
    const brief = task ? await ctx.db.get(task.briefId) : null;

    if (brief?.brandId) {
      const isManager =
        (await isBrandManager(ctx, userId, brief.brandId)) ||
        (await isAssignorReviewer(ctx, userId, deliverable, task));
      if (!isManager) {
        throw new Error("Only brand managers can give final approval");
      }
    } else {
      const user = await ctx.db.get(userId);
      if (!user || user.role !== "admin") {
        throw new Error("Not authorized to approve");
      }
    }
    assertNotSentBack(deliverable);
    if (deliverable.status === "approved") throw new Error("This deliverable is already approved");

    await ctx.db.patch(deliverableId, {
      status: "approved",
      reviewedBy: userId,
      reviewNote: note,
      reviewedAt: Date.now(),
    });

    if (task) {
      await finalizeApprovedDeliverable(ctx, task._id, task.briefId, userId, Date.now());
    }

    await ctx.db.insert("notifications", {
      recipientId: deliverable.submittedBy,
      type: "deliverable_approved",
      title: "Deliverable approved",
      message: `Your deliverable for "${task?.title ?? "a task"}" was approved${task?.clientFacing ? " (pending client review)" : ""}`,
      briefId: task?.briefId,
      taskId: deliverable.taskId,
      triggeredBy: userId,
      read: false,
      createdAt: Date.now(),
    });

    if (task) {
      await ctx.db.insert("activityLog", {
        briefId: task.briefId,
        taskId: task._id,
        userId,
        action: "deliverable_approved_internally",
        details: JSON.stringify({ taskTitle: task.title, briefTitle: brief?.title, clientFacing: task.clientFacing }),
        timestamp: Date.now(),
      });

      await autoHandoffIfNeeded(ctx, task, brief, deliverable, userId, Date.now());
    }
  },
});

export const rejectDeliverable = mutation({
  args: {
    deliverableId: v.id("deliverables"),
    note: v.string(),
  },
  handler: async (ctx, { deliverableId, note }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");

    const deliverable = await ctx.db.get(deliverableId);
    if (!deliverable) throw new Error("Deliverable not found");

    if (deliverable.submittedBy === userId) {
      throw new Error("You cannot review your own deliverable");
    }

    const task = await ctx.db.get(deliverable.taskId);
    const brief = task ? await ctx.db.get(task.briefId) : null;

    if (brief?.brandId) {
      const isManager =
        (await isBrandManager(ctx, userId, brief.brandId)) ||
        (await isAssignorReviewer(ctx, userId, deliverable, task));
      if (!isManager) {
        throw new Error("Only brand managers can reject deliverables");
      }
    } else {
      const user = await ctx.db.get(userId);
      if (!user || user.role !== "admin") {
        throw new Error("Not authorized to reject");
      }
    }
    assertNotSentBack(deliverable);
    assertNote(note);

    await ctx.db.patch(deliverableId, {
      status: "rejected",
      reviewedBy: userId,
      reviewNote: note,
      reviewedAt: Date.now(),
      teamLeadStatus: undefined,
      teamLeadReviewedBy: undefined,
      teamLeadReviewNote: undefined,
      teamLeadReviewedAt: undefined,
      passedToManagerBy: undefined,
      passedToManagerAt: undefined,
    });

    if (task) {
      const updates: Record<string, any> = {
        changesCount: (task.changesCount ?? 0) + 1,
      };
      if (task.status === "review" || isFinished(task.status)) {
        updates.status = "in-progress";
        if (isFinished(task.status)) updates.completedAt = undefined;
      }
      await ctx.db.patch(deliverable.taskId, updates);

      // If the task was previously done (and the brief possibly completed),
      // recompute brief status so it falls back to in-progress.
      await syncSingleTaskBriefStatus(
        ctx,
        task.briefId,
        updates.status ?? task.status
      );
      await syncBriefStatusFromTasks(ctx, task.briefId);
    }

    const reviewer = await ctx.db.get(userId);
    await ctx.db.insert("notifications", {
      recipientId: deliverable.submittedBy,
      type: "deliverable_rejected",
      title: "Changes requested",
      message: `${reviewer?.name ?? "Your reviewer"} requested changes on your deliverable for "${task?.title ?? "a task"}": ${note}`,
      briefId: task?.briefId,
      taskId: deliverable.taskId,
      triggeredBy: userId,
      read: false,
      createdAt: Date.now(),
    });
  },
});

export const reassignAfterClientFeedback = mutation({
  args: {
    taskId: v.id("tasks"),
    newAssigneeId: v.id("users"),
    note: v.optional(v.string()),
  },
  handler: async (ctx, { taskId, newAssigneeId, note }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin") throw new Error("Only admins/managers can reassign");

    const task = await ctx.db.get(taskId);
    if (!task) throw new Error("Task not found");
    if (isFinished(task.status)) throw new Error("This task is already done");

    // The deliverable the client sent back. None left means it was already
    // sent back to the team, or reworked since: refuse, so one click is one send-back.
    const deliverables = await ctx.db
      .query("deliverables")
      .withIndex("by_task", (q) => q.eq("taskId", taskId))
      .collect();
    const latestDeliverable = deliverables
      .filter((d) => openClientFeedback(d, task, deliverables))
      .sort((a, b) => b.submittedAt - a.submittedAt)[0];
    if (!latestDeliverable) throw new Error("This task was already sent back to the team");

    const oldAssigneeId = task.assigneeId;
    await ctx.db.patch(taskId, {
      assigneeId: newAssigneeId,
      status: "in-progress",
      assignedAt: Date.now(),
    });
    // Whoever loses the task stops logging time on it.
    if (oldAssigneeId !== newAssigneeId) await stopTaskTimers(ctx, taskId);
    await resyncBriefStatus(ctx, task.briefId);

    // Reset the latest deliverable so it goes through the flow again
    await ctx.db.patch(latestDeliverable._id, {
      status: "rejected",
      clientStatus: undefined,
    });

    const newAssignee = await ctx.db.get(newAssigneeId);
    await ctx.db.insert("notifications", {
      recipientId: newAssigneeId,
      type: "task_assigned",
      title: "Task reassigned after client feedback",
      message: `You have been assigned "${task.title}" for revisions${note ? `: ${note}` : ""}`,
      briefId: task.briefId,
      taskId,
      triggeredBy: userId,
      read: false,
      createdAt: Date.now(),
    });

    if (oldAssigneeId !== newAssigneeId) {
      await ctx.db.insert("notifications", {
        recipientId: oldAssigneeId,
        type: "task_status_changed",
        title: "Task reassigned",
        message: `"${task.title}" was reassigned to ${newAssignee?.name ?? newAssignee?.email ?? "another team member"} after client feedback`,
        briefId: task.briefId,
        taskId,
        triggeredBy: userId,
        read: false,
        createdAt: Date.now(),
      });
    }

    await ctx.db.insert("activityLog", {
      briefId: task.briefId,
      taskId,
      userId,
      action: "reassigned_after_client_feedback",
      details: JSON.stringify({ from: oldAssigneeId, to: newAssigneeId, note }),
      timestamp: Date.now(),
    });
  },
});

export const forwardToTeamMember = mutation({
  args: {
    deliverableId: v.id("deliverables"),
    targetUserId: v.id("users"),
    note: v.string(),
  },
  handler: async (ctx, { deliverableId, targetUserId, note }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");

    const deliverable = await ctx.db.get(deliverableId);
    if (!deliverable) throw new Error("Deliverable not found");

    const task = await ctx.db.get(deliverable.taskId);
    if (!task) throw new Error("Task not found");
    const brief = await ctx.db.get(task.briefId);

    if (!brief?.brandId) {
      throw new Error("Brief has no brand assigned");
    }

    const isManager = await isBrandManager(ctx, userId, brief.brandId);
    if (!isManager) {
      throw new Error("Only the brand manager can forward deliverables");
    }
    assertNotSentBack(deliverable);
    assertNote(note);

    const oldAssigneeId = task.assigneeId;

    await ctx.db.patch(deliverableId, {
      status: "rejected",
      reviewedBy: userId,
      reviewNote: note,
      reviewedAt: Date.now(),
      teamLeadStatus: undefined,
      teamLeadReviewedBy: undefined,
      teamLeadReviewNote: undefined,
      teamLeadReviewedAt: undefined,
      passedToManagerBy: undefined,
      passedToManagerAt: undefined,
    });

    await ctx.db.patch(task._id, {
      assigneeId: targetUserId,
      status: "in-progress",
      assignedAt: Date.now(),
    });
    // Whoever loses the task stops logging time on it.
    if (oldAssigneeId !== targetUserId) await stopTaskTimers(ctx, task._id);
    // The brief leaves Review with its task.
    await resyncBriefStatus(ctx, task.briefId);

    const user = await ctx.db.get(userId);
    const targetUser = await ctx.db.get(targetUserId);

    await ctx.db.insert("notifications", {
      recipientId: targetUserId,
      type: "task_assigned",
      title: "Deliverable forwarded to you",
      message: `${user?.name ?? "Brand manager"} forwarded a deliverable for "${task.title}" to you: ${note}`,
      briefId: task.briefId,
      taskId: task._id,
      triggeredBy: userId,
      read: false,
      createdAt: Date.now(),
    });

    if (oldAssigneeId !== targetUserId) {
      await ctx.db.insert("notifications", {
        recipientId: oldAssigneeId,
        type: "task_status_changed",
        title: "Task reassigned",
        message: `"${task.title}" was forwarded to ${targetUser?.name ?? targetUser?.email ?? "another team member"} by ${user?.name ?? "brand manager"}`,
        briefId: task.briefId,
        taskId: task._id,
        triggeredBy: userId,
        read: false,
        createdAt: Date.now(),
      });
    }

    await ctx.db.insert("activityLog", {
      briefId: task.briefId,
      taskId: task._id,
      userId,
      action: "forwarded_to_team_member",
      details: JSON.stringify({
        from: oldAssigneeId,
        to: targetUserId,
        targetName: targetUser?.name ?? targetUser?.email,
        note,
        taskTitle: task.title,
        briefTitle: brief?.title,
      }),
      timestamp: Date.now(),
    });
  },
});

export const deleteDeliverable = mutation({
  args: { deliverableId: v.id("deliverables") },
  handler: async (ctx, { deliverableId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin") {
      throw new Error("Only admins can delete deliverables");
    }

    const deliverable = await ctx.db.get(deliverableId);
    if (!deliverable) throw new Error("Deliverable not found");

    if (deliverable.fileIds) {
      for (const fileId of deliverable.fileIds) {
        await ctx.storage.delete(fileId);
      }
    }

    await ctx.db.delete(deliverableId);

    // A task in review must still have something in a queue. All that is left
    // approved closes it as approving would; nothing left goes back to its assignee.
    const task = await ctx.db.get(deliverable.taskId);
    if (task?.status !== "review") return;
    const left = (
      await ctx.db
        .query("deliverables")
        .withIndex("by_task", (q) => q.eq("taskId", task._id))
        .collect()
    ).filter((d) => !changeRequestOf(d));
    if (left.some((d) => d.status !== "approved")) return;
    const need = task.handoffSourceTaskId ? 1 : creativeSlotTarget(task, await ctx.db.get(task.briefId));
    if (left.length >= need) {
      await finalizeApprovedDeliverable(ctx, task._id, task.briefId, userId, Date.now());
    } else {
      // Nothing left, or approved ones that do not yet fill the task's slots: back to its assignee.
      await ctx.db.patch(task._id, { status: "in-progress" });
      await resyncBriefStatus(ctx, task.briefId);
    }
  },
});

// ─── DELIVERABLE HANDOFF (cross-team pipeline) ──────────

/** Open tasks for an assignee on a brief — pick when handing off to an existing task (master briefs). */
/**
 * Resolve whether a set of tasks live in a master-brief node graph and whether
 * each has a downstream connection. The deliverables UI uses this to decide,
 * per card, whether to hide the handoff button (auto-flow takes care of it),
 * show it with an alert (master brief but unconnected — BM should wire up the
 * next node), or show it unconditionally (single-task brief).
 *
 * Returns a record keyed by task id for cheap O(1) lookup in the UI.
 */
export const listHandoffContextsForTasks = query({
  args: { taskIds: v.array(v.id("tasks")) },
  handler: async (ctx, { taskIds }) => {
    const userId = await getAuthUserId(ctx);
    const me = userId ? await ctx.db.get(userId) : null;
    if (taskIds.length === 0 || !me) return {};

    // A task the caller may not open is left out, as one that does not exist.
    const tasks = await Promise.all(
      taskIds.map(async (id) => {
        const t = await ctx.db.get(id);
        return t && (await canViewTask(ctx, me, t)) ? t : null;
      })
    );
    const briefIds = Array.from(
      new Set(tasks.filter((t) => !!t).map((t) => t!.briefId as string))
    );
    const briefs = await Promise.all(
      briefIds.map((bid) => ctx.db.get(bid as Id<"briefs">))
    );
    const briefById = new Map<string, any>();
    for (const b of briefs) if (b) briefById.set(b._id as string, b);

    const brandIds = Array.from(
      new Set(
        briefs
          .filter((b) => !!b?.brandId)
          .map((b) => b!.brandId as string)
      )
    );
    const brands = await Promise.all(
      brandIds.map((bid) => ctx.db.get(bid as Id<"brands">))
    );
    const brandById = new Map<string, any>();
    for (const b of brands) if (b) brandById.set(b._id as string, b);

    const result: Record<string, any> = {};
    for (const t of tasks) {
      if (!t) continue;
      const brief = briefById.get(t.briefId as string);
      if (!brief) continue;
      const inMasterBrief = brief.briefType !== "single_task";
      let downstreamTaskIds: string[] = [];
      if (inMasterBrief) {
        const conns = await ctx.db
          .query("taskConnections")
          .withIndex("by_source", (q) => q.eq("sourceTaskId", t._id))
          .collect();
        downstreamTaskIds = conns.map((c) => c.targetTaskId as string);
      }
      const brand = brief.brandId ? brandById.get(brief.brandId as string) : null;
      result[t._id as string] = {
        inMasterBrief,
        hasDownstreamConnection: downstreamTaskIds.length > 0,
        briefTitle: brief.title,
        briefType: brief.briefType ?? null,
        brandName: brand?.name ?? null,
        brandId: brief.brandId ?? null,
        downstreamTaskIds,
      };
    }
    return result;
  },
});

export const listHandoffCandidateTasks = query({
  args: {
    taskId: v.id("tasks"),
    assigneeId: v.id("users"),
  },
  handler: async (ctx, { taskId, assigneeId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];

    const sourceTask = await ctx.db.get(taskId);
    if (!sourceTask) return [];
    const brief = await ctx.db.get(sourceTask.briefId);
    if (!brief) return [];

    const user = await ctx.db.get(userId);
    let authorized = user?.role === "admin";
    if (!authorized && brief.brandId) {
      authorized = await isBrandManager(ctx, userId, brief.brandId);
    }
    if (!authorized) return [];

    const inMasterBrief = brief.briefType !== "single_task";

    // Connection-driven path: master brief with downstream nodes.
    if (inMasterBrief) {
      const conns = await ctx.db
        .query("taskConnections")
        .withIndex("by_source", (q) => q.eq("sourceTaskId", taskId))
        .collect();
      if (conns.length > 0) {
        const targetTasks = await Promise.all(
          conns.map((c) => ctx.db.get(c.targetTaskId))
        );
        return targetTasks
          .filter(
            (t): t is NonNullable<typeof t> =>
              !!t && t.assigneeId === assigneeId && !isFinished(t.status)
          )
          .map((t) => ({
            _id: t._id,
            title: t.title,
            status: t.status,
            deadline: t.deadline,
          }))
          .sort((a, b) => a.title.localeCompare(b.title));
      }
    }

    // Free-form path: single-task source OR unconnected master-brief node.
    // Scope to non-done tasks assigned to the target user within the same brand.
    if (!brief.brandId) {
      // No brand on source brief → no scope to filter by; fall back to any non-done task assigned to user.
      const allAssigned = await ctx.db
        .query("tasks")
        .withIndex("by_assignee", (q) => q.eq("assigneeId", assigneeId))
        .collect();
      return allAssigned
        .filter((t) => !isFinished(t.status))
        .map((t) => ({
          _id: t._id,
          title: t.title,
          status: t.status,
          deadline: t.deadline,
        }))
        .sort((a, b) => a.title.localeCompare(b.title));
    }

    const allBriefs = await ctx.db.query("briefs").collect();
    const brandBriefIds = new Set(
      allBriefs.filter((b) => b.brandId === brief.brandId).map((b) => b._id as string)
    );

    const allAssigned = await ctx.db
      .query("tasks")
      .withIndex("by_assignee", (q) => q.eq("assigneeId", assigneeId))
      .collect();

    return allAssigned
      .filter((t) => !isFinished(t.status) && brandBriefIds.has(t.briefId as string))
      .map((t) => ({
        _id: t._id,
        title: t.title,
        status: t.status,
        deadline: t.deadline,
      }))
      .sort((a, b) => a.title.localeCompare(b.title));
  },
});

export const handoffDeliverable = mutation({
  args: {
    deliverableId: v.id("deliverables"),
    targetTeamId: v.id("teams"),
    targetAssigneeId: v.id("users"),
    deadline: v.optional(v.number()),
    note: v.optional(v.string()),
    /** Attach deliverable refs to this task instead of creating or reusing a handoff task (master briefs). */
    targetExistingTaskId: v.optional(v.id("tasks")),
    /** When true, always create a new handoff task even if one exists for this source task + team. */
    forceNewHandoffTask: v.optional(v.boolean()),
    newTaskTitle: v.optional(v.string()),
    newTaskDescription: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const {
      deliverableId,
      targetTeamId,
      targetAssigneeId,
      deadline,
      note,
      targetExistingTaskId,
      forceNewHandoffTask,
      newTaskTitle,
      newTaskDescription,
    } = args;
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");

    const deliverable = await ctx.db.get(deliverableId);
    if (!deliverable) throw new Error("Deliverable not found");

    if (deliverable.status === "rejected") {
      throw new Error("Cannot hand off a rejected deliverable");
    }

    // Fully approved, client-approved, OR team-lead approved and received by brand manager
    // (Brand Deliverables UI offers handoff after “Receive for review” before final Approve.)
    const canHandoff =
      deliverable.status === "approved" ||
      deliverable.clientStatus === "client_approved" ||
      (deliverable.teamLeadStatus === "approved" &&
        deliverable.passedToManagerAt != null);
    if (!canHandoff) {
      throw new Error(
        "Deliverable must be approved by the team lead and received for review, or fully approved, before handoff"
      );
    }

    const sourceTask = await ctx.db.get(deliverable.taskId);
    if (!sourceTask) throw new Error("Source task not found");
    const sourceBrief = await ctx.db.get(sourceTask.briefId);
    if (!sourceBrief) throw new Error("Source brief not found");

    // Authorization: admin or brand manager
    const user = await ctx.db.get(userId);
    let authorized = user?.role === "admin";
    if (!authorized && sourceBrief.brandId) {
      authorized = await isBrandManager(ctx, userId, sourceBrief.brandId);
    }
    if (!authorized) throw new Error("Only admins or brand managers can hand off deliverables");

    const targetTeam = await ctx.db.get(targetTeamId);
    if (!targetTeam) throw new Error("Target team not found");

    const assigneeOnTeam = await ctx.db
      .query("userTeams")
      .withIndex("by_user_team", (q: any) =>
        q.eq("userId", targetAssigneeId).eq("teamId", targetTeamId)
      )
      .first();
    if (!assigneeOnTeam) {
      throw new Error("Selected user is not on the target team");
    }

    // Determine the target brief for this handoff:
    //  - If attaching to an existing task → use that task's brief (may be in a
    //    different brief from source; this enables single_task → existing-task
    //    cross-brief handoff).
    //  - Else if source is single_task → spin up a new single_task brief in the
    //    target team's name.
    //  - Else (master brief source, new task) → reuse the source brief, ensure
    //    the target team is linked.
    const isSingleTask = sourceBrief.briefType === "single_task";
    let targetBriefId: any;

    const existingHandoffs = await ctx.db
      .query("deliverableHandoffs")
      .withIndex("by_source_task", (q: any) => q.eq("sourceTaskId", sourceTask._id))
      .collect();

    // Idempotency: a double-clicked Hand off resends the same deliverable → team.
    // Return the handoff we just made instead of creating a second task.
    const recentSame = existingHandoffs.find(
      (h: any) =>
        h.sourceDeliverableId === deliverableId &&
        h.targetTeamId === targetTeamId &&
        Date.now() - h.handedOffAt < 15_000
    );
    if (recentSame) return { targetTaskId: recentSame.targetTaskId, targetBriefId: recentSame.targetBriefId };

    // Single-task sources spawn a new brief per handoff. Reuse the open handoff
    // brief for this team so N deliverables don't become N briefs + N tasks.
    let openSingleTaskHandoff: any = null;
    if (!targetExistingTaskId && isSingleTask && !forceNewHandoffTask) {
      for (const h of existingHandoffs) {
        if (h.targetTeamId !== targetTeamId) continue;
        const t = await ctx.db.get(h.targetTaskId);
        if (t && !isFinished(t.status)) {
          openSingleTaskHandoff = h;
          break;
        }
      }
    }

    if (targetExistingTaskId) {
      // Pre-fetch chosen task so we can use its brief as the target brief.
      const chosenForBrief = await ctx.db.get(targetExistingTaskId);
      if (!chosenForBrief) throw new Error("Target task not found");
      targetBriefId = chosenForBrief.briefId;

      // Ensure target team is linked to the chosen brief.
      const existingBriefTeams = await ctx.db
        .query("briefTeams")
        .withIndex("by_brief", (q: any) => q.eq("briefId", targetBriefId))
        .collect();
      const teamAlreadyLinked = existingBriefTeams.some((bt: any) => bt.teamId === targetTeamId);
      if (!teamAlreadyLinked) {
        await ctx.db.insert("briefTeams", { briefId: targetBriefId, teamId: targetTeamId });
      }
    } else if (openSingleTaskHandoff) {
      targetBriefId = openSingleTaskHandoff.targetBriefId;
    } else if (isSingleTask) {
      // Create a new single_task brief
      const allBriefs = await ctx.db.query("briefs").collect();
      const globalPriority = allBriefs.length + 1;

      targetBriefId = await ctx.db.insert("briefs", {
        title: `${sourceBrief.title} → ${targetTeam.name} Handoff`,
        description: `Handoff from "${sourceBrief.title}". ${note ?? ""}`.trim(),
        status: "active",
        briefType: "single_task",
        createdBy: userId,
        assignedManagerId: sourceBrief.assignedManagerId,
        globalPriority,
        brandId: sourceBrief.brandId,
        ...(deadline ? { deadline } : {}),
      });

      // Link the target team to the new brief
      await ctx.db.insert("briefTeams", { briefId: targetBriefId, teamId: targetTeamId });
    } else {
      // For master briefs, create task within the same brief
      targetBriefId = sourceBrief._id;

      // Ensure team is linked to the brief
      const existingBriefTeams = await ctx.db
        .query("briefTeams")
        .withIndex("by_brief", (q: any) => q.eq("briefId", targetBriefId))
        .collect();
      const teamAlreadyLinked = existingBriefTeams.some((bt: any) => bt.teamId === targetTeamId);
      if (!teamAlreadyLinked) {
        await ctx.db.insert("briefTeams", { briefId: targetBriefId, teamId: targetTeamId });
      }
    }

    // Build reference links from the source deliverable
    const referenceLinks: string[] = [];
    if (deliverable.link) referenceLinks.push(deliverable.link);

    // Get file URLs from source deliverable
    let sourceFileIds: any[] = [];
    let sourceFileNames: string[] = [];
    if (deliverable.fileIds && deliverable.fileIds.length > 0) {
      sourceFileIds = deliverable.fileIds;
      sourceFileNames = deliverable.fileNames ?? deliverable.fileIds.map(() => "file");
      for (let i = 0; i < deliverable.fileIds.length; i++) {
        const url = await ctx.storage.getUrl(deliverable.fileIds[i]);
        if (url) referenceLinks.push(url);
      }
    }

    // Reuse the handoff task already made for this source task + target team
    // (prevents duplication when handing off multiple creative deliverables)
    const existingHandoffForTeam = existingHandoffs.find(
      (h: any) => h.targetTeamId === targetTeamId && h.targetBriefId === targetBriefId
    );

    let targetTaskId: any;
    /** Auto-merge into the handoff task created for this source + team */
    let reusedHandoffTask = false;
    /** User chose an arbitrary existing task on the brief */
    let attachedToChosenTask = false;

    if (targetExistingTaskId) {
      const chosen = await ctx.db.get(targetExistingTaskId);
      if (!chosen) throw new Error("Target task not found");
      if (chosen.assigneeId !== targetAssigneeId) {
        throw new Error("That task is not assigned to the selected team member");
      }
      if (chosen.briefId !== targetBriefId) {
        throw new Error("Task must belong to this brief");
      }
      if (isFinished(chosen.status)) {
        throw new Error("Cannot attach to a completed task");
      }
      targetTaskId = targetExistingTaskId;
      attachedToChosenTask = true;
      const existingLinks = chosen.referenceLinks ?? [];
      const newLinks = referenceLinks.filter((l: string) => !existingLinks.includes(l));
      if (newLinks.length > 0) {
        await ctx.db.patch(targetTaskId, {
          referenceLinks: [...existingLinks, ...newLinks],
        });
      }
    } else if (existingHandoffForTeam && !forceNewHandoffTask) {
      const existingTask = await ctx.db.get(existingHandoffForTeam.targetTaskId);
      if (existingTask && !isFinished(existingTask.status)) {
        targetTaskId = existingHandoffForTeam.targetTaskId;
        reusedHandoffTask = true;
        const existingLinks = existingTask.referenceLinks ?? [];
        const newLinks = referenceLinks.filter((l: string) => !existingLinks.includes(l));
        if (newLinks.length > 0) {
          await ctx.db.patch(targetTaskId, {
            referenceLinks: [...existingLinks, ...newLinks],
          });
        }
      }
    }

    if (!targetTaskId) {
      // Calculate sort order for the new task
      const existingTasks = await ctx.db
        .query("tasks")
        .withIndex("by_assignee_sort", (q: any) => q.eq("assigneeId", targetAssigneeId))
        .collect();
      const maxOrder = existingTasks.length
        ? Math.max(...existingTasks.map((t: any) => t.sortOrder))
        : 0;

      const defaultDescription = `Handed off from "${sourceTask.title}"${
        sourceBrief.title !== sourceTask.title ? ` (${sourceBrief.title})` : ""
      }.\n\n${note ?? ""}${deliverable.message ? `\n\nOriginal deliverable note: ${deliverable.message}` : ""}`.trim();

      const title =
        newTaskTitle?.trim() && newTaskTitle.trim().length > 0
          ? newTaskTitle.trim()
          : `[Handoff] ${sourceTask.title}`;
      const description =
        newTaskDescription?.trim() && newTaskDescription.trim().length > 0
          ? `${newTaskDescription.trim()}\n\n---\n${defaultDescription}`
          : defaultDescription;

      targetTaskId = await ctx.db.insert("tasks", {
        briefId: targetBriefId,
        title,
        description,
        assigneeId: targetAssigneeId,
        assignedBy: userId,
        status: "pending",
        sortOrder: maxOrder + 1000,
        ...(deadline ? { deadline } : {}),
        ...(sourceTask.clientFacing ? { clientFacing: true } : {}),
        ...(referenceLinks.length > 0 ? { referenceLinks } : {}),
        assignedAt: Date.now(),
        sourceDeliverableId: deliverableId,
        handoffSourceTaskId: sourceTask._id,
      });
      await tagForOversight(ctx, {
        taskId: targetTaskId,
        briefId: targetBriefId,
        assigneeId: targetAssigneeId,
        assignedBy: userId,
        source: "individual_task",
      });
      await reopenBriefForNewTask(ctx, targetBriefId);
    }

    const shouldNotifyAssignee = !reusedHandoffTask;

    // Record the handoff
    await ctx.db.insert("deliverableHandoffs", {
      sourceDeliverableId: deliverableId,
      sourceTaskId: sourceTask._id,
      sourceBriefId: sourceBrief._id,
      targetTaskId,
      targetBriefId,
      targetTeamId,
      handedOffBy: userId,
      handedOffAt: Date.now(),
      note,
    });

    if (shouldNotifyAssignee) {
      const taskRow = (await ctx.db.get(targetTaskId)) as { title?: string } | null;
      const taskLabel = taskRow?.title ?? sourceTask.title;
      await ctx.db.insert("notifications", {
        recipientId: targetAssigneeId,
        type: "task_assigned",
        title: attachedToChosenTask ? "Deliverable added to your task" : "Handoff task assigned",
        message: attachedToChosenTask
          ? `${user?.name ?? "Someone"} handed off a deliverable from "${sourceTask.title}" to your task "${taskLabel}"`
          : `${user?.name ?? "Someone"} handed off "${sourceTask.title}" to you for ${targetTeam.name}`,
        briefId: targetBriefId,
        taskId: targetTaskId,
        triggeredBy: userId,
        read: false,
        createdAt: Date.now(),
      });

      if (targetTeam.leadId && targetTeam.leadId !== userId && targetTeam.leadId !== targetAssigneeId) {
        await ctx.db.insert("notifications", {
          recipientId: targetTeam.leadId,
          type: "team_added",
          title: attachedToChosenTask ? "Deliverable handoff" : "Handoff task added to your team",
          message: attachedToChosenTask
            ? `"${sourceTask.title}": deliverable handed off to ${targetTeam.name}`
            : `"${sourceTask.title}" was handed off to ${targetTeam.name}`,
          briefId: targetBriefId,
          taskId: targetTaskId,
          triggeredBy: userId,
          read: false,
          createdAt: Date.now(),
        });
      }
    }

    // Activity log
    await ctx.db.insert("activityLog", {
      briefId: sourceBrief._id,
      taskId: sourceTask._id,
      userId,
      action: "deliverable_handed_off",
      details: JSON.stringify({
        targetTeam: targetTeam.name,
        targetAssigneeId,
        targetTaskId,
        targetBriefId,
        note,
      }),
      timestamp: Date.now(),
    });

    return { targetTaskId, targetBriefId };
  },
});

export const getHandoffHistory = query({
  args: { taskId: v.optional(v.id("tasks")), deliverableId: v.optional(v.id("deliverables")) },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    // Only for whoever may open the task asked about (or the deliverable's task).
    const me = await ctx.db.get(userId);
    const keyTaskId = args.taskId ?? (args.deliverableId ? (await ctx.db.get(args.deliverableId))?.taskId : undefined);
    const keyTask = keyTaskId ? await ctx.db.get(keyTaskId) : null;
    if (!me || !keyTask || !(await canViewTask(ctx, me, keyTask))) return [];

    let handoffs: any[] = [];
    if (args.taskId) {
      const asSource = await ctx.db
        .query("deliverableHandoffs")
        .withIndex("by_source_task", (q) => q.eq("sourceTaskId", args.taskId!))
        .collect();
      const asTarget = await ctx.db
        .query("deliverableHandoffs")
        .withIndex("by_target_task", (q) => q.eq("targetTaskId", args.taskId!))
        .collect();
      handoffs = [...asSource, ...asTarget];
    } else if (args.deliverableId) {
      handoffs = await ctx.db
        .query("deliverableHandoffs")
        .withIndex("by_source_deliverable", (q) => q.eq("sourceDeliverableId", args.deliverableId!))
        .collect();
    }

    const users = await ctx.db.query("users").collect();
    const teams = await ctx.db.query("teams").collect();
    const tasks = await ctx.db.query("tasks").collect();
    const briefs = await ctx.db.query("briefs").collect();

    return handoffs.map((h: any) => {
      const handedOffByUser = users.find((u) => u._id === h.handedOffBy);
      const team = teams.find((t) => t._id === h.targetTeamId);
      const sourceTask = tasks.find((t) => t._id === h.sourceTaskId);
      const targetTask = tasks.find((t) => t._id === h.targetTaskId);
      const sourceBrief = briefs.find((b) => b._id === h.sourceBriefId);
      const targetBrief = briefs.find((b) => b._id === h.targetBriefId);
      return {
        ...h,
        handedOffByName: handedOffByUser?.name ?? handedOffByUser?.email ?? "Unknown",
        targetTeamName: team?.name ?? "Unknown",
        sourceTaskTitle: sourceTask?.title ?? "Unknown",
        targetTaskTitle: targetTask?.title ?? "Unknown",
        targetTaskStatus: targetTask?.status ?? "unknown",
        sourceBriefTitle: sourceBrief?.title ?? "Unknown",
        targetBriefTitle: targetBrief?.title ?? "Unknown",
      };
    });
  },
});

/**
 * Counts what on the Deliverables page needs the current user: their own work sent back for changes (one per
 * task, as My Deliverables marks it), and every row of the review tabs they see: Helper Reviews, Team
 * Approvals and, for brand managers, Brand Deliverables. The tabs list from the same helpers.
 */
export const getPendingDeliverableCount = query({
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return 0;
    const user = await ctx.db.get(userId);
    if (!user) return 0;

    const own = (await myReworkTaskIds(ctx, userId)).size;
    const brand = user.role === "admin" ? await brandTabRows(ctx, userId) : null;
    const rows = [
      ...(await mainAssigneeTabRows(ctx, userId)),
      ...(await teamLeadTabRows(ctx, userId)),
      ...(brand ? [...brand.passed, ...brand.readyToSend, ...brand.clientFeedback] : []),
    ];
    // A row on two of your tabs counts once.
    return own + new Set(rows.map((d) => d._id)).size;
  },
});
