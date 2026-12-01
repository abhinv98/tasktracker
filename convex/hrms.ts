import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { logAudit, nameOf, refuseOwn, requireRole, staffLine, whoIs, type StaffRow } from "./lib/hrms";
import { atLeast, closesLoop, hrmsRoleOf, maySetManager } from "./lib/hrmsRole";

// HRMS inside the task tracker: people and who they report to. Every function
// checks the caller itself (lib/hrms); the pages only hide what the server
// would refuse anyway.

/** Who I am in HRMS, who I report to and who reports to me. null: no HRMS for this account. */
export const me = query({
  args: {},
  handler: async (ctx) => {
    const who = await whoIs(ctx);
    if (!who) return null;
    const { employee, line } = who;
    const person = (e: StaffRow) => ({ employeeId: e._id, name: nameOf(e.user), designation: e.user.designation });
    const manager = employee?.managerId ? line.find((e) => e._id === employee.managerId) : undefined;
    return {
      role: who.role,
      employeeId: employee?._id ?? null,
      manager: manager ? person(manager) : null,
      reports: employee ? line.filter((e) => e.managerId === employee._id).map(person) : [],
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
    // Every staff account's record is in the line, so it says who has one.
    const have = new Set(who.line.map((e) => e.userId));
    for (const user of staff) if (!have.has(user._id)) await ctx.db.insert("employees", { userId: user._id });
  },
});

/** HR's list of staff with who each reports to. null for anyone below HR. */
export const people = query({
  args: {},
  handler: async (ctx) => {
    const who = await whoIs(ctx);
    if (!who || !atLeast(who.role, "hr")) return null;

    const { line } = who;
    const byUser = new Map(line.map((e) => [e.userId, e._id]));
    const reports = new Map<Id<"employees">, number>();
    for (const e of line) if (e.managerId) reports.set(e.managerId, (reports.get(e.managerId) ?? 0) + 1);

    // A starting value HR can take: the lead of the person's team, when all
    // their teams point at one lead who is not themselves.
    const leadOf = new Map((await ctx.db.query("teams").collect()).map((t) => [t._id, t.leadId]));
    const leads = new Map<Id<"users">, Set<Id<"employees">>>();
    for (const ut of await ctx.db.query("userTeams").collect()) {
      const leadId = leadOf.get(ut.teamId);
      const lead = leadId && leadId !== ut.userId ? byUser.get(leadId) : undefined;
      if (lead) leads.set(ut.userId, (leads.get(ut.userId) ?? new Set()).add(lead));
    }

    return line
      .map(({ user, ...e }) => {
        const mine = leads.get(e.userId);
        return {
          employeeId: e._id,
          name: nameOf(user),
          email: user.email,
          designation: user.designation,
          account: { role: user.role, isSuperAdmin: user.isSuperAdmin, isHR: user.isHR, isAccountant: user.isAccountant },
          managerId: e.managerId ?? null,
          reports: reports.get(e._id) ?? 0,
          suggestedManagerId: !e.managerId && mine?.size === 1 ? [...mine][0] : null,
          // HR does not pick their own reporting manager: a super admin does.
          canEdit: maySetManager(who.role, user) && (who.role === "admin" || e._id !== who.employee?._id),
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
    const line = await staffLine(ctx);
    const employee = line.find((e) => e._id === employeeId);
    if (!employee) throw new Error("This person is no longer in the list. Refresh the page.");
    refuseOwn(viewer, employeeId, "reporting manager");
    if (!maySetManager(viewer.role, employee.user)) {
      throw new Error("Only a super admin can change who a super admin reports to.");
    }
    if ((employee.managerId ?? null) === managerId) return;

    const manager = managerId ? line.find((e) => e._id === managerId) : undefined;
    if (managerId) {
      if (!manager) throw new Error("That person cannot be picked any more. Refresh the page.");
      if (closesLoop(new Map(line.map((e) => [e._id, e.managerId])), employeeId, managerId)) {
        throw new Error(
          managerId === employeeId
            ? "Nobody reports to themselves."
            : `${nameOf(manager.user)} already reports up to ${nameOf(employee.user)}, so this would make a loop.`,
        );
      }
    }

    const before = employee.managerId ? line.find((e) => e._id === employee.managerId) : undefined;
    await ctx.db.patch(employeeId, { managerId: managerId ?? undefined });
    await logAudit(ctx, viewer, {
      action: "employee.manager",
      entityTable: "employees",
      entityId: employeeId,
      employeeId,
      summary: manager
        ? `${nameOf(employee.user)} now reports to ${nameOf(manager.user)}`
        : `${nameOf(employee.user)} no longer reports to anyone`,
      before: { manager: before ? nameOf(before.user) : null },
      after: { manager: manager ? nameOf(manager.user) : null },
    });
  },
});
