// The HR operating system, as data. One entry per tab of the founders' tracker
// workbook (eCultify_Founder_HR_Recruitment_Tracker.xlsx): its columns, its
// dropdown lists and its ID prefix. Both sides read this file: convex/hrOps.ts
// checks every save against it, and the screens build their table and form
// from it, so a column is defined once.
//
// The grey "automatic" columns of the workbook (health, counts, days open) are
// not stored: src/lib/hrHealth.ts works them out from the rows.

/** `job` is a position from the website's roles (recruitJobs.sourceId, kept as
 *  text): it is what ties an open position, or a candidate shortlisted from the
 *  website, to the people allowed to work on it. */
export type FieldType = "text" | "long" | "number" | "date" | "time" | "select" | "user" | "ref" | "job" | "link" | "pipeline" | "team" | "contacts";

export type TrackerKey =
  | "rounds" | "pipeline" | "interviews" | "assignments" | "offers" | "onboarding"
  | "interns" | "campus" | "projects" | "log";

export type Field = {
  key: string;
  label: string;
  type: FieldType;
  options?: readonly string[];
  /** For `ref`: the tracker whose row this points at. */
  ref?: TrackerKey;
  required?: boolean;
  /** Shown as a column in the list. The rest only appear in the form. */
  column?: boolean;
  /** Set to today on every save, so "no update in 5 days" needs no discipline. */
  stamp?: boolean;
  /** A value for new rows. "@me" is whoever is adding it, "@today" today's date. */
  initial?: string;
  /** Rarely touched: the form tucks it under "More details". */
  more?: boolean;
  /** For `select`: the options are suggestions. A candidate's stage is checked
   *  against their position's pipeline instead (hrOps.save); an interview's
   *  round can be anything. */
  free?: boolean;
  /** An amount someone is, or would be, paid: only for people who see pay (lib/guards.ts). */
  pay?: boolean;
  /** Worked out by the server (hrOps.all): shown, never typed or stored. */
  auto?: boolean;
  /** What applicants typed, in whatever form: shown as lakhs a year, or as years. */
  as?: "lpa" | "years";
  /** Kept as it was typed before a better field replaced it: never a box in the
   *  form, shown read-only beside its replacement until HR clears it. */
  old?: boolean;
  /** For `user`: only HR and the founders can be picked (hrOrFounder). Someone
   *  picked before stays, and shows. */
  hrOrFounder?: boolean;
};

import { webLink } from "./links";

const PRIORITY = ["Critical", "High", "Medium", "Low"] as const;
const YES_NO = ["Yes", "No"] as const;
const DOC = ["Pending", "Received", "Verified", "Issue", "N/A"] as const;
const SETUP = ["Pending", "Done", "Issue", "N/A"] as const;

const f = (key: string, label: string, type: FieldType, extra: Partial<Field> = {}): Field => ({
  key,
  label,
  type,
  ...extra,
});
const col = { column: true } as const;

