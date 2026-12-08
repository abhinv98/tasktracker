import { getAuthUserId } from "./lib/internalAuth";
import { mutation, query, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { v } from "convex/values";
import { mayOpenBrief, openableTasks } from "./lib/openableTasks";
import { isFinished } from "./lib/taskDone";

// ─── Helpers ─────────────────────────────────
function formatMinutes(m: number): string {
  const h = Math.floor(m / 60);
  const min = m % 60;
  const ampm = h >= 12 ? "PM" : "AM";
  const h12 = h === 0 ? 12 : h > 12 ? h - 12 : h;
  return `${h12}:${min.toString().padStart(2, "0")} ${ampm}`;
}

function overlaps(
  a: { startTime: number; endTime: number },
  b: { startTime: number; endTime: number }
) {
  return a.startTime < b.endTime && a.endTime > b.startTime;
}

/** Planners are private: only the owner and admins can read one. */
async function canReadSchedule(ctx: QueryCtx, authId: Id<"users">, userId: Id<"users">) {
  if (userId === authId) return true;
  const me = await ctx.db.get(authId);
  return me?.role === "admin";
}

/** Someone else's planner leaves out blocks for work in briefs the reader may not open (an HR task is
 *  HR's); the day's totals are worked out from what is left. The owner sees all of theirs. */
async function readableBlocks(
  ctx: QueryCtx,
  authId: Id<"users">,
  userId: Id<"users">,
  blocks: Doc<"scheduleBlocks">[]
): Promise<Doc<"scheduleBlocks">[]> {
  if (userId === authId) return blocks;
  const me = await ctx.db.get(authId);
  if (!me) return [];
  const tasks = (await Promise.all(blocks.map((b) => (b.taskId ? ctx.db.get(b.taskId) : null)))).filter(
    (t) => t !== null
  );
  const shown = new Set<string>((await openableTasks(ctx, me, tasks)).map((t) => t._id));
  const out: Doc<"scheduleBlocks">[] = [];
  for (const b of blocks) {
    const task = tasks.find((t) => t._id === b.taskId);
    if (task ? shown.has(task._id) : !b.briefId || (await mayOpenBrief(ctx, me, b.briefId))) out.push(b);
  }
  return out;
}

// ─── Queries ─────────────────────────────────

export const getScheduleForDate = query({
  args: { userId: v.id("users"), date: v.string() },
  handler: async (ctx, { userId, date }) => {
    const authId = await getAuthUserId(ctx);
    if (!authId) return [];
    if (!(await canReadSchedule(ctx, authId, userId))) return [];
    const blocks = await readableBlocks(
      ctx,
      authId,
      userId,
      await ctx.db
        .query("scheduleBlocks")
        .withIndex("by_user_date", (q) => q.eq("userId", userId).eq("date", date))
        .collect()
    );

    // Enrich with brief/task info: read only the briefs, tasks and teams these
    // blocks point at. A brief's colour is its first-linked team's.
    const briefIds = [...new Set(blocks.flatMap((b) => (b.briefId ? [b.briefId] : [])))];
    const taskIds = [...new Set(blocks.flatMap((b) => (b.taskId ? [b.taskId] : [])))];
    const briefs = new Map(await Promise.all(briefIds.map(async (id) => [id, await ctx.db.get(id)] as const)));
    const tasks = new Map(await Promise.all(taskIds.map(async (id) => [id, await ctx.db.get(id)] as const)));
    const teamColors = new Map(
      await Promise.all(
        briefIds.map(async (id) => {
          const bt = await ctx.db
            .query("briefTeams")
            .withIndex("by_brief", (q) => q.eq("briefId", id))
            .first();
          const team = bt ? await ctx.db.get(bt.teamId) : null;
          return [id, bt ? team?.color ?? null : null] as const;
        })
      )
    );

    return blocks
      .sort((a, b) => a.startTime - b.startTime)
      .map((block) => {
        const brief = block.briefId ? briefs.get(block.briefId) : null;
        const task = block.taskId ? tasks.get(block.taskId) : null;
        const teamColor = block.briefId ? teamColors.get(block.briefId) ?? null : null;
        return {
          ...block,
          briefTitle: brief?.title ?? null,
          taskStatus: task?.status ?? null,
          taskSortOrder: task?.sortOrder ?? null,
          teamColor,
        };
      });
  },
});

export const getScheduleForWeek = query({
  args: { userId: v.id("users"), weekStart: v.string() },
  handler: async (ctx, { userId, weekStart }) => {
    const authId = await getAuthUserId(ctx);
    if (!authId) return {};
    if (!(await canReadSchedule(ctx, authId, userId))) return {};

    // Generate 7 dates
    const start = new Date(weekStart + "T00:00:00");
    const dates: string[] = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(start);
      d.setDate(d.getDate() + i);
      dates.push(d.toISOString().slice(0, 10));
    }

    const result: Record<string, Array<{
      _id: string;
      title: string;
      startTime: number;
      endTime: number;
      type: string;
      color?: string;
      completed?: boolean;
    }>> = {};

    for (const date of dates) {
      const blocks = await readableBlocks(
        ctx,
        authId,
        userId,
        await ctx.db
          .query("scheduleBlocks")
          .withIndex("by_user_date", (q) => q.eq("userId", userId).eq("date", date))
          .collect()
      );
      result[date] = blocks
        .sort((a, b) => a.startTime - b.startTime)
        .map((b) => ({
          _id: b._id,
          title: b.title,
          startTime: b.startTime,
          endTime: b.endTime,
          type: b.type,
          color: b.color,
          completed: b.completed,
        }));
    }
    return result;
  },
});

