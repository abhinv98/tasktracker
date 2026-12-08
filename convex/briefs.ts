import { getAuthUserId } from "./lib/internalAuth";
import { stopTaskTimers } from "./lib/stopTaskTimers";
import { canViewBrief, guardRecruitment, guardRecruitmentManager, mayRecruitFor, recruitAccess, recruitmentBriefView, viewableBriefs, visibleTasks } from "./lib/guards";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { v } from "convex/values";
import { paginationOptsValidator } from "convex/server";
import type { Doc, Id } from "./_generated/dataModel";
import { findCalendarBrief } from "./contentCalendar";
import { suggestBrand } from "./lib/brandSuggest";
import { mergeUpstreamResourcesIntoTask } from "./lib/taskFlowResources";
import { cascadeDoneToChildren } from "./lib/cascadeTaskStatus";
import { autoApproveDeliverablesForTaskTree } from "./lib/autoApproveDeliverables";
import { recomputeBriefDeadline } from "./lib/recomputeBriefDeadline";
import { tagForOversight } from "./lib/tagForOversight";
import { reopenBriefForNewTask } from "./lib/syncBriefStatus";
import { cascadeDeleteTask } from "./lib/cascadeDeleteTask";
import { normalizeDeadlineToEndOfDay } from "./lib/endOfDay";
import { overdueForManager } from "./tasks";



// Everything except completed and archived. 577 of 656 live briefs are
// completed, so the board loads these and pages the rest on demand.
const OPEN_BRIEF_STATUSES = [
  "draft",
  "active",
  "in-progress",
  "review",
  "rejected",
  "on_hold",
  "sent_to_client",
] as const;

export const listBriefs = query({
  args: {
    status: v.optional(v.string()),
    managerId: v.optional(v.id("users")),
    /** "open" (default): not completed or archived. "completed": the
     *  Completed tab, loaded only when opened. "all": both. */
    scope: v.optional(v.union(v.literal("open"), v.literal("completed"), v.literal("all"))),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const user = await ctx.db.get(userId);
    if (!user) return [];

    // Read through the status index: whole-table reads of briefs and tasks
    // made this the second-slowest query in the app (4s, every task write).
    const scope = args.scope ?? "open";
    const statuses: string[] = args.status
      ? [args.status]
      : [
          ...(scope !== "completed" ? OPEN_BRIEF_STATUSES : []),
          ...(scope !== "open" ? ["completed"] : []),
        ];
    let briefs = (
      await Promise.all(
        statuses.map((s) =>
          ctx.db
            .query("briefs")
            .withIndex("by_status", (q) => q.eq("status", s as any))
            .collect()
        )
      )
    ).flat();

    // Recruitment briefs have a rule of their own (lib/guards.ts).
    const hiring: typeof briefs = [];
    for (const b of briefs) {
      if (b.briefType === "recruitment" && (await recruitmentBriefView(ctx, user, b))) hiring.push(b);
    }
    briefs = briefs.filter((b) => b.briefType !== "recruitment");

    if (user.role === "employee") {
      const tasks = await ctx.db
        .query("tasks")
        .withIndex("by_assignee", (q) => q.eq("assigneeId", userId))
        .collect();
      const briefIds = new Set<string>(tasks.map((t) => t.briefId));
      briefs = briefs.filter((b) => briefIds.has(b._id));
    }

    // HR work is confidential. Everyone else gets the board minus HR's
    // briefs, HR gets HR's briefs and nothing else, super admins get both.
    // This lives here rather than in the page so the rows never go over the
    // wire — a client-side filter is a disclosure with extra steps.
    const teams = await ctx.db.query("teams").collect();
    const hrTeamId = teams.find((t) => t.name === "HR")?._id;
    if (hrTeamId && user.isSuperAdmin !== true) {
      const hrBriefIds = new Set<string>(
        (
          await ctx.db
            .query("briefTeams")
            .withIndex("by_team", (q) => q.eq("teamId", hrTeamId))
            .collect()
        ).map((x) => x.briefId)
      );
      briefs = briefs.filter((b) =>
        user.isHR === true ? hrBriefIds.has(b._id) : !hrBriefIds.has(b._id)
      );
    }
    briefs.push(...hiring);

    if (args.managerId) {
      briefs = briefs.filter((b) => b.assignedManagerId === args.managerId);
    }

    const managers = new Map<string, any>(
      (await ctx.db.query("users").collect()).map((u) => [u._id, u])
    );
    const teamName = new Map<string, string>(teams.map((t) => [t._id, t.name]));
    // Each brief's brand name and colour, read one brand at a time: an employee's list of brands is empty.
    const brandOf = new Map<string, Promise<Doc<"brands"> | null>>();

    return await Promise.all(
      briefs.map(async (b) => {
        const manager = b.assignedManagerId ? managers.get(b.assignedManagerId) : undefined;
        if (b.brandId && !brandOf.has(b.brandId)) brandOf.set(b.brandId, ctx.db.get(b.brandId));
        const brand = b.brandId ? await brandOf.get(b.brandId) : null;
        const bt = await ctx.db
          .query("briefTeams")
          .withIndex("by_brief", (q) => q.eq("briefId", b._id))
          .collect();
        const teamIds = bt.map((x) => x.teamId);
        const teamNames = bt.map((x) => teamName.get(x.teamId)).filter(Boolean);
        let tasksInBrief = await ctx.db
          .query("tasks")
          .withIndex("by_brief", (q) => q.eq("briefId", b._id))
          .collect();
        tasksInBrief = await visibleTasks(ctx, user, b, tasksInBrief);
        // Content-calendar entries are stored as a parent task plus
        // `[Copy]`/`[Design]` children, and helper sub-tasks hang off their
        // parent on every brief type. Count parents only (matching
        // recomputeBriefDeadline) — otherwise 6 entries register as 12 or 18.
        const countableTasks = tasksInBrief.filter((t) => t.parentTaskId === undefined);
        const doneCount = countableTasks.filter((t) => t.status === "done").length;
        // Of those same tasks, the overdue ones (the rule managers are told by), so a dashboard's
        // "Open tasks" and its overdue figure count one set.
        const now = Date.now();
        const overdueCount = countableTasks.filter((t) => overdueForManager(t, b, now)).length;

        // b.deadline is authoritative: recomputeBriefDeadline keeps it rolled up
        // from tasks on every task write, and a hand-set deadline
        // (deadlineIsManual) must win. No read-time re-derivation — that's what
        // made manual deadlines appear not to stick.

        // What exactly is waiting for review. A content calendar sits in
        // "review" while one [Design]/[Copy] entry is, which the brief page
        // alone doesn't show; the Review tab lists these and opens each one.
        const reviewTasks = tasksInBrief
          .filter((t) => t.status === "review")
          .map((t) => {
            const who = managers.get(t.assigneeId);
            return { _id: t._id, title: t.title, assigneeName: who?.name ?? who?.email ?? null };
          });

        return {
          ...b,
          managerName: manager?.name ?? manager?.email,
          teamIds,
          teamNames,
          // Someone with only a task in a recruitment brief.
          manage: b.briefType !== "recruitment" || (await recruitmentBriefView(ctx, user, b)) === "all",
          reviewTasks,
          taskCount: countableTasks.length,
          doneCount,
          overdueCount,
          brandName: brand?.name ?? null,
          brandColor: brand?.color ?? null,
          progress:
            countableTasks.length > 0 ? (doneCount / countableTasks.length) * 100 : 0,
        };
      })
    );
  },
});

export const getBrief = query({
  // Any string: a /brief/<id> typed or pasted wrong is a brief not found, not a crash.
  args: { briefId: v.string() },
  handler: async (ctx, args) => {
    const briefId = ctx.db.normalizeId("briefs", args.briefId);
    if (!briefId) return null;
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const me = await ctx.db.get(userId);
    if (!me || !(await canViewBrief(ctx, me, briefId))) return null;
    const brief = await ctx.db.get(briefId);
    if (!brief) return null;
    const manager = brief.assignedManagerId
      ? await ctx.db.get(brief.assignedManagerId)
      : null;
    const brand = brief.brandId ? await ctx.db.get(brief.brandId) : null;
    const briefTeams = await ctx.db
      .query("briefTeams")
      .withIndex("by_brief", (q) => q.eq("briefId", briefId))
      .collect();
    const teams = await ctx.db.query("teams").collect();
    const assignedTeams = briefTeams
      .map((bt) => teams.find((t) => t._id === bt.teamId))
      .filter(Boolean);
    let tasks = await ctx.db
      .query("tasks")
      .withIndex("by_brief", (q) => q.eq("briefId", briefId))
      .collect();
    tasks = await visibleTasks(ctx, me, brief, tasks);
    // Mirror listBriefs: progress counts parents only, not CC Copy/Design
    // children or helper sub-tasks.
    const countableTasks = tasks.filter((t) => t.parentTaskId === undefined);
    const doneCount = countableTasks.filter((t) => t.status === "done").length;

    // brief.deadline is authoritative: recomputeBriefDeadline keeps it rolled
    // up from the tasks on every task write, and a deadline set by hand on the
    // brief (deadlineIsManual) is left alone. Do not re-derive it here — that
    // read-time override used to mask manual edits and snap the picker back.

    return {
      ...brief,
      // Someone with only a task in a recruitment brief does not get its controls.
      manage: brief.briefType !== "recruitment" || (await recruitmentBriefView(ctx, me, brief)) === "all",
      manager,
      brand,
      assignedTeams,
      tasks,
      taskCount: countableTasks.length,
      doneCount,
      progress:
        countableTasks.length > 0 ? (doneCount / countableTasks.length) * 100 : 0,
    };
  },
});

// Guard against accidental double-submission (double-click / Enter+click):
// if this creator just made a brief with the same title, treat the second
// call as a replay and hand back the existing brief.
const DUPLICATE_SUBMIT_WINDOW_MS = 30_000;

