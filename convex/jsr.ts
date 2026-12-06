import { getAuthUserId } from "./lib/internalAuth";
import { mutation, query, type MutationCtx } from "./_generated/server";
import { v } from "convex/values";
import {
  applyClientApproval,
  applyClientChangesRequested,
  applyClientDenial,
} from "./lib/clientReview";
import {
  getOrCreateCalendarBrief,
  ensureSheetForMonth,
} from "./contentCalendar";
import type { Id } from "./_generated/dataModel";
import { cascadeDeleteTask } from "./lib/cascadeDeleteTask";
import { reopenBriefForNewTask } from "./lib/syncBriefStatus";
import { normalizeDeadlineToEndOfDay } from "./lib/endOfDay";
import { managesBrand, requireAdmin, requireBrandManager } from "./lib/guards";
import { recomputeBriefDeadline } from "./lib/recomputeBriefDeadline";
import { tagForOversight } from "./lib/tagForOversight";
import { stopTaskTimers } from "./lib/stopTaskTimers";

/** Newest first; equal timestamps keep creation order (what a stable sort of
 *  the whole table gave). Mirrored in scripts/clientPortalScans.check.ts. */
function newestActivity<T extends { timestamp: number; _creationTime: number }>(
  rows: T[],
  n: number
): T[] {
  return [...rows]
    .sort((a, b) => b.timestamp - a.timestamp || a._creationTime - b._creationTime)
    .slice(0, n);
}

/** What is put in front of a brand's client is for that brand's own managers and super admins.
 *  A task in a brief with no brand stays open to any brand manager, as sendToClient. */
async function requireTaskBrandManager(ctx: MutationCtx, taskId: Id<"tasks">) {
  const task = await ctx.db.get(taskId);
  if (!task) throw new Error("Task not found");
  const brandId = (await ctx.db.get(task.briefId))?.brandId;
  return brandId ? await requireBrandManager(ctx, brandId) : await requireAdmin(ctx);
}

function generateToken(): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  let token = "";
  for (let i = 0; i < 24; i++) {
    token += chars[Math.floor(Math.random() * chars.length)];
  }
  return token;
}

export const generateJsrLink = mutation({
  args: {
    brandId: v.id("brands"),
    label: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    // The link lets its holder approve work as the client, so it is for the brand's own managers.
    const { _id: userId } = await requireBrandManager(ctx, args.brandId);

    const token = generateToken();
    return await ctx.db.insert("jsrLinks", {
      brandId: args.brandId,
      token,
      createdBy: userId,
      createdAt: Date.now(),
      isActive: true,
      label: args.label,
    });
  },
});

