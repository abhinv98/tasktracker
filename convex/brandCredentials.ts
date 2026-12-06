import { getAuthUserId } from "./lib/internalAuth";
import { mutation, query } from "./_generated/server";
import { v } from "convex/values";
import { managesBrand, requireBrandManager } from "./lib/guards";

export const listCredentials = query({
  args: { brandId: v.id("brands") },
  handler: async (ctx, { brandId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const user = await ctx.db.get(userId);
    // A brand's passwords are for its own managers and super admins, not every brand manager.
    if (!user || user.role !== "admin" || !(await managesBrand(ctx, user, brandId))) return [];

    return await ctx.db
      .query("brandCredentials")
      .withIndex("by_brand", (q) => q.eq("brandId", brandId))
      .collect();
  },
});

export const addCredential = mutation({
  args: {
    brandId: v.id("brands"),
    platform: v.string(),
    label: v.optional(v.string()),
    username: v.optional(v.string()),
    password: v.optional(v.string()),
    url: v.optional(v.string()),
    notes: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const { _id: userId } = await requireBrandManager(ctx, args.brandId);

    return await ctx.db.insert("brandCredentials", {
      ...args,
      createdBy: userId,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
  },
});

export const updateCredential = mutation({
  args: {
    credentialId: v.id("brandCredentials"),
    platform: v.optional(v.string()),
    label: v.optional(v.string()),
    username: v.optional(v.string()),
    password: v.optional(v.string()),
    url: v.optional(v.string()),
    notes: v.optional(v.string()),
  },
  handler: async (ctx, { credentialId, ...fields }) => {
    const credential = await ctx.db.get(credentialId);
    if (!credential) throw new Error("This saved login no longer exists");
    await requireBrandManager(ctx, credential.brandId);

    const updates: Record<string, unknown> = { updatedAt: Date.now() };
    for (const [k, val] of Object.entries(fields)) {
      if (val !== undefined) updates[k] = val;
    }
    await ctx.db.patch(credentialId, updates);
  },
});

export const deleteCredential = mutation({
  args: { credentialId: v.id("brandCredentials") },
  handler: async (ctx, { credentialId }) => {
    const credential = await ctx.db.get(credentialId);
    if (!credential) return;
    await requireBrandManager(ctx, credential.brandId);

    await ctx.db.delete(credentialId);
  },
});