async function findRecentDuplicateBrief(
  ctx: { db: { query: (table: "briefs") => any } },
  userId: Id<"users">,
  title: string
): Promise<Id<"briefs"> | null> {
  const recent = await ctx.db.query("briefs").order("desc").take(25);
  const dup = recent.find(
    (b: { createdBy: Id<"users">; title: string; _creationTime: number; _id: Id<"briefs"> }) =>
      b.createdBy === userId &&
      b.title === title &&
      Date.now() - b._creationTime < DUPLICATE_SUBMIT_WINDOW_MS
  );
  return dup ? dup._id : null;
}

export const createBrief = mutation({
  args: {
    title: v.string(),
    description: v.string(),
    assignedManagerId: v.optional(v.id("users")),
    deadline: v.optional(v.number()),
    brandId: v.optional(v.id("brands")),
    briefType: v.optional(
      v.union(
        v.literal("developmental"),
        v.literal("designing"),
        v.literal("video_editing"),
        v.literal("production"),
        v.literal("content_calendar"),
        v.literal("copywriting"),
        v.literal("single_task"),
        v.literal("recruitment")
      )
    ),
    /** Recruitment briefs: the open position they are for. */
    hiringRoundId: v.optional(v.id("hrRecords")),
    // Single task brief: inline task fields
    taskTitle: v.optional(v.string()),
    taskDescription: v.optional(v.string()),
    taskAssigneeId: v.optional(v.id("users")),
    taskDuration: v.optional(v.string()),
    taskDurationMinutes: v.optional(v.number()),
    taskClientFacing: v.optional(v.boolean()),
    teamIds: v.optional(v.array(v.id("teams"))),
    creativesRequired: v.optional(v.number()),
    // Content calendar fields
    ccMonth: v.optional(v.string()),
    ccCopyTeamId: v.optional(v.id("teams")),
    ccDesignTeamId: v.optional(v.id("teams")),
    ccCopyAssigneeId: v.optional(v.id("users")),
    ccDesignAssigneeId: v.optional(v.id("users")),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin") {
      throw new Error("Only admins can create briefs");
    }

    if (args.brandId && (await ctx.db.get(args.brandId))?.onHold) {
      throw new Error("This brand is on hold. Resume it from the brand page first.");
    }
    if (args.briefType === "recruitment") {
      const access = await recruitAccess(ctx);
      if (!access) throw new Error("Recruitment briefs are for HR and people hiring");
      const round = args.hiringRoundId ? await ctx.db.get(args.hiringRoundId) : null;
      if (args.hiringRoundId && (round?.tracker !== "rounds" || !(access.full || mayRecruitFor(access, Number(round.fields.job))))) {
        throw new Error("Hiring round not found");
      }
      args.brandId = undefined;
      // Whoever manages it sees all of it: not something to hand to oneself.
      if (!access.full) args.assignedManagerId = undefined;
    } else {
      args.hiringRoundId = undefined;
    }

    const duplicateId = await findRecentDuplicateBrief(ctx, userId, args.title);
    if (duplicateId) return duplicateId;

    const count = await ctx.db.query("briefs").collect();
    const globalPriority = count.length + 1;

    // One live content calendar per brand: entries are filed under whichever
    // CC brief .find() hits first, so a second one splits them unpredictably.
    if (
      args.briefType === "content_calendar" &&
      args.brandId &&
      count.some(
        (b) =>
          b.brandId === args.brandId &&
          b.briefType === "content_calendar" &&
          b.status !== "archived"
      )
    ) {
      throw new Error("This brand already has a Content Calendar brief");
    }

    let assignedManagerId = args.assignedManagerId;
    if (!assignedManagerId && args.brandId) {
      const brandMgrs = await ctx.db
        .query("brandManagers")
        .withIndex("by_brand", (q) => q.eq("brandId", args.brandId!))
        .collect();
      if (brandMgrs.length > 0) assignedManagerId = brandMgrs[0].managerId;
    }

    const {
      taskTitle,
      taskDescription,
      taskAssigneeId,
      taskDuration,
      taskDurationMinutes,
      taskClientFacing,
      teamIds,
      creativesRequired: creativesRequiredArg,
      ccMonth,
      ccCopyTeamId,
      ccDesignTeamId,
      ccCopyAssigneeId,
      ccDesignAssigneeId,
      ...briefArgs
    } = args;

    // Content calendar briefs are evergreen (rolling month sheets) and the
    // top-level brief deadline is meaningless for them — every entry inside
    // carries its own deadline. Strip it on create so it never sneaks in.
    if (briefArgs.briefType === "content_calendar") {
      briefArgs.deadline = undefined;
    } else if (briefArgs.deadline !== undefined) {
      briefArgs.deadline = normalizeDeadlineToEndOfDay(briefArgs.deadline);
    }

    const creativesRequired =
      creativesRequiredArg !== undefined && creativesRequiredArg >= 1
        ? Math.min(99, Math.floor(creativesRequiredArg))
        : undefined;

    const briefId = await ctx.db.insert("briefs", {
      ...briefArgs,
      ...(assignedManagerId ? { assignedManagerId } : {}),
      ...(creativesRequired !== undefined ? { creativesRequired } : {}),
      status: args.briefType === "single_task" || args.briefType === "recruitment" ? "active" : "draft",
      createdBy: userId,
      globalPriority,
    });

    await ctx.db.insert("activityLog", {
      briefId,
      userId,
      action: "created_brief",
      details: JSON.stringify({ title: args.title }),
      timestamp: Date.now(),
    });

    if (teamIds && teamIds.length > 0) {
      for (const teamId of teamIds) {
        await ctx.db.insert("briefTeams", { briefId, teamId });
      }
      const teams = await Promise.all(teamIds.map((id) => ctx.db.get(id)));
      for (const team of teams) {
        if (team?.leadId && team.leadId !== userId) {
          await ctx.db.insert("notifications", {
            recipientId: team.leadId,
            type: "team_added",
            title: "Team added to brief",
            message: `Your team ${team.name} was added to a brief "${args.title}"`,
            briefId,
            triggeredBy: userId,
            read: false,
            createdAt: Date.now(),
          });
        }
      }
    }

    // ── Content Calendar: create entry + sequential team tasks ──
    if (args.briefType === "content_calendar" && args.brandId && ccMonth) {
      // Activate the brief since we have an entry
      await ctx.db.patch(briefId, { status: "active" as const });

      // Ensure month sheet exists
      const sheets = await ctx.db
        .query("contentCalendarSheets")
        .withIndex("by_brief", (q: any) => q.eq("briefId", briefId))
        .collect();
      if (!sheets.some((s: any) => s.month === ccMonth)) {
        const maxSheetOrder = sheets.length
          ? Math.max(...sheets.map((s: any) => s.sortOrder))
          : 0;
        await ctx.db.insert("contentCalendarSheets", {
          briefId,
          month: ccMonth,
          sortOrder: maxSheetOrder + 1,
          createdBy: userId,
          createdAt: Date.now(),
        });
      }

      // Create parent entry task (the calendar card)
      const postDate = `${ccMonth}-01`;
      const parentTaskId = await ctx.db.insert("tasks", {
        briefId,
        title: args.title,
        description: args.description || undefined,
        assigneeId: userId, // admin owns the parent entry
        assignedBy: userId,
        status: "pending",
        sortOrder: 1000,
        duration: "1d",
        durationMinutes: 480,
        platform: "Other",
        contentType: "Post",
        postDate,
        assignedAt: Date.now(),
        ...(ccDesignTeamId ? { handoffTargetTeamId: ccDesignTeamId } : {}),
      });

      await tagForOversight(ctx, {
        taskId: parentTaskId,
        briefId,
        assigneeId: userId,
        assignedBy: userId,
        source: "content_calendar",
      });

      // Create Copy team linked task (step 1)
      if (ccCopyTeamId) {
        const copyAssignee = ccCopyAssigneeId ?? userId;
        const copyTaskId = await ctx.db.insert("tasks", {
          briefId,
          title: `[Copy] ${args.title}`,
          description: args.description || undefined,
          assigneeId: copyAssignee,
          assignedBy: userId,
          status: "pending",
          sortOrder: 1001,
          duration: "1d",
          durationMinutes: 480,
          platform: "Other",
          contentType: "Post",
          postDate,
          parentTaskId,
          assignedAt: Date.now(),
          ...(ccDesignTeamId ? { handoffTargetTeamId: ccDesignTeamId } : {}),
        });

        await tagForOversight(ctx, {
          taskId: copyTaskId,
          briefId,
          assigneeId: copyAssignee,
          assignedBy: userId,
          source: "content_calendar",
        });

        // Link copy team to brief
        await ctx.db.insert("briefTeams", { briefId, teamId: ccCopyTeamId, order: 0 });

        if (ccCopyAssigneeId && ccCopyAssigneeId !== userId) {
          await ctx.db.insert("notifications", {
            recipientId: ccCopyAssigneeId,
            type: "task_assigned",
            title: "Content calendar task assigned",
            message: `You were assigned copy: "${args.title}"`,
            briefId,
            taskId: copyTaskId,
            triggeredBy: userId,
            read: false,
            createdAt: Date.now(),
          });
        }
      }

      // Create Design team linked task (step 2)
      if (ccDesignTeamId) {
        const designAssignee = ccDesignAssigneeId ?? userId;
        const designTaskId = await ctx.db.insert("tasks", {
          briefId,
          title: `[Design] ${args.title}`,
          description: args.description || undefined,
          assigneeId: designAssignee,
          assignedBy: userId,
          status: "pending",
          sortOrder: 1002,
          duration: "1d",
          durationMinutes: 480,
          platform: "Other",
          contentType: "Post",
          postDate,
          parentTaskId,
          assignedAt: Date.now(),
        });

        await tagForOversight(ctx, {
          taskId: designTaskId,
          briefId,
          assigneeId: designAssignee,
          assignedBy: userId,
          source: "content_calendar",
        });

        // Link design team to brief
        await ctx.db.insert("briefTeams", { briefId, teamId: ccDesignTeamId, order: 1 });

        if (ccDesignAssigneeId && ccDesignAssigneeId !== userId) {
          await ctx.db.insert("notifications", {
            recipientId: ccDesignAssigneeId,
            type: "task_assigned",
            title: "Content calendar task assigned",
            message: `You were assigned design: "${args.title}"`,
            briefId,
            taskId: designTaskId,
            triggeredBy: userId,
            read: false,
            createdAt: Date.now(),
          });
        }
      }
    }

    if (args.briefType === "single_task" && taskAssigneeId) {
      const taskDeadline = briefArgs.deadline;
      const taskId = await ctx.db.insert("tasks", {
        briefId,
        title: taskTitle || args.title,
        description: taskDescription,
        assigneeId: taskAssigneeId,
        assignedBy: userId,
        status: "pending",
        sortOrder: 1000,
        ...(taskDuration ? { duration: taskDuration } : {}),
        ...(taskDurationMinutes ? { durationMinutes: taskDurationMinutes } : {}),
        ...(taskDeadline ? { deadline: taskDeadline } : {}),
        assignedAt: Date.now(),
        ...(taskClientFacing ? { clientFacing: true } : {}),
      });

      await tagForOversight(ctx, {
        taskId,
        briefId,
        assigneeId: taskAssigneeId,
        assignedBy: userId,
        source: "individual_task",
      });

      await ctx.db.insert("notifications", {
        recipientId: taskAssigneeId,
        type: "task_assigned",
        title: "Task assigned",
        message: `You were assigned "${taskTitle || args.title}"`,
        briefId,
        taskId,
        triggeredBy: userId,
        read: false,
        createdAt: Date.now(),
      });
    }

    return briefId;
  },
});