export const listJsrLinks = query({
  args: { brandId: v.id("brands") },
  handler: async (ctx, { brandId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin" || !(await managesBrand(ctx, user, brandId))) return [];

    return await ctx.db
      .query("jsrLinks")
      .withIndex("by_brand", (q) => q.eq("brandId", brandId))
      .collect();
  },
});

export const updateJsrHiddenSections = mutation({
  args: {
    brandId: v.id("brands"),
    hiddenSections: v.array(v.string()),
  },
  handler: async (ctx, { brandId, hiddenSections }) => {
    await requireBrandManager(ctx, brandId);

    const activeLinks = await ctx.db
      .query("jsrLinks")
      .withIndex("by_brand", (q) => q.eq("brandId", brandId))
      .filter((q) => q.eq(q.field("isActive"), true))
      .collect();

    for (const link of activeLinks) {
      await ctx.db.patch(link._id, { hiddenSections });
    }
  },
});

export const updateJsrCalendarMonth = mutation({
  args: {
    brandId: v.id("brands"),
    calendarMonth: v.string(),
  },
  handler: async (ctx, { brandId, calendarMonth }) => {
    await requireBrandManager(ctx, brandId);

    const activeLinks = await ctx.db
      .query("jsrLinks")
      .withIndex("by_brand", (q) => q.eq("brandId", brandId))
      .filter((q) => q.eq(q.field("isActive"), true))
      .collect();

    for (const link of activeLinks) {
      await ctx.db.patch(link._id, { calendarMonth: calendarMonth || undefined });
    }
  },
});

export const deactivateJsrLink = mutation({
  args: {
    jsrLinkId: v.id("jsrLinks"),
    deleteTasks: v.optional(v.boolean()),
  },
  handler: async (ctx, { jsrLinkId, deleteTasks }) => {
    const jsrLink = await ctx.db.get(jsrLinkId);
    if (!jsrLink) throw new Error("This link no longer exists");
    await requireBrandManager(ctx, jsrLink.brandId);

    await ctx.db.patch(jsrLinkId, { isActive: false });

    // Portal Messages and remark threads share these tables with the brand's
    // client portal, which keeps its history while deactivated. Only purge
    // when the brand has no portal at all.
    const anyPortal = jsrLink
      ? await ctx.db
          .query("clientPortals")
          .withIndex("by_brand_active", (q) => q.eq("brandId", jsrLink.brandId))
          .first()
      : null;

    if (!anyPortal) {
      const jsrMessages = await ctx.db
        .query("jsrMessages")
        .withIndex("by_jsr_link", (q) => q.eq("jsrLinkId", jsrLinkId))
        .collect();
      for (const msg of jsrMessages) {
        await ctx.db.delete(msg._id);
      }
    }

    if (jsrLink) {
      const otherActiveLinks = await ctx.db
        .query("jsrLinks")
        .withIndex("by_brand", (q) => q.eq("brandId", jsrLink.brandId))
        .filter((q) => q.and(q.eq(q.field("isActive"), true), q.neq(q.field("_id"), jsrLinkId)))
        .collect();
      if (otherActiveLinks.length === 0 && !anyPortal) {
        const jsrRemarks = await ctx.db
          .query("jsrRemarks")
          .withIndex("by_brand", (q) => q.eq("brandId", jsrLink.brandId))
          .collect();
        for (const remark of jsrRemarks) {
          await ctx.db.delete(remark._id);
        }
      }
    }

    if (deleteTasks) {
      const clientTasks = await ctx.db
        .query("jsrClientTasks")
        .withIndex("by_jsr_link", (q) => q.eq("jsrLinkId", jsrLinkId))
        .collect();

      for (const ct of clientTasks) {
        if (ct.linkedTaskId) {
          const realTask = await ctx.db.get(ct.linkedTaskId);
          if (realTask) {
            await cascadeDeleteTask(ctx, ct.linkedTaskId);
          }
        }
        await ctx.db.delete(ct._id);
      }
    }
  },
});

// Public query - no auth required, validated by token
export const getJsrByToken = query({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const jsrLinks = await ctx.db
      .query("jsrLinks")
      .withIndex("by_token", (q) => q.eq("token", token))
      .collect();
    const jsrLink = jsrLinks[0];
    // Intake links share this table but only grant request submission.
    if (!jsrLink || !jsrLink.isActive || jsrLink.linkType === "intake") return null;

    const brand = await ctx.db.get(jsrLink.brandId);
    if (!brand) return null;

    const brandBriefs = (
      await ctx.db
        .query("briefs")
        .withIndex("by_brand", (q) => q.eq("brandId", jsrLink.brandId))
        .collect()
    ).filter((b) => b.status !== "archived");

    // Creation order, as the old whole-table scan returned them.
    const internalTasks = (
      await Promise.all(
        brandBriefs.map((b) =>
          ctx.db
            .query("tasks")
            .withIndex("by_brief", (q) => q.eq("briefId", b._id))
            .collect()
        )
      )
    )
      .flat()
      .sort((a, b) => a._creationTime - b._creationTime);

    // Split tasks: regular tasks vs content calendar tasks
    const ccBriefIds = new Set(
      brandBriefs.filter((b) => b.briefType === "content_calendar").map((b) => b._id)
    );
    const regularTasks = internalTasks.filter((t) => !ccBriefIds.has(t.briefId));
    const calendarTasks = internalTasks.filter(
      (t) => ccBriefIds.has(t.briefId) && !t.parentTaskId && !t.stagedAt
    );

    // Cumulative deadline = latest deadline among ALL internal tasks
    const taskDeadlines = internalTasks
      .map((t) => t.deadline)
      .filter((d): d is number => d !== undefined);
    const internalDeadline =
      taskDeadlines.length > 0 ? Math.max(...taskDeadlines) : null;

    const internalSummary = {
      total: internalTasks.length,
      pending: internalTasks.filter((t) => t.status === "pending").length,
      inProgress: internalTasks.filter((t) => t.status === "in-progress").length,
      review: internalTasks.filter((t) => t.status === "review").length,
      done: internalTasks.filter((t) => t.status === "done").length,
      internalDeadline,
    };

    // Fetch deliverables and remarks for completed tasks
    const allRemarks = await ctx.db
      .query("jsrRemarks")
      .withIndex("by_brand", (q) => q.eq("brandId", jsrLink.brandId))
      .collect();

    const taskDeliverableMap: Record<string, any[]> = {};
    for (const t of internalTasks) {
      if (t.status !== "done") continue;
      const dels = await ctx.db
        .query("deliverables")
        .withIndex("by_task", (q) => q.eq("taskId", t._id))
        .collect();
      if (dels.length === 0) continue;
      taskDeliverableMap[t._id] = await Promise.all(
        dels.map(async (d) => {
          let files: { name: string; url: string }[] = [];
          if (d.fileIds && d.fileIds.length > 0) {
            files = (
              await Promise.all(
                d.fileIds.map(async (fileId, idx) => {
                  const url = await ctx.storage.getUrl(fileId);
                  return { name: d.fileNames?.[idx] ?? "file", url: url ?? "" };
                })
              )
            ).filter((f) => f.url);
          }
          if (d.r2FileKeys && d.r2FileKeys.length > 0) {
            const r2Files = d.r2FileKeys.map((key, idx) => ({
              name: d.r2FileNames?.[idx] ?? "file",
              url: `/api/r2-file?key=${encodeURIComponent(key)}`,
            }));
            files = [...files, ...r2Files];
          }
          const remarks = allRemarks
            .filter((r) => r.deliverableId === d._id)
            .sort((a, b) => a.createdAt - b.createdAt)
            .map((r) => ({
              _id: r._id,
              senderType: r.senderType,
              senderName: r.senderName,
              content: r.content,
              createdAt: r.createdAt,
            }));
          return {
            _id: d._id,
            message: d.message,
            link: d.link,
            status: d.status,
            submittedAt: d.submittedAt,
            files,
            remarks,
          };
        })
      );
    }

    // Tasks grouped by brief for client view
    const briefGroups: Record<string, { briefTitle: string; briefStatus: string; tasks: { _id: string; title: string; status: string; deliverables?: any[] }[] }> = {};
    for (const t of regularTasks) {
      const brief = brandBriefs.find((b) => b._id === t.briefId);
      const key = t.briefId;
      if (!briefGroups[key]) {
        briefGroups[key] = {
          briefTitle: brief?.title ?? "Untitled",
          briefStatus: brief?.status ?? "active",
          tasks: [],
        };
      }
      briefGroups[key].tasks.push({
        _id: t._id,
        title: t.title,
        status: t.status,
        ...(taskDeliverableMap[t._id] ? { deliverables: taskDeliverableMap[t._id] } : {}),
      });
    }
    const tasksByBrief = Object.values(briefGroups);

    // Flat task list (for backward compat)
    const taskList = regularTasks.map((t) => {
      const brief = brandBriefs.find((b) => b._id === t.briefId);
      return { _id: t._id, title: t.title, status: t.status, briefTitle: brief?.title ?? "" };
    });

    // Content calendar entries — title, platform, postDate, status.
    // This token page is client-facing: curated post title wins over raw.
    const calendarList = calendarTasks.map((t) => ({
      _id: t._id,
      title: t.postTitle?.trim() ? t.postTitle : t.title,
      postDescription: t.postDescription ?? null,
      platform: t.platform ?? "",
      contentType: t.contentType ?? "",
      postDate: t.postDate ?? "",
      status: t.status,
    }));

    // Recent activity — last 5 status changes across brand briefs
    // Each brief's newest 6, widened to every row tied with its 6th timestamp
    // so the merged cut keeps the old tie-break (oldest row first).
    const perBriefActivity = await Promise.all(
      brandBriefs.map(async (b) => {
        const top = await ctx.db
          .query("activityLog")
          .withIndex("by_brief_time", (q) => q.eq("briefId", b._id))
          .order("desc")
          .take(6);
        if (top.length < 6) return top;
        return await ctx.db
          .query("activityLog")
          .withIndex("by_brief_time", (q) =>
            q.eq("briefId", b._id).gte("timestamp", top[5].timestamp)
          )
          .collect();
      })
    );
    const brandActivity = newestActivity(perBriefActivity.flat(), 6);

    const recentActivity = brandActivity.map((a) => {
      const brief = brandBriefs.find((b) => b._id === a.briefId);
      let label = a.action;
      if (a.action === "changed_status" && a.details) {
        try { const d = JSON.parse(a.details); label = `Status → ${d.status}`; } catch {}
      } else if (a.action === "created_task") {
        try { const d = JSON.parse(a.details!); label = `Task created: ${d.title}`; } catch { label = "Task created"; }
      } else if (a.action === "reassigned_task") {
        label = "Task reassigned";
      } else if (a.action === "updated_task") {
        label = "Task updated";
      } else if (a.action === "deleted_task") {
        label = "Task removed";
      }
      return {
        label,
        briefTitle: brief?.title ?? "",
        timestamp: a.timestamp,
      };
    });

    const lastUpdated = brandActivity.length > 0 ? brandActivity[0].timestamp : null;

    const overallDeadline = internalDeadline;

    // Messages
    const messages = await ctx.db
      .query("jsrMessages")
      .withIndex("by_brand", (q) => q.eq("brandId", jsrLink.brandId))
      .collect();
    const sortedMessages = messages
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((m) => ({
        _id: m._id,
        senderType: m.senderType,
        senderName: m.senderName,
        content: m.content,
        createdAt: m.createdAt,
      }));

    // Ecultify Requests: tasks flagged as needing client input
    const ecultifyRequests = internalTasks
      .filter((t) => t.clientFacing && t.needsClientInput)
      .map((t) => {
        const brief = brandBriefs.find((b) => b._id === t.briefId);
        return {
          _id: t._id,
          title: t.title,
          briefTitle: brief?.title ?? "",
          clientInputMessage: t.clientInputMessage ?? "",
          status: t.status,
        };
      });

    // Ready for Review: deliverables with clientStatus === "pending_client"
    const pendingClient = await ctx.db
      .query("deliverables")
      .withIndex("by_clientStatus", (q) => q.eq("clientStatus", "pending_client"))
      .collect();
    const readyForReview = await Promise.all(
      pendingClient
        .filter((d) => internalTasks.some((t) => t._id === d.taskId))
        .map(async (d) => {
          const task = internalTasks.find((t) => t._id === d.taskId);
          const brief = task ? brandBriefs.find((b) => b._id === task.briefId) : null;
          let files: { name: string; url: string }[] = [];
          if (d.fileIds && d.fileIds.length > 0) {
            files = (await Promise.all(
              d.fileIds.map(async (fileId, idx) => {
                const url = await ctx.storage.getUrl(fileId);
                return { name: d.fileNames?.[idx] ?? "file", url: url ?? "" };
              })
            )).filter((f) => f.url);
          }
          if (d.r2FileKeys && d.r2FileKeys.length > 0) {
            const r2Files = d.r2FileKeys.map((key, idx) => ({
              name: d.r2FileNames?.[idx] ?? "file",
              url: `/api/r2-file?key=${encodeURIComponent(key)}`,
            }));
            files = [...files, ...r2Files];
          }
          return {
            deliverableId: d._id,
            taskId: task?._id ?? "",
            taskTitle: task?.title ?? "",
            taskDescription: task?.description ?? "",
            briefTitle: brief?.title ?? "",
            message: d.message,
            link: d.link,
            files,
            sentToClientAt: d.sentToClientAt,
          };
        })
    );

    return {
      brand: {
        name: brand.name,
        color: brand.color,
        description: brand.description,
        logoUrl: brand.logoId ? await ctx.storage.getUrl(brand.logoId) : null,
      },
      internalSummary,
      tasksByBrief,
      taskList,
      calendarList,
      recentActivity,
      lastUpdated,
      overallDeadline,
      messages: sortedMessages,
      ecultifyRequests,
      readyForReview,
      hiddenSections: jsrLink.hiddenSections ?? [],
      calendarMonth: jsrLink.calendarMonth ?? "",
    };
  },
});

