import { getAuthUserId as getAnyAuthUserId } from "@convex-dev/auth/server";
import { getAuthUserId, getSelfUserId } from "./lib/internalAuth";
import { standing, today } from "./lib/candidates";
import { managesBrand } from "./lib/guards";
import { internalMutation, mutation, query } from "./_generated/server";
import type { MutationCtx } from "./_generated/server";
import { Id } from "./_generated/dataModel";
import { v } from "convex/values";
import { isFinished } from "./lib/taskDone";

/** Shared user teardown (teams, notifications, auth sessions, user row). Used by deleteUser, clientUsers and internal migrations. */
export async function removeUserAndCleanup(
  ctx: MutationCtx,
  targetUserId: Id<"users">
): Promise<void> {
  const targetUser = await ctx.db.get(targetUserId);
  if (!targetUser) return;

  // Their connected Google Calendar (a stored token) must not outlive the account.
  const calendars = await ctx.db
    .query("echoCalendars")
    .withIndex("by_user", (q) => q.eq("userId", targetUserId))
    .collect();
  for (const c of calendars) await ctx.db.delete(c._id);

  const userTeams = await ctx.db
    .query("userTeams")
    .withIndex("by_user", (q) => q.eq("userId", targetUserId))
    .collect();
  for (const ut of userTeams) {
    await ctx.db.delete(ut._id);
  }

  const managed = await ctx.db
    .query("brandManagers")
    .withIndex("by_manager", (q) => q.eq("managerId", targetUserId))
    .collect();
  for (const bm of managed) {
    await ctx.db.delete(bm._id);
  }

  const notifs = await ctx.db
    .query("notifications")
    .withIndex("by_recipient", (q) => q.eq("recipientId", targetUserId))
    .collect();
  for (const n of notifs) {
    await ctx.db.delete(n._id);
  }

  const authAccounts = await ctx.db.query("authAccounts").collect();
  const userAuthAccounts = authAccounts.filter((a: any) => a.userId === targetUserId);
  for (const account of userAuthAccounts) {
    await ctx.db.delete(account._id);
  }
  const authSessions = await ctx.db.query("authSessions").collect();
  const userSessions = authSessions.filter((s: any) => s.userId === targetUserId);
  for (const session of userSessions) {
    const refreshTokens = await ctx.db.query("authRefreshTokens").collect();
    const sessionTokens = refreshTokens.filter((t: any) => t.sessionId === session._id);
    for (const token of sessionTokens) {
      await ctx.db.delete(token._id);
    }
    await ctx.db.delete(session._id);
  }

  // Drop the consumed invite rather than re-arming it: a removed user must
  // not be able to sign up again with their old role/team. Re-inviting is
  // an explicit admin action.
  if (targetUser.email) {
    const email = targetUser.email;
    const invites = await ctx.db
      .query("invites")
      .withIndex("by_email", (q) => q.eq("email", email))
      .collect();
    for (const inv of invites) {
      if (inv.used) await ctx.db.delete(inv._id);
    }
  }

  await ctx.db.delete(targetUserId);
}

export const getCurrentUser = query({
  args: {},
  handler: async (ctx) => {
    // Intentionally allows portal client accounts too — the portal layout
    // and role-based routing rely on it. Everything else in this file uses
    // the internal wrapper that rejects clients.
    const userId = await getAnyAuthUserId(ctx);
    if (!userId) return null;
    const user = await ctx.db.get(userId);
    return user;
  },
});

export const listAllUsers = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const currentUser = await ctx.db.get(userId);
    if (!currentUser || currentUser.role !== "admin") {
      return null;
    }
    const allUsers = await ctx.db.query("users").collect();
    // Portal client logins live in the Clients tab (clientUsers.listAllClientUsers)
    const users = allUsers.filter((u) => u.role !== "client");
    const userTeams = await ctx.db.query("userTeams").collect();
    const teams = await ctx.db.query("teams").collect();

    return users.map((user) => {
      const teamsForUser = userTeams
        .filter((ut) => ut.userId === user._id)
        .map((ut) => teams.find((t) => t._id === ut.teamId))
        .filter(Boolean);
      return { ...user, teams: teamsForUser };
    });
  },
});

export const listEmployees = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const users = await ctx.db.query("users").collect();
    // An outside reviewer is not someone to assign work to.
    return users.filter((u) => u.role === "employee" && u.isReviewer !== true);
  },
});