/**
 * Unified Individual Task creation. Replaces the old "Single Task" + "For Calendar"
 * split. Creates either:
 *   (a) A single_task brief with ONE task        — 1 team, no CC opt-in
 *   (b) A single_task brief with SEQUENTIAL tasks chained via handoffTargetTeamId
 *        — 2+ teams, no CC opt-in. brief.deadline = overallDeadline.
 *   (c) A calendar entry (parent task + Copy/Design children) under the brand's
 *        auto-found / auto-created content_calendar brief — CC opt-in.
 *        Teams are inserted as Copy → Design via handoffTargetTeamId.
 */
/** Brands (not on hold) and their brand managers, for the "New task for
 *  myself" form. Open to every internal user, unlike listBrands. */
export const listBrandsForSelfTask = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const brands = (await ctx.db.query("brands").collect()).filter((b) => !b.onHold);
    const links = await ctx.db.query("brandManagers").collect();
    const users = new Map((await ctx.db.query("users").collect()).map((u) => [u._id, u]));
    return brands
      .map((b) => ({
        _id: b._id,
        name: b.name,
        managers: links
          .filter((l) => l.brandId === b._id)
          .map((l) => ({ _id: l.managerId, name: users.get(l.managerId)?.name ?? users.get(l.managerId)?.email ?? "Unknown" })),
      }))
      .filter((b) => b.managers.length > 0)
      .sort((a, b) => a.name.localeCompare(b.name));
  },
});

/**
 * Anyone can create a task for themselves under a brand, attaching that
 * brand's manager. It is a one-task brief like an admin's individual task:
 * the creator is the assignee, the brand manager is the brief's manager and
 * the task's assigner. The creator can take it as far as Review by
 * submitting a deliverable; only a brand manager or admin can mark it done
 * (updateTaskStatus already enforces that).
 */
export const createSelfTask = mutation({
  args: {
    title: v.string(),
    description: v.optional(v.string()),
    brandId: v.id("brands"),
    managerId: v.id("users"),
    deadline: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const title = args.title.trim();
    if (!title) throw new Error("Give the task a title");

    const brand = await ctx.db.get(args.brandId);
    if (!brand) throw new Error("Brand not found");
    if (brand.onHold) throw new Error("This brand is on hold");
    const isBrandManager = (
      await ctx.db
        .query("brandManagers")
        .withIndex("by_brand", (q) => q.eq("brandId", args.brandId))
        .collect()
    ).some((l) => l.managerId === args.managerId);
    if (!isBrandManager) throw new Error("Pick one of this brand's managers");

    const duplicateId = await findRecentDuplicateBrief(ctx, userId, title);
    if (duplicateId) return duplicateId;

    const now = Date.now();
    const deadline = args.deadline ? normalizeDeadlineToEndOfDay(args.deadline) : undefined;
    const top = await ctx.db.query("briefs").withIndex("by_priority").order("desc").first();

    const briefId = await ctx.db.insert("briefs", {
      title,
      description: args.description ?? "",
      status: "active",
      briefType: "single_task",
      createdBy: userId,
      globalPriority: (top?.globalPriority ?? 0) + 1,
      brandId: args.brandId,
      assignedManagerId: args.managerId,
      ...(deadline !== undefined ? { deadline } : {}),
    });

    // The creator's team, so it shows under that team and its lead reviews it.
    const myTeam = (
      await ctx.db
        .query("userTeams")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .collect()
    )[0];
    if (myTeam) {
      await ctx.db.insert("briefTeams", { briefId, teamId: myTeam.teamId, order: 0 });
    }

    const taskId = await ctx.db.insert("tasks", {
      briefId,
      title,
      description: args.description,
      assigneeId: userId,
      assignedBy: args.managerId,
      status: "pending",
      sortOrder: 1000,
      ...(deadline !== undefined ? { deadline } : {}),
      assignedAt: now,
    });
    await tagForOversight(ctx, {
      taskId,
      briefId,
      assigneeId: userId,
      assignedBy: args.managerId,
      source: "employee_task",
    });

    const me = await ctx.db.get(userId);
    if (args.managerId !== userId) {
      await ctx.db.insert("notifications", {
        recipientId: args.managerId,
        type: "task_assigned",
        title: "New self-created task",
        message: `${me?.name ?? "Someone"} created "${title}" for ${brand.name} and attached you as brand manager`,
        briefId,
        taskId,
        triggeredBy: userId,
        read: false,
        createdAt: now,
      });
    }
    await ctx.db.insert("activityLog", {
      briefId,
      taskId,
      userId,
      action: "created_brief",
      details: JSON.stringify({ title, selfCreated: true }),
      timestamp: now,
    });
    return briefId;
  },
});

