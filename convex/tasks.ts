import { OPEN_BRIEF_STATUSES, openBriefsAndTasks } from "./lib/openBriefs";
import { getAuthUserId } from "./lib/internalAuth";
import { stopTaskTimers } from "./lib/stopTaskTimers";
import { openableTasks } from "./lib/openableTasks";
import { canViewBrief, canViewTask, canViewThread, guardRecruitment, myCandidate, recruitAccess, recruitmentBriefView, visibleTasks } from "./lib/guards";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { syncSingleTaskBriefStatus, syncBriefStatusFromTasks, reopenBriefForNewTask } from "./lib/syncBriefStatus";
import { cascadeDoneToChildren } from "./lib/cascadeTaskStatus";
import { autoApproveDeliverablesForTaskTree, changeRequestOf, openChangeRequest, requesterName } from "./lib/autoApproveDeliverables";
import { cascadeDeleteTask } from "./lib/cascadeDeleteTask";
import { recomputeBriefDeadline } from "./lib/recomputeBriefDeadline";
import { tagForOversight } from "./lib/tagForOversight";
import { ensureSheetForMonth, canEditCalendarBrief, canViewBrandCalendar, moveEntryChildrenPostDate, postCopyTaskId } from "./contentCalendar";
import { autoHandoffIfNeeded, propagateResourcesToDownstreamTasks, tasksAwaitingMyReview } from "./approvals";
import { parseArgs } from "util";
import { normalizeDeadlineToEndOfDay } from "./lib/endOfDay";
import { isFinished } from "./lib/taskDone";


export const listTasksForBrief = query({
  // Any string, as briefs.getBrief: the brief page asks with whatever id its address holds.
  args: { briefId: v.string() },
  handler: async (ctx, args) => {
    const briefId = ctx.db.normalizeId("briefs", args.briefId);
    if (!briefId) return { tasks: [], byTeam: {}, users: [] };
    const me = await getAuthUserId(ctx);
    const meDoc = me ? await ctx.db.get(me) : null;
    if (!meDoc || !(await canViewBrief(ctx, meDoc, briefId))) {
      return { tasks: [], byTeam: {}, users: [] };
    }
    let tasks = await ctx.db
      .query("tasks")
      .withIndex("by_brief", (q) => q.eq("briefId", briefId))
      .collect();
    const listed = await ctx.db.get(briefId);
    if (listed) tasks = await visibleTasks(ctx, meDoc, listed, tasks);
    const users = await ctx.db.query("users").collect();
    const briefTeams = await ctx.db
      .query("briefTeams")
      .withIndex("by_brief", (q) => q.eq("briefId", briefId))
      .collect();
    const userTeams = await ctx.db.query("userTeams").collect();
    const teams = await ctx.db.query("teams").collect();

    const briefTeamIds = briefTeams.map((bt) => bt.teamId);
    const byTeam: Record<string, { task: (typeof tasks)[0]; assignee: (typeof users)[0] }[]> = {};
    for (const task of tasks) {
      const assignee = users.find((u) => u._id === task.assigneeId);
      const ut = userTeams.find(
        (x) =>
          x.userId === task.assigneeId && briefTeamIds.includes(x.teamId)
      );
      const teamId = ut ? ut.teamId : null;
      const teamName = teamId
        ? (teams.find((t) => t._id === teamId)?.name ?? "Unassigned")
        : "Unassigned";
      if (!byTeam[teamName]) byTeam[teamName] = [];
      byTeam[teamName].push({ task, assignee: assignee! });
    }

    return { tasks, byTeam, users };
  },
});

/** Linked calendar team tasks ([Design] / [Copy] …) created before the
 *  entry had a description carry a "Linked to calendar entry:" placeholder.
 *  Show the entry's real description in their place. */
export function inheritedDescription(
  task: { description?: string },
  parent: { description?: string } | null | undefined
): string | undefined {
  const own = task.description;
  const placeholder = !own || own.startsWith("Linked to calendar entry:");
  return placeholder && parent?.description ? parent.description : own;
}

/** For someone's own list: who each recruitment task is about, beside its title.
 *  Tasks they gave out keep the name only while they may still see that candidate. */
async function nameCandidates(ctx: QueryCtx, tasks: Doc<"tasks">[], me: Id<"users">) {
  for (const t of tasks) {
    const row = !t.candidateId ? null : t.assigneeId === me ? await ctx.db.get(t.candidateId) : await myCandidate(ctx, t.candidateId);
    if (row?.fields.name) t.title = `${t.title} · ${String(row.fields.name)}`;
  }
}

export const listTasksForUser = query({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const caller = await getAuthUserId(ctx);
    if (!caller) return [];
    // Your own tasks, or anyone's for an admin (the Planner shows a manager someone else's day). Nobody else's.
    const viewer = caller === userId ? null : await ctx.db.get(caller);
    if (caller !== userId && viewer?.role !== "admin") return [];
    const tasks = await ctx.db
      .query("tasks")
      .withIndex("by_assignee_sort", (q) => q.eq("assigneeId", userId))
      .collect();
    if (caller === userId) await nameCandidates(ctx, tasks, caller);
    // Only this person's briefs and brands — not whole tables, so a write to
    // someone else's brief doesn't re-run this for every open dashboard.
    const briefs = await Promise.all(
      [...new Set(tasks.map((t) => t.briefId))].map((id) => ctx.db.get(id))
    );
    const briefMap = new Map(briefs.filter((b) => b !== null).map((b) => [b!._id, b!]));
    const brandIds = [...new Set(briefs.map((b) => b?.brandId).filter((id): id is Id<"brands"> => !!id))];
    const brands = await Promise.all(brandIds.map((id) => ctx.db.get(id)));
    const brandMap = new Map(brands.filter((b) => b !== null).map((b) => [b!._id, b!]));

    // Paused (on-hold) briefs drop out too: their tasks can't be worked on,
    // and leaving them "pending" here made paused work look outstanding.
    // They come back unchanged when the brief resumes.
    let visible = tasks
      .filter((t) => {
        const brief = briefMap.get(t.briefId);
        return brief && brief.status !== "archived" && brief.status !== "on_hold";
      })
      .sort((a, b) => a.sortOrder - b.sortOrder);
    // Someone else's list holds only what the viewer may open themselves (HR and recruitment work stays
    // with whoever may see it): the rule the rest of the Planner, Work Log and Reports use.
    if (viewer) visible = await openableTasks(ctx, viewer, visible);

    // Subtask cards show their master task's name, so resolve every distinct
    // parent in one batch rather than per-card.
    const parentIds = [
      ...new Set(
        visible
          .map((t) => t.parentTaskId)
          .filter((id): id is Id<"tasks"> => id !== undefined)
      ),
    ];
    const parents = await Promise.all(parentIds.map((id) => ctx.db.get(id)));
    const parentMap = new Map(
      parents.filter((p) => p !== null).map((p) => [p!._id, p!])
    );

    return visible.map((t) => {
      const brief = briefMap.get(t.briefId);
      const brand = brief?.brandId ? brandMap.get(brief.brandId) : null;
      const parent = t.parentTaskId ? parentMap.get(t.parentTaskId) : null;
      return {
        ...t,
        description: inheritedDescription(t, parent),
        briefName: brief?.title,
        briefStatus: brief?.status,
        briefDescription: brief?.description,
        parentTaskTitle: parent?.title ?? null,
        brandName: brand?.name ?? null,
        brandColor: brand?.color ?? null,
      };
    });
  },
});

