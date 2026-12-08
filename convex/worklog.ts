import { getAuthUserId } from "./lib/internalAuth";
import { query } from "./_generated/server";
import { v } from "convex/values";
import { Doc, Id } from "./_generated/dataModel";
import { openableTasks } from "./lib/openableTasks";
import { isFinished } from "./lib/taskDone";

export const getEmployeeWorkLog = query({
  args: { date: v.string() }, // "YYYY-MM-DD"
  handler: async (ctx, { date }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin") return null;

    const allUsers = await ctx.db.query("users").collect();
    // Include ALL staff (employees, admins, super admins) — not just employees. Client logins are not staff.
    const employees = allUsers.filter((u) => u.role !== "client" && (u.name || u.email));

    // IST calendar day; the Convex runtime is UTC.
    const dayStart = new Date(date + "T00:00:00+05:30").getTime();
    const dayEnd = new Date(date + "T23:59:59.999+05:30").getTime();

    // Only the chosen day's activity. Reading the whole log (thousands of
    // rows, every event ever) took 8-16s and re-ran on every status change.
    const dayActivity = await ctx.db
      .query("activityLog")
      .withIndex("by_time", (q) => q.gte("timestamp", dayStart).lte("timestamp", dayEnd))
      .collect();
    // Same for time entries and tasks: only the day's, not every one ever made.
    // Put back in table order (as a full read returns them), which sets the list order below.
    const byCreation = <T extends { _creationTime: number }>(rows: T[]) =>
      rows.sort((a, b) => a._creationTime - b._creationTime);
    const allTimeEntries = byCreation(
      await ctx.db
        .query("timeEntries")
        .withIndex("by_started", (q) => q.gte("startedAt", dayStart).lte("startedAt", dayEnd))
        .collect()
    );
    const dueToday = byCreation(
      await ctx.db
        .query("tasks")
        .withIndex("by_deadline", (q) => q.gte("deadline", dayStart).lte("deadline", dayEnd))
        .collect()
    );
    const doneToday = byCreation(
      await ctx.db
        .query("tasks")
        .withIndex("by_completed", (q) => q.gte("completedAt", dayStart).lte("completedAt", dayEnd))
        .collect()
    );
    // Work submitted that day: a submission writes no activity row of its own.
    const daySubmissions = await ctx.db
      .query("deliverables")
      .withIndex("by_creation_time", (q) => q.gte("_creationTime", dayStart).lte("_creationTime", dayEnd))
      .collect();
    const taskById = new Map<string, Doc<"tasks">>([...dueToday, ...doneToday].map((t) => [t._id, t]));
    const otherIds = new Set<Id<"tasks">>([
      ...allTimeEntries.map((te) => te.taskId),
      ...daySubmissions.map((d) => d.taskId),
      ...dayActivity.flatMap((al) => (al.taskId ? [al.taskId] : [])),
    ]);
    for (const id of otherIds) {
      if (taskById.has(id)) continue;
      const task = await ctx.db.get(id);
      if (task) taskById.set(id, task);
    }
    // Only tasks from briefs the viewer may open; every list and count below goes through taskById.
    const openable = new Set<string>((await openableTasks(ctx, user, [...taskById.values()])).map((t) => t._id));
    for (const id of [...taskById.keys()]) if (!openable.has(id)) taskById.delete(id);
    const briefCache = new Map<string, Doc<"briefs"> | null>();
    const getBrief = async (id: Id<"briefs">) => {
      if (!briefCache.has(id)) briefCache.set(id, await ctx.db.get(id));
      return briefCache.get(id);
    };

    const employeeWorkLogs = await Promise.all(employees.map(async (emp) => {
      const taskIds = new Set<string>();
      const own = (t: Doc<"tasks">) => t.assigneeId === emp._id && taskById.has(t._id);

      // Tasks with deadline on this date
      const tasksWithDeadline = dueToday.filter(own);
      tasksWithDeadline.forEach((t) => taskIds.add(t._id));

      // Tasks with time entries on this date
      const timeEntriesForDay = allTimeEntries.filter((te) => {
        if (te.userId !== emp._id) return false;
        return te.startedAt >= dayStart && te.startedAt <= dayEnd;
      });
      timeEntriesForDay.forEach((te) => taskIds.add(te.taskId));

      // Tasks with activity (status changes) on this date. Only their own
      // tasks: creating or approving someone else's task isn't their work.
      for (const al of dayActivity) {
        const task = al.taskId ? taskById.get(al.taskId) : undefined;
        if (al.userId === emp._id && task && own(task)) taskIds.add(task._id);
      }

      // Tasks they submitted work on this date
      for (const d of daySubmissions) {
        if (d.submittedBy === emp._id && taskById.has(d.taskId)) taskIds.add(d.taskId);
      }

      // Tasks completed on this date
      const completedToday = doneToday.filter(own);
      completedToday.forEach((t) => taskIds.add(t._id));

      const tasks = (await Promise.all([...taskIds]
        .map(async (id) => {
          const task = taskById.get(id);
          if (!task) return null;
          const brief = await getBrief(task.briefId);
          const timeSpent = timeEntriesForDay
            .filter((te) => te.taskId === id)
            .reduce((sum, te) => sum + (te.durationMinutes ?? 0), 0);
          return {
            _id: task._id,
            title: task.title,
            status: task.status,
            duration: task.duration ?? "-",
            briefTitle: brief?.title ?? "Unknown",
            briefId: task.briefId,
            timeSpentMinutes: timeSpent,
            deadline: task.deadline,
            changesCount: task.changesCount ?? 0,
          };
        }))).filter(Boolean);

      return {
        user: {
          _id: emp._id,
          name: emp.name,
          email: emp.email,
          role: emp.role,
          avatarUrl: emp.avatarUrl,
          isSuperAdmin: emp.isSuperAdmin,
          designation: emp.designation,
        },
        tasks,
        totalTasks: tasks.length,
        // Completed = their own tasks finished that day, not anything done
        // that merely appears in their list.
        completedTasks: completedToday.length,
      };
    }));

    // Only show employees with tasks
    const withTasks = employeeWorkLogs.filter((e) => e.totalTasks > 0);
    const allEmployeeLogs = employeeWorkLogs;

    return {
      date,
      employees: allEmployeeLogs,
      employeesWithTasks: withTasks,
      summary: {
        totalEmployees: allEmployeeLogs.length,
        employeesActive: withTasks.length,
        totalTasks: withTasks.reduce((s, e) => s + e.totalTasks, 0),
        completedTasks: withTasks.reduce((s, e) => s + e.completedTasks, 0),
      },
    };
  },
});

