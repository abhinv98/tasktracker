import { getAuthUserId } from "./lib/internalAuth";
import { query } from "./_generated/server";
import { openableBriefs, openableTasks } from "./lib/openableTasks";
import { isFinished } from "./lib/taskDone";

export const getDashboardAnalytics = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin") return null;

    const allBriefs = await ctx.db.query("briefs").collect();
    const allTasks = await ctx.db.query("tasks").collect();
    // Only briefs and tasks the viewer may open (HR's are HR's), for every count and list below.
    const briefs = await openableBriefs(ctx, user, allBriefs);
    const tasks = await openableTasks(ctx, user, allTasks);
    const shownTaskIds = new Set<string>(tasks.map((t) => t._id));
    const hiddenTaskIds = new Set<string>(allTasks.filter((t) => !shownTaskIds.has(t._id)).map((t) => t._id));
    const users = await ctx.db.query("users").collect();
    const teams = await ctx.db.query("teams").collect();
    const brands = await ctx.db.query("brands").collect();
    // The counts below are all-time, so tasks are still read whole. Time
    // entries are read only for the people listed, and the activity log only
    // for its newest rows: every timestamp from the 20th newest up, so ties
    // there sort as they always did (oldest-made first).
    const newest = await ctx.db.query("activityLog").withIndex("by_time").order("desc").take(20);
    const activityLog =
      newest.length === 0
        ? []
        : await ctx.db
            .query("activityLog")
            .withIndex("by_time", (q) => q.gte("timestamp", newest[newest.length - 1].timestamp))
            .collect();

    // Brief stats
    const briefsByStatus: Record<string, number> = {};
    for (const b of briefs) {
      briefsByStatus[b.status] = (briefsByStatus[b.status] || 0) + 1;
    }

    // Task stats
    const tasksByStatus: Record<string, number> = {};
    for (const t of tasks) {
      tasksByStatus[t.status] = (tasksByStatus[t.status] || 0) + 1;
    }

    const doneTasks = tasks.filter((t) => isFinished(t.status));
    // "review" tasks are already submitted and awaiting approval — they
    // shouldn't count as overdue from the assignee's perspective. Tasks in
    // completed/archived briefs are closed too.
    const closedBriefIds = new Set(
      briefs.filter((b) => b.status === "completed" || b.status === "archived").map((b) => b._id)
    );
    const overdueTasks = tasks.filter(
      (t) =>
        t.deadline &&
        !closedBriefIds.has(t.briefId) &&
        t.deadline < Date.now() &&
        !isFinished(t.status) &&
        t.status !== "review"
    );

    // Avg completion time (for done tasks with completedAt)
    const completionTimes = doneTasks
      .filter((t) => t.completedAt)
      .map((t) => t.completedAt! - t._creationTime);
    const avgCompletionMs =
      completionTimes.length > 0
        ? completionTimes.reduce((a, b) => a + b, 0) / completionTimes.length
        : 0;
    const avgCompletionHours = Math.round(avgCompletionMs / (1000 * 60 * 60));

    // Employee utilization
    const employees = users.filter((u) => u.role === "employee");
    const employeeStats = await Promise.all(employees.map(async (emp) => {
      const empTasks = tasks.filter((t) => t.assigneeId === emp._id);
      const empDone = empTasks.filter((t) => isFinished(t.status)).length;
      const empTimeEntries = (
        await ctx.db
          .query("timeEntries")
          .withIndex("by_user", (q) => q.eq("userId", emp._id))
          .collect()
      ).filter((te) => !hiddenTaskIds.has(te.taskId));
      const totalTrackedMinutes = empTimeEntries.reduce(
        (sum, te) => sum + (te.durationMinutes ?? 0),
        0
      );
      const estimatedMinutes = empTasks.reduce(
        (sum, t) => sum + (t.durationMinutes ?? 0),
        0
      );
      return {
        _id: emp._id,
        name: emp.name ?? emp.email ?? "Unknown",
        totalTasks: empTasks.length,
        doneTasks: empDone,
        trackedHours: Math.round(totalTrackedMinutes / 60 * 10) / 10,
        estimatedHours: Math.round(estimatedMinutes / 60 * 10) / 10,
      };
    }));

    // Weekly velocity (tasks completed per week, last 8 weeks)
    const now = Date.now();
    const weeklyVelocity: { week: string; count: number }[] = [];
    for (let i = 7; i >= 0; i--) {
      const weekStart = now - (i + 1) * 7 * 24 * 60 * 60 * 1000;
      const weekEnd = now - i * 7 * 24 * 60 * 60 * 1000;
      const count = doneTasks.filter(
        (t) => t.completedAt && t.completedAt >= weekStart && t.completedAt < weekEnd
      ).length;
      const label = new Date(weekEnd).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        timeZone: "Asia/Kolkata",
      });
      weeklyVelocity.push({ week: label, count });
    }

    // Recent activity (last 20), on briefs the viewer may open (or that are gone, as before).
    const shownBriefIds = new Set<string>(briefs.map((b) => b._id));
    const allBriefIds = new Set<string>(allBriefs.map((b) => b._id));
    const recentActivity = activityLog
      .filter((log) => shownBriefIds.has(log.briefId) || !allBriefIds.has(log.briefId))
      .sort((a, b) => b.timestamp - a.timestamp || a._creationTime - b._creationTime)
      .slice(0, 20)
      .map((log) => {
        const actUser = users.find((u) => u._id === log.userId);
        const brief = briefs.find((b) => b._id === log.briefId);
        return {
          ...log,
          userName: actUser?.name ?? actUser?.email ?? "Unknown",
          briefTitle: brief?.title ?? "Unknown",
        };
      });

    return {
      totalBriefs: briefs.length,
      totalTasks: tasks.length,
      totalUsers: users.length,
      totalTeams: teams.length,
      totalBrands: brands.filter((b) => !b.onHold).length,
      briefsByStatus,
      tasksByStatus,
      overdueTasks: overdueTasks.length,
      avgCompletionHours,
      employeeStats,
      weeklyVelocity,
      recentActivity,
    };
  },
});
