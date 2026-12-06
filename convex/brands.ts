import { getAuthUserId } from "./lib/internalAuth";
import { cascadeDeleteTask } from "./lib/cascadeDeleteTask";
import { stopTaskTimers } from "./lib/stopTaskTimers";
import { requireBrandManager } from "./lib/guards";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";

export const getManagersForBrand = query({
  args: { brandId: v.id("brands") },
  handler: async (ctx, { brandId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const bms = await ctx.db
      .query("brandManagers")
      .withIndex("by_brand", (q) => q.eq("brandId", brandId))
      .collect();
    return bms.map((bm) => bm.managerId);
  },
});

export const getMyManagedBrandIds = query({
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const bms = await ctx.db
      .query("brandManagers")
      .withIndex("by_manager", (q) => q.eq("managerId", userId))
      .collect();
    return bms.map((bm) => bm.brandId);
  },
});

// List all brands (admin sees all, employees see none)
/** Name and colour of every active brand, for labelling rows (the dashboard's
 *  Brands panel). One table read; listBrands also reads managers, users and
 *  logo links, which a label does not need. */
export const listBrandNames = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin") return [];
    return (await ctx.db.query("brands").collect())
      .filter((b) => !b.onHold)
      .map((b) => ({ _id: b._id, name: b.name, color: b.color }));
  },
});

export const listBrands = query({
  /** withCounts: brief counts per brand. Only Brands Overview shows them, and
   *  computing them reads every brief, so the other pages skip it. */
  args: { withCounts: v.optional(v.boolean()) },
  handler: async (ctx, { withCounts }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const user = await ctx.db.get(userId);
    if (!user) return [];

    const brands = await ctx.db.query("brands").collect();

    if (user.role === "employee") {
      return []; // Employees don't see brands
    }

    const brandManagers = await ctx.db.query("brandManagers").collect();
    const briefs = withCounts ? await ctx.db.query("briefs").collect() : [];
    const users = await ctx.db.query("users").collect();

    return Promise.all(brands.map(async (brand) => {
      const managers = brandManagers
        .filter((bm) => bm.brandId === brand._id)
        .map((bm) => users.find((u) => u._id === bm.managerId))
        .filter(Boolean);
      const brandBriefs = briefs.filter(
        (b) => b.brandId === brand._id && b.status !== "archived"
      );
      const logoUrl = brand.logoId ? await ctx.storage.getUrl(brand.logoId) : null;
      return {
        ...brand,
        logoUrl,
        managerCount: managers.length,
        managerNames: managers.map(
          (m) => m!.name ?? m!.email ?? "Unknown"
        ),
        briefCount: brandBriefs.length,
        activeBriefCount: brandBriefs.filter(
          (b) => !["archived", "completed"].includes(b.status)
        ).length,
      };
    }));
  },
});

/**
 * The brands an employee actually works on, derived from their assigned tasks:
 * tasks → briefs → distinct brands. Powers the read-only /my-brands view, so it
 * deliberately carries no manager, credential, or client-portal data.
 */
export async function myInvolvedBrandIds(ctx: QueryCtx, userId: Id<"users">): Promise<Id<"brands">[]> {
  const myTasks = await ctx.db
    .query("tasks")
    .withIndex("by_assignee", (q) => q.eq("assigneeId", userId))
    .collect();
  const briefIds = [...new Set(myTasks.map((t) => t.briefId))];
  const briefs = await Promise.all(briefIds.map((id) => ctx.db.get(id)));
  return [
    ...new Set(
      briefs
        .filter((b) => b !== null && b.status !== "archived")
        .map((b) => b!.brandId)
        .filter((id): id is Id<"brands"> => id !== undefined)
    ),
  ];
}