export const createIndividualTaskBrief = mutation({
  args: {
    title: v.string(),
    description: v.optional(v.string()),
    brandId: v.optional(v.id("brands")),
    assignedManagerId: v.optional(v.id("users")),
    overallDeadline: v.optional(v.number()),
    clientFacing: v.optional(v.boolean()),
    briefType: v.optional(
      v.union(
        v.literal("developmental"),
        v.literal("designing"),
        v.literal("video_editing"),
        v.literal("production"),
        v.literal("copywriting")
      )
    ),
    creativesRequired: v.optional(v.number()),
    teams: v.array(
      v.object({
        teamId: v.id("teams"),
        assigneeId: v.id("users"),
        deadline: v.optional(v.number()),
      })
    ),
    contentCalendar: v.optional(
      v.object({
        month: v.optional(v.string()),
        goLiveDate: v.optional(v.string()),
      })
    ),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin") {
      throw new Error("Only admins can create briefs");
    }

    if (args.teams.length === 0) {
      throw new Error("At least one team assignment is required");
    }
    if (args.brandId && (await ctx.db.get(args.brandId))?.onHold) {
      throw new Error("This brand is on hold. Resume it from the brand page first.");
    }

    const now = Date.now();
    const useCalendar = !!args.contentCalendar && !!args.brandId;

    // Normalize deadlines
    const normalizedOverall = args.overallDeadline
      ? normalizeDeadlineToEndOfDay(args.overallDeadline)
      : undefined;
    const normalizedTeams = args.teams.map((t) => ({
      ...t,
      deadline: t.deadline ? normalizeDeadlineToEndOfDay(t.deadline) : undefined,
    }));

    const creativesRequired =
      args.creativesRequired !== undefined && args.creativesRequired >= 1
        ? Math.min(99, Math.floor(args.creativesRequired))
        : undefined;

    // ─── Branch A/B: single_task brief (no CC) ───
    if (!useCalendar) {
      const duplicateId = await findRecentDuplicateBrief(ctx, userId, args.title);
      if (duplicateId) return duplicateId;

      let assignedManagerId = args.assignedManagerId;
      if (!assignedManagerId && args.brandId) {
        const brandMgrs = await ctx.db
          .query("brandManagers")
          .withIndex("by_brand", (q) => q.eq("brandId", args.brandId!))
          .collect();
        if (brandMgrs.length > 0) assignedManagerId = brandMgrs[0].managerId;
      }

      const count = await ctx.db.query("briefs").collect();
      const globalPriority = count.length + 1;

      const briefId = await ctx.db.insert("briefs", {
        title: args.title,
        description: args.description ?? "",
        status: "active",
        briefType: args.briefType ?? "single_task",
        createdBy: userId,
        globalPriority,
        ...(args.brandId ? { brandId: args.brandId } : {}),
        ...(assignedManagerId ? { assignedManagerId } : {}),
        ...(normalizedOverall !== undefined ? { deadline: normalizedOverall } : {}),
        ...(creativesRequired !== undefined ? { creativesRequired } : {}),
      });

      await ctx.db.insert("activityLog", {
        briefId,
        userId,
        action: "created_brief",
        details: JSON.stringify({ title: args.title }),
        timestamp: now,
      });

      // Insert briefTeams
      for (let i = 0; i < normalizedTeams.length; i++) {
        await ctx.db.insert("briefTeams", {
          briefId,
          teamId: normalizedTeams[i].teamId,
          order: i,
        });
      }

      // Notify team leads
      const teamsData = await Promise.all(
        normalizedTeams.map((t) => ctx.db.get(t.teamId))
      );
      for (const team of teamsData) {
        if (team?.leadId && team.leadId !== userId) {
          await ctx.db.insert("notifications", {
            recipientId: team.leadId,
            type: "team_added",
            title: "Team added to brief",
            message: `Your team ${team.name} was added to a brief "${args.title}"`,
            briefId,
            triggeredBy: userId,
            read: false,
            createdAt: now,
          });
        }
      }

      // Create sequential tasks chained via handoffTargetTeamId
      for (let i = 0; i < normalizedTeams.length; i++) {
        const t = normalizedTeams[i];
        const nextTeamId = i < normalizedTeams.length - 1 ? normalizedTeams[i + 1].teamId : undefined;
        // Task deadline priority: per-member > overall (fallback)
        const taskDeadline = t.deadline ?? normalizedOverall;

        const taskId = await ctx.db.insert("tasks", {
          briefId,
          title:
            normalizedTeams.length > 1
              ? `${args.title} - Step ${i + 1}`
              : args.title,
          description: args.description,
          assigneeId: t.assigneeId,
          assignedBy: userId,
          status: "pending",
          sortOrder: 1000 + i,
          ...(taskDeadline !== undefined ? { deadline: taskDeadline } : {}),
          ...(args.clientFacing ? { clientFacing: true } : {}),
          ...(nextTeamId ? { handoffTargetTeamId: nextTeamId } : {}),
          assignedAt: now,
        });

        await tagForOversight(ctx, {
          taskId,
          briefId,
          assigneeId: t.assigneeId,
          assignedBy: userId,
          source: "individual_task",
        });

        if (t.assigneeId !== userId) {
          await ctx.db.insert("notifications", {
            recipientId: t.assigneeId,
            type: "task_assigned",
            title: "Task assigned",
            message: `You were assigned "${args.title}"`,
            briefId,
            taskId,
            triggeredBy: userId,
            read: false,
            createdAt: now,
          });
        }
      }

      // Roll the freshly-inserted per-team task deadlines up into the brief's
      // top-level deadline so the "ultimate" deadline reflects the last node.
      await recomputeBriefDeadline(ctx, briefId);

      return briefId;
    }

    // ─── Branch C: Content Calendar entry under brand's CC brief ───
    if (!args.brandId) {
      throw new Error("Brand is required for content calendar entries");
    }
    const brand = await ctx.db.get(args.brandId);
    if (!brand) throw new Error("Brand not found");

    // Find or create the content calendar brief for this brand
    const allBriefs = await ctx.db.query("briefs").collect();
    const ccBrief = allBriefs.find(
      (b) =>
        b.brandId === args.brandId &&
        b.briefType === "content_calendar" &&
        b.status !== "archived"
    );
    let ccBriefId: Id<"briefs">;
    if (ccBrief) {
      ccBriefId = ccBrief._id;
    } else {
      const brandMgrs = await ctx.db
        .query("brandManagers")
        .withIndex("by_brand", (q) => q.eq("brandId", args.brandId!))
        .collect();
      const ccManagerId =
        args.assignedManagerId ??
        (brandMgrs.length > 0 ? brandMgrs[0].managerId : undefined);
      const maxPriority =
        allBriefs.length > 0
          ? Math.max(...allBriefs.map((b) => b.globalPriority))
          : 0;
      ccBriefId = await ctx.db.insert("briefs", {
        title: `${brand.name} - Content Calendar`,
        description: `Content calendar for ${brand.name}`,
        status: "active",
        briefType: "content_calendar",
        createdBy: userId,
        ...(ccManagerId ? { assignedManagerId: ccManagerId } : {}),
        globalPriority: maxPriority + 1,
        brandId: args.brandId,
      });
      await ctx.db.insert("activityLog", {
        briefId: ccBriefId,
        userId,
        action: "created_brief",
        details: JSON.stringify({ title: `${brand.name} - Content Calendar`, auto: true }),
        timestamp: now,
      });
    }

    // Ensure sheet for month
    const month = args.contentCalendar?.month;
    if (month) {
      const sheets = await ctx.db
        .query("contentCalendarSheets")
        .withIndex("by_brief", (q) => q.eq("briefId", ccBriefId))
        .collect();
      if (!sheets.some((s) => s.month === month)) {
        const maxSheetOrder = sheets.length
          ? Math.max(...sheets.map((s) => s.sortOrder))
          : 0;
        await ctx.db.insert("contentCalendarSheets", {
          briefId: ccBriefId,
          month,
          sortOrder: maxSheetOrder + 1,
          createdBy: userId,
          createdAt: now,
        });
      }
    }

    const postDate =
      args.contentCalendar?.goLiveDate ??
      (month ? `${month}-01` : undefined);

    // Link all teams to the CC brief (deduped, preserving order)
    const existingBriefTeams = await ctx.db
      .query("briefTeams")
      .withIndex("by_brief", (q) => q.eq("briefId", ccBriefId))
      .collect();
    const existingTeamIds = new Set(existingBriefTeams.map((bt) => bt.teamId));
    let nextOrder = existingBriefTeams.length
      ? Math.max(...existingBriefTeams.map((bt) => bt.order ?? 0)) + 1
      : 0;
    for (const t of normalizedTeams) {
      if (!existingTeamIds.has(t.teamId)) {
        await ctx.db.insert("briefTeams", {
          briefId: ccBriefId,
          teamId: t.teamId,
          order: nextOrder++,
        });
      }
    }

    // Parent entry task (admin owns it)
    const existingTasks = await ctx.db
      .query("tasks")
      .withIndex("by_brief", (q) => q.eq("briefId", ccBriefId))
      .collect();
    const maxTaskOrder = existingTasks.length
      ? Math.max(...existingTasks.map((t) => t.sortOrder))
      : 0;

    // The CC brief is find-or-create, so a double-submit shows up as a
    // duplicate parent entry task rather than a duplicate brief. Replay-guard
    // on the parent task instead.
    const duplicateEntry = existingTasks.find(
      (t) =>
        t.parentTaskId === undefined &&
        t.title === args.title &&
        t.assigneeId === userId &&
        Date.now() - t._creationTime < DUPLICATE_SUBMIT_WINDOW_MS
    );
    if (duplicateEntry) return ccBriefId;

    // Calendar tasks attribute their assignor to the brand manager when
    // possible — every calendar task is "from" the manager. Resolve the
    // manager from the CC brief (created above with ccManagerId set) or
    // the args, and fall back to the calling admin only when no manager
    // can be found.
    const ccBriefRecord = await ctx.db.get(ccBriefId);
    const calendarAssignor =
      ccBriefRecord?.assignedManagerId ?? args.assignedManagerId ?? userId;

    // The parent is a placeholder owned by the admin. Calendar code detects
    // placeholders by assigneeId === assignedBy, so keep both on the admin;
    // otherwise the parent reads as a second "Copy" task. Children carry the
    // manager attribution and the Copy → Design chain.
    const parentTaskId = await ctx.db.insert("tasks", {
      briefId: ccBriefId,
      title: args.title,
      description: args.description,
      assigneeId: userId,
      assignedBy: userId,
      status: "pending",
      sortOrder: maxTaskOrder + 1000,
      duration: "1d",
      durationMinutes: 480,
      platform: "Other",
      contentType: "Post",
      ...(postDate ? { postDate } : {}),
      ...(normalizedOverall !== undefined ? { deadline: normalizedOverall } : {}),
      assignedAt: now,
    });

    await tagForOversight(ctx, {
      taskId: parentTaskId,
      briefId: ccBriefId,
      assigneeId: userId,
      assignedBy: userId,
      source: "content_calendar",
    });

    // Child tasks per team, chained Copy → Design via handoffTargetTeamId
    for (let i = 0; i < normalizedTeams.length; i++) {
      const t = normalizedTeams[i];
      const nextTeamId =
        i < normalizedTeams.length - 1 ? normalizedTeams[i + 1].teamId : undefined;
      const taskDeadline = t.deadline ?? normalizedOverall;
      const teamRecord = await ctx.db.get(t.teamId);
      const teamLabel = teamRecord?.name ?? `Team ${i + 1}`;

      const childId = await ctx.db.insert("tasks", {
        briefId: ccBriefId,
        title: `[${teamLabel}] ${args.title}`,
        description: args.description,
        assigneeId: t.assigneeId,
        assignedBy: calendarAssignor,
        status: "pending",
        sortOrder: maxTaskOrder + 1001 + i,
        duration: "1d",
        durationMinutes: 480,
        platform: "Other",
        contentType: "Post",
        parentTaskId,
        ...(postDate ? { postDate } : {}),
        ...(taskDeadline !== undefined ? { deadline: taskDeadline } : {}),
        ...(nextTeamId ? { handoffTargetTeamId: nextTeamId } : {}),
        ...(args.clientFacing ? { clientFacing: true } : {}),
        assignedAt: now,
      });

      await tagForOversight(ctx, {
        taskId: childId,
        briefId: ccBriefId,
        assigneeId: t.assigneeId,
        assignedBy: calendarAssignor,
        source: "content_calendar",
      });

      if (t.assigneeId !== userId) {
        await ctx.db.insert("notifications", {
          recipientId: t.assigneeId,
          type: "task_assigned",
          title: "Content calendar task assigned",
          message: `You were assigned "${args.title}"`,
          briefId: ccBriefId,
          taskId: childId,
          triggeredBy: userId,
          read: false,
          createdAt: now,
        });
      }
    }

    await reopenBriefForNewTask(ctx, ccBriefId);

    await ctx.db.insert("activityLog", {
      briefId: ccBriefId,
      taskId: parentTaskId,
      userId,
      action: "created_task",
      details: JSON.stringify({ title: args.title, linkedCalendar: true }),
      timestamp: now,
    });

    return ccBriefId;
  },
});

