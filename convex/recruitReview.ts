import { v } from "convex/values";
import { mutation, query, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { getAuthUserId } from "./lib/internalAuth";
import { recruitAccess } from "./lib/guards";
import { today } from "./lib/candidates";
import { REVIEW_DECISIONS, reviewerOf, type Fields } from "./lib/hrTrackers";
import { feedbackGiven, interviewCard, saidOn } from "./hrOps";

// Assigned to me (/recruitment/mine): what one staff member has been named on
// in recruitment. The interviews they take and the assignments they review,
// whether or not they can open the rest of Recruitment, and their decision on an
// assignment, which goes to HR. HR and super admins work from the full
// Interviews and Assignments lists instead, so it is not theirs.

const text = (fields: Fields, key: string) => (typeof fields[key] === "string" ? (fields[key] as string) : "");

/** The signed-in staff member: not a portal client, not an outside reviewer account. */
async function staff(ctx: QueryCtx): Promise<Doc<"users"> | null> {
  const id = await getAuthUserId(ctx);
  const me = id ? await ctx.db.get(id) : null;
  return me && me.role !== "client" && me.isReviewer !== true ? me : null;
}
/** HR or a super admin: they see every interview and assignment on the full lists. */
const runsRecruitment = (me: Doc<"users">) => me.isHR === true || me.isSuperAdmin === true;

const rows = (ctx: QueryCtx, tracker: "interviews" | "assignments") =>
  ctx.db
    .query("hrRecords")
    .withIndex("by_tracker", (q) => q.eq("tracker", tracker))
    .collect();

/** An interview still asks something of its interviewer: it is coming up, or done and waiting for feedback. */
const interviewOpen = (f: Fields) => !f.feedbackReceived && ["Planned", "Completed"].includes(text(f, "status"));
/** Decided: reviewed, or given a decision by HR on the Assignments list (older rows have no reviewed date). */
const decided = (f: Fields) => !!text(f, "reviewedDate") || !["", "Pending"].includes(text(f, "decision"));
/** An assignment still asks something of its reviewer: their work is in and there is no decision yet. */
const reviewOpen = (f: Fields) => !!text(f, "submission") && !decided(f);
/** Still with the candidate: sent, nothing back, not decided. */
const withCandidate = (f: Fields) => !text(f, "submission") && !decided(f);

/** One assignment as its reviewer sees it: the candidate, the brief, their work and where it stands. */
async function assignmentCard(ctx: QueryCtx, r: Doc<"hrRecords">) {
  const f = r.fields;
  const candidateId = ctx.db.normalizeId("hrRecords", text(f, "candidateId"));
  const candidate = candidateId ? await ctx.db.get(candidateId) : null;
  const roundId = candidate ? ctx.db.normalizeId("hrRecords", text(candidate.fields, "reqId")) : null;
  const round = roundId ? await ctx.db.get(roundId) : null;
  return {
    _id: r._id,
    code: r.code,
    candidate: candidate ? text(candidate.fields, "name") : "A candidate",
    role: round ? text(round.fields, "role") : candidate ? text(candidate.fields, "roleOriginal") : "",
    resume: candidate ? text(candidate.fields, "resume") : "",
    task: text(f, "task"),
    link: text(f, "link"),
    // Where everyone in the round hands it in, when the round has one place for it.
    form: round ? text(round.fields, "submitLink") : "",
    submission: text(f, "submission"),
    sentDate: text(f, "sentDate"),
    submissionDue: text(f, "submissionDue"),
    receivedDate: text(f, "receivedDate"),
    reviewDue: text(f, "reviewDue"),
    reviewedDate: text(f, "reviewedDate"),
    decision: text(f, "decision"),
    decided: decided(f),
    feedback: text(f, "feedback"),
    notes: text(f, "notes"),
  };
}

/**
 * Everything the signed-in person is named on: interviews they take (still to come or waiting for their
 * feedback first, then the ones done) and assignments they review (work in and waiting first, then still
 * with the candidate, then decided). Empty lists for anyone who is named on nothing.
 */
export const mine = query({
  args: {},
  handler: async (ctx) => {
    const me = await staff(ctx);
    if (!me || runsRecruitment(me)) return null;
    const interviews = (await rows(ctx, "interviews")).filter((r) => r.fields.interviewer === me._id && text(r.fields, "status") !== "Cancelled");
    const assignments = (await rows(ctx, "assignments")).filter((r) => reviewerOf(r.fields) === me._id);
    const when = (f: Fields) => `${text(f, "date")} ${text(f, "time")}`;
    const order = (f: Fields) => (reviewOpen(f) ? 0 : withCandidate(f) ? 1 : 2);
    return {
      interviews: await Promise.all(
        interviews
          .sort((a, b) =>
            interviewOpen(a.fields) !== interviewOpen(b.fields)
              ? interviewOpen(a.fields) ? -1 : 1
              : interviewOpen(a.fields)
                ? when(a.fields).localeCompare(when(b.fields))
                : when(b.fields).localeCompare(when(a.fields))
          )
          .map(async (r) => ({
            ...(await interviewCard(ctx, r)),
            open: interviewOpen(r.fields),
            said: saidOn(r.fields) || (r.fields.feedbackReceived ? "Feedback given" : ""),
            feedback: text(r.fields, "feedback"),
          }))
      ),
      assignments: await Promise.all(
        assignments
          .sort((a, b) => order(a.fields) - order(b.fields) || b.createdAt - a.createdAt)
          .map((r) => assignmentCard(ctx, r))
      ),
    };
  },
});

/** For the sidebar: whether they are named on anything at all, and how many of those wait on them now. */
export const myCount = query({
  args: {},
  handler: async (ctx) => {
    const me = await staff(ctx);
    if (!me || runsRecruitment(me)) return { any: false, open: 0 };
    const interviews = (await rows(ctx, "interviews")).filter((r) => r.fields.interviewer === me._id);
    const assignments = (await rows(ctx, "assignments")).filter((r) => reviewerOf(r.fields) === me._id);
    return {
      any: interviews.length + assignments.length > 0,
      open:
        interviews.filter((r) => interviewOpen(r.fields) && text(r.fields, "date") !== "" && text(r.fields, "date") <= today()).length +
        assignments.filter((r) => reviewOpen(r.fields)).length,
    };
  },
});

const LABEL = { Shortlisted: "Shortlisted", Rework: "Needs rework", Rejected: "Not a fit" } as const;

/**
 * The reviewer's decision on an assignment, and why. It goes to HR the way interview feedback does: the
 * candidate's Feedback line says it and their HR owner is told (once; changing it later is a correction).
 * Their reviewer, or HR. Named only as next step owner, saying it makes them the reviewer.
 */
export const review = mutation({
  args: {
    id: v.id("hrRecords"),
    decision: v.union(v.literal(REVIEW_DECISIONS[0]), v.literal(REVIEW_DECISIONS[1]), v.literal(REVIEW_DECISIONS[2])),
    feedback: v.string(),
  },
  handler: async (ctx, { id, decision, feedback }) => {
    const me = await staff(ctx);
    const row = await ctx.db.get(id);
    if (!me || !row || row.tracker !== "assignments") throw new Error("Assignment not found");
    const full = (await recruitAccess(ctx))?.full === true;
    if (reviewerOf(row.fields) !== me._id && !full) throw new Error("This assignment is not yours to review");
    // A reviewer reviews the work once it is in; HR can record a decision whenever.
    if (!full && !text(row.fields, "submission") && !decided(row.fields)) throw new Error("Their work is not in yet. You will get a notification when HR adds it.");
    const note = feedback.trim();
    if (!note) throw new Error("Write a line or two on the work");
    if (note.length > 5000) throw new Error("Feedback is too long (5000 characters at most)");
    const first = !decided(row.fields);
    // HR deciding for the reviewer leaves the row theirs.
    const reviewer = reviewerOf(row.fields) || (me._id as Id<"users">);
    await ctx.db.patch(id, {
      fields: {
        ...row.fields,
        reviewer,
        decision,
        feedback: note,
        reviewedDate: today(),
        ...(text(row.fields, "submission") && !text(row.fields, "receivedDate") ? { receivedDate: today() } : {}),
      },
      updatedAt: Date.now(),
    });
    await feedbackGiven(ctx, me, row.fields.candidateId, "Assignment", LABEL[decision], first);
  },
});