export const listMyInvolvedBrands = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const brandIds = await myInvolvedBrandIds(ctx, userId);

    const brands = await Promise.all(brandIds.map((id) => ctx.db.get(id)));
    return Promise.all(
      brands
        .filter((b) => b !== null)
        .map(async (brand) => ({
          _id: brand!._id,
          name: brand!.name,
          color: brand!.color ?? null,
          logoUrl: brand!.logoId ? await ctx.storage.getUrl(brand!.logoId) : null,
        }))
    );
  },
});

// Get single brand with details
export const getBrand = query({
  args: { brandId: v.id("brands") },
  handler: async (ctx, { brandId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;

    // This returns the full management surface (managers, employees, brief
    // rollups). Employees get the read-only /my-brands view instead.
    const viewer = await ctx.db.get(userId);
    if (!viewer || viewer.role !== "admin") return null;

    const brand = await ctx.db.get(brandId);
    if (!brand) return null;

    const brandManagers = await ctx.db
      .query("brandManagers")
      .withIndex("by_brand", (q) => q.eq("brandId", brandId))
      .collect();
    const users = await ctx.db.query("users").collect();
    const managers = brandManagers
      .map((bm) => users.find((u) => u._id === bm.managerId))
      .filter(Boolean);

    const briefs = await ctx.db.query("briefs").collect();
    const brandBriefs = briefs.filter(
      (b) => b.brandId === brandId && b.status !== "archived"
    );

    const tasks = await ctx.db.query("tasks").collect();
    const brandTasks = tasks.filter((t) =>
      brandBriefs.some((b) => b._id === t.briefId)
    );
    const assigneeIds = [...new Set(brandTasks.map((t) => t.assigneeId))];
    const employees = assigneeIds
      .map((id) => users.find((u) => u._id === id))
      .filter(Boolean);

    // The header's task figures count what the brief cards below count: top-level tasks.
    const countableTasks = brandTasks.filter((t) => t.parentTaskId === undefined);
    const taskStatusCounts = {
      pending: countableTasks.filter((t) => t.status === "pending").length,
      "in-progress": countableTasks.filter((t) => t.status === "in-progress")
        .length,
      review: countableTasks.filter((t) => t.status === "review").length,
      done: countableTasks.filter((t) => t.status === "done").length,
    };

    const creator = users.find((u) => u._id === brand.createdBy);
    const logoUrl = brand.logoId ? await ctx.storage.getUrl(brand.logoId) : null;

    return {
      ...brand,
      logoUrl,
      creatorName: creator?.name ?? creator?.email ?? "Unknown",
      managers,
      briefs: brandBriefs.map((b) => {
        const briefTasks = tasks.filter((t) => t.briefId === b._id);
        // Count top-level tasks only: calendar Copy/Design children and
        // helper sub-tasks are part of their parent's work.
        const countable = briefTasks.filter((t) => t.parentTaskId === undefined);
        const doneCount = countable.filter(
          (t) => t.status === "done"
        ).length;
        return {
          ...b,
          taskCount: countable.length,
          doneCount,
          progress:
            countable.length > 0
              ? (doneCount / countable.length) * 100
              : 0,
        };
      }),
      employees,
      employeeCount: employees.length,
      totalTasks: countableTasks.length,
      taskStatusCounts,
    };
  },
});

// Brand overview for admin dashboard
export const getBrandOverview = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin") return [];

    // On-hold brands live under the Brands tab's "On hold" list only.
    const brands = (await ctx.db.query("brands").collect()).filter((b) => !b.onHold);
    const brandManagers = await ctx.db.query("brandManagers").collect();
    const users = await ctx.db.query("users").collect();
    const briefs = await ctx.db.query("briefs").collect();
    const tasks = await ctx.db.query("tasks").collect();

    return Promise.all(brands.map(async (brand) => {
      const managers = brandManagers
        .filter((bm) => bm.brandId === brand._id)
        .map((bm) => users.find((u) => u._id === bm.managerId))
        .filter(Boolean);

      const brandBriefs = briefs.filter(
        (b) => b.brandId === brand._id && b.status !== "archived"
      );
      const brandTasks = tasks.filter((t) =>
        brandBriefs.some((b) => b._id === t.briefId)
      );
      const assigneeIds = [...new Set(brandTasks.map((t) => t.assigneeId))];
      const employees = assigneeIds
        .map((id) => users.find((u) => u._id === id))
        .filter(Boolean);

      const logoUrl = brand.logoId ? await ctx.storage.getUrl(brand.logoId) : null;

      return {
        ...brand,
        logoUrl,
        managers: managers.map((m) => ({
          _id: m!._id,
          name: m!.name,
          email: m!.email,
        })),
        employeeCount: employees.length,
        briefCount: brandBriefs.length,
        activeBriefCount: brandBriefs.filter(
          (b) => !["archived", "completed"].includes(b.status)
        ).length,
        totalTasks: brandTasks.length,
        taskStatusCounts: {
          pending: brandTasks.filter((t) => t.status === "pending").length,
          "in-progress": brandTasks.filter(
            (t) => t.status === "in-progress"
          ).length,
          review: brandTasks.filter((t) => t.status === "review").length,
          done: brandTasks.filter((t) => t.status === "done").length,
        },
        progress:
          brandTasks.length > 0
            ? (brandTasks.filter((t) => t.status === "done").length /
                brandTasks.length) *
              100
            : 0,
      };
    }));
  },
});

