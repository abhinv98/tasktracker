import { createAccount, invalidateSessions, modifyAccountCredentials } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { makeFunctionReference } from "convex/server";
import { action, mutation, query } from "./_generated/server";
import type { DataModel, Id } from "./_generated/dataModel";
import { managesBrand, requireAdmin, requireBrandManager } from "./lib/guards";
import { removeUserAndCleanup } from "./users";

/** String refs avoid `api.*` here — prevents TS7022 circular inference (see passwordChange.ts). */
const assertCanCreateRef = makeFunctionReference<
  "query",
  { email: string; brandId: Id<"brands"> },
  null
>("clientUsers:assertAdminAndEmailFree");

const getClientEmailRef = makeFunctionReference<
  "query",
  { userId: Id<"users"> },
  string
>("clientUsers:adminGetClientEmail");

/** Guard behind adminCreateClientUser: caller must manage the brand, brand must exist, email must be unused. */
export const assertAdminAndEmailFree = query({
  args: { email: v.string(), brandId: v.id("brands") },
  handler: async (ctx, { email, brandId }) => {
    await requireBrandManager(ctx, brandId);
    const brand = await ctx.db.get(brandId);
    if (!brand) throw new Error("Brand not found");
    const existing = await ctx.db
      .query("users")
      .withIndex("email", (q) => q.eq("email", email))
      .first();
    if (existing) throw new Error("A user with this email already exists");
    return null;
  },
});

/** Guard behind adminResetClientPassword: target must be a client account, of a brand the caller manages. */
export const adminGetClientEmail = query({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const target = await ctx.db.get(userId);
    if (!target || target.role !== "client" || !target.clientBrandId) throw new Error("Client user not found");
    await requireBrandManager(ctx, target.clientBrandId);
    if (!target.email) throw new Error("Client user has no email");
    return target.email;
  },
});

/**
 * Create a portal client login (role "client", bound to one brand).
 * Action because `createAccount` (credential creation) is action-only.
 */
export const adminCreateClientUser = action({
  args: {
    brandId: v.id("brands"),
    name: v.string(),
    email: v.string(),
    password: v.string(),
  },
  handler: async (ctx, { brandId, name, email, password }) => {
    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail) throw new Error("Email is required");
    if (password.length < 8) throw new Error("Password must be at least 8 characters");

    await ctx.runQuery(assertCanCreateRef, { email: normalizedEmail, brandId });

    await createAccount<DataModel>(ctx, {
      provider: "password",
      account: { id: normalizedEmail, secret: password },
      profile: {
        name: name.trim() || normalizedEmail,
        email: normalizedEmail,
        role: "client",
        clientBrandId: brandId,
      },
    });

    return { success: true, email: normalizedEmail };
  },
});

/** Admin sets a new password for a client login (no current password needed). */
export const adminResetClientPassword = action({
  args: { userId: v.id("users"), newPassword: v.string() },
  handler: async (ctx, { userId, newPassword }) => {
    if (newPassword.length < 8) {
      throw new Error("New password must be at least 8 characters");
    }
    const email = await ctx.runQuery(getClientEmailRef, { userId });
    await modifyAccountCredentials(ctx, {
      provider: "password",
      account: { id: email, secret: newPassword },
    });
    // Sign out sessions opened with the old password.
    await invalidateSessions(ctx, { userId });
    return { success: true, email };
  },
});

/** All portal client logins across brands, for the Users & Teams "Clients" tab. */
export const listAllClientUsers = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireAdmin(ctx);
    const every = await ctx.db
      .query("users")
      .withIndex("by_role", (q) => q.eq("role", "client"))
      .collect();
    const brandIds = [...new Set(every.map((u) => u.clientBrandId).filter(Boolean))];
    // Only the logins of brands the caller manages; a super admin manages them all.
    const mine = new Set<string>();
    for (const id of brandIds) if (await managesBrand(ctx, me, id!)) mine.add(id!);
    const users = every.filter((u) => u.clientBrandId && mine.has(u.clientBrandId));
    const brands = await Promise.all(brandIds.map((id) => ctx.db.get(id!)));
    const brandById = new Map(brands.filter(Boolean).map((b) => [b!._id, b!]));
    return users.map((u) => {
      const brand = u.clientBrandId ? brandById.get(u.clientBrandId) : undefined;
      return {
        _id: u._id,
        name: u.name,
        email: u.email,
        _creationTime: u._creationTime,
        brandId: u.clientBrandId ?? null,
        brandName: brand?.name ?? "Unknown brand",
        brandColor: brand?.color ?? "#171717",
      };
    });
  },
});

export const listClientUsers = query({
  args: { brandId: v.id("brands") },
  handler: async (ctx, { brandId }) => {
    if (!(await managesBrand(ctx, await requireAdmin(ctx), brandId))) return [];
    const users = await ctx.db
      .query("users")
      .withIndex("by_client_brand", (q) => q.eq("clientBrandId", brandId))
      .collect();
    return users
      .filter((u) => u.role === "client")
      .map((u) => ({
        _id: u._id,
        name: u.name,
        email: u.email,
        _creationTime: u._creationTime,
      }));
  },
});

/** Delete a client login — kills auth accounts/sessions immediately via shared teardown. */
export const deleteClientUser = mutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const target = await ctx.db.get(userId);
    if (!target || target.role !== "client" || !target.clientBrandId) throw new Error("Client user not found");
    await requireBrandManager(ctx, target.clientBrandId);
    await removeUserAndCleanup(ctx, userId);
  },
});
