import { Doc } from "@/convex/_generated/dataModel";

export type EmployeeStatus = NonNullable<Doc<"employees">["status"]>;
export type EmploymentType = NonNullable<Doc<"employees">["employmentType"]>;

/** One list for every status picker, so the wording never drifts between screens. */
export const EMPLOYEE_STATUSES: {
  value: EmployeeStatus;
  label: string;
  hint?: string;
}[] = [
  { value: "active", label: "Active", hint: "Confirmed" },
  { value: "probation", label: "Probation", hint: "New joiner" },
  { value: "notice_period", label: "Notice period", hint: "Leaving" },
  { value: "resigned", label: "Resigned" },
  { value: "terminated", label: "Terminated" },
];

/**
 * Statuses that come with a last working day. They are set only by
 * "Mark exit" and cleared only by "Reinstate"; the server refuses them
 * anywhere else.
 */
export const LEAVING_STATUSES = new Set<EmployeeStatus>([
  "notice_period",
  "resigned",
  "terminated",
]);

/** What a status picker may set directly. */
export const WORKING_STATUSES = EMPLOYEE_STATUSES.filter(
  (s) => !LEAVING_STATUSES.has(s.value),
);

export const isLeaving = (status: string | null | undefined) =>
  LEAVING_STATUSES.has(status as EmployeeStatus);

export const EMPLOYMENT_TYPES: { value: EmploymentType; label: string }[] = [
  { value: "full_time", label: "Full time" },
  { value: "part_time", label: "Part time" },
  { value: "contract", label: "Contract" },
  { value: "intern", label: "Intern" },
  { value: "partner", label: "Partner" },
];