// Briefs on hold are left out of manifests and load: their tasks can't be
// worked on, so paused work leaves team members' views until it resumes.
export const getTaskManifest = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin") return null;

    const allUsers = await ctx.db.query("users").collect();
    const allTasks = await ctx.db.query("tasks").collect();
    const allBriefs = await ctx.db.query("briefs").collect();
    const allBrands = await ctx.db.query("brands").collect();

    const activeBriefs = allBriefs.filter(
      (b) => !["archived", "completed", "on_hold"].includes(b.status)
    );
    // Only tasks from briefs the viewer may open, for the lists and the totals alike.
    const shownTasks = await openableTasks(ctx, user, allTasks);

    // Include ALL staff, not just employees. Client logins are not staff.
    const employees = allUsers.filter((u) => u.role !== "client" && (u.name || u.email));

    return employees.map((emp) => {
      const empTasks = shownTasks.filter((t) => t.assigneeId === emp._id);
      const briefIds = [...new Set(empTasks.map((t) => t.briefId))];
      const empBriefs = briefIds
        .map((bid) => {
          const brief = activeBriefs.find((b) => b._id === bid);
          if (!brief) return null;
          const brand = brief.brandId
            ? allBrands.find((br) => br._id === brief.brandId)
            : null;
          const tasksInBrief = empTasks.filter((t) => t.briefId === bid);
          const doneTasks = tasksInBrief.filter((t) => isFinished(t.status)).length;
          return {
            briefId: brief._id,
            briefTitle: brief.title,
            briefType: brief.briefType,
            brandName: brand?.name ?? "No Brand",
            brandColor: brand?.color ?? "#6b7280",
            totalTasks: tasksInBrief.length,
            doneTasks,
            status: brief.status,
          };
        })
        .filter(Boolean);

      return {
        user: {
          _id: emp._id,
          name: emp.name,
          email: emp.email,
          role: emp.role,
          avatarUrl: emp.avatarUrl,
          isSuperAdmin: emp.isSuperAdmin,
          designation: emp.designation,
        },
        briefs: empBriefs,
        totalTasks: empTasks.length,
        completedTasks: empTasks.filter((t) => isFinished(t.status)).length,
      };
    }).filter((e) => e.briefs.length > 0);
  },
});