// Internal JSR: flat task list for a brand (admins + brand managers)
export const getBrandTeamOverview = query({
  args: { brandId: v.id("brands") },
  handler: async (ctx, { brandId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const user = await ctx.db.get(userId);
    if (!user) return [];

    const isAdmin = user.role === "admin";
    if (!isAdmin) {
      const bm = await ctx.db
        .query("brandManagers")
        .withIndex("by_brand", (q) => q.eq("brandId", brandId))
        .collect();
      if (!bm.some((x) => x.managerId === userId)) return [];
    }

    const briefs = await ctx.db.query("briefs").collect();
    const brandBriefs = briefs.filter((b) => b.brandId === brandId && b.status !== "archived");
    const briefIds = new Set(brandBriefs.map((b) => b._id));

    const tasks = await ctx.db.query("tasks").collect();
    const brandTasks = tasks.filter((t) => briefIds.has(t.briefId));

    const users = await ctx.db.query("users").collect();
    const teams = await ctx.db.query("teams").collect();
    const userTeams = await ctx.db.query("userTeams").collect();
    const deliverables = await ctx.db.query("deliverables").collect();

    return brandTasks.map((task) => {
      const brief = brandBriefs.find((b) => b._id === task.briefId);
      const assignee = users.find((u) => u._id === task.assigneeId);
      const manager = brief?.assignedManagerId
        ? users.find((u) => u._id === brief.assignedManagerId)
        : null;

      const assigneeTeamLinks = userTeams.filter((ut) => ut.userId === task.assigneeId);
      const assigneeTeams = assigneeTeamLinks
        .map((ut) => teams.find((t) => t._id === ut.teamId))
        .filter(Boolean);
      const teamLead = assigneeTeams.length > 0
        ? users.find((u) => u._id === assigneeTeams[0]!.leadId)
        : null;

      const taskDeliverables = deliverables.filter((d) => d.taskId === task._id);
      let latestSubmittedAt: number | undefined;
      let latestApprovedAt: number | undefined;
      if (taskDeliverables.length > 0) {
        latestSubmittedAt = Math.max(...taskDeliverables.map((d) => d.submittedAt));
        const approvedWithReview = taskDeliverables.filter(
          (d) => d.status === "approved" && d.reviewedAt !== undefined
        );
        if (approvedWithReview.length > 0) {
          latestApprovedAt = Math.max(
            ...approvedWithReview.map((d) => d.reviewedAt as number)
          );
        }
      }

      return {
        _id: task._id,
        taskTitle: task.title,
        taskStatus: task.status,
        tag: task.tag,
        deadline: task.deadline,
        assignedAt: task.assignedAt,
        createdAt: task._creationTime,
        latestSubmittedAt,
        latestApprovedAt,
        briefTitle: brief?.title ?? "Unknown",
        briefId: task.briefId,
        assigneeName: assignee?.name ?? assignee?.email ?? "Unknown",
        assigneeId: task.assigneeId,
        managerName: manager?.name ?? manager?.email ?? "-",
        managerId: brief?.assignedManagerId,
        teamLeadName: teamLead?.name ?? teamLead?.email ?? "-",
        teamName: assigneeTeams[0]?.name ?? "-",
      };
    });
  },
});

// Create brand (admin only)
export const createBrand = mutation({
  args: {
    name: v.string(),
    description: v.optional(v.string()),
    color: v.string(),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin")
      throw new Error("Only admins can create brands");

    const brandId = await ctx.db.insert("brands", {
      ...args,
      createdBy: userId,
      createdAt: Date.now(),
    });
    // A brand manager who makes a brand manages it: nobody else but a super admin could add them after.
    // A super admin sees every brand anyway, and picks its managers on the brand's page.
    if (!user.isSuperAdmin) await ctx.db.insert("brandManagers", { brandId, managerId: userId });
    return brandId;
  },
});

// Update brand (admin only)
export const updateBrand = mutation({
  args: {
    brandId: v.id("brands"),
    name: v.optional(v.string()),
    description: v.optional(v.string()),
    color: v.optional(v.string()),
  },
  handler: async (ctx, { brandId, ...fields }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin")
      throw new Error("Only admins can update brands");

    const updates: Record<string, unknown> = {};
    if (fields.name !== undefined) updates.name = fields.name;
    if (fields.description !== undefined)
      updates.description = fields.description;
    if (fields.color !== undefined) updates.color = fields.color;

    if (Object.keys(updates).length > 0) {
      await ctx.db.patch(brandId, updates);
    }
  },
});

// Hold archives every live brief of the brand (remembering its status) so it
// drops out of everyone's briefs, tasks and dashboards. Resume restores only
// the briefs the hold archived.
export const setBrandOnHold = mutation({
  args: { brandId: v.id("brands"), onHold: v.boolean() },
  handler: async (ctx, { brandId, onHold }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin")
      throw new Error("Only admins can put a brand on hold");

    const briefs = (await ctx.db.query("briefs").collect()).filter(
      (b) => b.brandId === brandId
    );
    const now = Date.now();
    for (const b of briefs) {
      if (onHold && b.status !== "archived") {
        await ctx.db.patch(b._id, {
          status: "archived",
          statusBeforeHold: b.status,
          archivedAt: now,
          archivedBy: userId,
        });
        // Its tasks leave My Tasks, where a running timer would be stopped.
        const tasks = await ctx.db
          .query("tasks")
          .withIndex("by_brief", (q) => q.eq("briefId", b._id))
          .collect();
        for (const t of tasks) await stopTaskTimers(ctx, t._id);
      } else if (!onHold && b.status === "archived" && b.statusBeforeHold) {
        await ctx.db.patch(b._id, {
          status: b.statusBeforeHold as Doc<"briefs">["status"],
          statusBeforeHold: undefined,
          archivedAt: undefined,
          archivedBy: undefined,
        });
      } else continue;
      await ctx.db.insert("activityLog", {
        briefId: b._id,
        userId,
        action: onHold ? "archived" : "restored",
        timestamp: now,
      });
    }
    await ctx.db.patch(brandId, { onHold });
  },
});

// Delete brand and all associated data (admin only)
export const deleteBrand = mutation({
  args: { brandId: v.id("brands") },
  handler: async (ctx, { brandId }) => {
    // Deleting takes the brand's passwords, client logins and client links with it, so it is for the same people.
    const userId = (await requireBrandManager(ctx, brandId))._id;

    const managers = await ctx.db
      .query("brandManagers")
      .withIndex("by_brand", (q) => q.eq("brandId", brandId))
      .collect();

    for (const m of managers) {
      await ctx.db.delete(m._id);
    }

    // Its client logins go through an active portal; without one they get nothing.
    const portals = await ctx.db
      .query("clientPortals")
      .withIndex("by_brand_active", (q) => q.eq("brandId", brandId).eq("isActive", true))
      .collect();
    for (const p of portals) {
      await ctx.db.patch(p._id, { isActive: false, deactivatedAt: Date.now() });
    }

    // Cascade delete all briefs and their associated data
    const briefs = await ctx.db.query("briefs").collect();
    const brandBriefs = briefs.filter((b) => b.brandId === brandId);

    for (const brief of brandBriefs) {
      // Delete tasks and their associated data
      const tasks = await ctx.db
        .query("tasks")
        .withIndex("by_brief", (q) => q.eq("briefId", brief._id))
        .collect();

      // Stored files first: cascadeDeleteTask removes the rows but leaves the files.
      for (const task of tasks) {
        const deliverables = await ctx.db
          .query("deliverables")
          .withIndex("by_task", (q) => q.eq("taskId", task._id))
          .collect();
        for (const d of deliverables) {
          for (const fid of d.fileIds ?? []) await ctx.storage.delete(fid);
        }
        const taskComments = await ctx.db
          .query("comments")
          .withIndex("by_parent", (q) =>
            q.eq("parentType", "task").eq("parentId", task._id)
          )
          .collect();
        for (const c of taskComments) {
          if (c.attachmentId) await ctx.storage.delete(c.attachmentId);
        }
        const taskAttachments = await ctx.db
          .query("attachments")
          .withIndex("by_parent", (q) =>
            q.eq("parentType", "task").eq("parentId", task._id)
          )
          .collect();
        for (const a of taskAttachments) await ctx.storage.delete(a.fileId);
      }

      // Every task with its full cascade, as briefs.deleteBrief does: roots
      // first (they take their children), then anything left.
      // ponytail: one transaction for the whole brand, and each cascade scans every client request;
      // a brand with several hundred tasks can pass Convex's per-mutation limits (nothing is deleted then).
      for (const task of tasks.filter((t) => !t.parentTaskId)) {
        await cascadeDeleteTask(ctx, task._id);
      }
      for (const task of tasks.filter((t) => t.parentTaskId)) {
        if (await ctx.db.get(task._id)) await cascadeDeleteTask(ctx, task._id);
      }

      // Delete brief team assignments
      const briefTeams = await ctx.db
        .query("briefTeams")
        .withIndex("by_brief", (q) => q.eq("briefId", brief._id))
        .collect();
      for (const bt of briefTeams) {
        await ctx.db.delete(bt._id);
      }

      // Delete brief comments and their reactions
      const briefComments = await ctx.db
        .query("comments")
        .withIndex("by_parent", (q) =>
          q.eq("parentType", "brief").eq("parentId", brief._id)
        )
        .collect();
      for (const c of briefComments) {
        const reactions = await ctx.db
          .query("commentReactions")
          .withIndex("by_comment", (q) => q.eq("commentId", c._id))
          .collect();
        for (const r of reactions) await ctx.db.delete(r._id);
        if (c.attachmentId) await ctx.storage.delete(c.attachmentId);
        await ctx.db.delete(c._id);
      }

      // Delete brief attachments
      const briefAttachments = await ctx.db
        .query("attachments")
        .withIndex("by_parent", (q) =>
          q.eq("parentType", "brief").eq("parentId", brief._id)
        )
        .collect();
      for (const a of briefAttachments) {
        await ctx.storage.delete(a.fileId);
        await ctx.db.delete(a._id);
      }

      // Delete activity log entries
      const activityLogs = await ctx.db
        .query("activityLog")
        .withIndex("by_brief", (q) => q.eq("briefId", brief._id))
        .collect();
      for (const log of activityLogs) {
        await ctx.db.delete(log._id);
      }

      // Delete notifications linked to this brief
      const notifications = await ctx.db
        .query("notifications")
        .withIndex("by_brief", (q) => q.eq("briefId", brief._id))
        .collect();
      for (const n of notifications) {
        await ctx.db.delete(n._id);
      }

      // Delete comment read receipts for this brief
      const allReceipts = await ctx.db.query("commentReadReceipts").collect();
      for (const r of allReceipts) {
        if (r.briefId === brief._id) {
          await ctx.db.delete(r._id);
        }
      }

      // Delete typing indicators for this brief
      const typingIndicators = await ctx.db
        .query("typingIndicators")
        .withIndex("by_brief", (q) => q.eq("briefId", brief._id))
        .collect();
      for (const ti of typingIndicators) {
        await ctx.db.delete(ti._id);
      }

      await ctx.db.delete(brief._id);
    }

    await ctx.db.delete(brandId);
  },
});

// Generate upload URL for brand logo
export const generateLogoUploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    return await ctx.storage.generateUploadUrl();
  },
});

