import { getAuthUserId } from "./lib/internalAuth";
import { mutation, query } from "./_generated/server";
import { v } from "convex/values";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { canViewTask } from "./lib/guards";
import { isFinished } from "./lib/taskDone";

/** A task's time is read only by someone who may open the task: an HR task's is HR's. */
async function mayReadTask(ctx: QueryCtx, taskId: Id<"tasks">) {
  const userId = await getAuthUserId(ctx);
  const me = userId ? await ctx.db.get(userId) : null;
  const task = await ctx.db.get(taskId);
  return !!me && !!task && (await canViewTask(ctx, me, task));
}

/** Time is logged by the task's assignee (or an admin), on open tasks only. */
async function assertCanLogTime(ctx: MutationCtx, userId: Id<"users">, taskId: Id<"tasks">) {
  const task = await ctx.db.get(taskId);
  if (!task) throw new Error("Task not found");
  if (isFinished(task.status)) throw new Error("This task is already done");
  // A brief on hold has its timers stopped and takes no submissions; it takes no new time either.
  const brief = await ctx.db.get(task.briefId);
  if (brief?.status === "on_hold" || brief?.status === "archived") throw new Error("This brief is on hold");
  if (task.assigneeId !== userId) {
    const user = await ctx.db.get(userId);
    if (user?.role !== "admin") throw new Error("Only the assignee can log time on this task");
  }
}

export const getTimeEntries = query({
  args: { taskId: v.id("tasks") },
  handler: async (ctx, { taskId }) => {
    if (!(await mayReadTask(ctx, taskId))) return [];

    const entries = await ctx.db
      .query("timeEntries")
      .withIndex("by_task", (q) => q.eq("taskId", taskId))
      .collect();

    const users = new Map(
      await Promise.all(
        [...new Set(entries.map((e) => e.userId))].map(async (id) => [id, await ctx.db.get(id)] as const)
      )
    );

    return entries.map((e) => {
      const user = users.get(e.userId);
      return {
        ...e,
        userName: user?.name ?? user?.email ?? "Unknown",
      };
    });
  },
});

export const getActiveTimer = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;

    // The oldest entry without stoppedAt (stoppedAt is only ever Date.now()).
    const active = await ctx.db
      .query("timeEntries")
      .withIndex("by_user_stopped", (q) => q.eq("userId", userId).eq("stoppedAt", undefined))
      .first();
    if (!active) return null;

    const task = await ctx.db.get(active.taskId);
    return { ...active, taskTitle: task?.title };
  },
});

export const startTimer = mutation({
  args: { taskId: v.id("tasks") },
  handler: async (ctx, { taskId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    await assertCanLogTime(ctx, userId, taskId);

    // Stop any active timer first
    const active = await ctx.db
      .query("timeEntries")
      .withIndex("by_user_stopped", (q) => q.eq("userId", userId).eq("stoppedAt", undefined))
      .first();
    if (active) {
      const elapsed = Math.round((Date.now() - active.startedAt) / 60000);
      await ctx.db.patch(active._id, {
        stoppedAt: Date.now(),
        durationMinutes: elapsed,
      });
    }

    return await ctx.db.insert("timeEntries", {
      taskId,
      userId,
      startedAt: Date.now(),
      manual: false,
    });
  },
});

export const stopTimer = mutation({
  args: { entryId: v.id("timeEntries") },
  handler: async (ctx, { entryId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const entry = await ctx.db.get(entryId);
    if (!entry || entry.userId !== userId) throw new Error("Not authorized");
    if (entry.stoppedAt) return;

    const elapsed = Math.round((Date.now() - entry.startedAt) / 60000);
    await ctx.db.patch(entryId, {
      stoppedAt: Date.now(),
      durationMinutes: elapsed,
    });
  },
});

export const addManualEntry = mutation({
  args: {
    taskId: v.id("tasks"),
    durationMinutes: v.number(),
  },
  handler: async (ctx, { taskId, durationMinutes }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    await assertCanLogTime(ctx, userId, taskId);
    if (!Number.isFinite(durationMinutes) || durationMinutes < 1 || durationMinutes > 24 * 60) {
      throw new Error("Enter between 1 minute and 24 hours");
    }

    return await ctx.db.insert("timeEntries", {
      taskId,
      userId,
      startedAt: Date.now(),
      stoppedAt: Date.now(),
      durationMinutes,
      manual: true,
    });
  },
});

export const getTaskTimeTotal = query({
  args: { taskId: v.id("tasks") },
  handler: async (ctx, { taskId }) => {
    if (!(await mayReadTask(ctx, taskId))) return 0;
    const entries = await ctx.db
      .query("timeEntries")
      .withIndex("by_task", (q) => q.eq("taskId", taskId))
      .collect();

    let total = 0;
    for (const e of entries) {
      if (e.durationMinutes) {
        total += e.durationMinutes;
      } else if (!e.stoppedAt) {
        total += Math.round((Date.now() - e.startedAt) / 60000);
      }
    }
    return total;
  },
});