export const TRACKERS = {
  rounds: {
    label: "Hiring rounds",
    one: "hiring round",
    prefix: "REQ",
    blurb: "One row is one hiring cycle. When a role reopens, add a new row. Never reuse an old one.",
    title: "role",
    hrOnly: false,
    fields: [
      f("role", "Position / role", "text", { required: true, ...col }),
      f("job", "Website position", "job", col),
      // Blank: the position's own.
      f("pipeline", "Hiring pipeline", "pipeline", col),
      // Blank: the position's. For a position that hires into several.
      f("team", "Team", "team"),
      // One Google Form or sheet that everyone in the round hands their assignment in through.
      f("submitLink", "Assignment form or sheet (link)", "link"),
      f("cycle", "Hiring cycle", "text", { more: true }),
      f("department", "Department", "text", { more: true }),
      f("employmentType", "Employment type", "select", {
        options: ["Full-time", "Intern", "Part-time", "Contract", "Freelance"],
        ...col,
      }),
      f("openings", "Openings", "number"),
      f("priority", "Priority", "select", { options: PRIORITY, ...col }),
      f("requestedBy", "Requested by", "user", { more: true }),
      f("hrOwner", "HR owner", "user", { initial: "@me", ...col }),
      f("hiringManager", "Hiring manager", "user"),
      f("requestDate", "Request date", "date", { initial: "@today" }),
      f("targetJoinDate", "Target join date", "date"),
      f("approvalStatus", "Approval status", "select", {
        options: ["Pending", "Approved", "Rejected", "To Confirm"],
        initial: "Pending",
        ...col,
      }),
      f("hiringStatus", "Hiring status", "select", {
        options: ["Open", "On Hold", "Closed - Filled", "Closed - Cancelled", "To Confirm"],
        initial: "Open",
        ...col,
      }),
      f("budgetLpa", "Budget approved (₹ LPA)", "number", { pay: true }),
      f("budgetNote", "Original budget / note", "text", { more: true, pay: true }),
      f("nextAction", "Next action", "text", col),
      f("actionOwner", "Action owner", "user"),
      f("nextDue", "Next action due", "date", col),
      f("blocker", "Blocker / founder decision", "text"),
      f("notes", "Hiring notes", "long"),
      f("lastUpdate", "Last HR update", "date", { stamp: true }),
    ],
  },
  pipeline: {
    label: "Candidates",
    one: "candidate",
    prefix: "C",
    blurb: "Everyone shortlisted from Positions lands here, whatever they applied for. Every live candidate needs an owner and a dated next step.",
    title: "name",
    hrOnly: false,
    board: "stage",
    boardClosed: ["Joined", "Rejected", "Withdrawn", "On Hold"],
    fields: [
      f("name", "Candidate name", "text", { required: true, ...col }),
      f("job", "Position", "job", col),
      f("reqId", "Hiring round", "ref", { ref: "rounds", ...col }),
      f("roleOriginal", "Role (original)", "text"),
      f("contact", "Contact / email", "text"),
      f("source", "Source", "select", {
        options: ["LinkedIn", "Naukri", "Internshala", "Referral", "Campus", "Website", "Agency", "Other"],
      }),
      f("stage", "Stage", "select", { free: true, ...col }),
      // What the last interviewer said (hrOps.feedbackGiven): "Good fit · Interview 1 · Mayur".
      f("latestOutcome", "Feedback", "text", col),
      // From their application on the website (hrOps.all). What they earn and expect is for whoever sees pay.
      f("experience", "Experience", "text", { auto: true, as: "years", ...col }),
      f("currentCtc", "Current CTC", "text", { auto: true, pay: true, as: "lpa", ...col }),
      f("expectedCtc", "Expected CTC", "text", { auto: true, pay: true, as: "lpa", ...col }),
      f("noticePeriod", "Notice", "text", { auto: true, ...col }),
      f("appliedOn", "Applied on", "date", { auto: true, ...col }),
      // Set the day they were shortlisted or added (lib/candidates.ts).
      f("firstContact", "Shortlisted on", "date", { initial: "@today", ...col }),
      f("status", "Candidate status", "select", {
        options: ["Active", "On Hold", "Rejected", "Withdrawn", "Joined", "Archived"],
        initial: "Active",
        ...col,
      }),
      f("hrOwner", "HR owner", "user", { initial: "@me", ...col }),
      // Which of their position's teams they join. Set at the offer if there is only one.
      f("team", "Team", "team"),
      f("nextAction", "Next action", "text", col),
      f("actionOwner", "Action owner", "user"),
      f("nextDue", "Next action due", "date", col),
      f("verification", "Data verification", "select", {
        options: ["To Verify", "Verified", "Needs Correction"],
        initial: "Verified",
      }),
      f("origin", "Origin", "select", { options: ["New", "Imported"], initial: "New", more: true }),
      f("notes", "HR notes", "long"),
      f("lastUpdate", "Last update", "date", { stamp: true }),
    ],
  },
  interviews: {
    label: "Interviews",
    one: "interview",
    prefix: "I",
    blurb: "One row is one interview round. The interviewer owns timely written feedback; HR updates the outcome.",
    title: "candidateId",
    hrOnly: false,
    fields: [
      f("candidateId", "Candidate", "ref", { ref: "pipeline", required: true, ...col }),
      f("round", "Round", "select", {
        options: ["HR Screening", "Round 1", "Round 2", "Founder Round", "Technical Round", "Culture Round", "Final Round"],
        free: true,
        ...col,
      }),
      f("interviewer", "Interviewer", "user", col),
      f("mode", "Mode", "select", { options: ["In Person", "Google Meet", "Phone", "Other"] }),
      f("date", "Interview date", "date", col),
      f("time", "Time", "time", col),
      // The full https://meet.google.com/... address. Set by booking (convex/booking.ts); others read it as it is.
      f("meetLink", "Meet link", "link"),
      f("status", "Interview status", "select", {
        options: ["Planned", "Completed", "Rescheduled", "No Show", "Cancelled"],
        initial: "Planned",
        ...col,
      }),
      f("recommendation", "Recommendation", "select", {
        options: ["Pending", "Proceed", "Reject", "Hold"],
        initial: "Pending",
        ...col,
      }),
      f("feedbackDue", "Feedback due", "date", { more: true }),
      f("feedbackReceived", "Feedback received", "date", { more: true }),
      f("feedback", "Feedback", "long"),
      f("nextStep", "Next step", "text", { more: true }),
      f("nextStepOwner", "Next step owner", "user", { more: true }),
      f("notes", "Notes", "long"),
      f("lastUpdate", "Last updated", "date", { stamp: true }),
    ],
  },
  assignments: {
    label: "Assignments",
    one: "assignment",
    prefix: "AS",
    blurb: "One row is one test or assignment. Both the candidate's submission and the reviewer's turnaround are tracked.",
    title: "task",
    hrOnly: false,
    fields: [
      f("candidateId", "Candidate", "ref", { ref: "pipeline", required: true, ...col }),
      f("task", "Assignment / task", "text", { required: true, ...col }),
      f("link", "Assignment link", "link"),
      f("assignedBy", "Assigned by", "user", { initial: "@me" }),
      f("sentDate", "Sent date", "date", { initial: "@today", ...col }),
      f("submissionDue", "Submission due", "date", col),
      f("receivedDate", "Received date", "date"),
      f("submission", "Submitted link", "link", col),
      f("reviewer", "Reviewer", "user", col),
      f("reviewDue", "Review due", "date"),
      f("reviewedDate", "Reviewed date", "date"),
      f("decision", "Reviewer decision", "select", {
        options: ["Pending", "Shortlisted", "Rework", "Rejected", "Reviewed"],
        initial: "Pending",
        ...col,
      }),
      // What the reviewer wrote with their decision (recruitReview.review).
      f("feedback", "Reviewer feedback", "long"),
      f("nextStep", "Next step", "text"),
      f("nextStepOwner", "Next step owner", "user"),
      f("nextDue", "Next due", "date"),
      f("notes", "Notes", "long"),
    ],
  },
  offers: {
    label: "Offers",
    one: "offer",
    prefix: "OF",
    blurb: "One row is one finalist offer: approvals, negotiation, acceptance and the joining date.",
    title: "candidateId",
    hrOnly: false,
    board: "stage",
    boardClosed: ["Declined", "Withdrawn"],
    fields: [
      f("candidateId", "Candidate", "ref", { ref: "pipeline", required: true, ...col }),
      f("stage", "Offer stage", "select", {
        options: ["Approval Required", "Approved", "Offer Sent", "Negotiating", "Accepted", "Declined", "Withdrawn"],
        initial: "Approval Required",
        ...col,
      }),
      f("approvalOwner", "Approval owner", "user"),
      f("approvalRequested", "Approval requested", "date"),
      f("approvalStatus", "Approval status", "select", {
        options: ["Pending", "Approved", "Rejected", "Not Required"],
        initial: "Pending",
        ...col,
      }),
      f("approvalDate", "Approval date", "date"),
      f("proposedCtc", "Proposed CTC (₹ LPA)", "number", { pay: true }),
      f("approvedCtc", "Approved CTC (₹ LPA)", "number", { pay: true, ...col }),
      // For the appointment letter (see src/lib/appointmentLetter.ts).
      f("designation", "Designation on the letter", "text"),
      f("reportsTo", "Reports to (title and name)", "text"),
      f("probationCtc", "CTC during probation (₹ LPA), if lower", "number", { pay: true }),
      f("probationMonths", "Probation (months)", "number"),
      f("offerSent", "Offer sent date", "date"),
      f("offerAccepted", "Offer accepted date", "date"),
      f("plannedJoin", "Planned join date", "date", col),
      f("actualJoin", "Actual join date", "date"),
      f("noticeDays", "Notice period (days)", "number", { more: true }),
      f("hrOwner", "HR owner", "user", { initial: "@me" }),
      f("nextAction", "Next action", "text", col),
      f("nextDue", "Next action due", "date", col),
      f("blocker", "Blocker", "text"),
      f("notes", "Notes", "long"),
    ],
  },
  onboarding: {
    label: "Onboarding",
    one: "new joiner",
    prefix: "OB",
    blurb: "One row is one new joiner. Track that documents were checked, never the document numbers themselves.",
    title: "candidateId",
    hrOnly: true,
    fields: [
      f("candidateId", "Employee / candidate", "ref", { ref: "pipeline", required: true, ...col }),
      f("plannedJoining", "Planned joining", "date", col),
      f("actualJoining", "Actual joining", "date", col),
      f("hrOwner", "HR owner", "user", col),
      f("offerLetter", "Offer letter", "select", { options: DOC, initial: "Pending" }),
      f("idProof", "ID proof", "select", { options: DOC, initial: "Pending" }),
      f("pan", "PAN", "select", { options: DOC, initial: "Pending" }),
      f("bankDetails", "Bank details", "select", { options: DOC, initial: "Pending" }),
      f("addressProof", "Address proof", "select", { options: DOC, initial: "Pending" }),
      f("educationDocs", "Education docs", "select", { options: DOC, initial: "Pending" }),
      f("pastEmployment", "Past employment", "select", { options: DOC, initial: "Pending" }),
      f("bgv", "BGV", "select", { options: DOC, initial: "Pending" }),
      f("nda", "NDA / contract", "select", { options: DOC, initial: "Pending" }),
      f("itAccess", "IT access", "select", { options: SETUP, initial: "Pending" }),
      f("emailSetup", "Email setup", "select", { options: SETUP, initial: "Pending" }),
      f("induction", "Induction", "select", { options: SETUP, initial: "Pending" }),
      f("buddy", "Buddy assigned", "select", { options: SETUP, initial: "Pending" }),
      f("probationStart", "Probation start", "date"),
      f("nextAction", "Next action", "text", col),
      f("nextDue", "Next due date", "date", col),
      f("notes", "Notes", "long"),
    ],
  },
  interns: {
    label: "Interns",
    one: "internship",
    prefix: "IN",
    blurb: "One row is one internship: reviews, term dates, stipend approval and the conversion decision.",
    title: "name",
    hrOnly: true,
    fields: [
      f("name", "Intern name", "text", { required: true, ...col }),
      f("candidateId", "Candidate (if any)", "ref", { ref: "pipeline" }),
      f("institute", "Institute", "text"),
      f("role", "Role / department", "text", col),
      f("mentor", "Manager / mentor", "user", col),
      f("startDate", "Start date", "date"),
      f("endDate", "End date", "date", col),
      f("stipend", "Stipend (₹ / month)", "number"),
      f("stipendApproved", "Stipend approved", "select", { options: ["Pending", "Approved", "Rejected", "N/A"] }),
      f("status", "Internship status", "select", {
        options: ["Planned", "Active", "Extended", "Completed", "Terminated", "On Hold"],
        initial: "Planned",
        ...col,
      }),
      f("project", "Current project", "text"),
      f("lastReview", "Last review date", "date"),
      f("nextReview", "Next review due", "date", col),
      f("feedback", "Performance / feedback", "long"),
      f("conversion", "Conversion status", "select", {
        options: ["Not Started", "Under Review", "Recommended", "Offered", "Converted", "Not Converting"],
        ...col,
      }),
      f("conversionDue", "Conversion decision due", "date"),
      f("nextAction", "Next action", "text"),
      f("nextDue", "Next due date", "date"),
      f("notes", "Notes", "long"),
    ],
  },
  campus: {
    label: "Campus Connect",
    one: "institute",
    prefix: "COL",
    blurb: "One row is one institute relationship: the partner pipeline, campus drives and follow-ups.",
    title: "institute",
    hrOnly: true,
    fields: [
      f("institute", "Institute / college", "text", { required: true, ...col }),
      f("city", "City", "text", col),
      // The people to talk to, the first one the main contact (see cleanContacts).
      f("contacts", "Institute SPOC", "contacts", col),
      f("spoc", "Institute SPOC", "text", { old: true }),
      f("contact", "Contact / email", "text", { old: true }),
      f("owner", "Relationship owner", "user", col),
      f("roles", "Relevant roles", "text"),
      f("contactStarted", "Contact started", "date"),
      f("lastContact", "Last contact", "date", col),
      f("stage", "Relationship stage", "select", {
        options: ["Target", "Contacted", "Meeting Scheduled", "Discussion", "MoU / Approval", "Active Partner", "On Hold", "Closed"],
        initial: "Target",
        ...col,
      }),
      f("driveDate", "Campus drive date", "date"),
      f("profiles", "Profiles received", "number"),
      f("internOffers", "Intern offers", "number"),
      f("fullTimeOffers", "Full-time offers", "number"),
      f("nextAction", "Next action", "text", col),
      f("nextFollowUp", "Next follow-up", "date", col),
      f("blocker", "Blocker / approval", "text"),
      f("notes", "Notes", "long"),
    ],
  },
  projects: {
    // Things HR has to get done. What kinds there are is still to be decided, so it is a plain task list.
    label: "HR tasks",
    one: "HR task",
    prefix: "P",
    blurb: "What HR has to get done. Give each one a person and a date.",
    title: "name",
    hrOnly: true,
    board: "stage",
    boardClosed: ["Implemented", "On Hold"],
    fields: [
      f("name", "Task", "text", { required: true, ...col }),
      f("owner", "Assigned to", "user", { initial: "@me", hrOrFounder: true, ...col }),
      f("nextDue", "Due", "date", col),
      f("stage", "Status", "select", {
        options: [
          "Not Started", "Research", "Drafting", "Submitted for Approval", "Feedback Pending",
          "Revision", "Approved", "Implemented", "On Hold",
        ],
        initial: "Not Started",
        ...col,
      }),
      f("nextAction", "Next step", "text", col),
      f("notes", "Notes", "long"),
      f("deliverable", "Deliverable / success criteria", "long", { more: true }),
      f("requestedBy", "Requested by", "user", { more: true }),
      f("priority", "Priority", "select", { options: PRIORITY, more: true }),
      f("approver", "Approver", "user", { more: true }),
      f("kickoff", "Kickoff date", "date", { more: true }),
      f("draftDue", "Draft due", "date", { more: true }),
      f("draftSubmitted", "Draft submitted", "date", { more: true }),
      f("feedbackDue", "Feedback due", "date", { more: true }),
      f("feedbackReceived", "Feedback received", "date", { more: true }),
      f("approvalDate", "Approval date", "date", { more: true }),
      f("implementationDue", "Implementation due", "date", { more: true }),
      f("implementedDate", "Implemented date", "date", { more: true }),
      f("blocker", "Blocker / decision", "text", { more: true }),
      f("lastUpdate", "Last update", "date", { stamp: true }),
    ],
  },
  log: {
    label: "Daily HR Log",
    one: "log entry",
    prefix: "LOG",
    blurb: "The daily progress journal: real movement, blockers and founder decisions. HR adds to it at end of day.",
    title: "action",
    hrOnly: true,
    fields: [
      f("date", "Date", "date", { required: true, initial: "@today", ...col }),
      f("member", "HR team member", "user", { initial: "@me", ...col }),
      f("workstream", "Workstream", "select", {
        options: ["Hiring", "Candidate", "Interview", "Assignment", "Offer", "Background verification", "Onboarding", "Interns", "Campus", "HR Project", "Brief task", "Admin"],
        ...col,
      }),
      f("linkedId", "Linked req / project ID", "text"),
      f("action", "Action completed today", "text", { required: true, ...col }),
      f("outcome", "Outcome / metric", "text", col),
      f("pendingFrom", "Pending from", "text"),
      f("nextAction", "Next action", "text"),
      f("nextDue", "Next due", "date", col),
      f("blocker", "Blocker / help needed", "text"),
      f("founderAttention", "Founder attention?", "select", { options: YES_NO, initial: "No", ...col }),
      f("notes", "Notes", "long"),
    ],
  },
} as const satisfies Record<
  TrackerKey,
  {
    label: string;
    one: string;
    prefix: string;
    blurb: string;
    title: string;
    hrOnly: boolean;
    /** The dropdown the board view lays its columns out by. */
    board?: string;
    /** Board values that mean "finished": shown as slim drop targets at the end. */
    boardClosed?: readonly string[];
    fields: readonly Field[];
  }