// Update brand logo
export const updateBrandLogo = mutation({
  args: {
    brandId: v.id("brands"),
    logoId: v.id("_storage"),
  },
  handler: async (ctx, { brandId, logoId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin")
      throw new Error("Only admins can update brand logo");

    const brand = await ctx.db.get(brandId);
    if (!brand) throw new Error("Brand not found");

    if (brand.logoId) {
      await ctx.storage.delete(brand.logoId);
    }
    await ctx.db.patch(brandId, { logoId });
  },
});

// Remove brand logo
export const removeBrandLogo = mutation({
  args: { brandId: v.id("brands") },
  handler: async (ctx, { brandId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin")
      throw new Error("Only admins can update brand logo");

    const brand = await ctx.db.get(brandId);
    if (!brand) throw new Error("Brand not found");

    if (brand.logoId) {
      await ctx.storage.delete(brand.logoId);
      await ctx.db.patch(brandId, { logoId: undefined });
    }
  },
});

// Assign manager to brand
export const assignManagerToBrand = mutation({
  args: {
    brandId: v.id("brands"),
    managerId: v.id("users"),
  },
  handler: async (ctx, { brandId, managerId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin")
      throw new Error("Only admins can assign managers");

    const existing = await ctx.db
      .query("brandManagers")
      .withIndex("by_brand", (q) => q.eq("brandId", brandId))
      .collect();
    // A brand's manager gives final approval on its work, so no one adds themselves to a brand.
    if (!user.isSuperAdmin && !existing.some((e) => e.managerId === userId))
      throw new Error("Only super admins or this brand's managers can add a manager");
    if ((await ctx.db.get(managerId))?.role !== "admin")
      throw new Error("Only a Brand Manager can manage a brand");
    if (existing.some((e) => e.managerId === managerId)) return;

    await ctx.db.insert("brandManagers", { brandId, managerId });
  },
});

// Remove manager from brand
export const removeManagerFromBrand = mutation({
  args: {
    brandId: v.id("brands"),
    managerId: v.id("users"),
  },
  handler: async (ctx, { brandId, managerId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin")
      throw new Error("Only admins can remove managers");

    const assignments = await ctx.db
      .query("brandManagers")
      .withIndex("by_brand", (q) => q.eq("brandId", brandId))
      .collect();
    if (!user.isSuperAdmin && !assignments.some((a) => a.managerId === userId))
      throw new Error("Only super admins or this brand's managers can remove a manager");
    const target = assignments.find((a) => a.managerId === managerId);
    if (target) {
      await ctx.db.delete(target._id);
    }
  },
});