export const listManagers = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const users = await ctx.db.query("users").collect();
    return users.filter((u) => u.role === "admin");
  },
});

/** Only the owner reads the user audit log. Not a role flag: it's one person. */
const AUDIT_LOG_EMAILS = ["98abrai@gmail.com"];

/** Mirrors getDisplayRole in src/lib/roles.ts (Convex can't import from src/). */
function roleLabel(u: any): string {
  if (!u) return "Unknown";
  if (u.isSuperAdmin) return "Super Admin";
  if (u.isHR) return "HR";
  if (u.isAccountant) return "Accountant";
  if (u.role === "admin") return "Brand Manager";
  if (u.isFreelancer) return "Freelancer";
  return "Employee";
}

async function logUserChange(
  ctx: MutationCtx,
  actor: any,
  target: any,
  action: "role_changed" | "user_deleted",
  from?: string,
  to?: string
) {
  await ctx.db.insert("userAuditLog", {
    actorId: actor._id,
    actorName: actor.name ?? actor.email ?? "Unknown",
    targetName: target?.name ?? target?.email ?? "Unknown",
    action,
    from,
    to,
    timestamp: Date.now(),
  });
}

/** Newest first. Null for anyone but the owner. */
export const listUserAuditLog = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    const me = userId ? await ctx.db.get(userId) : null;
    if (!AUDIT_LOG_EMAILS.includes((me?.email ?? "").toLowerCase())) return null;
    return await ctx.db
      .query("userAuditLog")
      .withIndex("by_time")
      .order("desc")
      .take(200);
  },
});

export const updateUserRole = mutation({
  args: {
    userId: v.id("users"),
    newRole: v.union(
      v.literal("admin"),
      v.literal("employee")
    ),
    isFreelancer: v.optional(v.boolean()),
    isHR: v.optional(v.boolean()),
    isAccountant: v.optional(v.boolean()),
  },
  handler: async (ctx, { userId, newRole, isFreelancer, isHR, isAccountant }) => {
    const currentUserId = await getAuthUserId(ctx);
    if (!currentUserId) throw new Error("Not authenticated");
    const currentUser = await ctx.db.get(currentUserId);
    if (!currentUser || currentUser.role !== "admin") {
      throw new Error("Only admins can change roles");
    }

    const targetUser = await ctx.db.get(userId);
    if (targetUser?.isSuperAdmin && !currentUser.isSuperAdmin) {
      throw new Error("Only super admins can modify super admin roles");
    }
    // Also keeps the last admin: anyone else changing them is an admin too.
    if (userId === currentUserId) throw new Error("You cannot change your own role");
    // A client login made staff would get into the workspace.
    if (targetUser?.role === "client" && !currentUser.isSuperAdmin) {
      throw new Error("Only super admins can change a client login's role");
    }
    // Otherwise any Brand Manager could make anyone their equal.
    if ((newRole === "admin") !== (targetUser?.role === "admin") && !currentUser.isSuperAdmin) {
      throw new Error("Only super admins can make someone a Brand Manager or take it away");
    }
    // HR rides on the admin role; demoting out of admin clears it. Same for
    // Accountant. An omitted flag keeps its current value.
    const nextHR = newRole === "admin" ? isHR ?? targetUser?.isHR ?? false : false;
    const nextAccountant =
      newRole === "admin" ? isAccountant ?? targetUser?.isAccountant ?? false : false;
    // Both flags unlock petty cash (money), so only super admins may grant or
    // remove them — a stray dropdown click once cut HR off from petty cash.
    const hrChanged = nextHR !== (targetUser?.isHR === true);
    const accountantChanged = nextAccountant !== (targetUser?.isAccountant === true);
    if ((hrChanged || accountantChanged) && !currentUser.isSuperAdmin) {
      throw new Error("Only super admins can change HR or Accountant access");
    }
    const next = {
      role: newRole,
      // Admins are never freelancers — clear the flag on promotion.
      isFreelancer: newRole === "admin" ? false : isFreelancer ?? false,
      isHR: nextHR,
      isAccountant: nextAccountant,
    };
    await ctx.db.patch(userId, next);
    const from = roleLabel(targetUser);
    const to = roleLabel({ ...targetUser, ...next });
    if (from !== to) {
      await logUserChange(ctx, currentUser, targetUser, "role_changed", from, to);
    }
  },
});

