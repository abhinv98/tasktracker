import { internalMutation } from "./_generated/server";
import { openBriefsAndTasks } from "./lib/openBriefs";

export const checkDeadlines = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const in24h = now + 24 * 60 * 60 * 1000;

    // Only briefs that are not completed or archived can need a reminder, so
    // read those and their tasks instead of both whole tables. Sorted back to
    // creation order so notifications are written in the same order as before.
    const open = await openBriefsAndTasks(ctx, () => true);
    const byCreation = (a: { _creationTime: number }, b: { _creationTime: number }) =>
      a._creationTime - b._creationTime;
    const openBriefs = open.briefs.sort(byCreation);
    const briefById = new Map(openBriefs.map((b) => [b._id, b]));

    // Check task deadlines
    const tasks = open.tasks.sort(byCreation);
    for (const task of tasks) {
      // Overdue applies to pending / in-progress / on-hold only, and not to
      // tasks inside completed or archived briefs (see STATUSES.txt). A brief
      // on hold is paused: no "due soon" or "overdue" nudges until it resumes.
      if (!task.deadline || task.status === "done" || task.status === "review" || task.status === "client-approved") continue;
      const brief = briefById.get(task.briefId);
      if (!brief || ["completed", "archived", "on_hold"].includes(brief.status)) continue;

      // 24h reminder
      if (task.deadline > now && task.deadline <= in24h) {
        // Once per deadline: the window is 24h long and the cron runs hourly, so look back the whole 24h.
        const recentNotifs = await ctx.db
          .query("notifications")
          .withIndex("by_task", (q) =>
            q
              .eq("taskId", task._id)
              .eq("recipientId", task.assigneeId)
              .gt("createdAt", now - 24 * 60 * 60 * 1000)
          )
          .collect();
        const alreadySent = recentNotifs.some((n) => n.type === "deadline_reminder");
        if (!alreadySent) {
          await ctx.db.insert("notifications", {
            recipientId: task.assigneeId,
            type: "deadline_reminder",
            title: "Task deadline approaching",
            message: `"${task.title}" is due in less than 24 hours`,
            briefId: task.briefId,
            taskId: task._id,
            triggeredBy: task.assignedBy,
            read: false,
            createdAt: now,
          });
        }
      }

      // Overdue - notify the manager, assignor, and team lead
      if (task.deadline < now) {
        const recipientIds = new Set<string>();

        if (brief?.assignedManagerId) recipientIds.add(brief.assignedManagerId);
        if (task.assignedBy) recipientIds.add(task.assignedBy);

        // For helper tasks, also notify team lead
        if (task.isHelper) {
          const assigneeTeams = await ctx.db
            .query("userTeams")
            .withIndex("by_user", (q) => q.eq("userId", task.assigneeId))
            .collect();
          for (const ut of assigneeTeams) {
            const team = await ctx.db.get(ut.teamId);
            if (team && "leadId" in team && team.leadId) {
              recipientIds.add(team.leadId as string);
            }
          }
        }

        // Also notify the assignee
        recipientIds.add(task.assigneeId);

        for (const recipientId of recipientIds) {
          const recentNotifs = await ctx.db
            .query("notifications")
            .withIndex("by_task", (q) =>
              q
                .eq("taskId", task._id)
                .eq("recipientId", recipientId as any)
                .gt("createdAt", now - 24 * 60 * 60 * 1000)
            )
            .collect();
          // Only an earlier overdue notice counts: the assignee's "due in 24 hours" one shares the type.
          const alreadySent = recentNotifs.some((n) => n.type === "deadline_reminder" && n.title === "Task overdue");
          if (!alreadySent) {
            await ctx.db.insert("notifications", {
              recipientId: recipientId as any,
              type: "deadline_reminder",
              title: "Task overdue",
              message: `"${task.title}" is past its deadline`,
              briefId: task.briefId,
              taskId: task._id,
              triggeredBy: task.assigneeId,
              read: false,
              createdAt: now,
            });
          }
        }
      }
    }

    // Check brief deadlines - notify brand managers + super admins only
    const briefs = openBriefs;
    const allUsers = await ctx.db.query("users").collect();
    const superAdmins = allUsers.filter((u) => u.isSuperAdmin === true);
    const allBrandManagers = await ctx.db.query("brandManagers").collect();

    for (const brief of briefs) {
      if (
        !brief.deadline ||
        brief.status === "completed" ||
        brief.status === "archived" ||
        // Paused, as its tasks are above.
        brief.status === "on_hold"
      )
        continue;

      if (brief.deadline < now) {
        // Find recipients: brand managers for this brief's brand + super admins
        const recipientIds = new Set<string>();
        for (const sa of superAdmins) recipientIds.add(sa._id);
        if (brief.brandId) {
          for (const bm of allBrandManagers) {
            if (bm.brandId === brief.brandId) recipientIds.add(bm.managerId);
          }
        }
        if (brief.assignedManagerId) recipientIds.add(brief.assignedManagerId);

        for (const recipientId of recipientIds) {
          const recentNotifs = await ctx.db
            .query("notifications")
            .withIndex("by_brief", (q) =>
              q
                .eq("briefId", brief._id)
                .eq("recipientId", recipientId as any)
                .gt("createdAt", now - 24 * 60 * 60 * 1000)
            )
            .collect();
          const alreadySent = recentNotifs.some(
            (n) => n.type === "deadline_reminder" && !n.taskId
          );
          if (!alreadySent) {
            await ctx.db.insert("notifications", {
              recipientId: recipientId as any,
              type: "deadline_reminder",
              title: "Brief overdue",
              message: `Brief "${brief.title}" has passed its deadline`,
              briefId: brief._id,
              triggeredBy: brief.createdBy,
              read: false,
              createdAt: now,
            });
          }
        }
      }
    }
  },
});