>;

export const TRACKER_KEYS = Object.keys(TRACKERS) as TrackerKey[];
// Own keys only: "constructor" is `in` every object.
export const isTracker = (key: string): key is TrackerKey =>
  Object.prototype.hasOwnProperty.call(TRACKERS, key);

export type FieldValue = string | number | null;
export type Fields = Record<string, FieldValue>;

/** How much text a field holds. The form enforces it too, so nothing is cut silently. */
export const maxLength = (field: Field) => (field.type === "long" ? 5000 : field.type === "link" ? 500 : 300);

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Check one row's values against its tracker and return them cleaned: only
 * known keys, each of the right kind, blanks dropped. Throws a readable message
 * on the first problem. `ref` and `user` ids are checked by the caller, which
 * has the database.
 */
export function cleanFields(tracker: TrackerKey, input: Record<string, unknown>): Fields {
  const out: Fields = {};
  for (const field of TRACKERS[tracker].fields as readonly Field[]) {
    if (field.auto) continue;
    const raw = input[field.key];
    const blank = raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "");
    if (blank) {
      if (field.required) throw new Error(`${field.label} is required`);
      continue;
    }
    if (field.type === "contacts") {
      const list = cleanContacts(raw);
      if (list.length) out[field.key] = JSON.stringify(list);
      continue;
    }
    if (field.type === "number") {
      const n = typeof raw === "number" ? raw : Number(raw);
      if (!Number.isFinite(n) || n < 0) throw new Error(`${field.label} must be a number`);
      out[field.key] = n;
      continue;
    }
    if (typeof raw !== "string") throw new Error(`${field.label} is not valid`);
    let text = raw.trim();
    if (field.type === "link") {
      text = webLink(text);
      if (!text) throw new Error(`${field.label}: paste a full web address`);
    }
    if (field.type === "date" && !DATE.test(text)) throw new Error(`${field.label} must be a date`);
    if (field.type === "time" && !TIME.test(text)) throw new Error(`${field.label} must be a time`);
    if (field.type === "job" && !/^\d+$/.test(text)) throw new Error(`${field.label}: pick one from the list`);
    if (field.type === "select" && !field.free && !field.options?.includes(text)) {
      throw new Error(`${field.label}: "${text.slice(0, 40)}" is not one of the options`);
    }
    if (text.length > maxLength(field)) throw new Error(`${field.label} is too long (${maxLength(field)} characters at most)`);
    out[field.key] = text;
  }
  return out;
}