// Personal "My Tasks" surface for brand managers & super-admins.
// Two streams:
//   - assignedToMe: real tasks where I'm the assignee (my own work).
//   - supervising: a derived "track & review" item for every task I
//     delegated to someone else for my brand — checking progress,
//     reviewing and marking it done is my responsibility. These auto-
//     update from the underlying task and drop off once it's done.
export const listMyWork = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const me = await ctx.db.get(userId);
    if (!me || me.role !== "admin") return null;

    const mine = await ctx.db
      .query("tasks")
      .withIndex("by_assignee_sort", (q) => q.eq("assigneeId", userId))
      .collect();
    const delegated = await ctx.db
      .query("tasks")
      .withIndex("by_assigned_by", (q) => q.eq("assignedBy", userId))
      .collect();
    // Tasks with work waiting on my decision, as the Deliverables page's review tabs list it. One someone
    // else delegated joins Supervising, so every task counted as waiting on me has its Review now here.
    const reviewIds = await tasksAwaitingMyReview(ctx, userId);
    const delegatedIds = new Set<string>(delegated.map((t) => t._id));
    for (const id of reviewIds) {
      const t = delegatedIds.has(id) ? null : await ctx.db.get(id);
      if (t) delegated.push(t);
    }
    await nameCandidates(ctx, mine, userId);
    await nameCandidates(ctx, delegated, userId);

    // Only the briefs these tasks sit in, not the whole table.
    const briefs = await Promise.all(
      [...new Set([...mine, ...delegated].map((t) => t.briefId))].map((id) => ctx.db.get(id))
    );
    const briefMap = new Map(briefs.filter((b) => b !== null).map((b) => [b!._id, b!]));
    const brands = await ctx.db.query("brands").collect();
    const brandMap = new Map(brands.map((b) => [b._id, b]));
    const users = await ctx.db.query("users").collect();
    const userMap = new Map(users.map((u) => [u._id, u]));

    const liveBrief = (briefId: any) => {
      const b = briefMap.get(briefId);
      return b && b.status !== "archived" ? b : null;
    };
    const decorate = (t: any) => {
      const brief = briefMap.get(t.briefId);
      const brand = brief?.brandId ? brandMap.get(brief.brandId) : null;
      return {
        _id: t._id,
        title: t.title,
        status: t.status,
        deadline: t.deadline ?? null,
        completedAt: t.completedAt ?? null,
        briefId: t.briefId,
        briefTitle: brief?.title ?? "Unknown",
        briefType: (brief as any)?.briefType ?? null,
        brandId: brief?.brandId ?? null,
        brandName: brand?.name ?? "No Brand",
        brandColor: brand?.color ?? "#6b7280",
        assigneeId: t.assigneeId,
        assigneeName:
          userMap.get(t.assigneeId)?.name ??
          userMap.get(t.assigneeId)?.email ??
          "Unknown",
        assignedById: t.assignedBy,
        assignedByName:
          userMap.get(t.assignedBy)?.name ??
          userMap.get(t.assignedBy)?.email ??
          "Unknown",
      };
    };

    const assignedToMe = mine
      .filter((t) => liveBrief(t.briefId))
      .sort((a, b) => b._creationTime - a._creationTime)
      .map(decorate);

    const supervising = delegated
      .filter(
        (t) => t.assigneeId !== userId && liveBrief(t.briefId)
      )
      .map((t) => {
        const d = decorate(t);
        return {
          ...d,
          // Awaiting my review: work on it waits on me (not on a team lead, another manager or the client).
          needsReview: reviewIds.has(t._id),
          isDone: isFinished(t.status),
        };
      })
      .sort((a, b) => {
        // Needs-review first, then active, then done; newest-ish by deadline.
        const rank = (x: any) =>
          x.needsReview ? 0 : x.isDone ? 2 : 1;
        return rank(a) - rank(b);
      });

    return {
      assignedToMe,
      supervising,
      counts: {
        assignedToMe: assignedToMe.length,
        assignedToMeOpen: assignedToMe.filter(
          (t) => !isFinished(t.status)
        ).length,
        supervising: supervising.length,
        supervisingOpen: supervising.filter((t) => !t.isDone).length,
        needsReview: supervising.filter((t) => t.needsReview).length,
      },
    };
  },
});

