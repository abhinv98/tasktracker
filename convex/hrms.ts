import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { logAudit, nameOf, requireRole, whoIs } from "./lib/hrms";
import { atLeast, closesLoop, hrmsRoleOf } from "./lib/hrmsRole";

// HRMS inside the task tracker: people and who they report to. Every function
// checks the caller itself (lib/hrms); the pages only hide what the server
// would refuse anyway.

/** Who I am in HRMS, who I report to and who reports to me. null: no HRMS for this account. */
export const me = query({
  args: {},
  handler: async (ctx) => {
    const who = await whoIs(ctx);
    if (!who) return null;
    const { employee } = who;
    const person = async (e: Doc<"employees"> | null) => {
      const user = e && (await ctx.db.get(e.userId));
      return user && hrmsRoleOf(user, false) ? { name: nameOf(user), designation: user.designation } : null;
    };
    const reports = employee
      ? await ctx.db
          .query("employees")
          .withIndex("by_manager", (q) => q.eq("managerId", employee._id))
          .collect()
      : [];
    return {
      role: who.role,
      employeeId: employee?._id ?? null,
      manager: employee?.managerId ? await person(await ctx.db.get(employee.managerId)) : null,
      reports: (await Promise.all(reports.map(person))).filter((p) => p !== null),
    };
  },
});

/**
 * Opening HRMS. Gives the caller their HR record if they have none; for HR and
 * super admins it does the same for every staff account, so the People list
 * is complete without a hook in sign-up.
 */
export const enter = mutation({
  args: {},
  handler: async (ctx) => {
    const who = await whoIs(ctx);
    if (!who) throw new Error("Not authorized");
    // ponytail: reads every user each time HR opens HRMS. Fine for a company
    // of tens; move to sign-up or a nightly job if it grows to hundreds.
    const staff = atLeast(who.role, "hr")
      ? (await ctx.db.query("users").collect()).filter((u) => hrmsRoleOf(u, false))
      : [who.user];
    const have = new Set((await ctx.db.query("employees").collect()).map((e) => e.userId));
    for (const user of staff) if (!have.has(user._id)) await ctx.db.insert("employees", { userId: user._id });
  },
});

/** HR's list of staff with who each reports to. null for anyone below HR. */
export const people = query({
  args: {},
  handler: async (ctx) => {
    const who = await whoIs(ctx);
    if (!who || !atLeast(who.role, "hr")) return null;

    const employees = await ctx.db.query("employees").collect();
    const users = new Map<Id<"users">, Doc<"users">>();
    for (const e of employees) {
      const user = await ctx.db.get(e.userId);
      if (user && hrmsRoleOf(user, false)) users.set(user._id, user);
    }
    const staff = employees.filter((e) => users.has(e.userId));
    const byUser = new Map(staff.map((e) => [e.userId, e._id]));
    const reports = new Map<Id<"employees">, number>();
    for (const e of staff) if (e.managerId) reports.set(e.managerId, (reports.get(e.managerId) ?? 0) + 1);

    // A starting value HR can take: the lead of the person's team, when all
    // their teams point at one lead who is not themselves.
    const leadOf = new Map((await ctx.db.query("teams").collect()).map((t) => [t._id, t.leadId]));
    const leads = new Map<Id<"users">, Set<Id<"employees">>>();
    for (const ut of await ctx.db.query("userTeams").collect()) {
      const leadId = leadOf.get(ut.teamId);
      const lead = leadId && leadId !== ut.userId ? byUser.get(leadId) : undefined;
      if (lead) leads.set(ut.userId, (leads.get(ut.userId) ?? new Set()).add(lead));
    }

    return staff
      .map((e) => {
        const user = users.get(e.userId)!;
        const mine = leads.get(e.userId);
        return {
          employeeId: e._id,
          name: nameOf(user),
          email: user.email,
          designation: user.designation,
          account: { role: user.role, isSuperAdmin: user.isSuperAdmin, isHR: user.isHR, isAccountant: user.isAccountant },
          // A manager who left the staff list reads as not set.
          managerId: e.managerId && staff.some((m) => m._id === e.managerId) ? e.managerId : null,
          reports: reports.get(e._id) ?? 0,
          suggestedManagerId: !e.managerId && mine?.size === 1 ? [...mine][0] : null,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  },
});

/** HR sets or clears who someone reports to. Approvals will go up this line. */
export const setManager = mutation({
  args: { employeeId: v.id("employees"), managerId: v.union(v.id("employees"), v.null()) },
  handler: async (ctx, { employeeId, managerId }) => {
    const viewer = await requireRole(ctx, "hr");
    const all = await ctx.db.query("employees").collect();
    const employee = all.find((e) => e._id === employeeId);
    const user = employee && (await ctx.db.get(employee.userId));
    if (!employee || !user) throw new Error("This person is no longer in the list. Refresh the page.");
    if ((employee.managerId ?? null) === managerId) return;

    const manager = managerId ? all.find((e) => e._id === managerId) : undefined;
    const managerUser = manager ? await ctx.db.get(manager.userId) : null;
    if (managerId) {
      if (!manager || !hrmsRoleOf(managerUser, false)) {
        throw new Error("That person cannot be picked any more. Refresh the page.");
      }
      if (closesLoop(new Map(all.map((e) => [e._id, e.managerId])), employeeId, managerId)) {
        throw new Error(
          managerId === employeeId
            ? "Nobody reports to themselves."
            : `${nameOf(managerUser)} already reports up to ${nameOf(user)}, so this would make a loop.`,
        );
      }
    }

    const before = employee.managerId ? all.find((e) => e._id === employee.managerId) : undefined;
    const beforeUser = before ? await ctx.db.get(before.userId) : null;
    await ctx.db.patch(employeeId, { managerId: managerId ?? undefined });
    await logAudit(ctx, viewer, {
      action: "employee.manager",
      entityTable: "employees",
      entityId: employeeId,
      employeeId,
      summary: managerId
        ? `${nameOf(user)} now reports to ${nameOf(managerUser)}`
        : `${nameOf(user)} no longer reports to anyone`,
      before: { manager: before ? nameOf(beforeUser) : null },
      after: { manager: managerId ? nameOf(managerUser) : null },
    });
  },
});