export const getEmployeesWithSchedule = query({
  args: { date: v.string() },
  handler: async (ctx, { date }) => {
    const authId = await getAuthUserId(ctx);
    if (!authId) return [];
    const user = await ctx.db.get(authId);
    if (!user || user.role !== "admin") return [];

    const employees = await ctx.db
      .query("users")
      .withIndex("by_role", (q) => q.eq("role", "employee"))
      .collect();
    const dayBlocks = await ctx.db
      .query("scheduleBlocks")
      .withIndex("by_date", (q) => q.eq("date", date))
      .collect();

    // Blocks are IST wall-clock minutes; the Convex runtime is UTC.
    const ist = new Date(Date.now() + 330 * 60_000);
    const currentMinutes = ist.getUTCHours() * 60 + ist.getUTCMinutes();
    const isToday = date === ist.toISOString().slice(0, 10);

    return employees
      .filter((e) => e.role === "employee")
      .map((emp) => {
        const empBlocks = dayBlocks.filter((b) => b.userId === emp._id);
        const totalMinutes = empBlocks.reduce((s, b) => s + (b.endTime - b.startTime), 0);
        const isBusy = isToday && empBlocks.some(
          (b) => b.startTime <= currentMinutes && b.endTime > currentMinutes
        );
        return {
          _id: emp._id,
          name: emp.name ?? emp.email ?? "Unknown",
          role: emp.role ?? "employee",
          blockCount: empBlocks.length,
          totalHours: +(totalMinutes / 60).toFixed(1),
          isBusy,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  },
});

export const getUnscheduledTasks = query({
  args: { userId: v.id("users"), date: v.string() },
  handler: async (ctx, { userId, date }) => {
    const authId = await getAuthUserId(ctx);
    if (!authId) return [];
    if (!(await canReadSchedule(ctx, authId, userId))) return [];

    // Get user's assigned tasks (non-done, non-archived briefs)
    const tasks = await ctx.db
      .query("tasks")
      .withIndex("by_assignee_sort", (q) => q.eq("assigneeId", userId))
      .collect();
    const briefs = new Map(
      await Promise.all(
        [...new Set(tasks.filter((t) => !isFinished(t.status)).map((t) => t.briefId))].map(async (id) => [id, await ctx.db.get(id)] as const)
      )
    );

    const open = tasks.filter((t) => {
      if (isFinished(t.status)) return false;
      const brief = briefs.get(t.briefId);
      // Paused (on-hold) briefs can't be worked on, so nothing to schedule.
      return brief && brief.status !== "archived" && brief.status !== "on_hold";
    });
    // Someone else's list: only tasks from briefs the reader may open.
    const me = userId === authId ? null : await ctx.db.get(authId);
    const activeTasks = me ? await openableTasks(ctx, me, open) : open;

    // Check each active task: does it have ANY block on ANY date?
    const scheduledTaskIds = new Set<string>();
    for (const t of activeTasks) {
      const hasBlock = await ctx.db
        .query("scheduleBlocks")
        .withIndex("by_task", (q) => q.eq("taskId", t._id))
        .first();
      if (hasBlock) scheduledTaskIds.add(t._id);
    }

    return activeTasks
      .filter((t) => !scheduledTaskIds.has(t._id))
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((t) => {
        const brief = briefs.get(t.briefId);
        return {
          _id: t._id,
          title: t.title,
          briefId: t.briefId,
          briefName: brief?.title ?? "",
          duration: t.duration,
          durationMinutes: t.durationMinutes,
          status: t.status,
          sortOrder: t.sortOrder,
        };
      });
  },
});

export const getDailySummary = query({
  args: { userId: v.id("users"), date: v.string() },
  handler: async (ctx, { userId, date }) => {
    const authId = await getAuthUserId(ctx);
    if (!authId) return null;
    if (!(await canReadSchedule(ctx, authId, userId))) return null;

    const blocks = await readableBlocks(
      ctx,
      authId,
      userId,
      await ctx.db
        .query("scheduleBlocks")
        .withIndex("by_user_date", (q) => q.eq("userId", userId).eq("date", date))
        .collect()
    );

    const sorted = blocks.sort((a, b) => a.startTime - b.startTime);
    let briefMinutes = 0;
    let personalMinutes = 0;
    let longestGap = 0;
    let longestStretch = 0;

    for (const b of sorted) {
      const dur = b.endTime - b.startTime;
      if (b.type === "brief_task") briefMinutes += dur;
      else personalMinutes += dur;
    }

    // Compute gaps and stretches
    for (let i = 0; i < sorted.length; i++) {
      if (i > 0) {
        const gap = sorted[i].startTime - sorted[i - 1].endTime;
        if (gap > longestGap) longestGap = gap;
      }
      // Stretch: consecutive blocks with no gap
      let stretch = sorted[i].endTime - sorted[i].startTime;
      let j = i + 1;
      while (j < sorted.length && sorted[j].startTime <= sorted[j - 1].endTime) {
        stretch = sorted[j].endTime - sorted[i].startTime;
        j++;
      }
      if (stretch > longestStretch) longestStretch = stretch;
    }

    const totalMinutes = briefMinutes + personalMinutes;
    return {
      totalHours: +(totalMinutes / 60).toFixed(1),
      briefHours: +(briefMinutes / 60).toFixed(1),
      personalHours: +(personalMinutes / 60).toFixed(1),
      blockCount: blocks.length,
      longestGapMinutes: longestGap,
      longestStretchMinutes: longestStretch,
      utilizationPct: Math.round((totalMinutes / 540) * 100), // 9h workday (11 AM - 8 PM) = 540 min
    };
  },
});

export const getDailyNote = query({
  args: { userId: v.id("users"), date: v.string() },
  handler: async (ctx, { userId, date }) => {
    const authId = await getAuthUserId(ctx);
    if (!authId) return null;
    if (!(await canReadSchedule(ctx, authId, userId))) return null;
    const notes = await ctx.db
      .query("dailyNotes")
      .withIndex("by_user_date", (q) => q.eq("userId", userId).eq("date", date))
      .collect();
    return notes[0] ?? null;
  },
});

/**
 * Check for schedule conflicts before creating a block.
 * Returns conflicting blocks with createdBy user info.
 */
export const checkConflicts = query({
  args: {
    userId: v.id("users"),
    date: v.string(),
    startTime: v.number(),
    endTime: v.number(),
  },
  handler: async (ctx, { userId, date, startTime, endTime }) => {
    const authId = await getAuthUserId(ctx);
    if (!authId) return [];
    if (!(await canReadSchedule(ctx, authId, userId))) return [];

    const existing = await ctx.db
      .query("scheduleBlocks")
      .withIndex("by_user_date", (q) => q.eq("userId", userId).eq("date", date))
      .collect();

    const conflicts: Array<{
      _id: string;
      title: string;
      startTime: number;
      endTime: number;
      createdById: string | null;
      createdByName: string | null;
      employeeId: string;
      employeeName: string;
    }> = [];

    const employee = await ctx.db.get(userId);
    const employeeName = employee?.name ?? employee?.email ?? "Unknown";

    for (const block of existing) {
      if (overlaps({ startTime, endTime }, block)) {
        let createdById: string | null = null;
        let createdByName: string | null = null;
        if (block.createdBy && block.createdBy !== authId) {
          const creator = await ctx.db.get(block.createdBy);
          createdById = block.createdBy;
          createdByName = creator?.name ?? creator?.email ?? "Unknown";
        }
        conflicts.push({
          _id: block._id,
          title: block.title,
          startTime: block.startTime,
          endTime: block.endTime,
          createdById,
          createdByName,
          employeeId: userId,
          employeeName,
        });
      }
    }
    return conflicts;
  },
});

// ─── Mutations ───────────────────────────────

export const createBlock = mutation({
  args: {
    userId: v.optional(v.id("users")),
    date: v.string(),
    startTime: v.number(),
    endTime: v.number(),
    type: v.union(v.literal("brief_task"), v.literal("personal")),
    taskId: v.optional(v.id("tasks")),
    briefId: v.optional(v.id("briefs")),
    title: v.string(),
    description: v.optional(v.string()),
    color: v.optional(v.string()),
    force: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const authId = await getAuthUserId(ctx);
    if (!authId) throw new Error("Not authenticated");
    const authUser = await ctx.db.get(authId);

    const targetUserId = args.userId ?? authId;

    // Other people read this planner. A recruitment task's candidate, shown
    // beside its title in its owner's own list, is not stored here.
    const about = args.taskId ? await ctx.db.get(args.taskId) : null;
    if (about?.candidateId) args.title = about.title;

    // Auth: employee can only create for self
    if (targetUserId !== authId && authUser?.role === "employee") {
      throw new Error("Employees can only create their own schedule blocks");
    }

    // Validation
    if (args.endTime <= args.startTime) throw new Error("End time must be after start time");
    if (args.startTime < 0 || args.endTime > 1440) throw new Error("Time must be between 00:00 and 24:00");

    // Overlap check (skip if force=true)
    if (!args.force) {
      const existing = await ctx.db
        .query("scheduleBlocks")
        .withIndex("by_user_date", (q) => q.eq("userId", targetUserId).eq("date", args.date))
        .collect();

      for (const block of existing) {
        if (overlaps({ startTime: args.startTime, endTime: args.endTime }, block)) {
          throw new Error(
            `Conflicts with "${block.title}" (${formatMinutes(block.startTime)} - ${formatMinutes(block.endTime)})`
          );
        }
      }
    }

    return await ctx.db.insert("scheduleBlocks", {
      userId: targetUserId,
      date: args.date,
      startTime: args.startTime,
      endTime: args.endTime,
      type: args.type,
      taskId: args.taskId,
      briefId: args.briefId,
      title: args.title,
      description: args.description,
      color: args.color,
      createdBy: authId,
      createdAt: Date.now(),
    });
  },
});

export const updateBlock = mutation({
  args: {
    blockId: v.id("scheduleBlocks"),
    startTime: v.optional(v.number()),
    endTime: v.optional(v.number()),
    title: v.optional(v.string()),
    description: v.optional(v.string()),
    color: v.optional(v.string()),
    completed: v.optional(v.boolean()),
  },
  handler: async (ctx, { blockId, ...fields }) => {
    const authId = await getAuthUserId(ctx);
    if (!authId) throw new Error("Not authenticated");
    const block = await ctx.db.get(blockId);
    if (!block) throw new Error("Block not found");
    const authUser = await ctx.db.get(authId);
    if (block.userId !== authId && authUser?.role === "employee") {
      throw new Error("Not authorized");
    }

    const newStart = fields.startTime ?? block.startTime;
    const newEnd = fields.endTime ?? block.endTime;
    if (newEnd <= newStart) throw new Error("End time must be after start time");

    // Overlap check (exclude self)
    if (fields.startTime !== undefined || fields.endTime !== undefined) {
      const existing = await ctx.db
        .query("scheduleBlocks")
        .withIndex("by_user_date", (q) => q.eq("userId", block.userId).eq("date", block.date))
        .collect();
      for (const other of existing) {
        if (other._id === blockId) continue;
        if (overlaps({ startTime: newStart, endTime: newEnd }, other)) {
          throw new Error(
            `Conflicts with "${other.title}" (${formatMinutes(other.startTime)} - ${formatMinutes(other.endTime)})`
          );
        }
      }
    }

    const updates: Record<string, unknown> = {};
    if (fields.startTime !== undefined) updates.startTime = fields.startTime;
    if (fields.endTime !== undefined) updates.endTime = fields.endTime;
    if (fields.title !== undefined) updates.title = fields.title;
    if (fields.description !== undefined) updates.description = fields.description;
    if (fields.color !== undefined) updates.color = fields.color;
    if (fields.completed !== undefined) updates.completed = fields.completed;

    if (Object.keys(updates).length > 0) {
      await ctx.db.patch(blockId, updates);
    }
  },
});

export const deleteBlock = mutation({
  args: { blockId: v.id("scheduleBlocks") },
  handler: async (ctx, { blockId }) => {
    const authId = await getAuthUserId(ctx);
    if (!authId) throw new Error("Not authenticated");
    const block = await ctx.db.get(blockId);
    if (!block) throw new Error("Block not found");
    const authUser = await ctx.db.get(authId);
    // Allow: own blocks, admin always
    const isOwn = block.userId === authId;
    const isAdmin = authUser?.role === "admin";
    if (!isOwn && !isAdmin) {
      throw new Error("Not authorized");
    }
    await ctx.db.delete(blockId);
  },
});

export const copyDay = mutation({
  args: {
    userId: v.id("users"),
    sourceDate: v.string(),
    targetDate: v.string(),
  },
  handler: async (ctx, { userId, sourceDate, targetDate }) => {
    const authId = await getAuthUserId(ctx);
    if (!authId) throw new Error("Not authenticated");
    const authUser = await ctx.db.get(authId);
    if (userId !== authId && authUser?.role === "employee") {
      throw new Error("Not authorized");
    }

    const sourceBlocks = await ctx.db
      .query("scheduleBlocks")
      .withIndex("by_user_date", (q) => q.eq("userId", userId).eq("date", sourceDate))
      .collect();

    // Check which tasks are done
    let skipped = 0;
    let copied = 0;
    for (const block of sourceBlocks) {
      if (block.taskId) {
        const task = await ctx.db.get(block.taskId);
        if (isFinished(task?.status)) {
          skipped++;
          continue;
        }
      }

      // Check for overlap on target date
      const targetBlocks = await ctx.db
        .query("scheduleBlocks")
        .withIndex("by_user_date", (q) => q.eq("userId", userId).eq("date", targetDate))
        .collect();

      const hasConflict = targetBlocks.some((tb) =>
        overlaps({ startTime: block.startTime, endTime: block.endTime }, tb)
      );
      if (hasConflict) continue;

      await ctx.db.insert("scheduleBlocks", {
        userId,
        date: targetDate,
        startTime: block.startTime,
        endTime: block.endTime,
        type: block.type,
        taskId: block.taskId,
        briefId: block.briefId,
        title: block.title,
        description: block.description,
        color: block.color,
        createdAt: Date.now(),
      });
      copied++;
    }
    return { copied, skipped };
  },
});

export const saveDailyNote = mutation({
  args: { date: v.string(), content: v.string() },
  handler: async (ctx, { date, content }) => {
    const authId = await getAuthUserId(ctx);
    if (!authId) throw new Error("Not authenticated");

    const existing = await ctx.db
      .query("dailyNotes")
      .withIndex("by_user_date", (q) => q.eq("userId", authId).eq("date", date))
      .collect();

    if (existing.length > 0) {
      await ctx.db.patch(existing[0]._id, { content, updatedAt: Date.now() });
    } else {
      await ctx.db.insert("dailyNotes", {
        userId: authId,
        date,
        content,
        updatedAt: Date.now(),
      });
    }
  },
});

export const reorderTaskPriority = mutation({
  args: {
    taskId: v.id("tasks"),
    newSortOrder: v.number(),
    reason: v.optional(v.string()),
  },
  handler: async (ctx, { taskId, newSortOrder, reason }) => {
    const authId = await getAuthUserId(ctx);
    if (!authId) throw new Error("Not authenticated");
    const authUser = await ctx.db.get(authId);
    if (!authUser || authUser.role !== "admin") {
      throw new Error("Only admins can adjust priority");
    }

    const task = await ctx.db.get(taskId);
    if (!task) throw new Error("Task not found");

    await ctx.db.patch(taskId, { sortOrder: newSortOrder });

    // Notify the employee
    const managerName = authUser.name ?? authUser.email ?? "A manager";
    const reasonText = reason ? `: "${reason}"` : "";
    await ctx.db.insert("notifications", {
      recipientId: task.assigneeId,
      type: "priority_changed",
      title: "Task priority adjusted",
      message: `${managerName} adjusted priority on "${task.title}"${reasonText}`,
      briefId: task.briefId,
      taskId,
      triggeredBy: authId,
      read: false,
      createdAt: Date.now(),
    });
  },
});
