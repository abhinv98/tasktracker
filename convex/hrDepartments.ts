import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { nameOf, requireRole, requireViewer, staffLine } from "./lib/hrms";

// Departments: the HR grouping (teams stay the grouping for work).

export const list = query({
  args: {},
  handler: async (ctx) => {
    await requireViewer(ctx);
    const departments = await ctx.db.query("hrDepartments").collect();
    const line = await staffLine(ctx);
    return departments
      .map((d) => {
        const head = line.find((e) => e._id === d.headId);
        return {
          ...d,
          headName: head ? nameOf(head.user) : null,
          headcount: line.filter((e) => e.departmentId === d._id).length,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  },
});

export const create = mutation({
  args: {
    name: v.string(),
    code: v.string(),
    description: v.optional(v.string()),
    headId: v.optional(v.id("employees")),
  },
  handler: async (ctx, args) => {
    await requireRole(ctx, "hr");
    const code = args.code.trim().toUpperCase();
    const existing = await ctx.db
      .query("hrDepartments")
      .withIndex("by_code", (q) => q.eq("code", code))
      .unique();
    if (existing) throw new Error(`Department code ${code} is already used.`);
    return await ctx.db.insert("hrDepartments", { ...args, code });
  },
});

export const update = mutation({
  args: {
    departmentId: v.id("hrDepartments"),
    name: v.optional(v.string()),
    description: v.optional(v.string()),
    headId: v.optional(v.id("employees")),
  },
  handler: async (ctx, { departmentId, ...patch }) => {
    await requireRole(ctx, "hr");
    await ctx.db.patch(
      departmentId,
      Object.fromEntries(
        Object.entries(patch).filter(([, value]) => value !== undefined),
      ),
    );
  },
});

export const remove = mutation({
  args: { departmentId: v.id("hrDepartments") },
  handler: async (ctx, args) => {
    await requireRole(ctx, "admin");
    // Staff only: someone who left cannot be moved, and does not hold a department open.
    const members = (await staffLine(ctx)).filter(
      (e) => e.departmentId === args.departmentId,
    );
    if (members.length > 0) {
      throw new Error(
        `Move the ${members.length} employee(s) in this department first.`,
      );
    }
    await ctx.db.delete(args.departmentId);
  },
});
