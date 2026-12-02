import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import {
  displayPerson,
  logAudit,
  requireRole,
  requireViewer,
  staffLine,
} from "./lib/hrms";
import { atLeast } from "./lib/hrmsRole";
import { notifyMany } from "./lib/hrNotify";

export const list = query({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const all = await ctx.db
      .query("hrAnnouncements")
      .withIndex("by_publishedAt")
      .order("desc")
      .collect();

    // HR and super admins see every announcement; others company-wide and their own department's.
    const everything = atLeast(viewer.role, "hr");
    const visible = all.filter(
      (a) => everything || !a.departmentId || a.departmentId === viewer.departmentId,
    );
    visible.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.publishedAt - a.publishedAt;
    });

    const limited = args.limit ? visible.slice(0, args.limit) : visible;
    const staff = new Map((await staffLine(ctx)).map((e) => [e._id, e]));
    return await Promise.all(
      limited.map(async (a) => {
        const author = await displayPerson(ctx, staff, a.authorId);
        const department = a.departmentId
          ? await ctx.db.get(a.departmentId)
          : null;
        return {
          ...a,
          authorName: author.name,
          authorAvatar: author.avatarUrl,
          departmentName: department?.name ?? null,
          canManage: atLeast(viewer.role, "hr") || a.authorId === viewer._id,
        };
      }),
    );
  },
});

export const create = mutation({
  args: {
    title: v.string(),
    body: v.string(),
    pinned: v.boolean(),
    departmentId: v.optional(v.id("hrDepartments")),
  },
  handler: async (ctx, args) => {
    const viewer = await requireRole(ctx, "manager");
    // HR and super admins post company-wide or to any department; a reporting manager to their own department only.
    if (!atLeast(viewer.role, "hr") && (!args.departmentId || args.departmentId !== viewer.departmentId)) {
      throw new Error("You can post to your own department only. HR posts company-wide and to other departments.");
    }
    const id = await ctx.db.insert("hrAnnouncements", {
      ...args,
      authorId: viewer._id,
      publishedAt: Date.now(),
    });
    // A notice in the bell of everyone it is for: all staff, or the chosen
    // department. Not the author (notify skips the actor).
    const department = args.departmentId
      ? await ctx.db.get(args.departmentId)
      : null;
    const audience = (await staffLine(ctx))
      .filter((e) => e.status !== "resigned" && e.status !== "terminated")
      .filter((e) => !args.departmentId || e.departmentId === args.departmentId)
      .map((e) => e._id);
    await notifyMany(ctx, audience, {
      kind: "announcement.posted",
      title: department ? `${department.name}: ${args.title}` : args.title,
      body:
        args.body.length > 160
          ? `${args.body.slice(0, 157).trimEnd()}…`
          : args.body,
      href: "/hrms/announcements",
      actorId: viewer._id,
    });
    await logAudit(ctx, viewer, {
      action: "announcement.posted",
      entityTable: "hrAnnouncements",
      entityId: id,
      summary: `Posted ${args.title}`,
    });
    return id;
  },
});

export const togglePin = mutation({
  args: { announcementId: v.id("hrAnnouncements") },
  handler: async (ctx, args) => {
    await requireRole(ctx, "hr");
    const announcement = await ctx.db.get(args.announcementId);
    if (!announcement) throw new Error("Announcement not found.");
    await ctx.db.patch(args.announcementId, { pinned: !announcement.pinned });
  },
});

export const remove = mutation({
  args: { announcementId: v.id("hrAnnouncements") },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const announcement = await ctx.db.get(args.announcementId);
    if (!announcement) return;
    if (announcement.authorId !== viewer._id && !atLeast(viewer.role, "hr")) {
      throw new Error("You can only delete your own announcements.");
    }
    await ctx.db.delete(args.announcementId);
  },
});