// Public mutation - no auth required, validated by token
export const addClientTask = mutation({
  args: {
    token: v.string(),
    title: v.string(),
    description: v.optional(v.string()),
    proposedDeadline: v.optional(v.number()),
    clientName: v.optional(v.string()),
    references: v.optional(
      v.array(
        v.object({
          kind: v.union(
            v.literal("image"),
            v.literal("document"),
            v.literal("video"),
            v.literal("link")
          ),
          name: v.optional(v.string()),
          url: v.optional(v.string()),
          fileKey: v.optional(v.string()),
          contentType: v.optional(v.string()),
        })
      )
    ),
  },
  handler: async (ctx, { token, ...taskData }) => {
    const jsrLinks = await ctx.db
      .query("jsrLinks")
      .withIndex("by_token", (q) => q.eq("token", token))
      .collect();
    const jsrLink = jsrLinks[0];
    if (!jsrLink || !jsrLink.isActive || !(await ctx.db.get(jsrLink.brandId)))
      throw new Error("Invalid or inactive intake link");

    const taskId = await ctx.db.insert("jsrClientTasks", {
      brandId: jsrLink.brandId,
      jsrLinkId: jsrLink._id,
      title: taskData.title,
      description: taskData.description,
      proposedDeadline: taskData.proposedDeadline,
      references: taskData.references,
      status: "pending_review",
      clientName: taskData.clientName,
      createdAt: Date.now(),
    });

    // Notify brand managers + super admins (not all admins)
    const brandManagers = await ctx.db
      .query("brandManagers")
      .withIndex("by_brand", (q) => q.eq("brandId", jsrLink.brandId))
      .collect();
    const allUsers = await ctx.db.query("users").collect();
    const superAdmins = allUsers.filter((u) => u.isSuperAdmin === true);
    const brand = await ctx.db.get(jsrLink.brandId);
    const brandName = brand?.name ?? "Unknown";

    const recipientIds = new Set<string>();
    for (const sa of superAdmins) recipientIds.add(sa._id);
    for (const bm of brandManagers) recipientIds.add(bm.managerId);

    // Use the JSR link creator as triggeredBy since there's no auth user
    for (const recipientId of recipientIds) {
      await ctx.db.insert("notifications", {
        recipientId: recipientId as any,
        type: "jsr_task_added",
        title: "New client request",
        message: `Client${taskData.clientName ? ` (${taskData.clientName})` : ""} added a task "${taskData.title}" for ${brandName}`,
        link: `/client-requests?open=${taskId}`,
        triggeredBy: jsrLink.createdBy,
        read: false,
        createdAt: Date.now(),
      });
    }

    return taskId;
  },
});