// Resolves where a task lives so the UI can jump to it: a normal brief
// opens the brief page; a content-calendar task opens the calendar at the
// right brand + month. If the brief was deleted or archived (so the task
// can't be shown anywhere), returns an explanatory reason instead.
export const getTaskLocation = query({
  args: { taskId: v.id("tasks") },
  handler: async (ctx, { taskId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return { ok: false as const, reason: "Not signed in." };

    const task = await ctx.db.get(taskId);
    const me = await ctx.db.get(userId);
    if (!task || !me) return { ok: false as const, reason: "This task no longer exists. It was deleted." };
    // Nothing more about a task the caller may not open.
    if (!(await canViewTask(ctx, me, task))) return { ok: false as const, reason: "You don't have access to this task." };

    const brief = await ctx.db.get(task.briefId);
    if (!brief)
      return {
        ok: false as const,
        reason:
          "The brief this task belonged to was deleted, so the task can't be opened in Briefs or the Content Calendar. It still shows in Worklog / My Tasks / Oversight only because the task record itself survived.",
      };
    if (brief.status === "archived")
      return {
        ok: false as const,
        reason: `This task's brief "${brief.title}" is archived. Archived briefs are hidden from Briefs and the Content Calendar. Restore it from Archive to open the task there.`,
      };

    // HR has no Content Calendar page, and an employee may not have this brand's
    // calendar (a team lead opening a member's post from Oversight): the brief page opens the task instead.
    if (
      brief.briefType === "content_calendar" &&
      me.isHR !== true &&
      (await canViewBrandCalendar(ctx, userId, brief.brandId))
    ) {
      // Month comes from the task's own postDate, else its parent entry's.
      let postDate = task.postDate;
      if (!postDate && task.parentTaskId) {
        const parent = await ctx.db.get(task.parentTaskId);
        postDate = parent?.postDate ?? undefined;
      }
      return {
        ok: true as const,
        kind: "content_calendar" as const,
        brandId: brief.brandId ?? null,
        month: postDate ? postDate.slice(0, 7) : null,
      };
    }

    return {
      ok: true as const,
      kind: "brief" as const,
      briefId: task.briefId,
    };
  },
});

export const getTaskDetail = query({
  // Any text: a link's address can carry a garbled id, and that is "no such task", not an error.
  args: { taskId: v.string() },
  handler: async (ctx, args) => {
    const me = await getAuthUserId(ctx);
    const meDoc = me ? await ctx.db.get(me) : null;
    const taskId = ctx.db.normalizeId("tasks", args.taskId);
    if (!meDoc || !taskId) return null;
    const raw = await ctx.db.get(taskId);
    if (!raw) return null;
    if (!(await canViewTask(ctx, meDoc, raw))) return null;
    const parent = raw.parentTaskId ? await ctx.db.get(raw.parentTaskId) : null;
    const task = { ...raw, description: inheritedDescription(raw, parent) };
    const brief = await ctx.db.get(task.briefId);
    const assignee = await ctx.db.get(task.assigneeId);
    const assignedBy = await ctx.db.get(task.assignedBy);
    const deliverables = await ctx.db
      .query("deliverables")
      .withIndex("by_task", (q) => q.eq("taskId", taskId))
      .collect();
    // Who a recruitment task is about. The person doing it gets what an
    // interviewer gets (name, role, resume); only people hiring get the way in.
    const row = raw.candidateId ? await ctx.db.get(raw.candidateId) : null;
    const access = row ? await recruitAccess(ctx) : null;
    const candidate = row
      ? {
          _id: row._id,
          name: String(row.fields.name ?? ""),
          role: String(row.fields.roleOriginal ?? ""),
          resume: String(row.fields.resume ?? ""),
          canOpen: !!access && !!(await myCandidate(ctx, row._id, access)),
        }
      : null;
    // Whoever runs a recruitment brief runs its tasks, whatever their role; nobody else does.
    const manage = brief?.briefType === "recruitment" ? (await recruitmentBriefView(ctx, meDoc, brief)) === "all" : null;
    // Changes asked for and not yet answered by a new submission.
    const request = openChangeRequest(raw, deliverables);
    const changeRequest = request ? { ...request, requestedBy: await requesterName(ctx, request) } : null;
    // A calendar post's copy task hands in its Creative copy and Caption with the deliverable.
    const isPostCopyTask = brief?.briefType === "content_calendar" && (await postCopyTaskId(ctx, raw)) === raw._id;
    return { task, brief, assignee, assignedBy, deliverables, candidate, manage, changeRequest, isPostCopyTask };
  },
});

export const createTask = mutation({
  args: {
    briefId: v.id("briefs"),
    title: v.string(),
    description: v.optional(v.string()),
    assigneeId: v.id("users"),
    duration: v.optional(v.string()),
    durationMinutes: v.optional(v.number()),
    deadline: v.optional(v.number()),
    platform: v.optional(v.string()),
    contentType: v.optional(v.string()),
    postDate: v.optional(v.string()),
    clientFacing: v.optional(v.boolean()),
    creativeCopy: v.optional(v.string()),
    caption: v.optional(v.string()),
    handoffTargetTeamId: v.optional(v.id("teams")),
    flowX: v.optional(v.number()),
    flowY: v.optional(v.number()),
    /** Recruitment briefs: who on Candidates this task is about. */
    candidateId: v.optional(v.id("hrRecords")),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const brief = await ctx.db.get(args.briefId);
    if (!brief) throw new Error("Brief not found");
    const user = await ctx.db.get(userId);
    const hiring = brief.briefType === "recruitment";
    if (
      !user ||
      (hiring
        ? (await recruitmentBriefView(ctx, user, brief)) !== "all"
        : user.role !== "admin" && brief.assignedManagerId !== userId)
    ) {
      throw new Error("Not authorized to create tasks");
    }
    if (hiring) {
      const assignee = await ctx.db.get(args.assigneeId);
      if (!assignee || assignee.role === "client" || assignee.isReviewer === true) throw new Error("Pick a team member");
    }
    // The name is never put in the title: titles show in work logs and reports
    // that go wider than recruitment. People allowed to see it get it beside the title.
    const candidate = args.candidateId && hiring ? await myCandidate(ctx, args.candidateId) : null;
    if (args.candidateId && !candidate) throw new Error("Candidate not found");

    const existingTasks = await ctx.db
      .query("tasks")
      .withIndex("by_assignee_sort", (q) => q.eq("assigneeId", args.assigneeId))
      .collect();

    // A re-clicked Create (slow round-trip, nothing changed on screen) sends
    // the same task again. Return the one just made instead of a duplicate.
    const replay = existingTasks.find(
      (t) =>
        t.briefId === args.briefId &&
        t.title === args.title &&
        t.candidateId === args.candidateId &&
        Date.now() - t._creationTime < 30_000
    );
    if (replay) return replay._id;

    const maxOrder = existingTasks.length
      ? Math.max(...existingTasks.map((t) => t.sortOrder))
      : 0;
    const sortOrder = maxOrder + 1000;

    if (args.deadline !== undefined) {
      args.deadline = normalizeDeadlineToEndOfDay(args.deadline);
    }

    const taskId = await ctx.db.insert("tasks", {
      ...args,
      assignedBy: userId,
      status: "pending",
      sortOrder,
    });

    await tagForOversight(ctx, {
      taskId,
      briefId: args.briefId,
      assigneeId: args.assigneeId,
      assignedBy: userId,
      source: "individual_task",
    });

    await ctx.db.insert("notifications", {
      recipientId: args.assigneeId,
      type: "task_assigned",
      title: "Task assigned",
      message: `You were assigned: ${args.title}${candidate ? ` (${String(candidate.fields.name ?? "")})` : ""}`,
      briefId: args.briefId,
      taskId,
      triggeredBy: userId,
      read: false,
      createdAt: Date.now(),
    });

    await ctx.db.insert("activityLog", {
      briefId: args.briefId,
      taskId,
      userId,
      action: "created_task",
      details: JSON.stringify({ title: args.title, assigneeId: args.assigneeId }),
      timestamp: Date.now(),
    });

    // Newly-added task may extend the brief's latest deadline.
    if (args.deadline !== undefined) {
      await recomputeBriefDeadline(ctx, args.briefId);
    }

    // A new open task reopens a completed brief (only then: a draft brief
    // must not be auto-activated just because tasks were added).
    await reopenBriefForNewTask(ctx, args.briefId);

    return taskId;
  },
});

export const updateTask = mutation({
  args: {
    taskId: v.id("tasks"),
    title: v.optional(v.string()),
    description: v.optional(v.string()),
    assigneeId: v.optional(v.id("users")),
    assignedBy: v.optional(v.id("users")),
    duration: v.optional(v.string()),
    durationMinutes: v.optional(v.number()),
    deadline: v.optional(v.number()),
    clearDeadline: v.optional(v.boolean()),
    platform: v.optional(v.string()),
    contentType: v.optional(v.string()),
    postDate: v.optional(v.string()),
    clientFacing: v.optional(v.boolean()),
    creativeCopy: v.optional(v.string()),
    caption: v.optional(v.string()),
    postTitle: v.optional(v.string()),
    postDescription: v.optional(v.string()),
    handoffTargetTeamId: v.optional(v.id("teams")),
    clearHandoffTarget: v.optional(v.boolean()),
    /** Per-task creatives override. Surfaces "X / N creatives" on the
     *  assignee's task view and pass 0/undefined to clear. */
    creativesRequired: v.optional(v.number()),
    clearCreativesRequired: v.optional(v.boolean()),
  },
  handler: async (ctx, { taskId, clearDeadline, clearHandoffTarget, clearCreativesRequired, ...fields }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const task = await ctx.db.get(taskId);
    if (!task) throw new Error("Task not found");
    const brief = await ctx.db.get(task.briefId);
    const user = await ctx.db.get(userId);
    const hiring = await guardRecruitment(ctx, userId, task.briefId, task);
    if (!hiring && (!user || (user.role !== "admin" && brief?.assignedManagerId !== userId))) {
      // Employees involved in a brand's content calendar edit its entries too.
      if (!(await canEditCalendarBrief(ctx, userId, task.briefId))) {
        throw new Error("Only admins or assigned managers can edit tasks");
      }
    }

    const updates: Record<string, unknown> = {};
    if (fields.title !== undefined) updates.title = fields.title;
    if (fields.description !== undefined) updates.description = fields.description;
    if (fields.duration !== undefined) updates.duration = fields.duration;
    if (fields.durationMinutes !== undefined) updates.durationMinutes = fields.durationMinutes;
    if (fields.deadline !== undefined) updates.deadline = normalizeDeadlineToEndOfDay(fields.deadline);
    if (clearDeadline) updates.deadline = undefined;
    if ("deadline" in updates) {
      updates.overdueAcknowledged = undefined;
      updates.overdueContacted = undefined;
      updates.overdueContactDenied = undefined;
    }
    if (fields.assignedBy !== undefined) updates.assignedBy = fields.assignedBy;
    if (fields.platform !== undefined) updates.platform = fields.platform;
    if (fields.contentType !== undefined) updates.contentType = fields.contentType;
    if (fields.postDate !== undefined) updates.postDate = fields.postDate;
    if (fields.clientFacing !== undefined) updates.clientFacing = fields.clientFacing;
    if (fields.creativeCopy !== undefined) updates.creativeCopy = fields.creativeCopy;
    if (fields.caption !== undefined) updates.caption = fields.caption;
    if (fields.postTitle !== undefined) updates.postTitle = fields.postTitle;
    if (fields.postDescription !== undefined) updates.postDescription = fields.postDescription;
    if (fields.handoffTargetTeamId !== undefined) updates.handoffTargetTeamId = fields.handoffTargetTeamId;
    if (clearHandoffTarget) updates.handoffTargetTeamId = undefined;
    if (clearCreativesRequired) {
      updates.creativesRequired = undefined;
    } else if (fields.creativesRequired !== undefined) {
      const n = fields.creativesRequired;
      updates.creativesRequired = n > 0 ? Math.min(99, Math.max(1, Math.round(n))) : undefined;
    }

    if (fields.assigneeId !== undefined && fields.assigneeId !== task.assigneeId) {
      updates.assigneeId = fields.assigneeId;
      updates.assignedAt = Date.now();
      updates.status = "pending";
      // The new assignee starts fresh: a reopened task must not keep counting
      // as completed / submitted in worklogs and review timers.
      updates.completedAt = undefined;
      updates.submittedForReviewAt = undefined;
      await ctx.db.insert("notifications", {
        recipientId: task.assigneeId,
        type: "task_status_changed",
        title: "Task reassigned",
        message: `Task "${task.title}" was reassigned`,
        briefId: task.briefId,
        taskId,
        triggeredBy: userId,
        read: false,
        createdAt: Date.now(),
      });
      await ctx.db.insert("notifications", {
        recipientId: fields.assigneeId,
        type: "task_assigned",
        title: "Task assigned",
        message: `You were assigned: ${fields.title ?? task.title}`,
        briefId: task.briefId,
        taskId,
        triggeredBy: userId,
        read: false,
        createdAt: Date.now(),
      });
    }

    if (Object.keys(updates).length > 0) {
      await ctx.db.patch(taskId, updates);
      // Whoever loses the task stops logging time on it.
      if ("assigneeId" in updates) await stopTaskTimers(ctx, taskId);

      // Reassignment resets the task to pending; a completed brief reopens.
      // Each helper no-ops on the brief type it doesn't own.
      if ("status" in updates) {
        await syncSingleTaskBriefStatus(ctx, task.briefId);
        await syncBriefStatusFromTasks(ctx, task.briefId);
      }

      // Recompute the brief's "ultimate" deadline whenever a task's deadline
      // moves. Master briefs roll up to the latest task deadline ("last node
      // in sequence"); single-task briefs mirror the lone task's deadline.
      // Content-calendar briefs are skipped inside the helper.
      const deadlineChanged = "deadline" in updates;
      if (deadlineChanged) {
        await recomputeBriefDeadline(ctx, task.briefId);
      }

      // Content calendar: when a parent entry's go-live date moves to a
      // different month (e.g. April → May), auto-create the destination
      // month sheet if missing so the row appears under the correct tab
      // instead of silently disappearing. Without this, users had to
      // delete and recreate the entry to move it across months.
      const postDateChanged = "postDate" in updates;
      if (
        postDateChanged &&
        brief?.briefType === "content_calendar" &&
        !task.parentTaskId
      ) {
        const newPostDate = updates.postDate as string | undefined;
        if (newPostDate && /^\d{4}-\d{2}-\d{2}$/.test(newPostDate)) {
          const newMonth = newPostDate.slice(0, 7);
          await ensureSheetForMonth(ctx, task.briefId, newMonth, userId);
          await moveEntryChildrenPostDate(ctx, task, newPostDate);
        }
      }

      // Content calendar: linked team tasks ([Design] / [Copy] …) mirror
      // their entry's title and description so assignees see the brief on
      // their dashboard. Only overwrite what still matches the old entry —
      // a description someone customised on the child is left alone.
      if (
        brief?.briefType === "content_calendar" &&
        !task.parentTaskId &&
        ("title" in updates || "description" in updates)
      ) {
        const children = await ctx.db
          .query("tasks")
          .withIndex("by_parent", (q) => q.eq("parentTaskId", taskId))
          .collect();
        for (const c of children) {
          const cu: Record<string, unknown> = {};
          if ("title" in updates && c.title.endsWith(task.title)) {
            cu.title = c.title.slice(0, c.title.length - task.title.length) + updates.title;
          }
          if (
            "description" in updates &&
            (!c.description ||
              c.description === task.description ||
              c.description.startsWith("Linked to calendar entry:"))
          ) {
            cu.description = updates.description;
          }
          if (Object.keys(cu).length > 0) await ctx.db.patch(c._id, cu);
        }
      }

      await ctx.db.insert("activityLog", {
        briefId: task.briefId,
        taskId,
        userId,
        action: "updated_task",
        details: JSON.stringify(Object.keys(updates)),
        timestamp: Date.now(),
      });
    }
  },
});

/** Canvas layout is edited by the same people who create tasks on it. */
async function assertCanMoveFlowNode(ctx: MutationCtx, userId: Id<"users">, taskId: Id<"tasks">) {
  const user = await ctx.db.get(userId);
  if (user?.role === "admin") return;
  const task = await ctx.db.get(taskId);
  const brief = task ? await ctx.db.get(task.briefId) : null;
  if (brief?.assignedManagerId !== userId) throw new Error("Not authorized");
}

export const updateTaskFlowPosition = mutation({
  args: {
    taskId: v.id("tasks"),
    flowX: v.number(),
    flowY: v.number(),
  },
  handler: async (ctx, { taskId, flowX, flowY }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    await assertCanMoveFlowNode(ctx, userId, taskId);
    await ctx.db.patch(taskId, { flowX, flowY });
  },
});

export const updateTaskFlowPositions = mutation({
  args: {
    positions: v.array(v.object({
      taskId: v.id("tasks"),
      flowX: v.number(),
      flowY: v.number(),
    })),
  },
  handler: async (ctx, { positions }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    for (const { taskId, flowX, flowY } of positions) {
      await assertCanMoveFlowNode(ctx, userId, taskId);
      await ctx.db.patch(taskId, { flowX, flowY });
    }
  },
});

export const updateTaskStatus = mutation({
  args: {
    taskId: v.id("tasks"),
    newStatus: v.union(
      v.literal("pending"),
      v.literal("in-progress"),
      v.literal("review"),
      v.literal("done"),
      v.literal("on-hold"),
      v.literal("client-approved")
    ),
  },
  handler: async (ctx, { taskId, newStatus }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const task = await ctx.db.get(taskId);
    if (!task) throw new Error("Task not found");
    const brief = await ctx.db.get(task.briefId);
    const user = await ctx.db.get(userId);

    const runsHiring = task.assigneeId !== userId && (await guardRecruitment(ctx, userId, task.briefId, task));
    const canUpdate =
      task.assigneeId === userId ||
      runsHiring ||
      user?.role === "admin" ||
      (await canEditCalendarBrief(ctx, userId, task.briefId));
    if (!canUpdate) throw new Error("Not authorized");

    // Recruitment tasks (call someone, read a portfolio) have nothing to hand
    // in for approval: whoever has one, or runs the brief, closes it.
    const closesHiring = runsHiring || (brief?.briefType === "recruitment" && task.assigneeId === userId);
    if (newStatus === "done" && user?.role !== "admin" && !closesHiring) {
      throw new Error("Employees cannot mark tasks as done. Submit a deliverable for review.");
    }
    // Review only through a deliverable: that is what notifies the team lead
    // and brand manager and puts the work in their queue. Setting the status
    // straight from the calendar dropdown left entries "in review" that no
    // reviewer had been told about.
    if (newStatus === "review" && user?.role !== "admin" && task.status !== "review") {
      throw new Error("Send it for review with a deliverable, so your team lead and brand manager are notified.");
    }
    // The client's sign-off is recorded by whoever manages the work, as Done is.
    if (newStatus === "client-approved" && user?.role !== "admin" && task.status !== "client-approved") {
      throw new Error("Only a manager can mark it as client approved.");
    }

    // A brief on hold freezes its tasks for employees. Admins can still move
    // them (e.g. to wrap up work that was already in flight when it paused).
    if (brief?.status === "on_hold" && user?.role !== "admin") {
      throw new Error(
        "This brief is on hold. You cannot work on its tasks until it is resumed."
      );
    }

    // Client approved finishes the work as Done does (Done is when the post is live): it is closed for the
    // assignee from then on, and going on to Done changes nothing more for them.
    // (A task made Client approved before that meant finished has no completedAt: its effects run now.)
    const finishing = isFinished(newStatus) && (!isFinished(task.status) || !task.completedAt);
    await ctx.db.patch(taskId, {
      status: newStatus,
      // Reopening a done task clears completedAt so worklogs stop counting it.
      ...(isFinished(newStatus) ? { completedAt: task.completedAt ?? Date.now() } : task.completedAt ? { completedAt: undefined } : {}),
      ...(newStatus === "review" && !task.submittedForReviewAt ? { submittedForReviewAt: Date.now() } : {}),
    });
    if (finishing) await stopTaskTimers(ctx, taskId);

    // If parent task is marked done, cascade to all descendant child tasks
    // (e.g. Content Calendar parent entry → [Copy] + [Design] children).
    // Helper is idempotent and recurses through already-done middle layers.
    if (finishing) {
      // The newest work handed in, read before empty creative slots are filled
      // in: it is what a calendar post passes to the next team.
      const handedIn = task.handoffTargetTeamId
        ? (
            await ctx.db
              .query("deliverables")
              .withIndex("by_task", (q) => q.eq("taskId", taskId))
              .collect()
          )
            .filter((d) => !changeRequestOf(d))
            .sort((a, b) => b.submittedAt - a.submittedAt)[0]
        : undefined;

      await cascadeDoneToChildren(ctx, taskId, userId);

      // Marking a task done is authoritative: auto-approve every
      // non-rejected deliverable on this task and every cascaded child so
      // they can never re-enter Team Lead / Brand Manager review queues
      // (e.g. a team lead approving days later). Only admins/BMs reach
      // here — the throw above blocks employees.
      await autoApproveDeliverablesForTaskTree(ctx, taskId, userId);

      // What approving it would do next: connected tasks get its work, and a
      // calendar post goes on to the next team.
      await propagateResourcesToDownstreamTasks(ctx, taskId, task.briefId);
      if (handedIn) await autoHandoffIfNeeded(ctx, task, brief, handedIn, userId, Date.now());
    }

    if (task.assignedBy !== userId) {
      await ctx.db.insert("notifications", {
        recipientId: task.assignedBy,
        type: "task_status_changed",
        title: "Task status changed",
        message: `${task.title} → ${newStatus}`,
        briefId: task.briefId,
        taskId,
        triggeredBy: userId,
        read: false,
        createdAt: Date.now(),
      });
    }

    // Single-task briefs: keep the brief.status mirrored to the task.
    await syncSingleTaskBriefStatus(ctx, task.briefId, newStatus);

    // Multi-task / content-calendar briefs: recompute status from current
    // counts. This handles BOTH directions (forward: all-done -> completed,
    // reverse: a previously-completed brief whose task got reopened).
    if (brief?.briefType !== "single_task") {
      await syncBriefStatusFromTasks(ctx, task.briefId);
    }

    await ctx.db.insert("activityLog", {
      briefId: task.briefId,
      taskId,
      userId,
      action: "changed_status",
      details: JSON.stringify({ status: newStatus }),
      timestamp: Date.now(),
    });
  },
});

/**
 * Reopen a previously-completed task. Authorised callers: super admin,
 * brand manager of the brief's brand, or the brief's assignedManagerId.
 *
 * - Task: status -> "in-progress", completedAt cleared, changesCount + 1
 * - Latest deliverable on the task (if any): status -> "rejected" with the
 *   provided note so the deliverable goes back through the approval flow.
 * - Brief: if currently "completed", recomputed via syncBriefStatusFromTasks
 *   (will land on "in-progress" because at least one task is now non-done).
 * - Notifies the original assignee and writes an activityLog entry.
 *
 * This intentionally does NOT cascade the redo upward to the parent task
 * (a child being redone does not invalidate the parent's done state). It
 * also does not cascade downward through the handoff chain by default.
 */
// Mirrors requestTaskRedo's authorisation exactly so the UI can hide the
// control when the viewer can't actually request a redo (prevents the
// silent-failure "looks broken" case).
export const canRequestRedo = query({
  args: { taskId: v.id("tasks") },
  handler: async (ctx, { taskId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return false;
    const user = await ctx.db.get(userId);
    if (!user) return false;
    const task = await ctx.db.get(taskId);
    if (!task) return false;
    const brief = await ctx.db.get(task.briefId);

    if ((user as any).isSuperAdmin === true) return true;
    if (brief?.brandId) {
      const bms = await ctx.db
        .query("brandManagers")
        .withIndex("by_brand", (q) => q.eq("brandId", brief.brandId!))
        .collect();
      if (bms.some((bm) => bm.managerId === userId)) return true;
    }
    if (!!brief?.assignedManagerId && brief.assignedManagerId === userId)
      return true;
    return false;
  },
});

export const requestTaskRedo = mutation({
  args: {
    taskId: v.id("tasks"),
    note: v.string(),
    /** Fresh deadline for the reopened task. Required by the UI when the
     *  existing deadline is already in the past, so the employee doesn't
     *  get an instant "overdue" alert on a just-reopened task. */
    newDeadline: v.optional(v.number()),
  },
  handler: async (ctx, { taskId, note, newDeadline }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const user = await ctx.db.get(userId);
    if (!user) throw new Error("Not authenticated");

    const task = await ctx.db.get(taskId);
    if (!task) throw new Error("Task not found");
    const brief = await ctx.db.get(task.briefId);

    // Authorisation: super admin, admin who manages this brand, or the
    // assigned manager of this brief.
    await guardRecruitment(ctx, userId, task.briefId, task);
    const isSuperAdmin = (user as any).isSuperAdmin === true;
    let isBrandMgr = false;
    if (brief?.brandId) {
      const bms = await ctx.db
        .query("brandManagers")
        .withIndex("by_brand", (q) => q.eq("brandId", brief.brandId!))
        .collect();
      isBrandMgr = bms.some((bm) => bm.managerId === userId);
    }
    const isAssignedManager =
      !!brief?.assignedManagerId && brief.assignedManagerId === userId;

    if (!isSuperAdmin && !isBrandMgr && !isAssignedManager) {
      throw new Error(
        "Only super admins, brand managers, or the brief's assigned manager can request a redo"
      );
    }

    const trimmedNote = note?.trim();
    if (!trimmedNote) throw new Error("A reason is required for redo");
    // A redo reopens a done task, once: a second click finds it open already.
    if (!isFinished(task.status)) throw new Error("This task was already reopened");

    // Reopen the task itself. A redo starts a fresh cycle, so clear the
    // stale overdue acknowledgements (otherwise the old overdue state
    // bleeds into the reopened task). If a new deadline was supplied,
    // apply it (end-of-day) and keep the first original for audit.
    const redoPatch: Record<string, unknown> = {
      status: "in-progress",
      completedAt: undefined,
      changesCount: (task.changesCount ?? 0) + 1,
      submittedForReviewAt: undefined,
      overdueAcknowledged: undefined,
      overdueContacted: undefined,
      overdueContactDenied: undefined,
    };
    if (newDeadline !== undefined) {
      const deadline = normalizeDeadlineToEndOfDay(newDeadline);
      // A deadline already gone would show the reopened task overdue at once.
      if (deadline < Date.now()) throw new Error("The new deadline has already passed. Pick today or a later date.");
      redoPatch.deadline = deadline;
      redoPatch.originalDeadline = task.originalDeadline ?? task.deadline;
      redoPatch.deadlineExtended = true;
    }
    await ctx.db.patch(taskId, redoPatch);

    // Keep the brief's rolled-up deadline in sync with the new task date.
    if (newDeadline !== undefined && brief?.briefType !== "content_calendar") {
      await recomputeBriefDeadline(ctx, task.briefId);
    }

    // Reopen the latest deliverable on this task (if one exists) so the
    // approval flow re-runs end-to-end. Earlier deliverables are left as-is
    // for audit history. One already sent back takes the redo's reason and
    // time too, so what is shown as asked for is this redo.
    const dels = await ctx.db
      .query("deliverables")
      .withIndex("by_task", (q) => q.eq("taskId", taskId))
      .collect();
    const latest = dels.sort((a, b) => b.submittedAt - a.submittedAt)[0];
    if (latest) {
      await ctx.db.patch(latest._id, {
        status: "rejected",
        reviewedBy: userId,
        reviewNote: trimmedNote,
        reviewedAt: Date.now(),
        teamLeadStatus: undefined,
        teamLeadReviewedBy: undefined,
        teamLeadReviewNote: undefined,
        teamLeadReviewedAt: undefined,
        passedToManagerBy: undefined,
        passedToManagerAt: undefined,
      });
    }

    // Refresh brief status (covers the "completed brief reopened" case).
    await syncSingleTaskBriefStatus(ctx, task.briefId, "in-progress");
    if (brief?.briefType !== "single_task") {
      await syncBriefStatusFromTasks(ctx, task.briefId);
    }

    // Notify the assignee
    if (task.assigneeId !== userId) {
      await ctx.db.insert("notifications", {
        recipientId: task.assigneeId,
        type: "deliverable_rejected",
        title: "Redo requested",
        message: `${user.name ?? user.email ?? "A manager"} reopened "${task.title}": ${trimmedNote}`,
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
      action: "requested_redo",
      details: JSON.stringify({
        note: trimmedNote,
        previousStatus: task.status,
        latestDeliverableId: latest?._id ?? null,
      }),
      timestamp: Date.now(),
    });
  },
});

export const reorderTasks = mutation({
  args: {
    userId: v.id("users"),
    orderedTaskIds: v.array(v.id("tasks")),
  },
  handler: async (ctx, { userId, orderedTaskIds }) => {
    const currentUserId = await getAuthUserId(ctx);
    if (!currentUserId) throw new Error("Not authenticated");
    const user = await ctx.db.get(currentUserId);
    const isSelf = currentUserId === userId;
    const isAdmin = user?.role === "admin";
    if (!isSelf && !isAdmin) {
      throw new Error("Not authorized to reorder");
    }

    for (let i = 0; i < orderedTaskIds.length; i++) {
      await ctx.db.patch(orderedTaskIds[i], { sortOrder: (i + 1) * 1000 });
    }

    if (!isSelf && isAdmin) {
      await ctx.db.insert("notifications", {
        recipientId: userId,
        type: "priority_changed",
        title: "Task priorities updated",
        message: "Your task priorities have been reordered",
        triggeredBy: currentUserId,
        read: false,
        createdAt: Date.now(),
      });
    }
  },
});

export const reassignTask = mutation({
  args: {
    taskId: v.id("tasks"),
    newAssigneeId: v.id("users"),
  },
  handler: async (ctx, { taskId, newAssigneeId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const task = await ctx.db.get(taskId);
    if (!task) throw new Error("Task not found");
    const brief = await ctx.db.get(task.briefId);
    const user = await ctx.db.get(userId);
    const assignorCanReassign =
      task.assignedBy === userId && brief?.briefType === "single_task";
    const hiring = await guardRecruitment(ctx, userId, task.briefId, task);
    if (
      !user ||
      (!hiring &&
        user.role !== "admin" &&
        brief?.assignedManagerId !== userId &&
        !assignorCanReassign)
    ) {
      throw new Error("Not authorized");
    }

    if (task.isHelper && task.parentTaskId) {
      const parent = await ctx.db.get(task.parentTaskId);
      if (parent?.assigneeId === newAssigneeId) {
        throw new Error("This person is already the main assignee");
      }
    }
    if (!task.isHelper) {
      // Reverse case: the main task can't go to one of its own open helpers,
      // or that helper's pending deliverable has no one left to review it.
      const kids = await ctx.db
        .query("tasks")
        .withIndex("by_parent", (q) => q.eq("parentTaskId", taskId))
        .collect();
      if (kids.some((k) => k.isHelper && k.assigneeId === newAssigneeId && !isFinished(k.status))) {
        throw new Error("This person is a helper on this task. Remove them as helper first.");
      }
    }

    const oldAssignee = task.assigneeId;
    await ctx.db.patch(taskId, { assigneeId: newAssigneeId, assignedAt: Date.now() });
    // Whoever loses the task stops logging time on it.
    if (oldAssignee !== newAssigneeId) await stopTaskTimers(ctx, taskId);

    await ctx.db.insert("notifications", {
      recipientId: oldAssignee,
      type: "task_status_changed",
      title: "Task removed",
      message: `Task "${task.title}" was reassigned`,
      briefId: task.briefId,
      taskId,
      triggeredBy: userId,
      read: false,
      createdAt: Date.now(),
    });
    await ctx.db.insert("notifications", {
      recipientId: newAssigneeId,
      type: "task_assigned",
      title: "Task assigned",
      message: `You were assigned: ${task.title}`,
      briefId: task.briefId,
      taskId,
      triggeredBy: userId,
      read: false,
      createdAt: Date.now(),
    });

    await ctx.db.insert("activityLog", {
      briefId: task.briefId,
      taskId,
      userId,
      action: "reassigned_task",
      details: JSON.stringify({ from: oldAssignee, to: newAssigneeId }),
      timestamp: Date.now(),
    });
  },
});

export const deleteTask = mutation({
  args: { taskId: v.id("tasks") },
  handler: async (ctx, { taskId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const task = await ctx.db.get(taskId);
    if (!task) throw new Error("Task not found");
    const user = await ctx.db.get(userId);
    const hiring = await guardRecruitment(ctx, userId, task.briefId, task);
    if (!user || (!hiring && user.role !== "admin")) {
      throw new Error("Only admins can delete tasks");
    }

    const briefId = task.briefId;

    // Cascade: descendants via parentTaskId + every artefact (deliverables,
    // attachments, comments, time entries, schedule blocks, task connections,
    // daily summaries, jsr remarks, handoff records) are removed so we do
    // not leave orphans behind (root cause of the Faiz-style bug).
    const result = await cascadeDeleteTask(ctx, taskId);

    await ctx.db.insert("activityLog", {
      briefId,
      taskId,
      userId,
      action: "deleted_task",
      details: JSON.stringify({
        cascadedTaskCount: result.tasks.length,
        cascadedDeliverableCount: result.deliverables.length,
      }),
      timestamp: Date.now(),
    });

    // After deletion, refresh the parent brief's status (e.g. removing the
    // last open task on a master brief should auto-complete it; deleting the
    // only blocking in-progress task should let it move to "review"). Each
    // helper no-ops on the brief type it doesn't own.
    await syncSingleTaskBriefStatus(ctx, briefId);
    await syncBriefStatusFromTasks(ctx, briefId);

    // Removing a task may shrink the brief's latest deadline window.
    await recomputeBriefDeadline(ctx, briefId);
  },
});

export const bulkUpdateStatus = mutation({
  args: {
    taskIds: v.array(v.id("tasks")),
    newStatus: v.union(
      v.literal("pending"),
      v.literal("in-progress"),
      v.literal("review"),
      v.literal("done"),
      v.literal("on-hold"),
      v.literal("client-approved")
    ),
  },
  handler: async (ctx, { taskIds, newStatus }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const user = await ctx.db.get(userId);

    for (const taskId of taskIds) {
      const task = await ctx.db.get(taskId);
      if (!task) continue;
      const brief = await ctx.db.get(task.briefId);
      const canUpdate =
        task.assigneeId === userId || user?.role === "admin";
      if (!canUpdate) continue;
      if (brief?.briefType === "recruitment" && task.assigneeId !== userId && (!user || !(await canViewTask(ctx, user, task)))) continue;

      if ((newStatus === "done" || newStatus === "client-approved") && user?.role !== "admin") {
        continue;
      }
      // Same on-hold freeze as updateTaskStatus.
      if (brief?.status === "on_hold" && user?.role !== "admin") continue;

      const finishing = isFinished(newStatus) && (!isFinished(task.status) || !task.completedAt);
      await ctx.db.patch(taskId, {
        status: newStatus,
        ...(isFinished(newStatus) ? { completedAt: task.completedAt ?? Date.now() } : task.completedAt ? { completedAt: undefined } : {}),
        ...(newStatus === "review" && !task.submittedForReviewAt ? { submittedForReviewAt: Date.now() } : {}),
      });
      if (finishing) await stopTaskTimers(ctx, taskId);

      // Mirror updateTaskStatus: propagate "done" down to all descendants
      // and auto-approve deliverables on the whole tree when an admin is
      // doing a bulk override.
      if (finishing) {
        await cascadeDoneToChildren(ctx, taskId, userId);
        await autoApproveDeliverablesForTaskTree(ctx, taskId, userId);
      }

      await syncSingleTaskBriefStatus(ctx, task.briefId, newStatus);
      if (brief?.briefType !== "single_task") {
        await syncBriefStatusFromTasks(ctx, task.briefId);
      }
    }
  },
});

// ─── SUB-TASKS ────────────────────────────────
export const createSubTask = mutation({
  args: {
    parentTaskId: v.id("tasks"),
    assigneeId: v.id("users"),
    description: v.string(),
    duration: v.optional(v.string()),
    durationMinutes: v.optional(v.number()),
    deadline: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");

    const parentTask = await ctx.db.get(args.parentTaskId);
    if (!parentTask) throw new Error("Parent task not found");
    if (parentTask.isHelper) throw new Error("Helpers can only be added to a main task");
    await guardRecruitment(ctx, userId, parentTask.briefId, parentTask);
    const parentBrief = await ctx.db.get(parentTask.briefId);
    if (parentBrief?.status === "on_hold" || parentTask.status === "on-hold") {
      throw new Error("This task is on hold. Resume it before adding helpers.");
    }
    if (isFinished(parentTask.status)) throw new Error("This task is already done");
    if (parentTask.assigneeId === args.assigneeId) {
      throw new Error("This person is already the main assignee");
    }
    const siblings = await ctx.db
      .query("tasks")
      .withIndex("by_parent", (q) => q.eq("parentTaskId", args.parentTaskId))
      .collect();
    if (siblings.some((t) => t.isHelper && t.assigneeId === args.assigneeId && !isFinished(t.status))) {
      throw new Error("This person is already a helper on this task");
    }

    // Verify current user is a team lead of the assignee's team
    const assigneeTeams = await ctx.db
      .query("userTeams")
      .withIndex("by_user", (q) => q.eq("userId", args.assigneeId))
      .collect();
    const teams = await Promise.all(assigneeTeams.map((ut) => ctx.db.get(ut.teamId)));
    const isTeamLead = teams.some((t) => t && t.leadId === userId);

    const user = await ctx.db.get(userId);
    if (!isTeamLead && user?.role !== "admin") {
      throw new Error("Only team leads or admins can create sub-tasks");
    }

    const existingTasks = await ctx.db
      .query("tasks")
      .withIndex("by_assignee_sort", (q) => q.eq("assigneeId", args.assigneeId))
      .collect();
    const maxOrder = existingTasks.length
      ? Math.max(...existingTasks.map((t) => t.sortOrder))
      : 0;

    const subDeadline = args.deadline ? normalizeDeadlineToEndOfDay(args.deadline) : undefined;
    const taskId = await ctx.db.insert("tasks", {
      briefId: parentTask.briefId,
      // Name the help itself so helper rows and review queues are tellable apart.
      title: `${args.description.trim().split("\n")[0].slice(0, 60)} · helping on ${parentTask.title}`,
      description: args.description,
      assigneeId: args.assigneeId,
      assignedBy: userId,
      status: "pending",
      sortOrder: maxOrder + 1000,
      ...(args.duration ? { duration: args.duration } : {}),
      ...(args.durationMinutes ? { durationMinutes: args.durationMinutes } : {}),
      ...(subDeadline ? { deadline: subDeadline } : {}),
      parentTaskId: args.parentTaskId,
      isHelper: true,
      assignedAt: Date.now(),
    });

    await tagForOversight(ctx, {
      taskId,
      briefId: parentTask.briefId,
      assigneeId: args.assigneeId,
      assignedBy: userId,
      source: "sub_task",
    });
    await reopenBriefForNewTask(ctx, parentTask.briefId);

    await ctx.db.insert("activityLog", {
      briefId: parentTask.briefId,
      taskId: args.parentTaskId,
      userId,
      action: "added_helper",
      details: JSON.stringify({ helperTaskId: taskId, assigneeId: args.assigneeId }),
      timestamp: Date.now(),
    });

    await ctx.db.insert("notifications", {
      recipientId: args.assigneeId,
      type: "task_assigned",
      title: "Sub-task assigned",
      message: `You were added as a helper on "${parentTask.title}"`,
      briefId: parentTask.briefId,
      taskId,
      triggeredBy: userId,
      read: false,
      createdAt: Date.now(),
    });

    return taskId;
  },
});

/** Remove a helper from a task. Admins, or a team lead of the helper's team
 *  (the same people who may add one). Cascades the helper sub-task. */
export const removeHelper = mutation({
  args: { taskId: v.id("tasks") },
  handler: async (ctx, { taskId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const helper = await ctx.db.get(taskId);
    if (!helper?.isHelper || !helper.parentTaskId) throw new Error("Not a helper task");
    const user = await ctx.db.get(userId);
    if (user?.role !== "admin") {
      const memberships = await ctx.db
        .query("userTeams")
        .withIndex("by_user", (q) => q.eq("userId", helper.assigneeId))
        .collect();
      const teams = await Promise.all(memberships.map((m) => ctx.db.get(m.teamId)));
      if (!teams.some((t) => t?.leadId === userId)) {
        throw new Error("Only admins or the helper's team lead can remove helpers");
      }
    }
    const parent = await ctx.db.get(helper.parentTaskId);
    await cascadeDeleteTask(ctx, taskId);
    await ctx.db.insert("notifications", {
      recipientId: helper.assigneeId,
      type: "task_status_changed",
      title: "Removed as helper",
      message: `You are no longer helping on "${parent?.title ?? helper.title}"`,
      briefId: helper.briefId,
      ...(parent ? { taskId: parent._id } : {}),
      triggeredBy: userId,
      read: false,
      createdAt: Date.now(),
    });
    await ctx.db.insert("activityLog", {
      briefId: helper.briefId,
      taskId: helper.parentTaskId,
      userId,
      action: "removed_helper",
      details: JSON.stringify({ assigneeId: helper.assigneeId }),
      timestamp: Date.now(),
    });
  },
});

export const getSubTasks = query({
  args: { parentTaskId: v.id("tasks") },
  handler: async (ctx, { parentTaskId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId || !(await canViewThread(ctx, userId, "task", parentTaskId))) return [];

    const subTasks = await ctx.db
      .query("tasks")
      .withIndex("by_parent", (q) => q.eq("parentTaskId", parentTaskId))
      .collect();

    const users = await ctx.db.query("users").collect();
    return subTasks.filter((t) => t.isHelper).map((t) => {
      const assignee = users.find((u) => u._id === t.assigneeId);
      return {
        ...t,
        assigneeName: assignee?.name ?? assignee?.email ?? "Unknown",
      };
    });
  },
});

export const createEmployeeTask = mutation({
  args: {
    briefId: v.id("briefs"),
    title: v.string(),
    description: v.optional(v.string()),
    assignorId: v.id("users"),
    duration: v.optional(v.string()),
    durationMinutes: v.optional(v.number()),
    deadline: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");

    const user = await ctx.db.get(userId);
    if (!user || user.role !== "employee") {
      throw new Error("Only employees can create additional tasks");
    }

    const assignor = await ctx.db.get(args.assignorId);
    if (!assignor || assignor.role !== "admin") {
      throw new Error("Assignor must be an admin");
    }

    const brief = await ctx.db.get(args.briefId);
    if (!brief || !(await canViewBrief(ctx, user, args.briefId))) throw new Error("Brief not found");
    if (brief.briefType === "recruitment") throw new Error("Tasks in a recruitment brief are given out by the people hiring");

    const existingTasks = await ctx.db
      .query("tasks")
      .withIndex("by_assignee_sort", (q) => q.eq("assigneeId", userId))
      .collect();
    // Only a brief they already work in: their task list then shows nothing they could not see already.
    if (!existingTasks.some((t) => t.briefId === args.briefId)) {
      throw new Error("You can add a task only to a brief you already have a task in");
    }
    const maxOrder = existingTasks.length
      ? Math.max(...existingTasks.map((t) => t.sortOrder))
      : 0;

    const empDeadline = args.deadline ? normalizeDeadlineToEndOfDay(args.deadline) : undefined;
    const taskId = await ctx.db.insert("tasks", {
      briefId: args.briefId,
      title: args.title,
      description: args.description,
      assigneeId: userId,
      assignedBy: args.assignorId,
      status: "pending",
      sortOrder: maxOrder + 1000,
      ...(args.duration ? { duration: args.duration } : {}),
      ...(args.durationMinutes ? { durationMinutes: args.durationMinutes } : {}),
      ...(empDeadline ? { deadline: empDeadline } : {}),
      assignedAt: Date.now(),
    });

    await tagForOversight(ctx, {
      taskId,
      briefId: args.briefId,
      assigneeId: userId,
      assignedBy: args.assignorId,
      source: "employee_task",
    });

    await reopenBriefForNewTask(ctx, args.briefId);

    await ctx.db.insert("notifications", {
      recipientId: args.assignorId,
      type: "task_assigned",
      title: "Employee added a task",
      message: `${user.name ?? user.email} added a task "${args.title}" under "${brief.title}"`,
      briefId: args.briefId,
      taskId,
      triggeredBy: userId,
      read: false,
      createdAt: Date.now(),
    });

    return taskId;
  },
});

export const updateTaskBlockers = mutation({
  args: {
    taskId: v.id("tasks"),
    blockedBy: v.array(v.id("tasks")),
  },
  handler: async (ctx, { taskId, blockedBy }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const task = await ctx.db.get(taskId);
    if (!task) throw new Error("Task not found");
    const brief = await ctx.db.get(task.briefId);
    const user = await ctx.db.get(userId);
    if (!user || (user.role !== "admin" && brief?.assignedManagerId !== userId)) {
      throw new Error("Not authorized");
    }
    await ctx.db.patch(taskId, { blockedBy: blockedBy.length > 0 ? blockedBy : undefined });
  },
});

// ─── OVERDUE COMMUNICATION FLOW ──────────────────

export const getOverdueHaltStatus = query({
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const user = await ctx.db.get(userId);
    if (!user) return null;

    const now = Date.now();
    const myTasks = await ctx.db
      .query("tasks")
      .withIndex("by_assignee", (q) => q.eq("assigneeId", userId))
      .collect();

    // A task whose deliverable is already in review is no longer the
    // assignee's outstanding work — the ball is in the reviewer's court.
    // Treat "review" the same as "done" for the overdue halt prompt so the
    // alert clears the moment the assignee submits.
    const overdueTasks = myTasks.filter(
      (t) =>
        t.deadline &&
        t.deadline < now &&
        !isFinished(t.status) &&
        t.status !== "review" &&
        // Paused work can't be acted on (updateTaskStatus rejects on-hold briefs).
        t.status !== "on-hold" &&
        t.overdueAcknowledged !== true
    );

    if (overdueTasks.length === 0) return null;

    // Exclude tasks where the user is the brand manager for that task's brand
    const myBrandAssignments = await ctx.db
      .query("brandManagers")
      .withIndex("by_manager", (q) => q.eq("managerId", userId))
      .collect();
    const myManagedBrandIds = new Set(myBrandAssignments.map((bm) => bm.brandId));

    const briefs = await Promise.all(overdueTasks.map((t) => ctx.db.get(t.briefId)));
    const users = await ctx.db.query("users").collect();

    const filtered = overdueTasks.filter((task, i) => {
      const brief = briefs[i];
      if (!brief) return false;
      if (brief.status === "completed" || brief.status === "archived" || brief.status === "on_hold") return false;
      if (brief.brandId && myManagedBrandIds.has(brief.brandId)) return false;
      return true;
    });

    if (filtered.length === 0) return null;

    const results = filtered.map((task) => {
      const brief = briefs[overdueTasks.indexOf(task)];
      const manager = brief?.assignedManagerId
        ? users.find((u) => u._id === brief.assignedManagerId)
        : null;
      return {
        _id: task._id,
        title: task.title,
        deadline: task.deadline!,
        briefTitle: brief?.title ?? "Unknown",
        briefId: task.briefId,
        managerName: manager?.name ?? manager?.email ?? "Brand Manager",
        managerId: brief?.assignedManagerId ?? null,
        overdueContacted: task.overdueContacted ?? false,
        overdueContactDenied: task.overdueContactDenied ?? false,
      };
    });

    return results;
  },
});

export const resumeOverdueTask = mutation({
  args: {
    taskId: v.id("tasks"),
  },
  handler: async (ctx, { taskId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin") throw new Error("Only admins/managers can resume tasks");

    const task = await ctx.db.get(taskId);
    if (!task) throw new Error("Task not found");

    await ctx.db.patch(taskId, { overdueAcknowledged: true });

    await ctx.db.insert("notifications", {
      recipientId: task.assigneeId,
      type: "task_status_changed",
      title: "Overdue task acknowledged",
      message: `${user.name ?? user.email ?? "A manager"} has acknowledged overdue task "${task.title}"`,
      briefId: task.briefId,
      taskId,
      triggeredBy: userId,
      read: false,
      createdAt: Date.now(),
    });

    await ctx.db.insert("activityLog", {
      briefId: task.briefId,
      taskId,
      userId,
      action: "resumed_overdue",
      details: JSON.stringify({ assigneeId: task.assigneeId }),
      timestamp: Date.now(),
    });
  },
});

export const extendTaskDeadline = mutation({
  args: {
    taskId: v.id("tasks"),
    newDeadline: v.number(),
  },
  handler: async (ctx, { taskId, newDeadline }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin") throw new Error("Only admins/managers can extend deadlines");

    const task = await ctx.db.get(taskId);
    if (!task) throw new Error("Task not found");
    await guardRecruitment(ctx, userId, task.briefId, task);

    const originalDeadline = task.originalDeadline ?? task.deadline;
    const normalizedNewDeadline = normalizeDeadlineToEndOfDay(newDeadline);

    await ctx.db.patch(taskId, {
      deadline: normalizedNewDeadline,
      deadlineExtended: true,
      originalDeadline,
      // New deadline → fresh overdue tracking; an old acknowledgement must
      // not mute alerts if this one is missed too.
      overdueAcknowledged: undefined,
      overdueContacted: undefined,
      overdueContactDenied: undefined,
    });

    // Roll the new task deadline up to the brief (latest task deadline wins
    // for master briefs; mirrors the lone task for single_task briefs).
    await recomputeBriefDeadline(ctx, task.briefId);

    await ctx.db.insert("notifications", {
      recipientId: task.assigneeId,
      type: "deadline_extended",
      title: "Deadline extended",
      message: `The deadline for "${task.title}" has been extended to ${new Date(normalizedNewDeadline).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "Asia/Kolkata" })} ${new Date(normalizedNewDeadline).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" })}`,
      briefId: task.briefId,
      taskId,
      triggeredBy: userId,
      read: false,
      createdAt: Date.now(),
    });

    await ctx.db.insert("activityLog", {
      briefId: task.briefId,
      taskId,
      userId,
      action: "extended_deadline",
      details: JSON.stringify({ originalDeadline, newDeadline }),
      timestamp: Date.now(),
    });
  },
});

/** Overdue as managers are told of it (the dashboard's Needs attention, and its overdue counts): past its
 *  deadline and not done; not submitted for review (out of the assignee's hands), on hold or already
 *  answered; its brief not completed, archived or on hold. */
export function overdueForManager(t: Doc<"tasks">, brief: Doc<"briefs"> | null | undefined, now: number) {
  if (!t.deadline || t.deadline >= now || t.overdueAcknowledged === true) return false;
  if (isFinished(t.status) || t.status === "review" || t.status === "on-hold") return false;
  return brief?.status !== "completed" && brief?.status !== "archived" && brief?.status !== "on_hold";
}

export const listOverdueTasksForManager = query({
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin") return [];

    const now = Date.now();
    const users = await ctx.db.query("users").collect();

    // Find brands this manager is assigned to
    const myBrandAssignments = await ctx.db
      .query("brandManagers")
      .withIndex("by_manager", (q) => q.eq("managerId", userId))
      .collect();
    const myBrandIds = new Set<string>(myBrandAssignments.map((bm) => bm.brandId));
    // Completed and archived briefs are skipped below anyway, so read only
    // the open ones this manager owns, and their tasks. A super admin's
    // dashboard counts every open brief's tasks, so they are flagged on all of them.
    const isMine = (b: Doc<"briefs">) =>
      user.isSuperAdmin === true || b.assignedManagerId === userId || (!!b.brandId && myBrandIds.has(b.brandId));
    const { briefs, tasks: allTasks } = await openBriefsAndTasks(ctx, isMine);

    const myBriefIds = new Set(briefs.filter(isMine).map((b) => b._id));

    const overdueTasks = allTasks.filter(
      (t) => myBriefIds.has(t.briefId) && overdueForManager(t, briefs.find((b) => b._id === t.briefId), now)
    );

    // Also check briefs with deadlines that have NO tasks assigned yet
    const overdueBriefsNoTasks = briefs.filter((b) => {
      if (!myBriefIds.has(b._id)) return false;
      if (!b.deadline || b.deadline >= now) return false;
      if (b.status === "completed" || b.status === "archived") return false;
      const briefTasks = allTasks.filter((t) => t.briefId === b._id);
      return briefTasks.length === 0;
    });

    const taskResults = overdueTasks.map((task) => {
      const brief = briefs.find((b) => b._id === task.briefId);
      const assignee = users.find((u) => u._id === task.assigneeId);
      return {
        _id: task._id,
        title: task.title,
        deadline: task.deadline!,
        briefTitle: brief?.title ?? "Unknown",
        briefId: task.briefId,
        brandId: brief?.brandId,
        briefType: brief?.briefType ?? null,
        assigneeName: assignee?.name ?? assignee?.email ?? "Unknown",
        assigneeId: task.assigneeId,
        deadlineExtended: task.deadlineExtended ?? false,
        originalDeadline: task.originalDeadline,
        overdueContacted: task.overdueContacted ?? false,
        alertType: "overdue" as const,
      };
    });

    const briefResults = overdueBriefsNoTasks.map((brief) => ({
      _id: brief._id,
      title: brief.title,
      deadline: brief.deadline!,
      briefTitle: brief.title,
      briefId: brief._id,
      brandId: brief.brandId,
      briefType: brief.briefType ?? null,
      assigneeName: "Unassigned",
      assigneeId: null as string | null,
      deadlineExtended: false,
      originalDeadline: undefined as number | undefined,
      overdueContacted: false,
      alertType: "unassigned" as const,
    }));

    return [...taskResults, ...briefResults];
  },
});

export const listActionNeededTasks = query({
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin") return [];

    const brands = await ctx.db.query("brands").collect();
    const users = await ctx.db.query("users").collect();

    const myBrandAssignments = await ctx.db
      .query("brandManagers")
      .withIndex("by_manager", (q) => q.eq("managerId", userId))
      .collect();
    const myBrandIds = new Set<string>(myBrandAssignments.map((bm) => bm.brandId));
    // Only open briefs this manager owns, and their tasks.
    const mine = (b: { assignedManagerId?: string; brandId?: string }) =>
      b.assignedManagerId === userId || (!!b.brandId && myBrandIds.has(b.brandId));
    const briefs = (
      await Promise.all(
        OPEN_BRIEF_STATUSES.map((s) =>
          ctx.db.query("briefs").withIndex("by_status", (q) => q.eq("status", s)).collect()
        )
      )
    )
      .flat()
      .filter(mine);
    // Content calendars run month after month, so one marked completed can
    // still hold entries that need an owner or a date; keep those in view.
    const completedCalendars = (
      await ctx.db
        .query("briefs")
        .withIndex("by_type_brand", (q) => q.eq("briefType", "content_calendar"))
        .collect()
    ).filter((b) => b.status === "completed" && mine(b));
    briefs.push(...completedCalendars);
    // Every task has an assignee (schema), so only tasks with no deadline can
    // pass the filter below: read just those, brief by brief, in the same order.
    const allTasks = (
      await Promise.all(
        briefs.map((b) =>
          ctx.db
            .query("tasks")
            .withIndex("by_brief_deadline", (q) => q.eq("briefId", b._id).eq("deadline", undefined))
            .collect()
        )
      )
    ).flat();

    const myBriefIds = new Set(
      briefs
        .filter(
          (b) =>
            b.status !== "archived" &&
            (b.assignedManagerId === userId ||
              (b.brandId && myBrandIds.has(b.brandId)))
        )
        .map((b) => b._id)
    );

    const actionTasks = allTasks.filter((t) => {
      if (!myBriefIds.has(t.briefId)) return false;
      if (isFinished(t.status)) return false;
      const noAssignee = !t.assigneeId;
      const noDeadline = t.deadline === undefined || t.deadline === null;
      return noAssignee || noDeadline;
    });

    return actionTasks.map((t) => {
      const brief = briefs.find((b) => b._id === t.briefId);
      const brand = brief?.brandId
        ? brands.find((b) => b._id === brief.brandId)
        : null;
      const assignee = t.assigneeId
        ? users.find((u) => u._id === t.assigneeId)
        : null;

      const noAssignee = !t.assigneeId;
      const noDeadline = t.deadline === undefined || t.deadline === null;
      let category: "no_assignee" | "no_deadline" | "neither";
      if (noAssignee && noDeadline) category = "neither";
      else if (noAssignee) category = "no_assignee";
      else category = "no_deadline";

      return {
        _id: t._id,
        title: t.title,
        briefId: t.briefId,
        briefTitle: brief?.title ?? "Unknown",
        brandName: brand?.name ?? "No Brand",
        brandId: brief?.brandId ?? null,
        briefType: brief?.briefType ?? null,
        category,
        assigneeName: assignee?.name ?? assignee?.email ?? null,
        deadline: t.deadline ?? null,
      };
    });
  },
});

export const contactManagerForOverdue = mutation({
  args: {
    taskId: v.id("tasks"),
  },
  handler: async (ctx, { taskId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");

    const task = await ctx.db.get(taskId);
    if (!task) throw new Error("Task not found");
    const user = await ctx.db.get(userId);
    const brief = await ctx.db.get(task.briefId);

    // Fall back to the brand's manager when the brief has none assigned.
    const managerId =
      brief?.assignedManagerId ??
      (brief?.brandId
        ? (
            await ctx.db
              .query("brandManagers")
              .withIndex("by_brand", (q) => q.eq("brandId", brief.brandId!))
              .first()
          )?.managerId
        : // Recruitment has no brand: whoever gave the task out.
          brief?.briefType === "recruitment"
          ? task.assignedBy
          : undefined);
    if (!managerId) throw new Error("No brand manager found for this task");

    await ctx.db.patch(taskId, { overdueContacted: true, overdueContactDenied: false });

    await ctx.db.insert("notifications", {
      recipientId: managerId,
      type: "overdue_contact",
      title: "Overdue task - Team member contact",
      message: `${user?.name ?? user?.email ?? "A team member"} is requesting a review for overdue task "${task.title}" in "${brief?.title ?? "a brief"}"`,
      briefId: task.briefId,
      taskId,
      triggeredBy: userId,
      read: false,
      createdAt: Date.now(),
    });
  },
});

export const confirmOverdueContact = mutation({
  args: {
    taskId: v.id("tasks"),
    confirmed: v.boolean(),
  },
  handler: async (ctx, { taskId, confirmed }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin") throw new Error("Only admins/managers can confirm contact");

    const task = await ctx.db.get(taskId);
    if (!task) throw new Error("Task not found");

    if (confirmed) {
      await ctx.db.patch(taskId, { overdueContacted: false, overdueContactDenied: false });

      await ctx.db.insert("notifications", {
        recipientId: task.assigneeId,
        type: "overdue_contact",
        title: "Contact acknowledged",
        message: `${user.name ?? user.email ?? "The brand manager"} has confirmed your contact regarding overdue task "${task.title}"`,
        briefId: task.briefId,
        taskId,
        triggeredBy: userId,
        read: false,
        createdAt: Date.now(),
      });
    } else {
      await ctx.db.patch(taskId, { overdueContacted: false, overdueContactDenied: true });

      await ctx.db.insert("notifications", {
        recipientId: task.assigneeId,
        type: "overdue_contact",
        title: "Meeting required",
        message: `The brand manager has not received your contact regarding overdue task "${task.title}". Please reach out to them.`,
        briefId: task.briefId,
        taskId,
        triggeredBy: userId,
        read: false,
        createdAt: Date.now(),
      });
    }
  },
});

// ─── TASK TAGS (segregation on internal JSR + client portal) ──

/** Set or clear a task's category tag. Any internal user. */
export const setTaskTag = mutation({
  args: { taskId: v.id("tasks"), tag: v.optional(v.string()) },
  handler: async (ctx, { taskId, tag }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const task = await ctx.db.get(taskId);
    if (!task) throw new Error("Task not found");
    await ctx.db.patch(taskId, { tag: tag?.trim() || undefined });
  },
});

/** Distinct tags in use across a brand's tasks, for tag-input suggestions. */
export const listBrandTags = query({
  args: { brandId: v.id("brands") },
  handler: async (ctx, { brandId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const briefs = await ctx.db.query("briefs").collect();
    const briefIds = new Set(
      briefs.filter((b) => b.brandId === brandId).map((b) => b._id)
    );
    const tasks = await ctx.db.query("tasks").collect();
    const tags = new Set<string>();
    for (const t of tasks) {
      if (t.tag && briefIds.has(t.briefId)) tags.add(t.tag);
    }
    return [...tags].sort();
  },
});