/** One point of contact. A `contacts` field holds a list of them as JSON text, so `fields` stays text and numbers. */
export type Contact = { name: string; role?: string; email?: string; phone?: string };

export const CONTACT_MAX = { count: 10, name: 100, role: 100, email: 200, phone: 30 } as const;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^[\d+\-() ]+$/;

/** A stored or typed list, read leniently for showing: every line kept, blanks as "". */
export function parseContacts(value: unknown): Required<Contact>[] {
  let list: unknown = value;
  if (typeof value === "string") {
    try {
      list = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  const str = (x: unknown) => (typeof x === "string" ? x : "");
  return list
    .filter((c): c is Record<string, unknown> => !!c && typeof c === "object")
    .map((c) => ({ name: str(c.name), role: str(c.role), email: str(c.email), phone: str(c.phone) }));
}

/** Every name, role, email and phone of a list, for search. */
export const contactsText = (value: unknown) =>
  parseContacts(value)
    .flatMap((c) => [c.name, c.role, c.email, c.phone])
    .filter(Boolean)
    .join(" ");

/**
 * Check a list of contacts (JSON text) and return it trimmed, blank lines
 * dropped. Throws a plain message naming the line, counted as on the form.
 */
export function cleanContacts(raw: unknown): Contact[] {
  let list: unknown = raw;
  if (typeof raw === "string") {
    try {
      list = JSON.parse(raw);
    } catch {
      throw new Error("Points of contact are not valid");
    }
  }
  if (!Array.isArray(list)) throw new Error("Points of contact are not valid");
  const out: Contact[] = [];
  list.forEach((item, i) => {
    const line = `Contact ${i + 1}`;
    if (!item || typeof item !== "object") throw new Error(`${line} is not valid`);
    const get = (key: string) => {
      const v = (item as Record<string, unknown>)[key];
      if (v === undefined || v === null) return "";
      if (typeof v !== "string") throw new Error(`${line}: ${key} is not valid`);
      return v.trim();
    };
    const [name, role, email, phone] = [get("name"), get("role"), get("email"), get("phone")];
    if (!name && !role && !email && !phone) return;
    if (!name) throw new Error(`${line}: add a name`);
    if (name.length > CONTACT_MAX.name) throw new Error(`${line}: the name is too long (${CONTACT_MAX.name} characters at most)`);
    if (role.length > CONTACT_MAX.role) throw new Error(`${line}: the role is too long (${CONTACT_MAX.role} characters at most)`);
    if (email && (email.length > CONTACT_MAX.email || !EMAIL.test(email))) throw new Error(`${line}: the email does not look right`);
    if (phone && (!PHONE.test(phone) || !/\d/.test(phone))) throw new Error(`${line}: a phone number can only have digits, spaces and + - ( )`);
    if (phone.length > CONTACT_MAX.phone) throw new Error(`${line}: the phone number is too long (${CONTACT_MAX.phone} characters at most)`);
    if (!email && !phone) throw new Error(`${line}: add an email or a phone number`);
    out.push({ name, ...(role && { role }), ...(email && { email }), ...(phone && { phone }) });
  });
  if (out.length > CONTACT_MAX.count) throw new Error(`${CONTACT_MAX.count} contacts at most`);
  return out;
}

const CLOSED: readonly string[] = TRACKERS.pipeline.boardClosed;

/** Where a candidate stands: "Active", or how they were closed (by status, or by the stage alone). */
export function standing(fields: Fields): string {
  const status = String(fields.status ?? "");
  if (status === "Archived" || CLOSED.includes(status)) return status;
  const stage = String(fields.stage ?? "");
  return CLOSED.includes(stage) ? stage : "Active";
}

/**
 * HR, or a founder: who an HR task can be given to (Field.hrOrFounder). A
 * founder is a super admin whose designation says so.
 * ponytail: reads the designation text; give users an isFounder flag if that
 * ever stops being enough.
 */
export const hrOrFounder = (user: { isHR?: boolean; isSuperAdmin?: boolean; designation?: string }) =>
  user.isHR === true || (user.isSuperAdmin === true && /founder/i.test(user.designation ?? ""));

/**
 * Who reviews an assignment: its reviewer, or with none picked, its next step owner (HR has named the
 * person who looks at the work there). "" with neither.
 */
export function reviewerOf(fields: Fields): string {
  const pick = (key: string) => (typeof fields[key] === "string" ? (fields[key] as string) : "");
  return pick("reviewer") || pick("nextStepOwner");
}

/** What a reviewer can decide on an assignment, as the decision field stores it. */
export const REVIEW_DECISIONS = ["Shortlisted", "Rework", "Rejected"] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];