export const listClientTasks = query({
  args: { brandId: v.id("brands") },
  handler: async (ctx, { brandId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin" || !(await managesBrand(ctx, user, brandId))) return [];

    const tasks = await ctx.db
      .query("jsrClientTasks")
      .withIndex("by_brand", (q) => q.eq("brandId", brandId))
      .collect();

    const users = await ctx.db.query("users").collect();
    const result = [];
    for (const task of tasks) {
      let assigneeName: string | null = null;
      let assigneeId: string | null = null;
      if (task.linkedTaskId) {
        const realTask = await ctx.db.get(task.linkedTaskId);
        if (realTask) {
          assigneeId = realTask.assigneeId;
          const assignee = users.find((u) => u._id === realTask.assigneeId);
          assigneeName = assignee?.name ?? assignee?.email ?? null;
        }
      }
      result.push({ ...task, assigneeName, assigneeId });
    }
    return result;
  },
});

export const reassignClientTask = mutation({
  args: {
    clientTaskId: v.id("jsrClientTasks"),
    assigneeId: v.id("users"),
  },
  handler: async (ctx, { clientTaskId, assigneeId }) => {
    const clientTask = await ctx.db.get(clientTaskId);
    if (!clientTask) throw new Error("Task not found");
    const userId = (await requireBrandManager(ctx, clientTask.brandId))._id;
    if (!clientTask.linkedTaskId) throw new Error("Task has not been accepted yet");

    if (await ctx.db.get(clientTask.linkedTaskId)) {
      await ctx.db.patch(clientTask.linkedTaskId, { assigneeId, assignedBy: userId, assignedAt: Date.now() });
    }
    // Track the assignment explicitly so the Client Requests queue reflects it
    // regardless of the placeholder assignee used on accept.
    await ctx.db.patch(clientTaskId, { assignedTo: assigneeId });

    // Send notification to the assignee
    const brand = await ctx.db.get(clientTask.brandId);
    await ctx.db.insert("notifications", {
      recipientId: assigneeId,
      type: "task_assigned",
      title: "New task assigned",
      message: `You've been assigned "${clientTask.title}" from ${brand?.name ?? "Unknown"} client requests`,
      briefId: clientTask.linkedBriefId,
      taskId: clientTask.linkedTaskId,
      triggeredBy: userId,
      read: false,
      createdAt: Date.now(),
    });
  },
});

export const updateClientTaskDeadline = mutation({
  args: {
    taskId: v.id("jsrClientTasks"),
    finalDeadline: v.number(),
  },
  handler: async (ctx, { taskId, finalDeadline }) => {
    const clientTask = await ctx.db.get(taskId);
    if (!clientTask) throw new Error("Task not found");
    await requireBrandManager(ctx, clientTask.brandId);

    await ctx.db.patch(taskId, { finalDeadline });

    // Sync deadline to linked real task: due at the end of the client's day, like every other task.
    const linked = clientTask.linkedTaskId ? await ctx.db.get(clientTask.linkedTaskId) : null;
    if (linked) {
      await ctx.db.patch(linked._id, {
        deadline: normalizeDeadlineToEndOfDay(finalDeadline),
        // A new deadline starts overdue tracking afresh, as tasks.updateTask does.
        overdueAcknowledged: undefined,
        overdueContacted: undefined,
        overdueContactDenied: undefined,
      });
      await recomputeBriefDeadline(ctx, linked.briefId);
    }
  },
});

/** Campaign briefs of a brand an accepted request can be routed into —
 *  everything except calendar and single-task briefs. */
export const listCampaignBriefsForBrand = query({
  args: { brandId: v.id("brands") },
  handler: async (ctx, { brandId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin") return [];

    const brandBriefs = await ctx.db
      .query("briefs")
      .withIndex("by_brand", (q) => q.eq("brandId", brandId))
      .collect();
    return brandBriefs
      .filter(
        (b) =>
          b.status !== "archived" &&
          b.status !== "completed" &&
          b.status !== "on_hold" &&
          b.briefType !== "content_calendar" &&
          b.briefType !== "single_task"
      )
      .sort((a, b) => b._creationTime - a._creationTime)
      .map((b) => ({
        _id: b._id,
        title: b.title,
        briefType: b.briefType,
        status: b.status,
      }));
  },
});

/**
 * Accept a client request and route it to a destination:
 *  - existing_brief:      add the task into an existing campaign brief
 *  - new_campaign_brief:  create a campaign (flow-canvas) brief, task inside
 *  - individual_task:     create a single_task brief around the task
 *  - calendar:            create a calendar entry on the given postDate
 */
export const acceptClientRequest = mutation({
  args: {
    requestId: v.id("jsrClientTasks"),
    tag: v.optional(v.string()),
    assigneeId: v.optional(v.id("users")),
    destination: v.union(
      v.object({ kind: v.literal("existing_brief"), briefId: v.id("briefs") }),
      v.object({
        kind: v.literal("new_campaign_brief"),
        title: v.string(),
        description: v.optional(v.string()),
      }),
      v.object({ kind: v.literal("individual_task") }),
      v.object({
        kind: v.literal("calendar"),
        postDate: v.string(),
        platform: v.optional(v.string()),
        contentType: v.optional(v.string()),
      })
    ),
  },
  handler: async (ctx, { requestId, tag, assigneeId, destination }) => {
    const request = await ctx.db.get(requestId);
    if (!request) throw new Error("Request not found");
    const userId = (await requireBrandManager(ctx, request.brandId))._id;
    // A request whose task was deleted from its brief can be accepted again.
    if (request.linkedTaskId && (await ctx.db.get(request.linkedTaskId)))
      throw new Error("Already accepted");
    // Every destination creates work under the brand.
    if ((await ctx.db.get(request.brandId))?.onHold) {
      throw new Error("This brand is on hold. Resume it from the brand page first.");
    }

    // Client references → links the assignee can open (R2 files via /api/r2-file).
    const referenceLinks = (request.references ?? [])
      .map((r) =>
        r.fileKey
          ? `/api/r2-file?key=${encodeURIComponent(r.fileKey)}`
          : r.url ?? null
      )
      .filter((u): u is string => !!u);

    const assignee = assigneeId ?? userId;
    const deadline =
      request.finalDeadline !== undefined ? normalizeDeadlineToEndOfDay(request.finalDeadline) : undefined;
    let briefId: Id<"briefs">;
    let taskId: Id<"tasks">;

    if (destination.kind === "calendar") {
      briefId = await getOrCreateCalendarBrief(ctx, request.brandId, userId);
      await ensureSheetForMonth(
        ctx,
        briefId,
        destination.postDate.substring(0, 7),
        userId
      );
      const existingTasks = await ctx.db
        .query("tasks")
        .withIndex("by_brief", (q) => q.eq("briefId", briefId))
        .collect();
      const maxOrder = existingTasks.length
        ? Math.max(...existingTasks.map((t) => t.sortOrder))
        : 0;
      taskId = await ctx.db.insert("tasks", {
        briefId,
        title: request.title,
        description: request.description,
        assigneeId: assignee,
        assignedBy: userId,
        status: "pending",
        sortOrder: maxOrder + 1000,
        duration: "1d",
        durationMinutes: 480,
        deadline,
        platform: destination.platform ?? "TBD",
        contentType: destination.contentType ?? "Post",
        postDate: destination.postDate,
        ...(assigneeId ? { assignedAt: Date.now() } : {}),
        ...(tag?.trim() ? { tag: tag.trim() } : {}),
        ...(referenceLinks.length > 0 ? { referenceLinks } : {}),
      });
    } else {
      // Resolve the target brief for the three non-calendar destinations.
      if (destination.kind === "existing_brief") {
        const brief = await ctx.db.get(destination.briefId);
        if (!brief || brief.brandId !== request.brandId)
          throw new Error("Brief not found for this brand");
        if (brief.status === "archived") throw new Error("Brief is archived");
        if (brief.status === "completed" || brief.status === "on_hold") {
          throw new Error(
            `That brief is ${brief.status === "completed" ? "completed" : "on hold"}. Pick an open brief or create a new one.`
          );
        }
        if (
          brief.briefType === "content_calendar" ||
          brief.briefType === "single_task"
        )
          throw new Error("Pick a campaign brief");
        briefId = brief._id;
      } else {
        const allBriefs = await ctx.db.query("briefs").collect();
        const maxPriority = allBriefs.length
          ? Math.max(...allBriefs.map((b) => b.globalPriority))
          : 0;
        const isCampaign = destination.kind === "new_campaign_brief";
        briefId = await ctx.db.insert("briefs", {
          title: isCampaign ? destination.title : request.title,
          description:
            (isCampaign ? destination.description : request.description) ?? "",
          status: "active",
          briefType: isCampaign ? "developmental" : "single_task",
          createdBy: userId,
          assignedManagerId: userId,
          globalPriority: maxPriority + 1,
          deadline,
          brandId: request.brandId,
        });
        await ctx.db.insert("activityLog", {
          briefId,
          userId,
          action: "created_brief",
          details: `Created from client request: ${request.title}`,
          timestamp: Date.now(),
        });
      }

      const existingTasks = await ctx.db
        .query("tasks")
        .withIndex("by_brief", (q) => q.eq("briefId", briefId))
        .collect();
      taskId = await ctx.db.insert("tasks", {
        briefId,
        title: request.title,
        description: request.description,
        assigneeId: assignee,
        assignedBy: userId,
        status: "pending",
        sortOrder: existingTasks.length,
        duration: "2 Hours",
        durationMinutes: 120,
        deadline,
        ...(assigneeId ? { assignedAt: Date.now() } : {}),
        ...(tag?.trim() ? { tag: tag.trim() } : {}),
        ...(referenceLinks.length > 0 ? { referenceLinks } : {}),
      });
    }

    await tagForOversight(ctx, {
      taskId,
      briefId,
      assigneeId: assignee,
      assignedBy: userId,
      source: destination.kind === "calendar" ? "content_calendar" : "individual_task",
    });
    await recomputeBriefDeadline(ctx, briefId);
    await reopenBriefForNewTask(ctx, briefId);

    await ctx.db.patch(requestId, {
      status: "accepted",
      acceptedDestination:
        destination.kind === "existing_brief" ||
        destination.kind === "new_campaign_brief"
          ? "campaign_brief"
          : destination.kind,
      linkedTaskId: taskId,
      linkedBriefId: briefId,
      heldAt: undefined,
      heldBy: undefined,
      // Client-visible status snapshot: from here on, internal status changes
      // stay hidden from the portal until explicitly published.
      publishedTaskStatus: "pending",
      ...(assigneeId ? { assignedTo: assigneeId } : {}),
    });

    if (assigneeId) {
      const brand = await ctx.db.get(request.brandId);
      await ctx.db.insert("notifications", {
        recipientId: assigneeId,
        type: "task_assigned",
        title: "New task assigned",
        message: `You've been assigned "${request.title}" from ${brand?.name ?? "Unknown"} client requests`,
        briefId,
        taskId,
        triggeredBy: userId,
        read: false,
        createdAt: Date.now(),
      });
    }

    return { taskId, briefId };
  },
});

/** Park a request in the visible On Hold bucket until a routing decision. */
export const holdClientRequest = mutation({
  args: { requestId: v.id("jsrClientTasks") },
  handler: async (ctx, { requestId }) => {
    const request = await ctx.db.get(requestId);
    if (!request) throw new Error("Request not found");
    const userId = (await requireBrandManager(ctx, request.brandId))._id;
    if (request.status !== "pending_review")
      throw new Error("Only pending requests can be held");

    await ctx.db.patch(requestId, {
      status: "on_hold",
      heldAt: Date.now(),
      heldBy: userId,
    });
  },
});

/** Return a held request to the pending queue. */
export const resumeClientRequest = mutation({
  args: { requestId: v.id("jsrClientTasks") },
  handler: async (ctx, { requestId }) => {
    const request = await ctx.db.get(requestId);
    if (!request) throw new Error("Request not found");
    await requireBrandManager(ctx, request.brandId);
    if (request.status !== "on_hold") throw new Error("Request is not on hold");

    await ctx.db.patch(requestId, {
      status: "pending_review",
      heldAt: undefined,
      heldBy: undefined,
    });
  },
});

export const updateClientTaskStatus = mutation({
  args: {
    taskId: v.id("jsrClientTasks"),
    status: v.union(
      v.literal("pending_review"),
      v.literal("accepted"),
      v.literal("in_progress"),
      v.literal("completed"),
      v.literal("declined")
    ),
    /** Category tag applied to the real task on accept (portal segregation). */
    tag: v.optional(v.string()),
  },
  handler: async (ctx, { taskId, status, tag }) => {
    const clientTask = await ctx.db.get(taskId);
    if (!clientTask) throw new Error("Task not found");
    const userId = (await requireBrandManager(ctx, clientTask.brandId))._id;

    await ctx.db.patch(taskId, { status });

    // LEGACY fallback: accepting without a routing destination lands in the
    // consolidated "{Brand} - Client Requests" brief. The current UI accepts
    // via acceptClientRequest instead; this branch only serves old clients
    // still running the previous frontend. Safe to delete once all frontends
    // are updated.
    if (status === "accepted" && !clientTask.linkedTaskId) {
      const brand = await ctx.db.get(clientTask.brandId);
      const brandName = brand?.name ?? "Unknown";
      const briefTitle = `${brandName} - Client Requests`;

      const allBriefs = await ctx.db.query("briefs").collect();
      const brief = allBriefs.find(
        (b) => b.brandId === clientTask.brandId && b.title === briefTitle && b.status !== "archived"
      );

      const deadline =
        clientTask.finalDeadline !== undefined ? normalizeDeadlineToEndOfDay(clientTask.finalDeadline) : undefined;
      let briefId;
      if (brief) {
        briefId = brief._id;
      } else {
        const maxPriority = allBriefs.length > 0
          ? Math.max(...allBriefs.map((b) => b.globalPriority))
          : 0;
        briefId = await ctx.db.insert("briefs", {
          title: briefTitle,
          description: `Consolidated brief for client requests from ${brandName}`,
          status: "active",
          briefType: "developmental",
          createdBy: userId,
          assignedManagerId: userId,
          globalPriority: maxPriority + 1,
          deadline,
          brandId: clientTask.brandId,
        });
      }

      const existingTasks = await ctx.db
        .query("tasks")
        .withIndex("by_brief", (q) => q.eq("briefId", briefId))
        .collect();

      const referenceLinks = (clientTask.references ?? [])
        .map((r) =>
          r.fileKey
            ? `/api/r2-file?key=${encodeURIComponent(r.fileKey)}`
            : r.url ?? null
        )
        .filter((u): u is string => !!u);

      const realTaskId = await ctx.db.insert("tasks", {
        briefId,
        title: clientTask.title,
        description: clientTask.description,
        assigneeId: userId,
        assignedBy: userId,
        status: "pending",
        sortOrder: existingTasks.length,
        duration: "2 Hours",
        durationMinutes: 120,
        deadline,
        ...(tag?.trim() ? { tag: tag.trim() } : {}),
        ...(referenceLinks.length > 0 ? { referenceLinks } : {}),
      });

      await ctx.db.patch(taskId, { linkedTaskId: realTaskId, linkedBriefId: briefId });
      await tagForOversight(ctx, {
        taskId: realTaskId,
        briefId,
        assigneeId: userId,
        assignedBy: userId,
        source: "individual_task",
      });
      await recomputeBriefDeadline(ctx, briefId);
      await reopenBriefForNewTask(ctx, briefId);
    }

    // The linked task may have been deleted from its brief since.
    const linkedTask = clientTask.linkedTaskId
      ? await ctx.db.get(clientTask.linkedTaskId)
      : null;

    // Tag can also be set/updated when re-acting on an already-linked request
    if (tag?.trim() && clientTask.linkedTaskId && linkedTask) {
      await ctx.db.patch(clientTask.linkedTaskId, { tag: tag.trim() });
    }

    // Sync status to linked real task if it exists
    if (clientTask.linkedTaskId && linkedTask) {
      const statusMap: Record<string, string> = {
        accepted: "pending",
        in_progress: "in-progress",
        completed: "done",
      };
      const mappedStatus = statusMap[status];
      if (mappedStatus) {
        await ctx.db.patch(clientTask.linkedTaskId, {
          status: mappedStatus as "pending" | "in-progress" | "review" | "done",
          ...(status === "completed" ? { completedAt: Date.now() } : {}),
        });
        if (status === "completed") await stopTaskTimers(ctx, clientTask.linkedTaskId);
        // An explicit request-level status change IS a publish: the admin is
        // deliberately setting what the client should see.
        await ctx.db.patch(taskId, { publishedTaskStatus: mappedStatus });
      }
    }
  },
});

/** Push the linked task's CURRENT internal status to the client portal.
 *  Client-originated tasks hold a published snapshot (set at accept time);
 *  internal status changes stay invisible to the client until an admin
 *  reflects them with this. */
export const publishClientTaskStatus = mutation({
  args: { clientTaskId: v.id("jsrClientTasks") },
  handler: async (ctx, { clientTaskId }) => {
    const clientTask = await ctx.db.get(clientTaskId);
    if (!clientTask) throw new Error("Client request not found");
    await requireBrandManager(ctx, clientTask.brandId);
    if (!clientTask.linkedTaskId) throw new Error("Request has no linked task yet");
    const task = await ctx.db.get(clientTask.linkedTaskId);
    if (!task) throw new Error("Linked task no longer exists");

    await ctx.db.patch(clientTaskId, {
      publishedTaskStatus: task.status,
      // Keep the request-level status coherent with what we just published.
      ...(task.status === "done" ? { status: "completed" as const } : {}),
      // Task reopened after the request was completed.
      ...(task.status !== "done" && clientTask.status === "completed"
        ? { status: "in_progress" as const }
        : {}),
      ...(task.status === "in-progress" && clientTask.status === "accepted"
        ? { status: "in_progress" as const }
        : {}),
    });
    return task.status;
  },
});

export const deleteClientTask = mutation({
  args: { clientTaskId: v.id("jsrClientTasks") },
  handler: async (ctx, { clientTaskId }) => {
    const clientTask = await ctx.db.get(clientTaskId);
    if (!clientTask) throw new Error("Client task not found");
    await requireBrandManager(ctx, clientTask.brandId);

    if (clientTask.linkedTaskId) {
      const realTask = await ctx.db.get(clientTask.linkedTaskId);
      if (realTask) {
        await cascadeDeleteTask(ctx, clientTask.linkedTaskId);
        // An Individual Task request got its own brief on accept; don't leave
        // it behind empty.
        const brief = await ctx.db.get(realTask.briefId);
        const left = await ctx.db
          .query("tasks")
          .withIndex("by_brief", (q) => q.eq("briefId", realTask.briefId))
          .first();
        if (brief?.briefType === "single_task" && !left) {
          const links = await ctx.db
            .query("briefTeams")
            .withIndex("by_brief", (q) => q.eq("briefId", brief._id))
            .collect();
          for (const l of links) await ctx.db.delete(l._id);
          await ctx.db.delete(brief._id);
        }
      }
    }

    await ctx.db.delete(clientTaskId);
  },
});

export const setCumulativeDeadline = mutation({
  args: {
    jsrLinkId: v.id("jsrLinks"),
    deadline: v.number(),
  },
  handler: async (ctx, { jsrLinkId, deadline }) => {
    const jsrLink = await ctx.db.get(jsrLinkId);
    if (!jsrLink) throw new Error("This link no longer exists");
    await requireBrandManager(ctx, jsrLink.brandId);

    const tasks = await ctx.db
      .query("jsrClientTasks")
      .withIndex("by_jsr_link", (q) => q.eq("jsrLinkId", jsrLinkId))
      .collect();

    for (const task of tasks) {
      if (!task.finalDeadline) {
        await ctx.db.patch(task._id, { cumulativeDeadline: deadline });
      }
    }
  },
});

// ─── JSR MESSAGES ────────────────────────────────

export const sendClientMessage = mutation({
  args: {
    token: v.string(),
    content: v.string(),
    senderName: v.optional(v.string()),
  },
  handler: async (ctx, { token, content, senderName }) => {
    const jsrLinks = await ctx.db
      .query("jsrLinks")
      .withIndex("by_token", (q) => q.eq("token", token))
      .collect();
    const jsrLink = jsrLinks[0];
    if (!jsrLink || !jsrLink.isActive || jsrLink.linkType === "intake")
      throw new Error("Invalid or inactive JSR link");

    await ctx.db.insert("jsrMessages", {
      brandId: jsrLink.brandId,
      jsrLinkId: jsrLink._id,
      senderType: "client",
      senderName,
      content,
      createdAt: Date.now(),
    });
  },
});

export const sendManagerMessage = mutation({
  args: {
    brandId: v.id("brands"),
    content: v.string(),
  },
  handler: async (ctx, { brandId, content }) => {
    const user = await requireBrandManager(ctx, brandId);
    const userId = user._id;

    const jsrLinks = await ctx.db
      .query("jsrLinks")
      .withIndex("by_brand", (q) => q.eq("brandId", brandId))
      .collect();
    const activeLink = jsrLinks.find((l) => l.isActive);
    const activePortal = await ctx.db
      .query("clientPortals")
      .withIndex("by_brand_active", (q) => q.eq("brandId", brandId).eq("isActive", true))
      .first();
    if (!activeLink && !activePortal)
      throw new Error("No active JSR link or client portal for this brand");

    await ctx.db.insert("jsrMessages", {
      brandId,
      ...(activeLink ? { jsrLinkId: activeLink._id } : { portalId: activePortal!._id }),
      senderType: "manager",
      senderName: user.name ?? user.email ?? "Manager",
      senderId: userId,
      content,
      createdAt: Date.now(),
    });
  },
});

export const listJsrMessages = query({
  args: { brandId: v.id("brands") },
  handler: async (ctx, { brandId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin" || !(await managesBrand(ctx, user, brandId))) return [];

    const messages = await ctx.db
      .query("jsrMessages")
      .withIndex("by_brand", (q) => q.eq("brandId", brandId))
      .collect();

    return messages.sort((a, b) => a.createdAt - b.createdAt);
  },
});

// ─── JSR REMARKS (client feedback on deliverables) ──

export const addJsrRemark = mutation({
  args: {
    token: v.string(),
    deliverableId: v.id("deliverables"),
    content: v.string(),
    senderName: v.optional(v.string()),
  },
  handler: async (ctx, { token, deliverableId, content, senderName }) => {
    const jsrLinks = await ctx.db
      .query("jsrLinks")
      .withIndex("by_token", (q) => q.eq("token", token))
      .collect();
    const jsrLink = jsrLinks[0];
    if (!jsrLink || !jsrLink.isActive || jsrLink.linkType === "intake")
      throw new Error("Invalid or inactive JSR link");

    await ctx.db.insert("jsrRemarks", {
      deliverableId,
      brandId: jsrLink.brandId,
      senderType: "client",
      senderName,
      content,
      createdAt: Date.now(),
    });
  },
});

export const addManagerRemark = mutation({
  args: {
    deliverableId: v.id("deliverables"),
    brandId: v.id("brands"),
    content: v.string(),
  },
  handler: async (ctx, { deliverableId, brandId, content }) => {
    const user = await requireBrandManager(ctx, brandId);
    const userId = user._id;

    await ctx.db.insert("jsrRemarks", {
      deliverableId,
      brandId,
      senderType: "manager",
      senderName: user.name ?? user.email ?? "Manager",
      senderId: userId,
      content,
      createdAt: Date.now(),
    });
  },
});

// ─── CLIENT COLLABORATION MUTATIONS ──────────────

export const markNeedsClientInput = mutation({
  args: {
    taskId: v.id("tasks"),
    message: v.string(),
  },
  handler: async (ctx, { taskId, message }) => {
    await requireTaskBrandManager(ctx, taskId);

    await ctx.db.patch(taskId, {
      needsClientInput: true,
      clientInputMessage: message,
    });
  },
});

export const clearClientInputFlag = mutation({
  args: { taskId: v.id("tasks") },
  handler: async (ctx, { taskId }) => {
    await requireTaskBrandManager(ctx, taskId);

    await ctx.db.patch(taskId, {
      needsClientInput: false,
      clientInputMessage: undefined,
    });
  },
});

export const sendToClient = mutation({
  args: { deliverableId: v.id("deliverables") },
  handler: async (ctx, { deliverableId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin") throw new Error("Not authorized");

    const deliverable = await ctx.db.get(deliverableId);
    if (!deliverable) throw new Error("Deliverable not found");
    if (deliverable.status !== "approved") throw new Error("Deliverable must be internally approved first");

    const task = await ctx.db.get(deliverable.taskId);
    if (!task || !task.clientFacing) throw new Error("Task is not client-facing");
    // Sending to the client is the brand's own managers' call, like its final approval.
    const brandId = (await ctx.db.get(task.briefId))?.brandId;
    if (brandId && !(await managesBrand(ctx, user, brandId))) throw new Error("Only this brand's managers can do this");

    await ctx.db.patch(deliverableId, {
      clientStatus: "pending_client",
      sentToClientAt: Date.now(),
      sentToClientBy: userId,
    });
  },
});

export const clientApproveDeliverable = mutation({
  args: {
    token: v.string(),
    deliverableId: v.id("deliverables"),
    note: v.optional(v.string()),
    senderName: v.optional(v.string()),
  },
  handler: async (ctx, { token, deliverableId, note, senderName }) => {
    const jsrLinks = await ctx.db
      .query("jsrLinks")
      .withIndex("by_token", (q) => q.eq("token", token))
      .collect();
    const jsrLink = jsrLinks[0];
    if (!jsrLink || !jsrLink.isActive || jsrLink.linkType === "intake")
      throw new Error("Invalid or inactive JSR link");

    await applyClientApproval(ctx, {
      deliverableId,
      brandId: jsrLink.brandId,
      note,
      reviewerName: senderName,
    });
  },
});

export const clientRequestChanges = mutation({
  args: {
    token: v.string(),
    deliverableId: v.id("deliverables"),
    note: v.string(),
    senderName: v.optional(v.string()),
  },
  handler: async (ctx, { token, deliverableId, note, senderName }) => {
    const jsrLinks = await ctx.db
      .query("jsrLinks")
      .withIndex("by_token", (q) => q.eq("token", token))
      .collect();
    const jsrLink = jsrLinks[0];
    if (!jsrLink || !jsrLink.isActive || jsrLink.linkType === "intake")
      throw new Error("Invalid or inactive JSR link");

    await applyClientChangesRequested(ctx, {
      deliverableId,
      brandId: jsrLink.brandId,
      note,
      reviewerName: senderName,
    });
  },
});

export const clientDenyDeliverable = mutation({
  args: {
    token: v.string(),
    deliverableId: v.id("deliverables"),
    note: v.string(),
    senderName: v.optional(v.string()),
  },
  handler: async (ctx, { token, deliverableId, note, senderName }) => {
    const jsrLinks = await ctx.db
      .query("jsrLinks")
      .withIndex("by_token", (q) => q.eq("token", token))
      .collect();
    const jsrLink = jsrLinks[0];
    if (!jsrLink || !jsrLink.isActive || jsrLink.linkType === "intake")
      throw new Error("Invalid or inactive JSR link");

    await applyClientDenial(ctx, {
      deliverableId,
      brandId: jsrLink.brandId,
      note,
      reviewerName: senderName,
    });
  },
});

// ─── QUERIES FOR BRAND PAGE CLIENT TASK MANAGEMENT ──

export const listBrandTasksForClient = query({
  args: { brandId: v.id("brands") },
  handler: async (ctx, { brandId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const user = await ctx.db.get(userId);
    // Carries what was asked of the client and how the client reviewed: the brand's own managers only.
    // Other managers still see these tasks in the brand's briefs.
    if (!user || user.role !== "admin" || !(await managesBrand(ctx, user, brandId))) return [];

    const brandBriefs = (
      await ctx.db
        .query("briefs")
        .withIndex("by_brand", (q) => q.eq("brandId", brandId))
        .collect()
    ).filter((b) => b.status !== "archived");

    // Creation order, as the old whole-table scan returned them.
    const brandTasks = (
      await Promise.all(
        brandBriefs.map((b) =>
          ctx.db
            .query("tasks")
            .withIndex("by_brief", (q) => q.eq("briefId", b._id))
            .collect()
        )
      )
    )
      .flat()
      .filter((t) => !t.parentTaskId)
      .sort((a, b) => a._creationTime - b._creationTime);

    return await Promise.all(brandTasks.map(async (t) => {
      const brief = brandBriefs.find((b) => b._id === t.briefId);
      const latestDeliverable = (
        await ctx.db
          .query("deliverables")
          .withIndex("by_task", (q) => q.eq("taskId", t._id))
          .collect()
      ).sort((a, b) => b.submittedAt - a.submittedAt)[0];
      return {
        _id: t._id,
        title: t.title,
        status: t.status,
        clientFacing: t.clientFacing ?? false,
        needsClientInput: t.needsClientInput ?? false,
        clientInputMessage: t.clientInputMessage,
        briefTitle: brief?.title ?? "",
        deliverableId: latestDeliverable?._id,
        deliverableStatus: latestDeliverable?.status,
        clientStatus: latestDeliverable?.clientStatus,
      };
    }));
  },
});

export const getClientApprovalCounts = query({
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return { approved: 0, pendingClient: 0, changesRequested: 0, denied: 0 };
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin") return { approved: 0, pendingClient: 0, changesRequested: 0, denied: 0 };

    const myBrandAssignments = await ctx.db
      .query("brandManagers")
      .withIndex("by_manager", (q) => q.eq("managerId", userId))
      .collect();
    if (myBrandAssignments.length === 0) return { approved: 0, pendingClient: 0, changesRequested: 0, denied: 0 };

    const myBrandIds = new Set<string>(myBrandAssignments.map((bm) => bm.brandId));
    // Only deliverables that ever went to a client, then their task and brief
    // (was three whole-table reads on every admin dashboard).
    const withClientStatus = (
      await Promise.all(
        (["client_approved", "pending_client", "client_changes_requested", "client_denied"] as const).map((cs) =>
          ctx.db
            .query("deliverables")
            .withIndex("by_clientStatus", (q) => q.eq("clientStatus", cs))
            .collect()
        )
      )
    ).flat();
    const docCache = new Map<string, any>();
    const get = async (id: any) => {
      if (!docCache.has(id)) docCache.set(id, await ctx.db.get(id));
      return docCache.get(id);
    };
    const clientDeliverables: typeof withClientStatus = [];
    for (const d of withClientStatus) {
      const task = await get(d.taskId);
      if (!task?.clientFacing) continue;
      const brief = await get(task.briefId);
      if (brief?.brandId && myBrandIds.has(brief.brandId)) clientDeliverables.push(d);
    }

    return {
      approved: clientDeliverables.filter((d) => d.clientStatus === "client_approved").length,
      pendingClient: clientDeliverables.filter((d) => d.clientStatus === "pending_client").length,
      changesRequested: clientDeliverables.filter((d) => d.clientStatus === "client_changes_requested").length,
      denied: clientDeliverables.filter((d) => d.clientStatus === "client_denied").length,
    };
  },
});

export const listJsrRemarks = query({
  args: { brandId: v.id("brands") },
  handler: async (ctx, { brandId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin" || !(await managesBrand(ctx, user, brandId))) return [];

    const remarks = await ctx.db
      .query("jsrRemarks")
      .withIndex("by_brand", (q) => q.eq("brandId", brandId))
      .collect();

    return await Promise.all(
      remarks
        .sort((a, b) => b.createdAt - a.createdAt)
        .map(async (r) => {
          const deliverable = r.deliverableId ? await ctx.db.get(r.deliverableId) : null;
          const task = deliverable ? await ctx.db.get(deliverable.taskId) : null;
          return {
            ...r,
            taskTitle: task?.title ?? "Unknown",
          };
        })
    );
  },
});

// ═══════════════════════════════════════════════════════════
// CLIENT INTAKE — dedicated per-brand task-request page + queue
// ═══════════════════════════════════════════════════════════

/** Generate a shareable client intake link for a brand. */
export const generateIntakeLink = mutation({
  args: { brandId: v.id("brands"), label: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const userId = (await requireBrandManager(ctx, args.brandId))._id;

    const token = generateToken();
    return await ctx.db.insert("jsrLinks", {
      brandId: args.brandId,
      token,
      createdBy: userId,
      createdAt: Date.now(),
      isActive: true,
      label: args.label,
      linkType: "intake",
    });
  },
});

/**
 * Public — resolve an intake link by token. Returns brand branding and the
 * tasks this client has submitted through this link (with their status).
 */
export const getIntakeByToken = query({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const links = await ctx.db
      .query("jsrLinks")
      .withIndex("by_token", (q) => q.eq("token", token))
      .collect();
    const link = links[0];
    if (!link || !link.isActive) return null;

    const brand = await ctx.db.get(link.brandId);
    if (!brand) return null;

    const logoUrl = brand.logoId ? await ctx.storage.getUrl(brand.logoId) : null;

    const tasks = await ctx.db
      .query("jsrClientTasks")
      .withIndex("by_jsr_link", (q) => q.eq("jsrLinkId", link._id))
      .collect();

    return {
      brand: {
        name: brand.name,
        color: brand.color,
        logoUrl,
      },
      tasks: tasks
        .sort((a, b) => b.createdAt - a.createdAt)
        .map((t) => ({
          _id: t._id,
          title: t.title,
          description: t.description,
          status: t.status,
          proposedDeadline: t.proposedDeadline,
          // Only reveal the committed date once we've accepted the request.
          finalDeadline:
            t.status === "pending_review" || t.status === "on_hold"
              ? undefined
              : t.finalDeadline,
          referenceCount: (t.references ?? []).length,
          createdAt: t.createdAt,
        })),
    };
  },
});

/** Brand ids the current admin may see client requests for. null = all (super admin). */
export async function visibleBrandIdsForRequests(
  ctx: any,
  userId: string
): Promise<Set<string> | null> {
  const user = await ctx.db.get(userId);
  if (!user || user.role !== "admin") return new Set();
  if (user.isSuperAdmin) return null; // all brands
  const assignments = await ctx.db
    .query("brandManagers")
    .withIndex("by_manager", (q: any) => q.eq("managerId", userId))
    .collect();
  return new Set(assignments.map((a: any) => a.brandId));
}

/**
 * Client-request queue for the dashboard. Super admins see every brand;
 * brand managers see only brands they manage.
 */
export const listPendingClientRequests = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const visible = await visibleBrandIdsForRequests(ctx, userId);
    if (visible !== null && visible.size === 0) return [];

    const all = await ctx.db.query("jsrClientTasks").collect();
    const relevant = all.filter(
      (t) =>
        t.status !== "declined" &&
        (visible === null || visible.has(t.brandId))
    );

    const users = await ctx.db.query("users").collect();
    const result = [];
    for (const t of relevant) {
      // Live internal status of the linked task, so the panel can show when
      // it has drifted from what the client currently sees (publishedTaskStatus).
      let liveTaskStatus: string | null = null;
      if (t.linkedTaskId) {
        const task = await ctx.db.get(t.linkedTaskId);
        liveTaskStatus = task?.status ?? null;
      }
      // Completed requests drop off unless the task was reopened since.
      if (
        t.status === "completed" &&
        (liveTaskStatus === null || liveTaskStatus === "done")
      )
        continue;
      const brand = await ctx.db.get(t.brandId);
      let assigneeName: string | null = null;
      if (t.assignedTo) {
        const a = users.find((u) => u._id === t.assignedTo);
        assigneeName = a?.name ?? a?.email ?? null;
      }
      result.push({
        ...t,
        brandName: brand?.name ?? "Unknown",
        brandColor: brand?.color ?? "#171717",
        assigneeName,
        assigned: !!t.assignedTo,
        viaPortal: !!t.submittedByClientId,
        liveTaskStatus,
      });
    }
    return result.sort((a, b) => b.createdAt - a.createdAt);
  },
});

/** Badge count — number of requests still awaiting first review. */
export const countPendingClientRequests = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return 0;
    const visible = await visibleBrandIdsForRequests(ctx, userId);
    if (visible !== null && visible.size === 0) return 0;
    const pending = await ctx.db
      .query("jsrClientTasks")
      .withIndex("by_status", (q) => q.eq("status", "pending_review"))
      .collect();
    return pending.filter((t) => visible === null || visible.has(t.brandId)).length;
  },
});