export const getTeamMemberTasks = query({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId: targetUserId }) => {
    const callerId = await getAuthUserId(ctx);
    if (!callerId) return null;
    const caller = await ctx.db.get(callerId);
    if (!caller || caller.role !== "admin") return null;

    const targetUser = await ctx.db.get(targetUserId);
    if (!targetUser) return null;

    const allTasks = await ctx.db
      .query("tasks")
      .withIndex("by_assignee", (q) => q.eq("assigneeId", targetUserId))
      .collect();
    const allBriefs = await ctx.db.query("briefs").collect();
    const allUsers = await ctx.db.query("users").collect();
    const allBrands = await ctx.db.query("brands").collect();

    const activeBriefs = allBriefs.filter(
      (b) => !["archived", "completed", "on_hold"].includes(b.status)
    );
    const activeBriefIds = new Set(activeBriefs.map((b) => b._id));

    // Only tasks from briefs the caller may open (getTeamLoadView counts the same).
    const activeTasks = await openableTasks(
      ctx,
      caller,
      allTasks.filter((t) => activeBriefIds.has(t.briefId) && !isFinished(t.status))
    );

    // Tasks this member delegated to others that they must supervise:
    // pending / in-progress / review, in a live brief (not on hold, completed
    // or archived), the same set the Team Load badge counts.
    const OPEN = new Set(["pending", "in-progress", "review"]);
    const delegated = await ctx.db
      .query("tasks")
      .withIndex("by_assigned_by", (q) => q.eq("assignedBy", targetUserId))
      .collect();
    const supervising = (
      await openableTasks(
        ctx,
        caller,
        delegated.filter(
          (t) =>
            t.assigneeId !== targetUserId &&
            OPEN.has(t.status) &&
            activeBriefIds.has(t.briefId)
        )
      )
    )
      .map((t) => {
        const brief = allBriefs.find((b) => b._id === t.briefId);
        const brand = brief?.brandId
          ? allBrands.find((br) => br._id === brief.brandId)
          : null;
        const assignee = allUsers.find((u) => u._id === t.assigneeId);
        return {
          _id: t._id,
          title: t.title,
          status: t.status,
          assigneeName: assignee?.name ?? assignee?.email ?? "Unknown",
          brandName: brand?.name ?? "No Brand",
          brandColor: brand?.color ?? "#6b7280",
          deadline: t.deadline ?? null,
        };
      })
      .sort((a, b) => {
        const rank = (s: string) =>
          s === "review" ? 0 : s === "in-progress" ? 1 : 2;
        return rank(a.status) - rank(b.status);
      });

    // Content-calendar entries live on a month sheet. Clicking one from here
    // must land on that month, so ship its postDate — a sub-task (Copy/Design
    // child) inherits the date from its parent entry.
    const parentIds = [
      ...new Set(
        activeTasks
          .map((t) => t.parentTaskId)
          .filter((id): id is Id<"tasks"> => id !== undefined)
      ),
    ];
    const parents = await Promise.all(parentIds.map((id) => ctx.db.get(id)));
    const parentPostDate = new Map(
      parents.filter((p) => p !== null).map((p) => [p!._id, p!.postDate ?? null])
    );

    return {
      user: {
        _id: targetUser._id,
        name: targetUser.name,
        email: targetUser.email,
        designation: targetUser.designation,
        avatarUrl: targetUser.avatarUrl,
      },
      supervising,
      tasks: activeTasks.map((t) => {
        const brief = activeBriefs.find((b) => b._id === t.briefId);
        const brand = brief?.brandId ? allBrands.find((br) => br._id === brief.brandId) : null;
        const assignedByUser = allUsers.find((u) => u._id === t.assignedBy);
        return {
          _id: t._id,
          title: t.title,
          status: t.status,
          duration: t.duration,
          briefTitle: brief?.title ?? "Unknown",
          briefId: t.briefId,
          briefType: brief?.briefType ?? null,
          postDate:
            t.postDate ??
            (t.parentTaskId ? (parentPostDate.get(t.parentTaskId) ?? null) : null),
          brandName: brand?.name ?? "-",
          assignedByName: assignedByUser?.name ?? assignedByUser?.email ?? "Unknown",
          deadline: t.deadline,
          createdAt: t._creationTime,
          assignedAt: t.assignedAt ?? t._creationTime ?? null,
          submittedForReviewAt: t.submittedForReviewAt ?? null,
          completedAt: t.completedAt ?? null,
        };
      }),
    };
  },
});

