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
};

/**
 * Super admin is HRMS admin, HR is hr, anyone with people reporting to them is
 * manager, the rest of the staff are employee. null means no HRMS at all:
 * signed out, a portal client, an outside reviewer, or a freelancer (not on
 * the payroll). Super admin and HR ride on the admin role, as everywhere else.
 */
export function hrmsRoleOf(user: Account | null | undefined, hasReports: boolean): HrmsRole | null {
  if (!user || user.role === "client" || user.isReviewer === true || user.isFreelancer === true) return null;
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