export const updateBrief = mutation({
  args: {
    briefId: v.id("briefs"),
    title: v.optional(v.string()),
    description: v.optional(v.string()),
    status: v.optional(v.string()),
    assignedManagerId: v.optional(v.id("users")),
    deadline: v.optional(v.number()),
    /** Remove the brief deadline (undefined `deadline` alone means "unchanged"). */
    clearDeadline: v.optional(v.boolean()),
    briefType: v.optional(
      v.union(
        v.literal("developmental"),
        v.literal("designing"),
        v.literal("video_editing"),
        v.literal("production"),
        v.literal("content_calendar"),
        v.literal("copywriting"),
        v.literal("single_task")
      )
    ),
    creativesRequired: v.optional(v.number()),
  },
  handler: async (ctx, { briefId, ...fields }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const brief = await ctx.db.get(briefId);
    if (!brief) throw new Error("Brief not found");
    const user = await ctx.db.get(userId);

    if (user?.role === "employee") {
      throw new Error("Employees cannot update briefs");
    }
    if (!user || !(await canViewBrief(ctx, user, briefId))) throw new Error("Brief not found");
    // It names candidates: changing its type would open it to everyone.
    if ((await guardRecruitment(ctx, userId, briefId)) && fields.briefType !== undefined) {
      throw new Error("A recruitment brief stays one. Make a new brief instead.");
    }
    if (fields.assignedManagerId !== undefined) await guardRecruitmentManager(ctx, userId, briefId);

    const updates: Record<string, unknown> = {};
    if (fields.title !== undefined) updates.title = fields.title;
    if (fields.description !== undefined) updates.description = fields.description;
    if (fields.status !== undefined) updates.status = fields.status;
    if (fields.assignedManagerId !== undefined)
      updates.assignedManagerId = fields.assignedManagerId;
    // Content calendar briefs never carry a top-level deadline. If the
    // caller is changing briefType to content_calendar, also clear any
    // previously set deadline. If briefType is already content_calendar,
    // ignore deadline edits silently so old call sites do not error.
    const willBeContentCalendar =
      fields.briefType === "content_calendar" ||
      (fields.briefType === undefined && brief.briefType === "content_calendar");

    if (willBeContentCalendar) {
      if (fields.briefType === "content_calendar" && brief.deadline !== undefined) {
        updates.deadline = undefined;
        updates.deadlineIsManual = undefined;
      }
      // drop any incoming deadline edit for content calendar briefs
    } else if (fields.deadline !== undefined) {
      updates.deadline = normalizeDeadlineToEndOfDay(fields.deadline);
      // A hand-set brief deadline outranks the task rollup from here on.
      // single_task briefs are exempt: their deadline mirrors the lone task
      // both ways, so the rollup must stay live for them.
      if (brief.briefType !== "single_task") {
        updates.deadlineIsManual = true;
      }
    }
    if (fields.clearDeadline && !willBeContentCalendar) {
      updates.deadline = undefined;
      updates.deadlineIsManual = undefined;
    }
    if (fields.briefType !== undefined) updates.briefType = fields.briefType;
    if (fields.creativesRequired !== undefined) {
      const n = fields.creativesRequired;
      updates.creativesRequired =
        n >= 1 ? Math.min(99, Math.floor(n)) : undefined;
    }

    if (Object.keys(updates).length > 0) {
      await ctx.db.patch(briefId, updates);

      if ("deadline" in updates) {
        const newDeadline = updates.deadline as number | undefined;
        const tasksInBrief = await ctx.db
          .query("tasks")
          .withIndex("by_brief", (q) => q.eq("briefId", briefId))
          .collect();

        const mainTasks = tasksInBrief.filter((t) => !t.parentTaskId);
        if (brief.briefType === "single_task" && mainTasks.length === 1) {
          // Symmetric sync for a lone-task brief: mirror the brief's deadline
          // onto the task so task-level views don't go stale. Multi-step
          // single_task briefs keep each step's own deadline (ceiling below).
          const t = mainTasks[0];
          if (t.deadline !== newDeadline) {
            await ctx.db.patch(t._id, {
              deadline: newDeadline,
              overdueAcknowledged: undefined,
              overdueContacted: undefined,
              overdueContactDenied: undefined,
            });
          }
        } else if (newDeadline !== undefined) {
          // Multi-task briefs: the brief deadline is a ceiling. Nothing inside
          // may land after the brief itself, so pull late tasks back to it.
          // Tasks due earlier keep their own dates — the internal sequence is
          // the whole point of a multi-task brief.
          for (const t of tasksInBrief) {
            if (t.deadline !== undefined && t.deadline > newDeadline) {
              // A new deadline starts its overdue tracking afresh, as tasks.updateTask does.
              await ctx.db.patch(t._id, {
                deadline: newDeadline,
                overdueAcknowledged: undefined,
                overdueContacted: undefined,
                overdueContactDenied: undefined,
              });
              if (t.assigneeId !== userId) {
                const when = new Date(newDeadline);
                await ctx.db.insert("notifications", {
                  recipientId: t.assigneeId,
                  // The one type for a deadline someone else changed (tasks.extendDeadline).
                  type: "deadline_extended",
                  title: "Deadline moved",
                  message: `The deadline for "${t.title}" was moved to ${when.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "Asia/Kolkata" })} ${when.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" })}, the brief's own deadline.`,
                  briefId,
                  taskId: t._id,
                  triggeredBy: userId,
                  read: false,
                  createdAt: Date.now(),
                });
              }
            }
          }
        }
      }

      // A brief put on hold or archived takes no more time, so no clock keeps running on it.
      if ((fields.status === "on_hold" || fields.status === "archived") && brief.status !== fields.status) {
        await stopBriefTimers(ctx, briefId);
      }

      // Brief manually flipped to "completed": cascade down so every task
      // (and its descendants) lands in "done" too. Without this, the brief
      // shows Completed in the list but Brief Details + employee Dashboard
      // keep rendering tasks as review/in-progress (and worklog hides them
      // because it filters by brief.status), producing the inconsistency
      // reported when a brief is closed out from the dropdown.
      const briefIsBeingCompleted =
        fields.status === "completed" && brief.status !== "completed";
      if (briefIsBeingCompleted) {
        const tasksInBrief = await ctx.db
          .query("tasks")
          .withIndex("by_brief", (q) => q.eq("briefId", briefId))
          .collect();
        const now = Date.now();
        for (const t of tasksInBrief) {
          if (t.status !== "done") {
            // Client approved was already finished for its assignee: it keeps its date and is not told again.
            const finished = t.status === "client-approved";
            await ctx.db.patch(t._id, {
              status: "done",
              completedAt: finished ? (t.completedAt ?? now) : now,
            });
            await stopTaskTimers(ctx, t._id);
            if (!finished && t.assigneeId !== userId) {
              await ctx.db.insert("notifications", {
                recipientId: t.assigneeId,
                type: "task_status_changed",
                title: "Task auto-completed",
                message: `"${t.title}" was marked done because the brief was marked completed.`,
                briefId: t.briefId,
                taskId: t._id,
                triggeredBy: userId,
                read: false,
                createdAt: now,
              });
            }
            await ctx.db.insert("activityLog", {
              briefId: t.briefId,
              taskId: t._id,
              userId,
              action: "auto_completed_via_brief",
              details: JSON.stringify({ reason: "brief_marked_completed" }),
              timestamp: now,
            });
          }
          await cascadeDoneToChildren(ctx, t._id, userId, "brief_marked_completed");
          if (user?.role === "admin") {
            await autoApproveDeliverablesForTaskTree(ctx, t._id, userId);
          }
        }
      }

      await ctx.db.insert("activityLog", {
        briefId,
        userId,
        action: "updated_brief",
        details: JSON.stringify(updates),
        timestamp: Date.now(),
      });
    }
  },
});

export const assignManagerToBrief = mutation({
  args: {
    briefId: v.id("briefs"),
    managerId: v.id("users"),
  },
  handler: async (ctx, { briefId, managerId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin") {
      throw new Error("Only admins can assign managers");
    }
    if (!(await canViewBrief(ctx, user, briefId))) throw new Error("Brief not found");
    await guardRecruitmentManager(ctx, userId, briefId);
    await ctx.db.patch(briefId, { assignedManagerId: managerId });
    await ctx.db.insert("activityLog", {
      briefId,
      userId,
      action: "assigned_manager",
      details: JSON.stringify({ managerId }),
      timestamp: Date.now(),
    });
    await ctx.db.insert("notifications", {
      recipientId: managerId,
      type: "brief_assigned",
      title: "Brief assigned",
      message: "You have been assigned to a new brief",
      briefId,
      triggeredBy: userId,
      read: false,
      createdAt: Date.now(),
    });
  },
});

// ─── Giving a brief with no brand a brand ─────────────────────────────────────

/** Brands this person may give a brief with no brand: any brand for a super admin, the ones they manage for any
 *  other admin, none for anyone else (admins are who edit briefs: updateBrief, assignManagerToBrief). HR's own
 *  people see only HR's briefs (canViewBrief), which are not brand work. A brand on hold takes no new work. */
async function brandsToMoveInto(ctx: QueryCtx | MutationCtx, user: Doc<"users">): Promise<Doc<"brands">[]> {
  if (user.role !== "admin" || (user.isHR === true && user.isSuperAdmin !== true)) return [];
  const brands = (await ctx.db.query("brands").collect()).filter((b) => !b.onHold);
  if (user.isSuperAdmin === true) return brands;
  const mine = new Set(
    (
      await ctx.db
        .query("brandManagers")
        .withIndex("by_manager", (q) => q.eq("managerId", user._id))
        .collect()
    ).map((l) => l.brandId)
  );
  return brands.filter((b) => mine.has(b._id));
}

/** Work routed to the HR team is HR's, not a brand's (canViewBrief; the Briefs page files it under HR). */
async function isHRBrief(ctx: QueryCtx | MutationCtx, briefId: Id<"briefs">): Promise<boolean> {
  const hr = (await ctx.db.query("teams").collect()).find((t) => t.name === "HR");
  if (!hr) return false;
  const links = await ctx.db
    .query("briefTeams")
    .withIndex("by_brief", (q) => q.eq("briefId", briefId))
    .collect();
  return links.some((l) => l.teamId === hr._id);
}

/** A brief's tasks carry its brand in their oversight tags (lib/tagForOversight); the daily digest counts by it. */
async function setOversightBrand(ctx: MutationCtx, briefId: Id<"briefs">, brandId: Id<"brands"> | undefined) {
  const tasks = await ctx.db
    .query("tasks")
    .withIndex("by_brief", (q) => q.eq("briefId", briefId))
    .collect();
  for (const t of tasks) {
    const tags = await ctx.db
      .query("taskOversight")
      .withIndex("by_task", (q) => q.eq("taskId", t._id))
      .collect();
    for (const tag of tags) {
      if (tag.brandId !== brandId) await ctx.db.patch(tag._id, { brandId });
    }
  }
}