/** Super-admin-only: resolve a target user's email so their password can be reset from the dashboard. Throws if the caller isn't a super admin or the target has no email. */
export const adminGetUserEmail = query({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const currentUserId = await getAuthUserId(ctx);
    if (!currentUserId) throw new Error("Not authenticated");
    const currentUser = await ctx.db.get(currentUserId);
    if (!currentUser?.isSuperAdmin) {
      throw new Error("Only super admins can reset passwords");
    }
    const target = await ctx.db.get(userId);
    if (!target?.email) throw new Error("Target user has no email on file");
    return target.email;
  },
});

export const createInvite = mutation({
  args: {
    email: v.string(),
    name: v.string(),
    designation: v.optional(v.string()),
    role: v.union(v.literal("admin"), v.literal("employee")),
    isFreelancer: v.optional(v.boolean()),
    teamId: v.optional(v.id("teams")),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const user = await ctx.db.get(userId);
    if (!user || user.role !== "admin") throw new Error("Only admins can create invites");
    if (args.role === "admin" && !user.isSuperAdmin) throw new Error("Only super admins can invite a Brand Manager");

    // Sign-up applies the first unused invite for an email, so replace any
    // older pending one instead of letting it win.
    const pending = await ctx.db
      .query("invites")
      .withIndex("by_email", (q) => q.eq("email", args.email))
      .collect();
    for (const inv of pending) {
      if (!inv.used) await ctx.db.delete(inv._id);
    }

    // Generate a random token
    const token = Array.from({ length: 32 }, () =>
      "abcdefghijklmnopqrstuvwxyz0123456789"[Math.floor(Math.random() * 36)]
    ).join("");

    const inviteId = await ctx.db.insert("invites", {
      ...args,
      // Freelancer is an employee-side flag only
      isFreelancer: args.role === "employee" ? args.isFreelancer : undefined,
      token,
      createdBy: userId,
      createdAt: Date.now(),
      used: false,
    });

    return { inviteId, token };
  },
});

export const getInviteByToken = query({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const invite = await ctx.db
      .query("invites")
      .withIndex("by_token", (q) => q.eq("token", token))
      .first();
    if (!invite || invite.used) return null;
    return invite;
  },
});

export const deleteUser = mutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId: targetUserId }) => {
    const currentUserId = await getAuthUserId(ctx);
    if (!currentUserId) throw new Error("Not authenticated");
    const currentUser = await ctx.db.get(currentUserId);
    if (!currentUser || currentUser.role !== "admin") throw new Error("Only admins can delete users");
    if (targetUserId === currentUserId) throw new Error("Cannot delete yourself");

    const targetUser = await ctx.db.get(targetUserId);
    if (targetUser?.isSuperAdmin && !currentUser.isSuperAdmin) {
      throw new Error("Only super admins can delete super admin accounts");
    }
    if ((targetUser?.role === "admin" || targetUser?.isHR || targetUser?.isAccountant) && !currentUser.isSuperAdmin) {
      throw new Error("Only super admins can delete a Brand Manager, HR or Accountant");
    }
    // A client login is its brand's: the same rule as clientUsers.deleteClientUser.
    if (
      targetUser?.role === "client" &&
      !(targetUser.clientBrandId && (await managesBrand(ctx, currentUser, targetUser.clientBrandId)))
    ) {
      throw new Error("Only this brand's managers can do this");
    }
    if (targetUser?.role === "admin") {
      const admins = await ctx.db.query("users").withIndex("by_role", (q) => q.eq("role", "admin")).collect();
      if (admins.length <= 1) throw new Error("Cannot delete the last admin");
    }

    // A team's leadId is required and gates every review; open tasks would
    // be stranded on a deleted assignee. Make the admin hand these over first.
    const ledTeams = await ctx.db
      .query("teams")
      .withIndex("by_lead", (q) => q.eq("leadId", targetUserId))
      .collect();
    if (ledTeams.length > 0) {
      throw new Error(
        `Assign a new team lead for ${ledTeams.map((t) => t.name).join(", ")} before deleting this user`
      );
    }
    const openTasks = (
      await ctx.db
        .query("tasks")
        .withIndex("by_assignee", (q) => q.eq("assigneeId", targetUserId))
        .collect()
    ).filter((t) => !isFinished(t.status));
    if (openTasks.length > 0) {
      throw new Error(`Reassign this user's ${openTasks.length} open task(s) before deleting them`);
    }
    // Deleting them also drops their Google connection: the Calendar would show a blank interviewer
    // while the candidate is still reminded. A booked link's interview is a Planned row, counted here.
    const day = today();
    const comingInterviews = (
      await ctx.db
        .query("hrRecords")
        .withIndex("by_tracker", (q) => q.eq("tracker", "interviews"))
        .collect()
    ).filter(
      (r) =>
        r.fields.interviewer === targetUserId &&
        r.fields.status === "Planned" &&
        typeof r.fields.date === "string" &&
        r.fields.date >= day
    );
    if (comingInterviews.length > 0) {
      throw new Error(`Give this user's ${comingInterviews.length} coming interview(s) to another interviewer before deleting them`);
    }
    // An unbooked link a candidate can still use, as booking.ts reads it: not expired, candidate still in the running.
    let openLinks = 0;
    for (const i of await ctx.db
      .query("bookingInvites")
      .withIndex("by_interviewer", (q) => q.eq("interviewerId", targetUserId))
      .collect()) {
      if (i.interviewId || i.expiresAt < Date.now()) continue;
      const candidate = await ctx.db.get(i.candidateId);
      if (candidate && standing(candidate.fields) === "Active") openLinks++;
    }
    if (openLinks > 0) {
      throw new Error(
        `This user has ${openLinks} interview booking link(s) not yet booked. Send the link again with another interviewer before deleting them`
      );
    }
    // A brief's manager is who its new content calendar tasks name as assignor.
    const managedBriefs = (
      await ctx.db
        .query("briefs")
        .withIndex("by_manager", (q) => q.eq("assignedManagerId", targetUserId))
        .collect()
    ).filter((b) => !["archived", "completed"].includes(b.status));
    if (managedBriefs.length > 0) {
      const names = managedBriefs.slice(0, 3).map((b) => b.title).join(", ");
      const more = managedBriefs.length > 3 ? ` and ${managedBriefs.length - 3} more` : "";
      throw new Error(`Assign a new manager for ${names}${more} before deleting this user`);
    }
    await logUserChange(ctx, currentUser, targetUser, "user_deleted", roleLabel(targetUser));
    await removeUserAndCleanup(ctx, targetUserId);
  },
});