export const getTeamLoadView = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin") return null;

    const teams = await ctx.db.query("teams").collect();
    const userTeams = await ctx.db.query("userTeams").collect();
    const allUsers = await ctx.db.query("users").collect();
    const allBriefs = await ctx.db.query("briefs").collect();

    const activeBriefs = allBriefs.filter(
      (b) => !["archived", "completed", "on_hold"].includes(b.status)
    );
    // Open work only: a finished task is not load, and the member panel
    // (getTeamMemberTasks) lists the same set, so the row and panel agree.
    // Read brief by brief: closed briefs hold most tasks and none of them count.
    // Only tasks from briefs the viewer may open, as the member panel lists them.
    const activeTasks = await openableTasks(
      ctx,
      user,
      (
        await Promise.all(
          activeBriefs.map((b) =>
            ctx.db.query("tasks").withIndex("by_brief", (q) => q.eq("briefId", b._id)).collect()
          )
        )
      )
        .flat()
        .filter((t) => !isFinished(t.status))
    );

    return teams.map((team) => {
      const memberLinks = userTeams.filter((ut) => ut.teamId === team._id);
      const memberIds = memberLinks.map((ml) => ml.userId);
      const members = memberIds
        .map((mid) => {
          const u = allUsers.find((usr) => usr._id === mid);
          if (!u) return null;
          const memberTasks = activeTasks.filter((t) => t.assigneeId === mid);
          const supervisingCount = activeTasks.filter(
            (t) =>
              t.assignedBy === mid &&
              t.assigneeId !== mid &&
              (t.status === "pending" ||
                t.status === "in-progress" ||
                t.status === "review")
          ).length;
          return {
            _id: u._id,
            name: u.name,
            email: u.email,
            role: u.role,
            taskCount: memberTasks.length,
            supervisingCount,
            pendingTasks: memberTasks.filter((t) => t.status === "pending").length,
            inProgressTasks: memberTasks.filter((t) => t.status === "in-progress").length,
            reviewTasks: memberTasks.filter((t) => t.status === "review").length,
          };
        })
        .filter(Boolean);

      const teamTasks = activeTasks.filter((t) =>
        memberIds.includes(t.assigneeId)
      );

      const loadLevel =
        teamTasks.length === 0
          ? "idle"
          : teamTasks.length / Math.max(members.length, 1) > 8
            ? "heavy"
            : teamTasks.length / Math.max(members.length, 1) > 4
              ? "moderate"
              : "light";

      return {
        team: {
          _id: team._id,
          name: team.name,
          color: team.color,
        },
        members,
        totalTasks: teamTasks.length,
        statusCounts: {
          pending: teamTasks.filter((t) => t.status === "pending").length,
          "in-progress": teamTasks.filter((t) => t.status === "in-progress").length,
          review: teamTasks.filter((t) => t.status === "review").length,
          "on-hold": teamTasks.filter((t) => t.status === "on-hold").length,
        },
        loadLevel,
      };
    });
  },
});