/** How long whoever moved a brief into a brand may take it back. */
const BRAND_MOVE_UNDO_MS = 10 * 60_000;

/**
 * For the Briefs page's No Brand folder, or one brief's own page given briefId: the brands this person may give a
 * brief with no brand, and each such brief they may move, with the brand it most likely belongs to and why, or
 * null (lib/brandSuggest.ts). Who may, and which briefs, as moveBriefsToBrand. Reads, each bounded: brands, their
 * managers and the teams whole (tens of rows each); the newest 150 briefs with no brand, and for each its team
 * links and tasks; the newest 500 briefs, for whose brief is whose and who made what; for each person with a task
 * in them their newest 40 tasks, and for each team on them its newest 40 brief links; the live content calendars,
 * only when one of them is a content calendar; one user row per person named.
 */
export const brandSuggestions = query({
  args: { briefId: v.optional(v.id("briefs")) },
  handler: async (ctx, { briefId }) => {
    const userId = await getAuthUserId(ctx);
    const user = userId ? await ctx.db.get(userId) : null;
    const targets = user ? await brandsToMoveInto(ctx, user) : [];
    const brands = targets.map((b) => ({ _id: b._id, name: b.name })).sort((a, b) => a.name.localeCompare(b.name));
    if (brands.length === 0) return { brands, briefs: [] };

    const asked = briefId ? await ctx.db.get(briefId) : null;
    const candidates = briefId
      ? asked
        ? [asked]
        : []
      : await ctx.db
          .query("briefs")
          .withIndex("by_brand", (q) => q.eq("brandId", undefined))
          .order("desc")
          .take(150);
    const teams = await ctx.db.query("teams").collect();
    const hrTeamId = teams.find((t) => t.name === "HR")?._id;
    const open: { brief: Doc<"briefs">; teamIds: Id<"teams">[]; tasks: Doc<"tasks">[] }[] = [];
    for (const brief of candidates) {
      // The briefs moveBriefsToBrand takes: no brand, not recruitment, not HR's, not archived, and unless they are a
      // super admin, managed by no one else.
      if (brief.brandId || brief.briefType === "recruitment" || brief.status === "archived") continue;
      if (user?.isSuperAdmin !== true && brief.assignedManagerId && brief.assignedManagerId !== userId) continue;
      const links = await ctx.db
        .query("briefTeams")
        .withIndex("by_brief", (q) => q.eq("briefId", brief._id))
        .collect();
      if (hrTeamId && links.some((l) => l.teamId === hrTeamId)) continue;
      const tasks = await ctx.db
        .query("tasks")
        .withIndex("by_brief", (q) => q.eq("briefId", brief._id))
        .collect();
      open.push({ brief, teamIds: links.map((l) => l.teamId), tasks });
    }
    if (open.length === 0) return { brands, briefs: [] };

    const allBrands = await ctx.db.query("brands").collect();
    const brandName = new Map<string, string>(allBrands.map((b) => [b._id, b.name]));
    const managerLinks = await ctx.db.query("brandManagers").collect();
    const recent = await ctx.db.query("briefs").order("desc").take(500);
    const brandOf = new Map<string, string | undefined>(recent.map((b) => [b._id, b.brandId]));
    const branded = (briefIds: Id<"briefs">[]) => briefIds.map((id) => brandOf.get(id)).filter((b): b is string => !!b);

    const taskWork = new Map<string, string[]>();
    for (const id of new Set(open.flatMap((o) => o.tasks.map((t) => t.assigneeId)))) {
      const theirs = await ctx.db
        .query("tasks")
        .withIndex("by_assignee", (q) => q.eq("assigneeId", id))
        .order("desc")
        .take(40);
      taskWork.set(id, branded(theirs.map((t) => t.briefId)));
    }
    const teamWork = new Map<string, string[]>();
    for (const id of new Set(open.flatMap((o) => o.teamIds))) {
      const links = await ctx.db
        .query("briefTeams")
        .withIndex("by_team", (q) => q.eq("teamId", id))
        .order("desc")
        .take(40);
      teamWork.set(id, branded(links.map((l) => l.briefId)));
    }
    const madeBy = new Map<string, string[]>();
    for (const b of recent) if (b.brandId) madeBy.set(b.createdBy, [...(madeBy.get(b.createdBy) ?? []), b.brandId]);
    const liveCalendars = open.some((o) => o.brief.briefType === "content_calendar")
      ? new Set(
          (
            await ctx.db
              .query("briefs")
              .withIndex("by_type_brand", (q) => q.eq("briefType", "content_calendar"))
              .collect()
          )
            .filter((b) => b.status !== "archived")
            .map((b) => b.brandId)
        )
      : new Set();

    const names = new Map<string, string>();
    const nameOf = async (id: Id<"users">) => {
      if (!names.has(id)) {
        const u = await ctx.db.get(id);
        names.set(id, u?.name ?? u?.email ?? "Someone");
      }
      return names.get(id)!;
    };
    const refs = allBrands.map((b) => ({ id: b._id as string, name: b.name }));
    const allowed = new Set<string>(targets.map((b) => b._id));
    const calendarless = new Set([...allowed].filter((id) => !liveCalendars.has(id)));

    const briefs = [];
    for (const { brief, teamIds, tasks } of open) {
      const manager = brief.assignedManagerId;
      const s = suggestBrand(
        {
          title: brief.title,
          description: brief.description,
          assignees: await Promise.all(
            [...new Set(tasks.map((t) => t.assigneeId))].map(async (id) => ({ name: await nameOf(id), brandIds: taskWork.get(id) ?? [] }))
          ),
          manager: manager
            ? { name: await nameOf(manager), brandIds: [...new Set(managerLinks.filter((l) => l.managerId === manager).map((l) => l.brandId as string))] }
            : null,
          teams: teamIds.map((id) => ({ name: teams.find((t) => t._id === id)?.name ?? "its", brandIds: teamWork.get(id) ?? [] })),
          creator: { name: await nameOf(brief.createdBy), brandIds: madeBy.get(brief.createdBy) ?? [] },
        },
        refs,
        // A brand keeps one live content calendar (createBrief).
        brief.briefType === "content_calendar" ? calendarless : allowed
      );
      briefs.push({
        briefId: brief._id,
        suggestion: s ? { brandId: s.brandId as Id<"brands">, brandName: brandName.get(s.brandId) ?? "", reason: s.reason } : null,
      });
    }
    return { brands, briefs };
  },
});

/**
 * Gives briefs with no brand a brand, each as if it had been made under it: a brand on hold takes none and a brand
 * keeps one live content calendar (createBrief); a brief with no manager gets the brand's first manager (createBrief,
 * createIndividualTaskBrief); its tasks' oversight tags carry the brand (lib/tagForOversight). The rest of what a
 * brand brings (the brand's pages, review queues, the client portal, the content calendar, search) reads the
 * brief's brandId when asked, so it follows on its own. Super admins move into any brand, other admins into the
 * brands they manage; any brief they can see that has no brand, is not HR's or recruitment, is not archived and,
 * unless they are a super admin, has no manager or has them. A manager the move gives the brief is told, as
 * assignManagerToBrief tells one. All or nothing; each move is kept on the brief (brandMove), which is what
 * undoBriefBrandMoves reads, and logged as "moved_to_brand" for its timeline.
 */
export const moveBriefsToBrand = mutation({
  args: { moves: v.array(v.object({ briefId: v.id("briefs"), brandId: v.id("brands") })) },
  handler: async (ctx, { moves }) => {
    const userId = await getAuthUserId(ctx);
    const user = userId ? await ctx.db.get(userId) : null;
    if (!user) throw new Error("Not authenticated");
    if (user.role !== "admin") throw new Error("Only admins can move briefs");
    if (moves.length === 0 || moves.length > 50) throw new Error("Move between 1 and 50 briefs at a time");
    const targets = new Map((await brandsToMoveInto(ctx, user)).map((b) => [b._id, b]));
    const now = Date.now();
    for (const { briefId, brandId } of moves) {
      const brief = await ctx.db.get(briefId);
      const refuse = (why: string) => new Error(moves.length > 1 && brief ? `"${brief.title}": ${why}` : why);
      if (!brief || !(await canViewBrief(ctx, user, briefId))) throw refuse("Brief not found");
      if (brief.status === "archived") throw refuse("Restore the brief before moving it");
      if (user.isSuperAdmin !== true && brief.assignedManagerId && brief.assignedManagerId !== user._id) {
        throw refuse("Another manager runs this brief. They or a super admin can move it.");
      }
      if (brief.brandId) {
        throw refuse(
          brief.brandId === brandId ? `It is already under ${(await ctx.db.get(brandId))?.name ?? "that brand"}` : "It already has a brand"
        );
      }
      if (brief.briefType === "recruitment" || (await isHRBrief(ctx, briefId))) {
        throw refuse("HR and recruitment briefs are not brand work");
      }
      const brand = targets.get(brandId);
      if (!brand) {
        throw refuse(
          (await ctx.db.get(brandId))?.onHold
            ? "This brand is on hold. Resume it from the brand page first."
            : "You can move briefs only into brands you manage"
        );
      }
      if (brief.briefType === "content_calendar" && (await findCalendarBrief(ctx, brandId))) {
        throw refuse("This brand already has a Content Calendar brief");
      }
      const manager = brief.assignedManagerId
        ? null
        : await ctx.db
            .query("brandManagers")
            .withIndex("by_brand", (q) => q.eq("brandId", brandId))
            .first();
      const managerId = manager?.managerId;
      await ctx.db.patch(briefId, {
        brandId,
        ...(managerId ? { assignedManagerId: managerId } : {}),
        brandMove: { by: user._id, at: now, brandId, ...(managerId ? { managerId } : {}) },
      });
      await setOversightBrand(ctx, briefId, brandId);
      await ctx.db.insert("activityLog", {
        briefId,
        userId: user._id,
        action: "moved_to_brand",
        details: JSON.stringify({ brandId, brandName: brand.name, ...(managerId ? { assignedManagerId: managerId } : {}) }),
        timestamp: now,
      });
      if (managerId && managerId !== user._id) {
        await ctx.db.insert("notifications", {
          recipientId: managerId,
          type: "brief_assigned",
          title: "Brief assigned",
          message: "You have been assigned to a new brief",
          briefId,
          triggeredBy: user._id,
          read: false,
          createdAt: now,
        });
      }
    }
  },
});