/** One-off / maintenance: remove users whose name or email contains any substring (case-insensitive). Default: harshita, samhit. Run: `npx convex run users:removeUsersByNameSubstrings` */
export const removeUsersByNameSubstrings = internalMutation({
  args: {
    substrings: v.optional(v.array(v.string())),
  },
  handler: async (ctx, { substrings }) => {
    const patterns = (substrings ?? ["harshita", "samhit"]).map((p) => p.toLowerCase());
    const allUsers = await ctx.db.query("users").collect();
    const toRemove = allUsers.filter((u) => {
      const name = (u.name ?? "").toLowerCase();
      const email = (u.email ?? "").toLowerCase();
      return patterns.some((p) => name.includes(p) || email.includes(p));
    });

    const removed: string[] = [];
    const skipped: { name: string; reason: string }[] = [];

    for (const u of toRemove) {
      if (u.role === "admin") {
        const admins = await ctx.db
          .query("users")
          .withIndex("by_role", (q) => q.eq("role", "admin"))
          .collect();
        if (admins.length <= 1) {
          skipped.push({ name: u.name ?? String(u._id), reason: "last admin" });
          continue;
        }
      }
      await removeUserAndCleanup(ctx, u._id);
      removed.push(u.name ?? u.email ?? String(u._id));
    }

    return { removedCount: removed.length, removed, skipped };
  },
});

export const updateProfile = mutation({
  args: {
    name: v.string(),
    avatarUrl: v.optional(v.string()),
  },
  handler: async (ctx, { name, avatarUrl }) => {
    const userId = await getSelfUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    // A picture link loads in staff browsers; an outside reviewer may not set one.
    if (avatarUrl !== undefined && (await ctx.db.get(userId))?.isReviewer === true) throw new Error("Not authorized");
    const updates: { name?: string; avatarUrl?: string; image?: string } = { name };
    if (avatarUrl !== undefined) {
      updates.avatarUrl = avatarUrl;
      updates.image = avatarUrl;
    }
    await ctx.db.patch(userId, updates);
  },
});

export const updateProfileImage = mutation({
  args: { storageId: v.id("_storage") },
  handler: async (ctx, { storageId }) => {
    const userId = await getSelfUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const url = await ctx.storage.getUrl(storageId);
    if (!url) throw new Error("Failed to get image URL");
    await ctx.db.patch(userId, { avatarUrl: url, image: url });
  },
});

