import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { getAuthUserId } from "./internalAuth";
import { atLeast, hrmsRoleOf, type HrmsRole } from "./hrmsRole";

// Access for every HRMS function. Pages are only guarded in the browser, so
// each function asks here who is calling. The names follow the HRMS app's
// lib/permissions (getViewer, requireViewer, requireRole) so its modules can
// be brought across with few edits.

type Ctx = QueryCtx | MutationCtx;

/** The signed-in person as HRMS sees them: their HR record plus who they are in HRMS. */
export type Viewer = Doc<"employees"> & { role: HrmsRole; name: string; user: Doc<"users"> };

export const nameOf = (user: { name?: string; email?: string } | null | undefined) =>
  user?.name ?? user?.email ?? "Unnamed";

/**
 * Who is calling, or null when they have no HRMS (signed out, portal client,
 * outside reviewer, freelancer). `employee` is null until their HR record is
 * made, which opening HRMS does (hrms.enter).
 */
export async function whoIs(
  ctx: Ctx,
): Promise<{ user: Doc<"users">; role: HrmsRole; employee: Doc<"employees"> | null } | null> {
  const userId = await getAuthUserId(ctx);
  const user = userId ? await ctx.db.get(userId) : null;
  if (!user) return null;
  const employee = await ctx.db
    .query("employees")
    .withIndex("by_user", (q) => q.eq("userId", user._id))
    .unique();
  const hasReports =
    !!employee &&
    !!(await ctx.db
      .query("employees")
      .withIndex("by_manager", (q) => q.eq("managerId", employee._id))
      .first());
  const role = hrmsRoleOf(user, hasReports);
  return role ? { user, role, employee } : null;
}

export async function getViewer(ctx: Ctx): Promise<Viewer | null> {
  const who = await whoIs(ctx);
  return who?.employee ? { ...who.employee, role: who.role, name: nameOf(who.user), user: who.user } : null;
}

export async function requireViewer(ctx: Ctx): Promise<Viewer> {
  const viewer = await getViewer(ctx);
  if (!viewer) throw new Error("Not authorized");
  return viewer;
}

export async function requireRole(ctx: Ctx, minimum: HrmsRole): Promise<Viewer> {
  const viewer = await requireViewer(ctx);
  if (!atLeast(viewer.role, minimum)) throw new Error("Not authorized");
  return viewer;
}

/**
 * One line in the HR audit log. Call from any mutation that changes something
 * a person would later ask "who did that?" about. Keep before and after to the
 * fields that changed.
 */
export async function logAudit(
  ctx: MutationCtx,
  actor: Viewer | null,
  entry: {
    action: string;
    entityTable: string;
    entityId: string;
    employeeId?: Id<"employees">;
    summary: string;
    before?: unknown;
    after?: unknown;
  },
) {
  await ctx.db.insert("hrAuditLog", {
    actorId: actor?._id,
    actorName: actor?.name ?? "System",
    ...entry,
    createdAt: Date.now(),
  });
}