/**
 * Takes back moveBriefsToBrand, for whoever made the move, within BRAND_MOVE_UNDO_MS of it, while the brief is still
 * under that brand and they may still move into it: the brief loses the brand, and the manager the move gave it if
 * it still has them. It is not a way to take any brief out of its brand. What it trusts is the move kept on the brief
 * itself (brandMove), never the activity log, which anyone signed in can write to. Logged as "undid_brand_move".
 */
export const undoBriefBrandMoves = mutation({
  args: { briefIds: v.array(v.id("briefs")) },
  handler: async (ctx, { briefIds }) => {
    const userId = await getAuthUserId(ctx);
    const user = userId ? await ctx.db.get(userId) : null;
    if (!user) throw new Error("Not authenticated");
    if (briefIds.length === 0 || briefIds.length > 50) throw new Error("Undo between 1 and 50 moves at a time");
    const targets = new Set((await brandsToMoveInto(ctx, user)).map((b) => b._id));
    const now = Date.now();
    for (const briefId of briefIds) {
      const brief = await ctx.db.get(briefId);
      const refuse = (why: string) => new Error(briefIds.length > 1 && brief ? `"${brief.title}": ${why}` : why);
      if (!brief || !(await canViewBrief(ctx, user, briefId))) throw refuse("Brief not found");
      if (!brief.brandId) throw refuse("It has no brand already");
      const was = brief.brandMove;
      if (!was || was.by !== user._id || was.brandId !== brief.brandId || now - was.at > BRAND_MOVE_UNDO_MS) {
        throw refuse("Only a move you made in the last 10 minutes can be undone");
      }
      if (!targets.has(brief.brandId)) throw refuse("You can move briefs only into brands you manage");
      const managerToo = !!was.managerId && brief.assignedManagerId === was.managerId;
      await ctx.db.patch(briefId, {
        brandId: undefined,
        brandMove: undefined,
        ...(managerToo ? { assignedManagerId: undefined } : {}),
      });
      await setOversightBrand(ctx, briefId, undefined);
      await ctx.db.insert("activityLog", {
        briefId,
        userId: user._id,
        action: "undid_brand_move",
        details: JSON.stringify({ brandId: brief.brandId }),
        timestamp: now,
      });
    }
  },
});

export const assignTeamsToBrief = mutation({
  args: {
    briefId: v.id("briefs"),
    teamIds: v.array(v.id("teams")),
  },
  handler: async (ctx, { briefId, teamIds }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const brief = await ctx.db.get(briefId);
    if (!brief) throw new Error("Brief not found");
    const user = await ctx.db.get(userId);
    if (!user || (user.role !== "admin" && brief.assignedManagerId !== userId)) {
      throw new Error("Not authorized");
    }
    if (!(await canViewBrief(ctx, user, briefId))) throw new Error("Brief not found");

    const existing = await ctx.db
      .query("briefTeams")
      .withIndex("by_brief", (q) => q.eq("briefId", briefId))
      .collect();
    const teams = await ctx.db.query("teams").collect();
    const hrTeamId = teams.find((t) => t.name === "HR")?._id;
    // The HR team on a brief decides who may see it at all (canViewBrief).
    const hrChanges = !!hrTeamId && existing.some((e) => e.teamId === hrTeamId) !== teamIds.includes(hrTeamId);
    if (hrChanges && user.isSuperAdmin !== true && user.isHR !== true) {
      throw new Error("Only HR and super admins add or remove the HR team");
    }
    // Build a map of current orders to preserve them
    const existingOrderMap = new Map(existing.map((e) => [e.teamId as string, e.order]));
    for (const e of existing) {
      await ctx.db.delete(e._id);
    }
    let nextOrder = Math.max(0, ...existing.map((e) => (e.order ?? -1) + 1));
    for (const teamId of teamIds) {
      const order = existingOrderMap.get(teamId as string) ?? nextOrder++;
      await ctx.db.insert("briefTeams", { briefId, teamId, order });
    }

    for (const teamId of teamIds) {
      const team = teams.find((t) => t._id === teamId);
      // Only notify leads of newly added teams, and never the caller.
      if (team?.leadId && !existingOrderMap.has(teamId as string) && team.leadId !== userId) {
        await ctx.db.insert("notifications", {
          recipientId: team.leadId,
          type: "team_added",
          title: "Team added to brief",
          message: `Your team ${team.name} was added to a brief`,
          briefId,
          triggeredBy: userId,
          read: false,
          createdAt: Date.now(),
        });
      }
    }

    await ctx.db.insert("activityLog", {
      briefId,
      userId,
      action: "assigned_teams",
      details: JSON.stringify({ teamIds }),
      timestamp: Date.now(),
    });
  },
});