export const getEmployeeHistory = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;

    const allTasks = await ctx.db
      .query("tasks")
      .withIndex("by_assignee", (q) => q.eq("assigneeId", userId))
      .collect();
    if (allTasks.length === 0) return [];

    const briefIds = [...new Set(allTasks.map((t) => t.briefId))];
    const briefs = (await Promise.all(briefIds.map((id) => ctx.db.get(id)))).filter(Boolean);

    const brandIds = [...new Set(briefs.map((b) => b!.brandId).filter(Boolean))] as Id<"brands">[];
    const brands = (await Promise.all(brandIds.map((id) => ctx.db.get(id)))).filter(Boolean);

    const deliverables = await ctx.db
      .query("deliverables")
      .withIndex("by_submittedBy", (q) => q.eq("submittedBy", userId))
      .collect();

    const deliverablesByTask = new Map<string, typeof deliverables>();
    for (const d of deliverables) {
      const key = d.taskId as string;
      if (!deliverablesByTask.has(key)) deliverablesByTask.set(key, []);
      deliverablesByTask.get(key)!.push(d);
    }

    const brandMap = new Map(brands.map((b) => [b!._id, b!]));
    const briefMap = new Map(briefs.map((b) => [b!._id, b!]));

    type BrandGroup = {
      brand: { _id: string; name: string; color: string };
      briefs: {
        _id: string;
        title: string;
        status: string;
        briefType?: string;
        tasks: {
          _id: string;
          title: string;
          status: string;
          duration: string;
          deliverables: {
            _id: string;
            message: string;
            status?: string;
            submittedAt: number;
            fileNames?: string[];
          }[];
        }[];
      }[];
    };

    const brandGroups = new Map<string, BrandGroup>();

    for (const task of allTasks) {
      const brief = briefMap.get(task.briefId);
      if (!brief) continue;

      const brandId = brief.brandId ? (brief.brandId as string) : "__no_brand__";
      const brand = brief.brandId ? brandMap.get(brief.brandId) : null;
      // A held brand's unfinished work is paused, not owed: keep it out of
      // the tracker. Its done tasks stay as real history.
      // Same for a brief that is itself on hold.
      if ((brand?.onHold || brief.status === "on_hold") && !isFinished(task.status)) continue;

      if (!brandGroups.has(brandId)) {
        brandGroups.set(brandId, {
          brand: {
            _id: brandId,
            name: brand?.name ?? "No Brand",
            color: brand?.color ?? "#6b7280",
          },
          briefs: [],
        });
      }

      const group = brandGroups.get(brandId)!;
      let briefEntry = group.briefs.find((b) => b._id === (brief._id as string));
      if (!briefEntry) {
        briefEntry = {
          _id: brief._id as string,
          title: brief.title,
          status: brief.status,
          briefType: brief.briefType,
          tasks: [],
        };
        group.briefs.push(briefEntry);
      }

      const taskDeliverables = deliverablesByTask.get(task._id as string) ?? [];
      briefEntry.tasks.push({
        _id: task._id as string,
        title: task.title,
        status: task.status,
        duration: task.duration ?? "-",
        deliverables: taskDeliverables.map((d) => ({
          _id: d._id as string,
          message: d.message,
          status: d.status,
          submittedAt: d.submittedAt,
          fileNames: d.fileNames,
        })),
      });
    }

    return [...brandGroups.values()];
  },
});
