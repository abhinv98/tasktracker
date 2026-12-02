import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { getAuthUserId } from "./internalAuth";
import { endSessions } from "../users";
import { atLeast, cleanLine, hrmsRoleOf, type HrmsRole } from "./hrmsRole";
import { indiaDate } from "./hrDates";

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
 * One staff member's row from the line, or null when the row is gone or its
 * account is no longer staff. Use instead of ctx.db.get on an employee.
 */
export async function staffOne(ctx: Ctx, id: Id<"employees">): Promise<StaffRow | null> {
  // ponytail: reads the whole line for one person, so "reports to" is cleaned
  // in one place. In a loop, read staffLine once and look people up from it.
  return (await staffLine(ctx)).find((e) => e._id === id) ?? null;
}

/**
 * The day someone joined: HR's date when set, else the day their HR record was
 * made (India date), so nobody is absent for days before they were in HRMS.
 */
export const joiningDateOf = (e: Doc<"employees">) =>
  e.joiningDate ?? indiaDate(e._creationTime);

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

/**
 * Switch someone's login off or back on. Off: the account stays with its
 * history, every function treats it as signed out (lib/internalAuth), open
 * sessions end now, and they leave the staff list and the pickers. For people
 * who left; removing a user outright is still Users & Teams' job.
 */
export async function setLoginOff(ctx: MutationCtx, userId: Id<"users">, off: boolean) {
  const user = await ctx.db.get(userId);
  if (!user || (user.isDeactivated === true) === off) return;
  await ctx.db.patch(userId, { isDeactivated: off ? true : undefined });
  if (off) await endSessions(ctx, userId);
}

/**
 * HR does not change their own record: another HR person or a super admin
 * does. A super admin may, since somebody has to be able to.
 */
export function refuseOwn(viewer: Pick<Viewer, "_id" | "role">, employeeId: Id<"employees">, what: string) {
  if (viewer._id === employeeId && viewer.role !== "admin") {
    throw new Error(`You cannot change your own ${what}. Ask another HR person or a super admin.`);
  }
}

export async function requireRole(ctx: Ctx, minimum: HrmsRole): Promise<Viewer> {
  const viewer = await requireViewer(ctx);
  if (!atLeast(viewer.role, minimum)) throw new Error("Not authorized");
  return viewer;
}

/**
 * Payroll people: super admins, HR and the accountant (all ride on the admin
 * role). They see and run pay; nobody else sees anyone's pay but their own.
 */
export const mayPayroll = (user: Pick<Doc<"users">, "role" | "isSuperAdmin" | "isHR" | "isAccountant">) =>
  user.role === "admin" && (user.isSuperAdmin === true || user.isHR === true || user.isAccountant === true);

/** The payroll people on staff, to tell them something needs a decision. */
export async function payrollPeople(ctx: Ctx) {
  return (await staffLine(ctx)).filter((e) => mayPayroll(e.user));
}

export async function requirePayroll(ctx: Ctx): Promise<Viewer> {
  const viewer = await requireViewer(ctx);
  if (!mayPayroll(viewer.user)) throw new Error("Not authorized");
  return viewer;
}

/**
 * Nobody decides their own pay: salary, loan, claim or declaration check.
 * Unlike refuseOwn, a super admin is refused too.
 */
export function refuseOwnPay(viewer: Pick<Viewer, "_id">, employeeId: Id<"employees">, what: string) {
  if (viewer._id === employeeId) {
    throw new Error(`You cannot ${what}. Ask another payroll person or a super admin.`);
  }
}

/** HR and admins see everyone; managers see their reports; everyone sees themselves. */
export async function canViewEmployee(ctx: Ctx, viewer: Viewer, employeeId: Id<"employees">) {
  if (atLeast(viewer.role, "hr")) return true;
  if (viewer._id === employeeId) return true;
  if (viewer.role === "manager") {
    const target = await staffOne(ctx, employeeId);
    return target?.managerId === viewer._id;
  }
  return false;
}

export async function requireCanViewEmployee(ctx: Ctx, viewer: Viewer, employeeId: Id<"employees">) {
  if (!(await canViewEmployee(ctx, viewer, employeeId))) {
    throw new Error("You do not have access to this employee's records.");
  }
}

/** HRMS settings are one row. Read and write them only here, so there is never a second. */
export async function readSettings(ctx: Ctx) {
  return await ctx.db.query("hrSettings").first();
}

export async function writeSettings(ctx: MutationCtx, patch: Partial<Omit<Doc<"hrSettings">, "_id" | "_creationTime">>) {
  const row = await readSettings(ctx);
  if (row) await ctx.db.patch(row._id, patch);
  else await ctx.db.insert("hrSettings", patch);
}

/**
 * Name and avatar for history lists: from the line, else from the HR record and
 * account of someone who left, else "Former employee". Display only.
 */
export async function displayPerson(ctx: Ctx, staff: Map<Id<"employees">, StaffRow>, id: Id<"employees">) {
  const row = staff.get(id);
  const user = row ? row.user : await ctx.db.get(id).then((e) => (e ? ctx.db.get(e.userId) : null));
  return user ? { name: nameOf(user), avatarUrl: user.avatarUrl ?? null } : { name: "Former employee", avatarUrl: null };
}

/** Used by attendance/leave screens to scope down to "my team". */
export async function visibleEmployeeIds(ctx: Ctx, viewer: Viewer): Promise<Id<"employees">[] | "all"> {
  if (atLeast(viewer.role, "hr")) return "all";
  if (viewer.role === "manager") {
    const reports = (await staffLine(ctx)).filter((e) => e.managerId === viewer._id);
    return [viewer._id, ...reports.map((r) => r._id)];
  }
  return [viewer._id];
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

/** The subset of `next` whose values differ from `prev`, plus the old values. */
export function diffFields<T extends Record<string, unknown>>(
  prev: T,
  next: Partial<T>,
): { before: Partial<T>; after: Partial<T>; changed: (keyof T)[] } {
  const before: Partial<T> = {};
  const after: Partial<T> = {};
  const changed: (keyof T)[] = [];
  for (const key of Object.keys(next) as (keyof T)[]) {
    if (next[key] === undefined) continue;
    if (prev[key] !== next[key]) {
      before[key] = prev[key];
      after[key] = next[key];
      changed.push(key);
    }
  }
  return { before, after, changed };
}
