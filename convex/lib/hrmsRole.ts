// Who someone is in HRMS. Worked out from their task tracker account each
// time, never stored a second time, so the two cannot drift apart.
// No server imports: the sidebar and the landing page use this too.
// Check: npx tsx scripts/hrmsRole.check.ts

export type HrmsRole = "admin" | "hr" | "manager" | "employee";

type Account = {
  role?: string;
  isSuperAdmin?: boolean;
  isHR?: boolean;
  isReviewer?: boolean;
  isFreelancer?: boolean;
  isDeactivated?: boolean;
};

/**
 * Super admin is HRMS admin, HR is hr, anyone with people reporting to them is
 * manager, the rest of the staff are employee. null means no HRMS at all:
 * signed out, a portal client, an outside reviewer, a freelancer (not on
 * the payroll), or someone whose login was switched off when they left. Super admin and HR ride on the admin role, as everywhere else.
 */
export function hrmsRoleOf(user: Account | null | undefined, hasReports: boolean): HrmsRole | null {
  if (!user || user.role === "client" || user.isReviewer === true || user.isFreelancer === true) return null;
  // Someone who left: their login is off and they are out of the staff list.
  if (user.isDeactivated === true) return null;
  if (user.role === "admin" && user.isSuperAdmin === true) return "admin";
  if (user.role === "admin" && user.isHR === true) return "hr";
  return hasReports ? "manager" : "employee";
}

const RANK: Record<HrmsRole, number> = { admin: 4, hr: 3, manager: 2, employee: 1 };

export const atLeast = (role: HrmsRole, minimum: HrmsRole) => RANK[role] >= RANK[minimum];

/** May this viewer change who `person` reports to? HR and up, but only a super admin touches a super admin. */
export const maySetManager = (viewer: HrmsRole, person: Account) =>
  atLeast(viewer, "hr") && (viewer === "admin" || hrmsRoleOf(person, false) !== "admin");

/** The staff rows with each "reports to" that points outside them (someone who left) read as not set. */
export function cleanLine<R extends { _id: unknown; managerId?: unknown }>(rows: R[]): R[] {
  const ids = new Set(rows.map((r) => r._id));
  return rows.map((r) => (r.managerId === undefined || ids.has(r.managerId) ? r : { ...r, managerId: undefined }));
}

/** Whose turn a pending leave request is. */
export type LeaveStage = "manager" | "hr";

/** A new request starts with the reporting manager, unless there is none or they are on leave today: then HR. */
export const firstStage = (hasManager: boolean, managerAway: boolean): LeaveStage =>
  hasManager && !managerAway ? "manager" : "hr";

/**
 * What a decision does. HR and super admins settle a request at any step. The
 * reporting manager acts only while it is their turn: a rejection is final,
 * an approval goes on to HR when there are two steps and is final when there
 * is one.
 */
export function leaveDecision(d: {
  stage: LeaveStage;
  steps: number;
  isManager: boolean;
  isHR: boolean;
  approve: boolean;
}): { outcome: "final" | "forward" } | { error: string } {
  if (d.isHR) return { outcome: "final" };
  if (!d.isManager) return { error: "Only the reporting manager or HR can decide this." };
  if (d.stage === "hr") return { error: "This request is with HR now." };
  return { outcome: d.approve && d.steps >= 2 ? "forward" : "final" };
}

/**
 * Would `employee` reporting to `manager` close a loop (A reports to B who
 * reports to A)? `managerOf` is everyone's current "reports to".
 */
export function closesLoop<T>(managerOf: Map<T, T | undefined>, employee: T, manager: T): boolean {
  const seen = new Set<T>();
  for (let at: T | undefined = manager; at !== undefined && !seen.has(at); at = managerOf.get(at)) {
    if (at === employee) return true;
    seen.add(at);
  }
  return false;
}