export const removeProfileImage = mutation({
  args: {},
  handler: async (ctx) => {
    const userId = await getSelfUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    await ctx.db.patch(userId, { avatarUrl: undefined, image: undefined });
  },
});

export const generateProfileUploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    const userId = await getSelfUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    return await ctx.storage.generateUploadUrl();
  },
});

// Tags the finance/accounts people. Run once after deploy:
// `npx convex run users:setAccountants`.
export const setAccountants = internalMutation({
  args: {},
  handler: async (ctx) => {
    const allUsers = await ctx.db.query("users").collect();
    let updated = 0;
    for (const u of allUsers) {
      if ((u.name ?? "").toLowerCase().includes("janshi")) {
        await ctx.db.patch(u._id, { isAccountant: true });
        updated++;
      }
    }
    return { updated };
  },
});

export const setSuperAdmins = internalMutation({
  args: {},
  handler: async (ctx) => {
    const allUsers = await ctx.db.query("users").collect();
    let updated = 0;
    for (const u of allUsers) {
      const name = (u.name ?? "").toLowerCase();
      if (name.includes("mayur") || name.includes("vivek") || name.includes("abhinav")) {
        await ctx.db.patch(u._id, { isSuperAdmin: true });
        updated++;
      }
    }
    return { updated };
  },
});

// Flags ONLY Vivek & Mayur as oversight admins (silent task tag + oversight
// board + daily digest). Deliberately excludes Abhinav and other super-admins.
// Run once after deploy: `npx convex run users:setOversightAdmins`.
export const setOversightAdmins = internalMutation({
  args: {},
  handler: async (ctx) => {
    const allUsers = await ctx.db.query("users").collect();
    let updated = 0;
    for (const u of allUsers) {
      const name = (u.name ?? "").toLowerCase();
      // Abhinav included so the owner can verify the oversight feature.
      const shouldTag =
        name.includes("mayur") ||
        name.includes("vivek") ||
        name.includes("abhinav");
      if (shouldTag && u.isOversightAdmin !== true) {
        await ctx.db.patch(u._id, { isOversightAdmin: true });
        updated++;
      } else if (!shouldTag && u.isOversightAdmin === true) {
        // Keep the set strictly Vivek & Mayur if names change.
        await ctx.db.patch(u._id, { isOversightAdmin: false });
        updated++;
      }
    }
    return { updated };
  },
});

export const migrateManagersToAdmin = internalMutation({
  args: {},
  handler: async (ctx) => {
    const allUsers = await ctx.db.query("users").collect();
    let migrated = 0;
    for (const u of allUsers) {
      if ((u.role as string) === "manager") {
        await ctx.db.patch(u._id, { role: "admin" });
        migrated++;
      }
    }

    const allInvites = await ctx.db.query("invites").collect();
    let invitesMigrated = 0;
    for (const inv of allInvites) {
      if ((inv.role as string) === "manager") {
        await ctx.db.patch(inv._id, { role: "admin" });
        invitesMigrated++;
      }
    }

    return { migrated, invitesMigrated };
  },
});

export const _cleanOrphanedAuthAccounts = internalMutation({
  args: {},
  handler: async (ctx) => {
    const allUsers = await ctx.db.query("users").collect();
    const userIds = new Set(allUsers.map((u) => u._id));

    const authAccounts = await ctx.db.query("authAccounts").collect();
    let cleaned = 0;
    for (const account of authAccounts) {
      if (!userIds.has(account.userId as any)) {
        await ctx.db.delete(account._id);
        cleaned++;
      }
    }

    const authSessions = await ctx.db.query("authSessions").collect();
    for (const session of authSessions) {
      if (!userIds.has(session.userId as any)) {
        const refreshTokens = await ctx.db.query("authRefreshTokens").collect();
        for (const token of refreshTokens) {
          if ((token as any).sessionId === session._id) {
            await ctx.db.delete(token._id);
          }
        }
        await ctx.db.delete(session._id);
        cleaned++;
      }
    }

    // Drop consumed invites of deleted users (never re-arm them; see
    // removeUserAndCleanup)
    const allInvites = await ctx.db.query("invites").collect();
    const existingEmails = new Set(allUsers.map((u) => u.email).filter(Boolean));
    for (const inv of allInvites) {
      if (inv.used && inv.email && !existingEmails.has(inv.email)) {
        await ctx.db.delete(inv._id);
        cleaned++;
      }
    }

    return { cleaned };
  },
});