export const removeTeamFromBrief = mutation({
  args: { briefId: v.id("briefs"), teamId: v.id("teams") },
  handler: async (ctx, { briefId, teamId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const brief = await ctx.db.get(briefId);
    if (!brief) throw new Error("Brief not found");
    const user = await ctx.db.get(userId);
    if (!user || (user.role !== "admin" && brief.assignedManagerId !== userId)) {
      throw new Error("Not authorized");
    }
    if (!(await canViewBrief(ctx, user, briefId))) throw new Error("Brief not found");
    if ((await ctx.db.get(teamId))?.name === "HR" && user.isSuperAdmin !== true && user.isHR !== true) {
      throw new Error("Only HR and super admins add or remove the HR team");
    }
    const links = await ctx.db
      .query("briefTeams")
      .withIndex("by_brief", (q) => q.eq("briefId", briefId))
      .collect();
    const link = links.find((l) => l.teamId === teamId);
    if (link) {
      await ctx.db.delete(link._id);
    }
  },
});

/**
 * Super admins only: close a brief outright. Every open task is marked done
 * the same way an admin's "Done" does it (timers stopped, deliverables
 * auto-approved), then the brief is completed. Unlike setting the status to
 * Completed, nothing is left pending inside it.
 */
export const closeBrief = mutation({
  args: { briefId: v.id("briefs") },
  handler: async (ctx, { briefId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const user = await ctx.db.get(userId);
    if (!user?.isSuperAdmin) throw new Error("Only super admins can close a brief");
    const brief = await ctx.db.get(briefId);
    if (!brief) throw new Error("Brief not found");
    if (brief.status === "archived") throw new Error("Restore the brief before closing it");

    const tasks = await ctx.db
      .query("tasks")
      .withIndex("by_brief", (q) => q.eq("briefId", briefId))
      .collect();
    const now = Date.now();
    let closed = 0;
    for (const t of tasks) {
      if (t.status === "done") continue;
      await ctx.db.patch(t._id, { status: "done", completedAt: t.status === "client-approved" ? (t.completedAt ?? now) : now });
      await stopTaskTimers(ctx, t._id);
      await autoApproveDeliverablesForTaskTree(ctx, t._id, userId);
      closed++;
    }
    await ctx.db.patch(briefId, { status: "completed" });
    await ctx.db.insert("activityLog", {
      briefId,
      userId,
      action: "closed_brief",
      details: JSON.stringify({ closedTasks: closed }),
      timestamp: now,
    });
    return closed;
  },
});

/** Stops every timer still running on a brief's tasks (lib/stopTaskTimers). */
async function stopBriefTimers(ctx: MutationCtx, briefId: Id<"briefs">) {
  const tasks = await ctx.db
    .query("tasks")
    .withIndex("by_brief", (q) => q.eq("briefId", briefId))
    .collect();
  for (const t of tasks) await stopTaskTimers(ctx, t._id);
}

export const archiveBrief = mutation({
  args: { briefId: v.id("briefs") },
  handler: async (ctx, { briefId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const brief = await ctx.db.get(briefId);
    if (!brief) throw new Error("Brief not found");
    const user = await ctx.db.get(userId);
    if (!user || (user.role !== "admin" && brief.assignedManagerId !== userId)) {
      throw new Error("Not authorized");
    }
    await guardRecruitment(ctx, userId, briefId);
    await ctx.db.patch(briefId, {
      status: "archived",
      archivedAt: Date.now(),
      archivedBy: userId,
    });
    await stopBriefTimers(ctx, briefId);
    await ctx.db.insert("activityLog", {
      briefId,
      userId,
      action: "archived",
      timestamp: Date.now(),
    });
  },
});

export const deleteBrief = mutation({
  args: { briefId: v.id("briefs") },
  handler: async (ctx, { briefId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin") {
      throw new Error("Only admins can delete briefs");
    }
    await guardRecruitment(ctx, userId, briefId);
    const brief = await ctx.db.get(briefId);
    if (!brief) throw new Error("Brief not found");

    // Delete every task with its full cascade (children, deliverables,
    // comments, attachments, time entries, summaries…). Roots first; the
    // cascade walks their children, so skip anything already gone.
    const tasks = await ctx.db
      .query("tasks")
      .withIndex("by_brief", (q) => q.eq("briefId", briefId))
      .collect();
    for (const task of tasks.filter((t) => !t.parentTaskId)) {
      await cascadeDeleteTask(ctx, task._id);
    }
    for (const task of tasks.filter((t) => t.parentTaskId)) {
      if (await ctx.db.get(task._id)) await cascadeDeleteTask(ctx, task._id);
    }

    // Brief-level discussion and files
    for (const table of ["comments", "attachments"] as const) {
      const rows = await ctx.db
        .query(table)
        .withIndex("by_parent", (q: any) => q.eq("parentType", "brief").eq("parentId", briefId))
        .collect();
      for (const r of rows) await ctx.db.delete(r._id);
    }

    // Delete brief-team links
    const briefTeams = await ctx.db
      .query("briefTeams")
      .withIndex("by_brief", (q) => q.eq("briefId", briefId))
      .collect();
    for (const bt of briefTeams) {
      await ctx.db.delete(bt._id);
    }

    // Delete task connections
    const connections = await ctx.db
      .query("taskConnections")
      .withIndex("by_brief", (q) => q.eq("briefId", briefId))
      .collect();
    for (const c of connections) {
      await ctx.db.delete(c._id);
    }

    // Delete activity log entries
    const logs = await ctx.db
      .query("activityLog")
      .withIndex("by_brief", (q) => q.eq("briefId", briefId))
      .collect();
    for (const log of logs) {
      await ctx.db.delete(log._id);
    }

    // Delete notifications referencing this brief
    const notifs = await ctx.db
      .query("notifications")
      .withIndex("by_brief", (q) => q.eq("briefId", briefId))
      .collect();
    for (const n of notifs) {
      await ctx.db.delete(n._id);
    }

    await ctx.db.delete(briefId);
  },
});

export const restoreBrief = mutation({
  args: { briefId: v.id("briefs") },
  handler: async (ctx, { briefId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin") {
      throw new Error("Only admins can restore briefs");
    }
    await guardRecruitment(ctx, userId, briefId);
    const brief = await ctx.db.get(briefId);
    if (!brief) throw new Error("Brief not found");
    if (brief.brandId && (await ctx.db.get(brief.brandId))?.onHold) {
      throw new Error("This brand is on hold. Resume it from the brand page to restore its briefs.");
    }
    await ctx.db.patch(briefId, {
      status: "draft",
      archivedAt: undefined,
      archivedBy: undefined,
      statusBeforeHold: undefined,
    });
    await ctx.db.insert("activityLog", {
      briefId,
      userId,
      action: "restored",
      timestamp: Date.now(),
    });
  },
});

export const getTeamsForBrief = query({
  // Any string, as getBrief: the brief page asks with whatever id its address holds.
  args: { briefId: v.string() },
  handler: async (ctx, args) => {
    const briefId = ctx.db.normalizeId("briefs", args.briefId);
    if (!briefId) return [];
    const userId = await getAuthUserId(ctx);
    const me = userId ? await ctx.db.get(userId) : null;
    if (!me || !(await canViewBrief(ctx, me, briefId))) return [];
    const briefTeams = await ctx.db
      .query("briefTeams")
      .withIndex("by_brief", (q) => q.eq("briefId", briefId))
      .collect();
    const teams = await ctx.db.query("teams").collect();
    const sorted = briefTeams.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const result: (typeof teams[number] & { order: number })[] = [];
    for (const bt of sorted) {
      const team = teams.find((t) => t._id === bt.teamId);
      if (team) result.push({ ...team, order: bt.order ?? 0 } as any);
    }
    return result;
  },
});

export const getBriefGraphData = query({
  // Any string, as getBrief: the brief page asks with whatever id its address holds.
  args: { briefId: v.string() },
  handler: async (ctx, args) => {
    const briefId = ctx.db.normalizeId("briefs", args.briefId);
    if (!briefId) return null;
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const me = await ctx.db.get(userId);
    if (!me || !(await canViewBrief(ctx, me, briefId))) return null;
    const brief = await ctx.db.get(briefId);
    if (!brief) return null;
    const briefTeams = await ctx.db
      .query("briefTeams")
      .withIndex("by_brief", (q) => q.eq("briefId", briefId))
      .collect();
    const teams = await ctx.db.query("teams").collect();
    const userTeams = await ctx.db.query("userTeams").collect();
    const tasks = await ctx.db
      .query("tasks")
      .withIndex("by_brief", (q) => q.eq("briefId", briefId))
      .collect();
    const users = await ctx.db.query("users").collect();

    const result = {
      brief,
      teams: [] as {
        team: (typeof teams)[0] & { order?: number };
        members: { user: (typeof users)[0]; taskCount: number; totalHours: number }[];
      }[],
    };

    const sortedBriefTeams = [...briefTeams].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    for (const bt of sortedBriefTeams) {
      const team = teams.find((t) => t._id === bt.teamId);
      if (!team) continue;
      const memberIds = userTeams
        .filter((ut) => ut.teamId === team._id)
        .map((ut) => ut.userId);
      const members = memberIds.map((userId) => {
        const user = users.find((u) => u._id === userId);
        const userTasks = tasks.filter((t) => t.assigneeId === userId);
        const totalMinutes = userTasks.reduce((s, t) => s + (t.durationMinutes ?? 0), 0);
        return {
          user: user!,
          taskCount: userTasks.length,
          totalHours: totalMinutes / 60,
        };
      });
      result.teams.push({ team: { ...team, order: bt.order ?? 0 }, members });
    }

    return result;
  },
});

export const listBriefsForEmployee = query({
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];

    const myTasks = await ctx.db
      .query("tasks")
      .withIndex("by_assignee", (q) => q.eq("assigneeId", userId))
      .collect();
    const briefIds = [...new Set(myTasks.map((t) => t.briefId))];

    const briefs = await Promise.all(briefIds.map((id) => ctx.db.get(id)));
    return briefs
      .filter((b): b is NonNullable<typeof b> => !!b && b.status !== "archived")
      .map((b) => ({ _id: b._id, title: b.title }));
  },
});

// ─── TEAM ORDERING ──────────────────────────────────
export const updateTeamOrder = mutation({
  args: {
    briefId: v.id("briefs"),
    teamOrders: v.array(v.object({ teamId: v.id("teams"), order: v.number() })),
  },
  handler: async (ctx, { briefId, teamOrders }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const user = await ctx.db.get(userId);
    const brief = await ctx.db.get(briefId);
    if (!brief) throw new Error("Brief not found");
    if (!user || (user.role !== "admin" && brief.assignedManagerId !== userId)) {
      throw new Error("Not authorized");
    }
    const briefTeams = await ctx.db
      .query("briefTeams")
      .withIndex("by_brief", (q) => q.eq("briefId", briefId))
      .collect();
    for (const { teamId, order } of teamOrders) {
      const bt = briefTeams.find((bt) => bt.teamId === teamId);
      if (bt) await ctx.db.patch(bt._id, { order });
    }
  },
});

// ─── TASK CONNECTIONS (sequential flow) ─────────────
export const listTaskConnections = query({
  // Any string, as getBrief: the brief page asks with whatever id its address holds.
  args: { briefId: v.string() },
  handler: async (ctx, args) => {
    const briefId = ctx.db.normalizeId("briefs", args.briefId);
    if (!briefId) return [];
    const userId = await getAuthUserId(ctx);
    const me = userId && (await ctx.db.get(userId));
    if (!me || !(await canViewBrief(ctx, me, briefId))) return [];
    return await ctx.db
      .query("taskConnections")
      .withIndex("by_brief", (q) => q.eq("briefId", briefId))
      .collect();
  },
});

export const addTaskConnection = mutation({
  args: {
    briefId: v.id("briefs"),
    sourceTaskId: v.id("tasks"),
    targetTaskId: v.id("tasks"),
    sourceHandle: v.optional(v.union(v.literal("bottom"), v.literal("right"))),
  },
  handler: async (ctx, { briefId, sourceTaskId, targetTaskId, sourceHandle }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const user = await ctx.db.get(userId);
    const brief = await ctx.db.get(briefId);
    if (!brief) throw new Error("Brief not found");
    if (!user || (user.role !== "admin" && brief.assignedManagerId !== userId)) {
      throw new Error("Not authorized");
    }
    // Prevent self-connections
    if (sourceTaskId === targetTaskId) throw new Error("Cannot connect a task to itself");

    const existing = await ctx.db
      .query("taskConnections")
      .withIndex("by_source", (q) => q.eq("sourceTaskId", sourceTaskId))
      .collect();
    const dup = existing.find((c) => c.targetTaskId === targetTaskId);
    if (dup) {
      if (sourceHandle !== undefined && dup.sourceHandle !== sourceHandle) {
        await ctx.db.patch(dup._id, { sourceHandle });
      }
      await mergeUpstreamResourcesIntoTask(ctx, targetTaskId, sourceTaskId);
      return;
    }

    await ctx.db.insert("taskConnections", {
      briefId,
      sourceTaskId,
      targetTaskId,
      ...(sourceHandle !== undefined ? { sourceHandle } : {}),
      createdBy: userId,
      createdAt: Date.now(),
    });
    await mergeUpstreamResourcesIntoTask(ctx, targetTaskId, sourceTaskId);
  },
});

export const removeTaskConnection = mutation({
  args: { connectionId: v.id("taskConnections") },
  handler: async (ctx, { connectionId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const connection = await ctx.db.get(connectionId);
    if (!connection) throw new Error("Connection not found");
    const user = await ctx.db.get(userId);
    const brief = await ctx.db.get(connection.briefId);
    if (!user || (user.role !== "admin" && brief?.assignedManagerId !== userId)) {
      throw new Error("Not authorized");
    }
    await ctx.db.delete(connectionId);
  },
});

/** The Archive page, newest first, a page at a time ("Load more"). */
export const getArchivedBriefs = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, { paginationOpts }) => {
    const empty = { page: [], isDone: true, continueCursor: "" };
    const userId = await getAuthUserId(ctx);
    if (!userId) return empty;
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin") return empty;

    const result = await ctx.db
      .query("briefs")
      .withIndex("by_status", (q) => q.eq("status", "archived"))
      .order("desc")
      .paginate(paginationOpts);
    const managers = await ctx.db.query("users").collect();
    const shown = await viewableBriefs(ctx, user, result.page);
    const page = await Promise.all(
      shown.map(async (b) => {
        const manager = managers.find((m) => m._id === b.archivedBy);
        // Parents only, matching listBriefs/getBrief. Only this brief's
        // tasks, not the whole table.
        const tasks = (
          await ctx.db
            .query("tasks")
            .withIndex("by_brief", (q) => q.eq("briefId", b._id))
            .collect()
        ).filter((t) => t.parentTaskId === undefined);
        const doneCount = tasks.filter((t) => t.status === "done").length;
        return {
          ...b,
          archivedByName: manager?.name ?? manager?.email,
          taskCount: tasks.length,
          doneCount,
        };
      })
    );
    return { ...result, page };
  },
});
