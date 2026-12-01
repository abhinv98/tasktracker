import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { getAuthUserId } from "./internalAuth";
import { atLeast, cleanLine, hrmsRoleOf, type HrmsRole } from "./hrmsRole";

// Access for every HRMS function. Pages are only guarded in the browser, so
// each function asks here who is calling. The names follow the HRMS app's
// lib/permissions (getViewer, requireViewer, requireRole) so its modules can
// be brought across with few edits.

type Ctx = QueryCtx | MutationCtx;

/** The signed-in person as HRMS sees them: their HR record plus who they are in HRMS. */
export type Viewer = Doc<"employees"> & { role: HrmsRole; name: string; user: Doc<"users"> };

export const nameOf = (user: { name?: string; email?: string } | null | undefined) =>
  user?.name ?? user?.email ?? "Unnamed";

/** A staff member's HR record with their account. */
export type StaffRow = Doc<"employees"> & { user: Doc<"users"> };

/**
 * The reporting line: everyone still on staff and who they report to. A link
 * to someone who left (deleted, or now a freelancer) reads as not set. Every
 * reading of the line goes through here; Phase 2 approvals must walk it from
 * this too, never from employees.managerId directly.
 */
export async function staffLine(ctx: Ctx): Promise<StaffRow[]> {
  const rows: StaffRow[] = [];
  for (const e of await ctx.db.query("employees").collect()) {
    const user = await ctx.db.get(e.userId);
    if (user && hrmsRoleOf(user, false)) rows.push({ ...e, user });
  }
  return cleanLine(rows);
}

/**
 * Who is calling, or null when they have no HRMS (signed out, portal client,
 * outside reviewer, freelancer), with the reporting line. `employee` is null
 * until their HR record is made, which opening HRMS does (hrms.enter).
 */
export async function whoIs(
  ctx: Ctx,
): Promise<{ user: Doc<"users">; role: HrmsRole; employee: StaffRow | null; line: StaffRow[] } | null> {
  const userId = await getAuthUserId(ctx);
  const user = userId ? await ctx.db.get(userId) : null;
  if (!user || !hrmsRoleOf(user, false)) return null;
  const line = await staffLine(ctx);
  const employee = line.find((e) => e.userId === user._id) ?? null;
  const hasReports = !!employee && line.some((e) => e.managerId === employee._id);
  const role = hrmsRoleOf(user, hasReports);
  return role ? { user, role, employee, line } : null;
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
