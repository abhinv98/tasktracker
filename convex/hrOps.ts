import { v } from "convex/values";
import { internalAction, internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { internal } from "./_generated/api";
import { getAuthUserId } from "./lib/internalAuth";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { mayRecruitFor, myCandidate, recruitAccess, type RecruitAccess } from "./lib/guards";
import { ARCHIVED, GONE, addToCandidates, atStep, callOffInterviews, followCandidate, nextCode, placeInRound, refit, rowsOf, settleTeams, standing, today, withTeam } from "./lib/candidates";
import { CLOSING, STANDARD, entryStep, fitStage } from "./lib/hirePipeline";
import { livePositions, loadPipelines, type Pipelines } from "./lib/pipelines";
import { inScope, scopeOf } from "./lib/recruitScope";
import { fromIst, icsAttachment, icsInvite } from "./lib/slots";
import { calendarCall, canWriteCalendar } from "./lib/google";
import { unseal } from "./lib/echoKey";
import { withMove } from "./lib/recruitOverview";
import { counted } from "./lib/applicantCounts";
import {
  TRACKERS,
  TRACKER_KEYS,
  cleanFields,
  hrOrFounder,
  isTracker,
  reviewerOf,
  type Field,
  type Fields,
  type TrackerKey,
} from "./lib/hrTrackers";

// ── THE HR OPERATING SYSTEM ────────────────────────────────────
// The founders' recruitment tracker workbook, as an app. Every tab is a
// "tracker" (see lib/hrTrackers.ts) and every row lives in `hrRecords`.
//
// Access has two levels (lib/guards.ts recruitAccess):
//   full   - HR and super admins: every tracker, the dashboard, and who else
//            gets in.
//   scoped - someone they have given positions to (users.recruitJobs): the
//            open positions tied to them, the people shortlisted for them, and
//            those people's interviews, assignments and offers. Nothing else.

const fieldsValidator = v.record(v.string(), v.union(v.string(), v.number(), v.null()));

/** Mutations refuse outright. Queries use recruitAccess and answer null, so a
 *  page whose reader just lost access shows nothing instead of crashing. */
async function requireAccess(ctx: QueryCtx | MutationCtx): Promise<RecruitAccess> {
  const access = await recruitAccess(ctx);
  if (!access) throw new Error("Recruitment is HR only");
  return access;
}

function trackerFor(key: string, full: boolean): TrackerKey {
  if (!isTracker(key)) throw new Error("Unknown tracker");
  if (TRACKERS[key].hrOnly && !full) throw new Error("This tracker is HR only");
  return key;
}

/** A `ref` must point at a row of the right tracker, a `user` at a staff member: one newly picked for an
 *  HR-and-founders field (Field.hrOrFounder), at one of them. `before` is the row as it was. */
async function checkLinks(ctx: MutationCtx, tracker: TrackerKey, fields: Fields, before: Fields = {}) {
  for (const field of TRACKERS[tracker].fields as readonly Field[]) {
    const value = fields[field.key];
    if (typeof value !== "string") continue;
    if (field.type === "ref") {
      const id = ctx.db.normalizeId("hrRecords", value);
      const row = id && (await ctx.db.get(id));
      if (!row || row.tracker !== field.ref) throw new Error(`${field.label}: pick one from the list`);
    }
    if (field.type === "job") {
      const job = await ctx.db
        .query("recruitJobs")
        .withIndex("by_source", (q) => q.eq("sourceId", Number(value)))
        .first();
      if (!job) throw new Error(`${field.label}: pick one from the list`);
    }
    if (field.type === "user") {
      const id = ctx.db.normalizeId("users", value);
      const person = id && (await ctx.db.get(id));
      if (!person || person.role === "client" || person.isReviewer === true) {
        throw new Error(`${field.label}: pick a team member`);
      }
      if (field.hrOrFounder && value !== before[field.key] && !hrOrFounder(person)) {
        throw new Error(`${field.label}: pick someone from HR or a founder`);
      }
    }
  }
}

/** A row's values without the amounts, for someone who does not see pay. */
const withoutPay = <T>(tracker: TrackerKey, fields: Record<string, T>): Record<string, T> => {
  const pay = new Set((TRACKERS[tracker].fields as readonly Field[]).filter((f) => f.pay).map((f) => f.key));
  return Object.fromEntries(Object.entries(fields).filter(([key]) => !pay.has(key)));
};

/** The pipelines someone may see and pick: all of them for HR; for the rest the
 *  standard one, their positions' and those of the rows they work on. */
function pipelinesFor(book: Pipelines, access: RecruitAccess, seen: { tracker: string; fields: Fields }[]): Set<string> {
  if (access.full) return new Set(book.list.keys());
  return new Set([
    STANDARD,
    ...book.jobs.filter((j) => mayRecruitFor(access, j.sourceId)).map((j) => book.keyFor(j.sourceId)),
    ...seen.filter((r) => r.tracker === "rounds").map((r) => book.keyFor(Number(r.fields.job), r.fields)),
    ...seen.filter((r) => r.tracker === "pipeline").map((r) => book.keyOf(r)),
  ]);
}

/** Everything the caller may see, in one read: the screens work out health,
 *  counts and the dashboard from it (src/lib/hrHealth.ts). */
export const all = query({
  args: {},
  handler: async (ctx) => {
    const access = await recruitAccess(ctx);
    if (!access) return null;
    const { full } = access;
    const every = await ctx.db.query("hrRecords").collect();
    const seen = full ? null : scopeOf(every, access);
    const book = await loadPipelines(ctx);
    const teams = (await ctx.db.query("teams").collect())
      .map((t) => ({ _id: t._id as string, name: t.name, color: t.color }))
      .sort((a, b) => a.name.localeCompare(b.name));
    /** What each candidate's application says: when they applied, their experience and notice, and for whoever
     *  sees pay what they earn and expect. Each application is read once, all at the same time.
     *  ponytail: one read per applicant; store it on the row past ~3,000 of them. */
    const mineHere = every.filter((r) => r.tracker === "pipeline" && (!seen || seen.has(r._id)));
    const applicantOf = (r: Doc<"hrRecords">) => ctx.db.normalizeId("recruitCandidates", text(r.fields, "applicantId"));
    const ids = [...new Set(mineHere.map(applicantOf).filter((id) => id !== null))];
    const read = await Promise.all(ids.map((id) => ctx.db.get(id)));
    const applications = new Map(ids.map((id, i) => [id, read[i]]));
    const applied = new Map<string, Record<string, string>>();
    for (const r of mineHere) {
      const id = applicantOf(r);
      const a = id ? applications.get(id) : null;
      if (!a) continue;
      const said = {
        appliedOn: a.createdAt ? today(a.createdAt) : "",
        experience: a.experience ?? "",
        noticePeriod: a.noticePeriod ?? "",
        ...(access.pay ? { currentCtc: a.currentCtc ?? "", expectedCtc: a.expectedCtc ?? "" } : {}),
      };
      applied.set(r._id, Object.fromEntries(Object.entries(said).filter(([, value]) => value)));
    }
    const rows = every
      .filter((r) => isTracker(r.tracker) && (seen ? seen.has(r._id) : true))
      // createdAt: when an offer with no sent date is counted on the Overview, and listed (lib/recruitOverview COUNTED).
      .map((r) => ({ _id: r._id, tracker: r.tracker as TrackerKey, code: r.code, createdAt: r.createdAt, fields: access.pay ? r.fields : withoutPay(r.tracker as TrackerKey, r.fields) }))
      .map((r) => (applied.has(r._id) ? { ...r, fields: { ...r.fields, ...applied.get(r._id)! } } : r))
      // Which pipeline a candidate, or a hiring round, is on, and whose they are.
      .map((r) =>
        r.tracker === "pipeline"
          ? { ...r, pipeline: book.keyOf(r), team: book.teamOf(r) ?? "" }
          : r.tracker === "rounds"
            ? { ...r, pipeline: book.keyFor(Number(r.fields.job), r.fields), team: book.valid(Number(r.fields.job) || null, r.fields.team) ?? "" }
            : r
      );
    const known = pipelinesFor(book, access, rows);
    const pipelines = [...book.list].filter(([key]) => known.has(key)).map(([key, p]) => ({ key, ...p }));
    // The website positions a row can be tied to: all of them for HR, their own for the rest.
    const jobs = livePositions(book.jobs)
      .filter((j) => mayRecruitFor(access, j.sourceId))
      .map((j) => ({
        id: String(j.sourceId),
        name: j.name,
        hrOwner: (j.hrOwner ?? "") as string,
        hiringManager: (j.hiringManager ?? "") as string,
        parent: j.parentSourceId == null ? "" : String(j.parentSourceId),
        // On the website's form.
        open: j.status !== "closed" && book.jobs.find((p) => p.sourceId === j.parentSourceId)?.status !== "closed",
        pipeline: book.keyFor(j.sourceId),
        teams: book.teamsOf(j.sourceId).teams,
        divide: book.teamsOf(j.sourceId).divide,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const people = (await ctx.db.query("users").collect())
      .filter((u) => u.role !== "client" && u.isReviewer !== true)
      // Who an HR task can be given to, for HR and super admins (the only ones who see HR tasks).
      .map((u) => ({ _id: u._id, name: u.name ?? u.email ?? "Unnamed", ...(full && hrOrFounder(u) ? { hrOrFounder: true } : {}) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { full, pay: access.pay, me: access.userId, rows, people, jobs, pipelines, teams };
  },
});

export const save = mutation({
  args: { tracker: v.string(), id: v.optional(v.id("hrRecords")), fields: fieldsValidator },
  handler: async (ctx, args) => {
    const access = await requireAccess(ctx);
    const { user, full } = access;
    const tracker = trackerFor(args.tracker, full);
    // Hiring rounds, interviews, assignments and offers are HR's, as the screens that change them are. Someone given
    // positions writes a candidate's row only, as echo.actionItemToTask does for their next action.
    if (!full && tracker !== "pipeline") throw new Error("Only HR and super admins can do this");
    const existing = args.id ? await ctx.db.get(args.id) : null;
    if (args.id && (!existing || existing.tracker !== tracker)) throw new Error("Row not found");
    // Someone with positions works inside them: the row as it is, and as it
    // will be after this save, must both sit under one of their positions.
    const every = full ? [] : await ctx.db.query("hrRecords").collect();
    const seen = full ? null : scopeOf(every, access);
    if (seen && existing && !seen.has(existing._id)) throw new Error("Row not found");
    // An edit sends only what changed, laid over the row as it is now, so two
    // people editing different fields of one row do not undo each other.
    // Amounts they do not see are not theirs to change, or to clear.
    const given = access.pay ? args.fields : withoutPay(tracker, args.fields);
    const fields = cleanFields(tracker, { ...existing?.fields, ...given });
    await checkLinks(ctx, tracker, fields, existing?.fields);
    if (seen && !inScope({ tracker, fields }, access, seen)) {
      throw new Error(
        tracker === "rounds"
          ? "Pick one of your positions under Website position"
          : "This must belong to one of your positions"
      );
    }
    // What they point it at, and what they take it away from, must both be theirs.
    for (const field of TRACKERS[tracker].fields as readonly Field[]) {
      const [before, after] = [existing?.fields[field.key] ?? "", fields[field.key] ?? ""];
      if (!seen || before === after || (field.type !== "ref" && field.type !== "job")) continue;
      for (const value of [before, after]) {
        if (value === "") continue;
        if (field.type === "ref" ? !seen.has(String(value)) : !mayRecruitFor(access, Number(value))) {
          throw new Error(`${field.label}: that one is not yours to change`);
        }
      }
    }
    for (const field of TRACKERS[tracker].fields as readonly Field[]) {
      if (field.stamp) fields[field.key] = today();
    }
    // Written feedback is expected the day after an interview unless HR says otherwise. Moved to another day,
    // it is due the day after that one, unless this save says when.
    const redated = !!existing && fields.date !== existing.fields.date && !("feedbackDue" in args.fields);
    if (tracker === "interviews" && typeof fields.date === "string" && (!fields.feedbackDue || redated)) {
      fields.feedbackDue = new Date(Date.parse(fields.date) + 86_400_000).toISOString().slice(0, 10);
    }
    // Approving a hiring round is for HR and the founders: from anyone else it stays as it was, or starts pending.
    if (tracker === "rounds" && !full) fields.approvalStatus = existing?.fields.approvalStatus ?? "Pending";
    // What came back says it came back.
    if (tracker === "assignments" && fields.submission && !fields.receivedDate) fields.receivedDate = today();
    // And is to be reviewed within two days of coming in, unless this save says when.
    if (tracker === "assignments" && fields.submission && !existing?.fields.submission && !("reviewDue" in args.fields) && !fields.reviewedDate) {
      fields.reviewDue = today(Date.now() + 2 * 86_400_000);
    }
    // A decision saved from here (HR deciding, or filling it in for the reviewer) is the review, so it stops being asked for.
    if (tracker === "assignments" && !fields.reviewedDate && fields.decision && fields.decision !== "Pending") fields.reviewedDate = today();
    // The same for an interview: a verdict or written feedback saved from here (HR filling it in for the
    // interviewer) is the feedback, so it stops being asked for.
    if (tracker === "interviews" && !fields.feedbackReceived && (fields.feedback || ["Proceed", "Hold", "Reject"].includes(String(fields.recommendation)))) {
      fields.feedbackReceived = today();
      if (fields.status === "Planned") fields.status = "Completed";
    }
    const book = tracker === "pipeline" || tracker === "rounds" ? await loadPipelines(ctx) : null;
    if (book && tracker === "rounds" && fields.pipeline && fields.pipeline !== existing?.fields.pipeline) {
      const theirs = pipelinesFor(book, access, every.filter((r) => seen?.has(r._id)));
      if (!theirs.has(String(fields.pipeline))) throw new Error("Hiring pipeline: pick one from the list");
    }
    if (fields.team && fields.team !== existing?.fields.team) {
      const team = ctx.db.normalizeId("teams", String(fields.team));
      if (!team || !(await ctx.db.get(team))) throw new Error("Team: pick one from the list");
    }
    // A candidate's stage is one of their own pipeline's steps.
    if (book && tracker === "pipeline") {
      const steps = book.stepsOf({ fields });
      const before = String(existing?.fields.stage ?? "");
      const stage = String(fields.stage ?? "");
      const known = steps.some((s) => s.name === stage) || (CLOSING as readonly string[]).includes(stage);
      if (!stage) fields.stage = entryStep(steps).name;
      else if (!known && stage === before && existing) {
        // Moved to a position with other steps: the matching one of theirs.
        fields.stage = fitStage(stage, book.stepsOf(existing), steps);
      } else if (!known) {
        throw new Error(`The ${book.list.get(book.keyOf({ fields }))!.name} pipeline has no step called "${stage}"`);
      }
      if (fields.stage !== before) {
        // The step says who does it and by when, unless this save says otherwise.
        const says = await atStep(ctx, steps.find((s) => s.name === fields.stage));
        for (const [key, value] of Object.entries(says)) if (!(key in args.fields)) fields[key] = value;
        // A step on, dated, for the Overview's "Moved to next round" (recruitOverview.ts). Kept like applicantId, off the form.
        const moved = existing && book.keyOf(existing) === book.keyOf({ fields }) ? withMove(steps, before, String(fields.stage), existing.fields.movedOn, today()) : undefined;
        if (moved) fields.movedOn = moved;
      }
      // Whoever gets to the offer, or joins, has a team to join. Cleared by hand after that, it stays cleared.
      const kind = steps.find((s) => s.name === fields.stage)?.kind;
      const arrives = fields.stage !== before || standing(fields) !== (existing ? standing(existing.fields) : "");
      const hired = arrives && ["Active", "Joined"].includes(standing(fields)) && (kind === "offer" || kind === "joining" || standing(fields) === "Joined");
      const to = book.jobOf({ fields });
      // Said in this save, and not just sent along by a form.
      const said = "team" in args.fields && (fields.team ?? "") !== (existing?.fields.team ?? "");
      if (existing && !said && book.teamsOf(to).of !== book.teamsOf(book.jobOf(existing)).of) {
        // Hired for another position from now on.
        const along = book.carried(existing, to);
        if (along) fields.team = along;
        else delete fields.team;
      }
      const round = book.roundTeam({ fields });
      const putIn = fields.reqId !== existing?.fields.reqId;
      if (said && fields.team && !(putIn && round) && book.teamOf({ fields }) !== fields.team) {
        throw new Error("Team: their position does not hire into that one");
      }
      if (putIn) {
        // Put into a team's round by hand, they are that team's.
        if (round) fields.team = round;
      } else if (existing && said && book.teamOf({ fields }) !== book.teamOf(existing)) {
        // Given to another team: out of the old one's round, into the new one's.
        const seated = withTeam({ fields }, book.teamOf({ fields }), book);
        if (!seated.reqId) delete fields.reqId;
        Object.assign(fields, seated);
      }
      const team = hired && !said ? book.teamOf({ fields }) : undefined;
      if (team) fields.team = team;
    }
    const now = Date.now();
    if (!existing) {
      const id = await ctx.db.insert("hrRecords", {
        tracker,
        code: await nextCode(ctx, tracker),
        fields,
        createdBy: user._id,
        createdAt: now,
        updatedAt: now,
      });
      if (tracker === "interviews") await tellInterviewer(ctx, id, {}, fields, user._id);
      if (tracker === "assignments") await tellReviewer(ctx, id, {}, fields, user._id);
      if (book) await settleTeams(ctx);
      return id;
    }
    // Values the form does not show (the link back to a website application)
    // ride along untouched.
    const known = new Set((TRACKERS[tracker].fields as readonly Field[]).map((x) => x.key));
    const hidden = Object.fromEntries(Object.entries(existing.fields).filter(([key]) => !known.has(key)));
    // Closed or reopened here by hand: no longer something Positions may undo.
    if (tracker === "pipeline" && standing(existing.fields) !== standing(fields)) delete hidden.closedFrom;
    await ctx.db.patch(existing._id, { fields: { ...hidden, ...fields }, updatedAt: now });
    if (book && tracker === "rounds") await refit(ctx, book);
    // Only what can change whose someone is: a note does not read everyone.
    const matters = ["team", "reqId", "job", "roleOriginal", "stage", "status", "hiringStatus"];
    if (book && matters.some((key) => (existing.fields[key] ?? "") !== (fields[key] ?? ""))) await settleTeams(ctx);
    if (tracker === "interviews") await tellInterviewer(ctx, existing._id, existing.fields, fields, user._id);
    if (tracker === "assignments") await tellReviewer(ctx, existing._id, existing.fields, fields, user._id);
    if (tracker === "pipeline") await followCandidate(ctx, access, existing, { ...hidden, ...fields }, user);
    // Rejected or withdrawn here by hand: their interviews still to come are off, as when it is done on Positions.
    if (tracker === "pipeline" && ["Rejected", "Withdrawn"].includes(standing(fields)) && standing(fields) !== standing(existing.fields)) {
      await callOffInterviews(ctx, new Set([existing._id]), user._id);
    }
    return existing._id;
  },
});

export const remove = mutation({
  args: { id: v.id("hrRecords") },
  handler: async (ctx, { id }): Promise<void> => {
    const access = await requireAccess(ctx);
    const { full } = access;
    // Deleting is HR's, as the screens that offer it are.
    if (!full) throw new Error("Only HR and super admins can do this");
    const row = await ctx.db.get(id);
    if (!row) return;
    trackerFor(row.tracker, full);
    const others = (await ctx.db.query("hrRecords").collect()).filter((o) => isTracker(o.tracker));
    if (!full && !scopeOf(others, access).has(id)) return;
    // Amounts they do not see are not theirs to delete either.
    if (!access.pay && Object.keys(withoutPay(row.tracker as TrackerKey, row.fields)).length < Object.keys(row.fields).length) {
      throw new Error(`${row.code} holds amounts you do not see. Ask HR to remove it.`);
    }
    // An open position with candidates, or a candidate with interviews, stays: deleting
    // it would leave those rows pointing at nothing.
    const user = others.find((o) => Object.values(o.fields).includes(id));
    if (user) {
      const hrOnly = isTracker(user.tracker) && TRACKERS[user.tracker].hrOnly;
      // A delegate is not told about rows they cannot see.
      if (hrOnly && !full) throw new Error(`${row.code} is linked to an HR record. Ask HR to remove it.`);
      const label = isTracker(user.tracker) ? TRACKERS[user.tracker].label : user.tracker;
      throw new Error(`${row.code} is still used by ${user.code} in ${label}. Remove or re-point that first.`);
    }
    // Tasks and briefs outlive it; they just stop pointing here.
    for (const task of await ctx.db.query("tasks").withIndex("by_candidate", (q) => q.eq("candidateId", id)).collect()) {
      await ctx.db.patch(task._id, { candidateId: undefined });
    }
    for (const brief of await ctx.db.query("briefs").withIndex("by_type_brand", (q) => q.eq("briefType", "recruitment")).collect()) {
      if (brief.hiringRoundId === id) await ctx.db.patch(brief._id, { hiringRoundId: undefined });
    }
    // A planned interview that is deleted is called off like a cancelled one. What that needs is read now: afterwards the row is gone.
    const off = row.tracker === "interviews" && text(row.fields, "status") === "Planned" ? await ctx.runQuery(internal.booking._scheduled, { id }) : null;
    await ctx.db.delete(id);
    if (off) {
      await offNote(ctx, row.fields, access.userId, "was removed");
      await ctx.scheduler.runAfter(0, internal.booking.calledOff, { id, by: access.userId, gone: off });
    }
    if (row.tracker === "rounds") await ctx.db.insert("hrRecords", { tracker: `${GONE}rounds`, code: row.code, fields: {}, createdAt: row.createdAt, updatedAt: Date.now() });
  },
});

/** A day's Daily HR Log in one go: one row per line, each checked as `save` checks it.
 *  One line that does not pass and none are saved. Edits and removals go through save and remove. */
export const saveLog = mutation({
  args: { lines: v.array(fieldsValidator) },
  handler: async (ctx, { lines }) => {
    const { user, full } = await requireAccess(ctx);
    const tracker = trackerFor("log", full);
    if (lines.length === 0 || lines.length > 50) throw new Error("Write between 1 and 50 lines");
    const ids = [];
    for (const line of lines) {
      const fields = cleanFields(tracker, line);
      await checkLinks(ctx, tracker, fields);
      const now = Date.now();
      ids.push(await ctx.db.insert("hrRecords", { tracker, code: await nextCode(ctx, tracker), fields, createdBy: user._id, createdAt: now, updatedAt: now }));
    }
    return ids;
  },
});

/** Put website applicants into one open position, as candidates. */
export const addApplicants = mutation({
  args: { candidateIds: v.array(v.id("recruitCandidates")), roundId: v.id("hrRecords") },
  handler: async (ctx, { candidateIds, roundId }) => {
    const access = await requireAccess(ctx);
    // Who goes into a hiring round is HR's call, like the hiring rounds themselves.
    if (!access.full) throw new Error("Only HR and super admins can do this");
    const { user } = access;
    const round = await ctx.db.get(roundId);
    if (!round || round.tracker !== "rounds" || (!access.full && !inScope(round, access, new Set()))) {
      throw new Error("Hiring round not found");
    }
    const applicants = [];
    // Once each: someone sent twice would be moved to Shortlisted, and counted, twice.
    for (const id of new Set(candidateIds)) {
      const c = await ctx.db.get(id);
      if (!c) continue;
      if (!mayRecruitFor(access, c.jobSourceId)) throw new Error("You do not have access to this position");
      applicants.push(c);
    }
    const added = await addToCandidates(ctx, access, applicants, round);
    await settleTeams(ctx);
    // The application itself moves to Shortlisted, unless HR already moved it on.
    const now = Date.now();
    for (const c of applicants) {
      const from = c.stage ?? "applied";
      if (!["applied", "on_hold", "rejected"].includes(from)) continue;
      await ctx.db.patch(c._id, { stage: "screened", stageUpdatedAt: now });
      await counted(ctx, c, { ...c, stage: "screened" });
      await ctx.db.insert("recruitActivity", {
        candidateId: c._id,
        kind: "stage",
        body: `Added to hiring round ${round.code}`,
        fromStage: from,
        toStage: "screened",
        authorId: user._id,
        authorName: user.name ?? user.email ?? "HR",
        createdAt: now,
      });
    }
    return { added, skipped: new Set(candidateIds).size - added };
  },
});

/** Put everyone already shortlisted for an open position's role, and not yet in one, into it. */
export const placeShortlisted = mutation({
  args: { roundId: v.id("hrRecords") },
  handler: async (ctx, { roundId }) => {
    const access = await requireAccess(ctx);
    if (!access.full) throw new Error("Only HR and super admins can do this");
    const round = await ctx.db.get(roundId);
    if (!round || round.tracker !== "rounds") throw new Error("Hiring round not found");
    const placed = await placeInRound(ctx, access, round);
    await settleTeams(ctx);
    return { placed };
  },
});

/** Interviews whose verdict or feedback was saved before `save` marked it received: mark them, dated when they
 *  were last updated. Run by hand; a second run changes nothing. */
export const backfillFeedbackReceived = internalMutation({
  args: {},
  handler: async (ctx) => {
    const rows = (await rowsOf(ctx, "interviews")).filter(
      (r) => !r.fields.feedbackReceived && (r.fields.feedback || ["Proceed", "Hold", "Reject"].includes(text(r.fields, "recommendation")))
    );
    for (const r of rows) {
      await ctx.db.patch(r._id, {
        fields: { ...r.fields, feedbackReceived: text(r.fields, "lastUpdate") || today(), ...(r.fields.status === "Planned" ? { status: "Completed" } : {}) },
      });
    }
    return rows.map((r) => r.code);
  },
});

/** Bring everyone already marked Shortlisted onto Candidates. Run by hand; a second run adds nobody twice. */
export const backfillShortlisted = internalMutation({
  args: {},
  handler: async (ctx) => {
    const shortlisted = (await ctx.db.query("recruitCandidates").collect()).filter((c) => c.stage === "screened");
    const added = await addToCandidates(ctx, { full: true, jobs: new Set() }, shortlisted);
    return { shortlisted: shortlisted.length, added };
  },
});

/* ── Interviews: telling the interviewer, and their feedback ── */

const text = (fields: Fields, key: string) => (typeof fields[key] === "string" ? (fields[key] as string) : "");

/** 2026-11-24 + 15:30 -> "Tue, 24 Nov, 3:30 pm" (the trackers keep India time). */
function whenText(date: string, time: string) {
  const d = new Date(`${date}T${time || "00:00"}:00Z`);
  const day = d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  return time ? `${day}, ${d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "UTC" })}` : day;
}

/** The interviewer hears in the app that an interview of theirs still ahead is off, unless they called it off themselves. */
async function offNote(ctx: MutationCtx, fields: Fields, by: Id<"users">, what: string) {
  const interviewer = ctx.db.normalizeId("users", text(fields, "interviewer"));
  if (!interviewer || interviewer === by || !text(fields, "date") || text(fields, "date") < today()) return;
  const candidateId = ctx.db.normalizeId("hrRecords", text(fields, "candidateId"));
  const candidate = candidateId ? await ctx.db.get(candidateId) : null;
  await ctx.db.insert("notifications", {
    recipientId: interviewer,
    type: "interview",
    title: `Interview off: ${candidate ? text(candidate.fields, "name") : "a candidate"}`,
    message: `Your interview on ${whenText(text(fields, "date"), text(fields, "time"))} ${what}.`,
    // It is off: their Calendar shows what they have now.
    link: "/calendar",
    triggeredBy: by,
    read: false,
    createdAt: Date.now(),
  });
}

/**
 * An assignment's reviewer (reviewerOf: the reviewer, else the next step owner) hears in the app when it is
 * given to them, and when the candidate's work comes in, unless they did it themselves. The note opens the
 * assignment where they give their decision: Assigned to me, or the Assignments list for HR.
 */
async function tellReviewer(ctx: MutationCtx, id: Id<"hrRecords">, before: Fields, after: Fields, by: Id<"users">) {
  const reviewer = ctx.db.normalizeId("users", reviewerOf(after));
  const arrived = !!text(after, "submission") && !text(before, "submission");
  if (!reviewer || reviewer === by || !(arrived || reviewerOf(after) !== reviewerOf(before))) return;
  const candidateId = ctx.db.normalizeId("hrRecords", text(after, "candidateId"));
  const candidate = candidateId ? await ctx.db.get(candidateId) : null;
  const name = (candidate && text(candidate.fields, "name")) || "a candidate";
  const task = `"${text(after, "task")}"`;
  const day = (key: string) => (text(after, key) ? whenText(text(after, key), "") : "");
  await ctx.db.insert("notifications", {
    recipientId: reviewer,
    type: "interview",
    title: `${arrived ? "Assignment handed in" : "Assignment for you to review"}: ${name}`,
    message: text(after, "submission")
      ? `${task} is in.${day("reviewDue") ? ` Review it by ${day("reviewDue")}.` : ""} Their work: ${text(after, "submission")}`
      : `${task} is with them${day("submissionDue") ? `, due back by ${day("submissionDue")}` : ""}. You will hear here when it comes in.`,
    // HR and super admins review from the Assignments list; anyone else from Assigned to me.
    link: (await ctx.db.get(reviewer).then((u) => u?.isHR === true || u?.isSuperAdmin === true)) ? `/recruitment/t/assignments?open=${id}` : `/recruitment/mine?open=${id}`,
    triggeredBy: by,
    read: false,
    createdAt: Date.now(),
  });
}

/**
 * A planned interview that is new, or whose interviewer, date or time changed,
 * goes to its interviewer: a notification now, and a calendar invite by email.
 * The candidate is emailed too (booking.tellCandidate), also with no interviewer
 * picked yet, and again when a Meet link is typed in later.
 * `invite: false` leaves the emails to the caller (booking sends them once the Meet link is made).
 */
export async function tellInterviewer(
  ctx: MutationCtx,
  id: Id<"hrRecords">,
  before: Fields,
  after: Fields,
  by: Id<"users">,
  invite = true
) {
  // Called off: it leaves the interviewer's Google Calendar, and the candidate who was told of it is told this (booking.calledOff).
  // Whoever it was with before this save: the one whose calendar it is on.
  const had = ctx.db.normalizeId("users", text(before, "interviewer"));
  if (text(before, "status") === "Planned" && ["Cancelled", "Rescheduled"].includes(text(after, "status"))) {
    await offNote(ctx, before, by, text(after, "status") === "Rescheduled" ? "is to be rescheduled" : "is cancelled");
    await ctx.scheduler.runAfter(0, internal.booking.calledOff, { id, by, ...(had ? { interviewer: had } : {}) });
  }
  if (text(after, "status") !== "Planned" || !text(after, "date")) return;
  const candidateId = ctx.db.normalizeId("hrRecords", text(after, "candidateId"));
  const candidate = candidateId ? await ctx.db.get(candidateId) : null;
  // Given to someone else: whoever it was with hears so, and it leaves their calendar.
  if (had && text(before, "status") === "Planned" && text(before, "date") && text(before, "interviewer") !== text(after, "interviewer")) {
    await offNote(ctx, before, by, "has been given to another interviewer");
    await ctx.scheduler.runAfter(0, internal.booking.interviewerOff, {
      id,
      userId: had,
      title: `Interview: ${candidate ? text(candidate.fields, "name") : "a candidate"}`,
      date: text(before, "date"),
      time: text(before, "time"),
    });
  }
  // Back on after being called off: it is planned afresh, as a new one is.
  const revived = ["Cancelled", "Rescheduled"].includes(text(before, "status")) && text(after, "date") >= today();
  if (!revived && ["interviewer", "date", "time"].every((key) => text(before, key) === text(after, key))) {
    // Only how to join changed (a link typed in, in person now): the candidate is told that. Another mode is planned
    // afresh as well, so a Meet event made for it leaves the interviewer's calendar, or one is made (planInterview).
    if (invite && text(before, "mode") !== text(after, "mode")) await ctx.scheduler.runAfter(0, internal.hrOps.planInterview, { id, by });
    else if (invite && text(before, "meetLink") !== text(after, "meetLink")) await ctx.scheduler.runAfter(0, internal.booking.tellCandidate, { id, by });
    return;
  }
  const interviewer = ctx.db.normalizeId("users", text(after, "interviewer"));
  if (interviewer) {
    await ctx.db.insert("notifications", {
      recipientId: interviewer,
      type: "interview",
      title: `Interview: ${candidate ? text(candidate.fields, "name") : "a candidate"}${text(after, "round") ? ` (${text(after, "round")})` : ""}`,
      message: `${whenText(text(after, "date"), text(after, "time"))}${text(after, "mode") ? `, ${text(after, "mode")}` : ""}. It is on your dashboard under Your interviews, where you also give your feedback afterwards.`,
      // The interview's own page, as Your interviews opens it: its interviewer can open it whatever their role.
      link: `/interview/${id}`,
      triggeredBy: by,
      read: false,
      createdAt: Date.now(),
    });
  }
  // Its event and Meet link go on the interviewer's Google Calendar first, so the invites can carry the link.
  if (invite) await ctx.scheduler.runAfter(0, internal.hrOps.planInterview, { id, by });
}

/* ── An interview scheduled by hand, on the interviewer's Google Calendar ── */

/** What planInterview needs: when it is, with whom, and the interviewer's Google connection if it can make events. */
export const _planContext = internalQuery({
  args: { id: v.id("hrRecords") },
  handler: async (ctx, { id }) => {
    const row = await ctx.db.get(id);
    if (!row || row.tracker !== "interviews") return null;
    const interviewerId = ctx.db.normalizeId("users", text(row.fields, "interviewer"));
    const calendarOf = async (userId: Id<"users"> | null) => {
      const c = userId ? await ctx.db.query("echoCalendars").withIndex("by_user", (q) => q.eq("userId", userId)).first() : null;
      return c && canWriteCalendar(c.scope) ? c.refreshTokenEnc : null;
    };
    const candidateId = ctx.db.normalizeId("hrRecords", text(row.fields, "candidateId"));
    const candidate = candidateId ? await ctx.db.get(candidateId) : null;
    const applicantId = candidate ? ctx.db.normalizeId("recruitCandidates", text(candidate.fields, "applicantId")) : null;
    const applied = applicantId ? ((await ctx.db.get(applicantId))?.email ?? "").trim() : "";
    const typed = candidate ? /[^\s<>,;]+@[^\s<>,;]+\.[a-z]{2,}/i.exec(text(candidate.fields, "contact"))?.[0] ?? "" : "";
    const booking = await ctx.db.query("bookingInvites").withIndex("by_interview", (q) => q.eq("interviewId", id)).first();
    const card = await interviewCard(ctx, row);
    const madeBy = ctx.db.normalizeId("users", text(row.fields, "calEventBy"));
    const interviewer = interviewerId ? await ctx.db.get(interviewerId) : null;
    return {
      ...card,
      interviewerId,
      /** An interviewer whose account has no email gets no emailed invite (sendInterviewInvite). */
      unreachable: interviewer && !interviewer.email ? (interviewer.name ?? "The interviewer") : "",
      sealed: await calendarOf(interviewerId),
      candidateEmail: applied || typed,
      // A booking (convex/booking.ts) makes and moves its own event.
      booked: !!booking,
      eventId: text(row.fields, "calEventId"),
      // Made on someone else's calendar before the interviewer changed: theirs to take off.
      oldSealed: madeBy && madeBy !== interviewerId ? await calendarOf(madeBy) : null,
      sameOwner: !!madeBy && madeBy === interviewerId,
    };
  },
});

export const _planned = internalMutation({
  args: { id: v.id("hrRecords"), eventId: v.string(), by: v.string(), meetLink: v.string() },
  handler: async (ctx, { id, eventId, by, meetLink }) => {
    const row = await ctx.db.get(id);
    if (!row) return;
    // calEventId and calEventBy are not on the form: kept beside the fields, like movedOn.
    await ctx.db.patch(id, { fields: { ...row.fields, calEventId: eventId, calEventBy: by, ...(meetLink ? { meetLink, mode: text(row.fields, "mode") || "Google Meet" } : {}) } });
  },
});

export const _eventDropped = internalMutation({
  args: { id: v.id("hrRecords"), eventId: v.string() },
  handler: async (ctx, { id, eventId }) => {
    const row = await ctx.db.get(id);
    if (!row || text(row.fields, "calEventId") !== eventId) return;
    const fields = { ...row.fields };
    delete fields.calEventId;
    delete fields.calEventBy;
    // The Meet link was that event's. One typed in by hand to somewhere else stays.
    if (/^https:\/\/meet\.google\.com\//.test(text(fields, "meetLink"))) delete fields.meetLink;
    await ctx.db.patch(id, { fields });
  },
});

type PlannedEvent = { id?: string; hangoutLink?: string; conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] } };

/**
 * An interview HR scheduled by hand goes on its interviewer's Google Calendar with a Meet link, where they
 * have connected it, and moves there when its time changes. Then the interviewer's invite is emailed, with
 * the link, and the candidate's. Without a connection, or for an interview in person or by phone, only the
 * invites go. `by` is whoever scheduled it: told when the candidate could not be emailed.
 */
export const planInterview = internalAction({
  args: { id: v.id("hrRecords"), by: v.optional(v.id("users")) },
  handler: async (ctx, { id, by }): Promise<void> => {
    // One the candidate booked themselves and HR has now moved: its booking does the rest (booking._handEdit).
    if ((await ctx.runMutation(internal.booking._handEdit, { id })) === "synced") return;
    const it = await ctx.runQuery(internal.hrOps._planContext, { id });
    const secret = process.env.ECHO_LINK_SECRET;
    const online = it && ["", "Google Meet"].includes(it.mode);
    if (it && !it.booked && it.status === "Planned" && secret) {
      const open = (sealed: string | null) => (sealed ? unseal(sealed, secret).catch(() => null) : null);
      // On someone else's calendar from before the interviewer changed: it comes off there, whatever this interview is now.
      // On the interviewer's own, it comes off when the interview is no longer online (in person or by phone now).
      const old = (await open(it.oldSealed)) ?? (!online && it.sameOwner ? await open(it.sealed) : null);
      const dropped = !!old && !!it.eventId && (await calendarCall(old, `events/${encodeURIComponent(it.eventId)}?sendUpdates=none`, { method: "DELETE" })).status === "ok";
      let made = false;
      const refresh = it.interviewerId && it.date && /^\d\d:\d\d$/.test(it.time) && online ? await open(it.sealed) : null;
      if (refresh) {
        const start = fromIst(it.date, it.time);
        const when = (ms: number) => ({ dateTime: new Date(ms).toISOString() });
        const times = { start: when(start), end: when(start + 45 * 60_000) };
        const got =
          it.eventId && it.sameOwner
            ? await calendarCall<PlannedEvent>(refresh, `events/${encodeURIComponent(it.eventId)}?conferenceDataVersion=1&sendUpdates=none`, { method: "PATCH", body: times })
            : await calendarCall<PlannedEvent>(refresh, "events?conferenceDataVersion=1&sendUpdates=none", {
                method: "POST",
                body: {
                  ...times,
                  summary: `Interview: ${it.candidate}${it.role ? ` for ${it.role}` : ""}`,
                  description: [it.round, "The candidate's details and resume are in the task tracker, under Calendar."].filter(Boolean).join("\n"),
                  // On the event so they are let straight in; Google sends them nothing: their invite is our own email (booking.tellCandidate).
                  ...(it.candidateEmail ? { attendees: [{ email: it.candidateEmail, displayName: it.candidate }] } : {}),
                  // A new id each time: Google ignores a request whose id it has seen, and an interview put back on needs a fresh link.
                  conferenceData: { createRequest: { requestId: `tt-interview-${id}-${Date.now()}`, conferenceSolutionKey: { type: "hangoutsMeet" } } },
                },
              });
        if (got.status === "ok" && got.data.id) {
          const link = got.data.hangoutLink ?? got.data.conferenceData?.entryPoints?.find((e) => e.entryPointType === "video")?.uri ?? "";
          await ctx.runMutation(internal.hrOps._planned, { id, eventId: got.data.id, by: it.interviewerId!, meetLink: /^https:\/\/meet\.google\.com\//.test(link) ? link : "" });
          made = true;
        }
      }
      // Taken off and not made anew (in person now, or the new interviewer has not connected Google): the row lets go of it and its link.
      if (dropped && !made) await ctx.runMutation(internal.hrOps._eventDropped, { id, eventId: it.eventId });
    }
    // The interviewer's invite failing must not keep the candidate's from going.
    await ctx.runAction(internal.hrOps.sendInterviewInvite, { id }).catch((e) => console.error("interview invite failed", e));
    if (it?.unreachable && by && it.status === "Planned") {
      await ctx.runMutation(internal.booking._told, {
        id,
        by,
        title: `No invite emailed to ${it.unreachable}`,
        message: `Their account has no email, so the interview with ${it.candidate} was not emailed to them. It is on their dashboard and Calendar.`,
      });
    }
    await ctx.runAction(internal.booking.tellCandidate, { id, ...(by ? { by } : {}) });
  },
});

/**
 * The interviews in a stretch of days, for the Calendar: my own, and for whoever recruits, those of the
 * candidates they may work on. Each says who the candidate is, for what, with whom, and carries their resume
 * and the way in; what they earn and expect only for someone who sees pay, as everywhere else.
 */
export const calendarInterviews = query({
  args: { from: v.string(), to: v.string() },
  handler: async (ctx, { from, to }) => {
    const meId = await getAuthUserId(ctx);
    const me = meId ? await ctx.db.get(meId) : null;
    if (!me || me.role === "client" || me.isReviewer === true) return [];
    const access = await recruitAccess(ctx);
    const rows = (
      await ctx.db
        .query("hrRecords")
        .withIndex("by_tracker", (q) => q.eq("tracker", "interviews"))
        .collect()
    ).filter((r) => {
      const day = text(r.fields, "date");
      return day >= from && day <= to && ["Planned", "Completed"].includes(text(r.fields, "status"));
    });
    const out = [];
    for (const r of rows) {
      const detail = await interviewDetail(ctx, r, me._id, access);
      if (detail) out.push(detail);
    }
    return out;
  },
});

/**
 * Whose calendar HR and super admins can pick on the Calendar: everyone who has a Planned or Completed
 * interview to take, by name, but not the one asking (that is "My calendar"). Null for anyone else: they
 * have no choice to make.
 */
export const calendarPeople = query({
  args: {},
  handler: async (ctx) => {
    const access = await recruitAccess(ctx);
    if (!access?.full) return null;
    const rows = await ctx.db
      .query("hrRecords")
      .withIndex("by_tracker", (q) => q.eq("tracker", "interviews"))
      .collect();
    const ids = new Set(
      rows
        .filter((r) => ["Planned", "Completed"].includes(text(r.fields, "status")))
        .map((r) => ctx.db.normalizeId("users", text(r.fields, "interviewer")))
        .filter((id) => id !== null && id !== access.userId)
    );
    const people = await Promise.all([...ids].map((id) => ctx.db.get(id!)));
    return people
      .filter((u) => u !== null)
      .map((u) => ({ _id: u._id, name: u.name ?? u.email ?? "Unnamed" }))
      .sort((a, b) => a.name.localeCompare(b.name));
  },
});

/**
 * One interview as its interviewer, or whoever may work on its candidate, sees it: who, for what, with whom,
 * their resume and the way in; experience and notice for whoever may work on the candidate; pay only for
 * someone who sees pay. Null for anyone else.
 */
async function interviewDetail(ctx: QueryCtx, r: Doc<"hrRecords">, me: Id<"users">, access: RecruitAccess | null) {
  const mine = r.fields.interviewer === me;
  const candidateId = ctx.db.normalizeId("hrRecords", text(r.fields, "candidateId"));
  const theirs = candidateId && access ? await myCandidate(ctx, candidateId, access) : null;
  // Someone else's interview shows only to whoever may work on that candidate.
  if (!mine && !theirs) return null;
  const interviewerId = ctx.db.normalizeId("users", text(r.fields, "interviewer"));
  const applicantId = theirs ? ctx.db.normalizeId("recruitCandidates", text(theirs.fields, "applicantId")) : null;
  const a = applicantId ? await ctx.db.get(applicantId) : null;
  return {
    ...(await interviewCard(ctx, r)),
    mine,
    /** What was said on it: the verdict, "No show", or "Feedback given" where HR wrote it in with no verdict picked;
     *  "" while it still waits for feedback. The Calendar and the interview's own page both read it, so neither asks
     *  for feedback that was already given (giveFeedback would refuse it). */
    said: saidOn(r.fields) || (r.fields.feedbackReceived ? "Feedback given" : ""),
    interviewer: interviewerId ? ((await ctx.db.get(interviewerId))?.name ?? "") : "",
    // For HR and super admins, whose Calendar can show one interviewer's interviews (calendarPeople).
    ...(access?.full ? { interviewerId } : {}),
    // The way to the candidate's own page, for whoever has one.
    candidateId: theirs ? theirs._id : null,
    /** Their application, for whoever may work on them: feedback and a no show are given on it (feedbackOn, noShow). */
    applicantId: a && theirs && standing(theirs.fields) === "Active" ? a._id : null,
    ...(a ? { experience: a.experience, notice: a.noticePeriod } : {}),
    ...(a && access?.pay ? { currentCtc: a.currentCtc, expectedCtc: a.expectedCtc } : {}),
  };
}

/**
 * The page an interviewer lands on after the call (/interview/<id>): the interview and its candidate, and
 * what was already said on it, so nobody is asked twice. `said` is as interviewDetail gives it; "" while it waits.
 */
export const interviewAfter = query({
  args: { id: v.string() },
  handler: async (ctx, { id }) => {
    const meId = await getAuthUserId(ctx);
    const me = meId ? await ctx.db.get(meId) : null;
    const rowId = ctx.db.normalizeId("hrRecords", id);
    const row = rowId ? await ctx.db.get(rowId) : null;
    if (!me || me.role === "client" || me.isReviewer === true || !row || row.tracker !== "interviews") return null;
    const detail = await interviewDetail(ctx, row, me._id, await recruitAccess(ctx));
    return detail && { ...detail, feedback: text(row.fields, "feedback") };
  },
});

/** A new interview row, checked and stamped the way `save` does it, and told to its interviewer. For booking, which has no signed-in HR. */
export async function addInterview(ctx: MutationCtx, given: Fields, by: Id<"users">, invite = true) {
  const fields = cleanFields("interviews", { status: "Planned", recommendation: "Pending", ...given });
  await checkLinks(ctx, "interviews", fields);
  for (const field of TRACKERS.interviews.fields as readonly Field[]) if (field.stamp) fields[field.key] = today();
  if (typeof fields.date === "string" && !fields.feedbackDue) {
    fields.feedbackDue = new Date(Date.parse(fields.date) + 86_400_000).toISOString().slice(0, 10);
  }
  const now = Date.now();
  const id = await ctx.db.insert("hrRecords", { tracker: "interviews", code: await nextCode(ctx, "interviews"), fields, createdBy: by, createdAt: now, updatedAt: now });
  await tellInterviewer(ctx, id, {}, fields, by, invite);
  return id;
}

/** What the interviewer needs about one interview. Null when it is not theirs to see. */
export async function interviewCard(ctx: QueryCtx, row: { _id: Id<"hrRecords">; code: string; fields: Fields }) {
  const candidateId = ctx.db.normalizeId("hrRecords", text(row.fields, "candidateId"));
  const candidate = candidateId ? await ctx.db.get(candidateId) : null;
  const roundId = candidate ? ctx.db.normalizeId("hrRecords", text(candidate.fields, "reqId")) : null;
  const round = roundId ? await ctx.db.get(roundId) : null;
  return {
    _id: row._id,
    code: row.code,
    candidate: candidate ? text(candidate.fields, "name") : "A candidate",
    role: round ? text(round.fields, "role") : candidate ? text(candidate.fields, "roleOriginal") : "",
    resume: candidate ? text(candidate.fields, "resume") : "",
    round: text(row.fields, "round"),
    mode: text(row.fields, "mode"),
    date: text(row.fields, "date"),
    time: text(row.fields, "time"),
    status: text(row.fields, "status"),
    feedbackDue: text(row.fields, "feedbackDue"),
    notes: text(row.fields, "notes"),
    meetLink: text(row.fields, "meetLink"),
  };
}

/** My interviews that still need me: coming up, or done and waiting for my feedback.
 *  For any staff member: an interviewer does not need recruitment access. */
export const myInterviews = query({
  args: {},
  handler: async (ctx) => {
    const me = await getAuthUserId(ctx);
    if (!me) return [];
    const rows = (
      await ctx.db
        .query("hrRecords")
        .withIndex("by_tracker", (q) => q.eq("tracker", "interviews"))
        .collect()
    ).filter(
      (r) =>
        r.fields.interviewer === me &&
        !r.fields.feedbackReceived &&
        ["Planned", "Completed"].includes(text(r.fields, "status"))
    );
    // What the candidate earns and expects, from their application: only for an interviewer who sees CTC
    // (HR, or switched on in Access), and only in a position of theirs.
    const access = await recruitAccess(ctx);
    const payOf = async (r: Doc<"hrRecords">) => {
      if (!access?.pay) return {};
      const candidateId = ctx.db.normalizeId("hrRecords", text(r.fields, "candidateId"));
      const candidate = candidateId ? await myCandidate(ctx, candidateId, access) : null;
      const applicantId = candidate ? ctx.db.normalizeId("recruitCandidates", text(candidate.fields, "applicantId")) : null;
      const a = applicantId ? await ctx.db.get(applicantId) : null;
      return a ? { currentCtc: a.currentCtc ?? "", expectedCtc: a.expectedCtc ?? "" } : {};
    };
    const cards = await Promise.all(rows.map(async (r) => ({ ...(await interviewCard(ctx, r)), ...(await payOf(r)) })));
    return cards.sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
  },
});

const VERDICT = { Proceed: "Good fit", Hold: "Hold", Reject: "Not a fit" } as const;
const recommendation = v.union(v.literal("Proceed"), v.literal("Reject"), v.literal("Hold"));
/** What was written, checked. */
function written(feedback: string) {
  const text = feedback.trim();
  if (!text) throw new Error("Write a line or two of feedback");
  if (text.length > 5000) throw new Error("Feedback is too long (5000 characters at most)");
  return text;
}

const NO_SHOW = "No show";
const byName = (u: Doc<"users"> | null) => u?.name ?? u?.email ?? "The interviewer";
/** The interview's own interviewer, by name: what its outcome line is written and matched with. */
async function interviewerName(ctx: MutationCtx, fields: Fields) {
  const id = ctx.db.normalizeId("users", text(fields, "interviewer"));
  return byName(id ? await ctx.db.get(id) : null);
}
/** Interviews made from the applicant panel only to hold feedback or a no show: taking that back removes them. */
const PANEL = "panel";
const whenOf = (r: { fields: Fields }) => `${text(r.fields, "date")} ${text(r.fields, "time")}`;
/** The line the candidate's row shows. Short enough to stay a valid value of its field, whatever the round is called. */
const outcomeLine = (said: string, round: string, by: string) => [said, round.slice(0, 60), by.slice(0, 60)].filter(Boolean).join(" · ");
/** What an interview row ended in, as the candidate's row puts it: a verdict, a no show, or nothing yet. */
export function saidOn(fields: Fields) {
  if (text(fields, "status") === "No Show") return NO_SHOW;
  const rec = text(fields, "recommendation");
  return (fields.feedbackReceived || fields.feedback) && rec in VERDICT ? VERDICT[rec as keyof typeof VERDICT] : "";
}

/** Feedback is for HR to act on: the candidate's row says the latest, and HR is told (once, not for a correction). */
export async function feedbackGiven(ctx: MutationCtx, me: Doc<"users">, candidateId: unknown, round: string, said: string, tell = true, by = byName(me)) {
  const id = ctx.db.normalizeId("hrRecords", String(candidateId ?? ""));
  const candidate = id ? await ctx.db.get(id) : null;
  if (!candidate || candidate.tracker !== "pipeline") return;
  await ctx.db.patch(candidate._id, {
    fields: { ...candidate.fields, latestOutcome: outcomeLine(said, round, by), lastUpdate: today() },
    updatedAt: Date.now(),
  });
  if (!tell) return;
  // Whoever in HR looks after them. Looked after by nobody in HR (whoever shortlisted them, say), it is HR's, or the founders'.
  const users = await ctx.db.query("users").collect();
  const runs = (u: Doc<"users">) => u.isHR === true || u.isSuperAdmin === true;
  // Writing it themselves, it is the rest of HR who should hear.
  const owner = users.find((u) => u._id === text(candidate.fields, "hrOwner") && runs(u) && u._id !== me._id);
  const hr = users.filter((u) => u.isHR === true);
  const told = owner ? [owner] : hr.length ? hr : users.filter(runs);
  for (const u of told.filter((u) => u._id !== me._id)) {
    await ctx.db.insert("notifications", {
      recipientId: u._id,
      type: "interview",
      title: `${said}: ${text(candidate.fields, "name") || "a candidate"}`,
      message: `${by} gave feedback${round ? ` after ${round.slice(0, 60)}` : ""}. Open them under Candidates to decide what happens next.`,
      link: `/recruitment/t/pipeline?open=${candidate._id}`,
      triggeredBy: me._id,
      read: false,
      createdAt: Date.now(),
    });
  }
}

/** The applicant on Candidates, still in play and theirs to work on. */
async function liveCandidates(ctx: MutationCtx, access: RecruitAccess, applicantId: Id<"recruitCandidates">) {
  const applicant = await ctx.db.get(applicantId);
  if (!applicant) throw new Error("Applicant not found");
  // Their rows this person may work on decide (myCandidate goes by the hiring round's position): HR can put
  // someone who applied for one position into another's round, and whoever hires for that one gives feedback.
  const live = [];
  for (const r of await rowsOf(ctx, "pipeline")) {
    if (r.fields.applicantId === applicantId && standing(r.fields) === "Active" && (access.full || (await myCandidate(ctx, r._id, access)))) live.push(r);
  }
  if (live.length === 0 && !mayRecruitFor(access, applicant.jobSourceId)) throw new Error("Applicant not found");
  if (live.length === 0) throw new Error("Shortlist them first. Feedback goes on someone who is shortlisted.");
  return live;
}

/**
 * Feedback on someone shortlisted, from whoever is hiring for their position:
 * given from the applicant, with or without an interview on the calendar. It
 * goes onto their own interview that is waiting for it (the earliest that has
 * come), corrects what they wrote earlier today for the same round, and
 * otherwise makes the interview.
 */
export const feedbackOn = mutation({
  args: { applicantId: v.id("recruitCandidates"), recommendation, feedback: v.string() },
  handler: async (ctx, args) => {
    const access = await requireAccess(ctx);
    const live = await liveCandidates(ctx, access, args.applicantId);
    const note = written(args.feedback);
    const me = access.user._id;
    const ids = new Set<string>(live.map((r) => r._id));
    const mine = (await rowsOf(ctx, "interviews")).filter((r) => ids.has(text(r.fields, "candidateId")) && r.fields.interviewer === me);
    // An interview of theirs that has come and still waits for it, earliest first. One still ahead is not it.
    const awaited = mine
      .filter((r) => !r.fields.feedbackReceived && ["Planned", "Completed"].includes(text(r.fields, "status")) && text(r.fields, "date") <= today())
      .sort((a, b) => `${text(a.fields, "date")} ${text(a.fields, "time")}`.localeCompare(`${text(b.fields, "date")} ${text(b.fields, "time")}`))[0];
    // In two rounds at once, the candidate is the one their interview is in, else the newest.
    // With none waiting, saying it again the same day corrects what they last said, whichever round that was for.
    const waiting = awaited;
    const earlier = waiting ? undefined : mine.filter((r) => r.fields.feedbackReceived === today()).sort((a, b) => b.updatedAt - a.updatedAt)[0];
    const candidate = live.find((r) => r._id === (earlier ?? waiting)?.fields.candidateId) ?? live.sort((a, b) => b.updatedAt - a.updatedAt)[0];
    const round = earlier || waiting ? text((earlier ?? waiting)!.fields, "round") : text(candidate.fields, "stage");
    const said = { status: "Completed", recommendation: args.recommendation, feedback: note, feedbackReceived: today(), lastUpdate: today() };
    const now = Date.now();
    const onto = waiting ?? earlier;
    if (onto) await ctx.db.patch(onto._id, { fields: { ...onto.fields, ...said }, updatedAt: now });
    else {
      await ctx.db.insert("hrRecords", {
        tracker: "interviews",
        code: await nextCode(ctx, "interviews"),
        fields: { candidateId: candidate._id, round, interviewer: me, date: today(), ...said, madeFrom: PANEL },
        createdBy: me,
        createdAt: now,
        updatedAt: now,
      });
    }
    await feedbackGiven(ctx, access.user, candidate._id, round, VERDICT[args.recommendation], !earlier);
  },
});

/**
 * They did not come. The latest of their interviews that has come and is still
 * planned says so, whoever it was with; with none, one is made that does. HR is
 * not told: it is usually HR marking it.
 */
export const noShow = mutation({
  // `interviewId`: the interview meant, where it is marked from that interview's own page.
  args: { applicantId: v.id("recruitCandidates"), interviewId: v.optional(v.id("hrRecords")) },
  handler: async (ctx, { applicantId, interviewId }) => {
    const access = await requireAccess(ctx);
    const live = await liveCandidates(ctx, access, applicantId);
    const ids = new Set<string>(live.map((r) => r._id));
    const me = access.user._id;
    const theirs = (await rowsOf(ctx, "interviews")).filter((r) => ids.has(text(r.fields, "candidateId")));
    // Undated ones and ones still ahead are not it; an earlier round still waiting on its feedback is not either.
    const waiting = theirs.filter((r) => !r.fields.feedbackReceived);
    const named = interviewId ? waiting.find((r) => r._id === interviewId && ["Planned", "Completed"].includes(text(r.fields, "status"))) : undefined;
    if (interviewId && !named) throw new Error("This interview is no longer waiting. Refresh the page.");
    const missed =
      named ??
      waiting
        .filter((r) => text(r.fields, "status") === "Planned" && text(r.fields, "date") && text(r.fields, "date") <= today())
        .sort((a, b) => whenOf(b).localeCompare(whenOf(a)))[0];
    if (!missed && theirs.some((r) => text(r.fields, "status") === "No Show" && text(r.fields, "date") === today())) throw new Error("Already marked as no show today");
    const candidate = live.find((r) => r._id === missed?.fields.candidateId) ?? live.sort((a, b) => b.updatedAt - a.updatedAt)[0];
    const round = missed ? text(missed.fields, "round") : text(candidate.fields, "stage");
    const now = Date.now();
    const fields: Fields = missed
      ? { ...missed.fields, status: "No Show", lastUpdate: today() }
      : { candidateId: candidate._id, round, interviewer: me, date: today(), status: "No Show", recommendation: "Pending", lastUpdate: today(), madeFrom: PANEL };
    if (missed) await ctx.db.patch(missed._id, { fields, updatedAt: now });
    else await ctx.db.insert("hrRecords", { tracker: "interviews", code: await nextCode(ctx, "interviews"), fields, createdBy: me, createdAt: now, updatedAt: now });
    await feedbackGiven(ctx, access.user, candidate._id, round, NO_SHOW, false, await interviewerName(ctx, fields));
  },
});

/**
 * Takes back a verdict or a no show, for whoever gave it, or HR. An interview
 * made from the applicant panel only to hold it goes with it; a scheduled one is
 * back to waiting for feedback. The candidate's row stops showing it, falling
 * back to the latest said before.
 */
export const clearFeedback = mutation({
  args: { id: v.id("hrRecords") },
  handler: async (ctx, { id }) => {
    const access = await requireAccess(ctx);
    const row = await ctx.db.get(id);
    if (!row || row.tracker !== "interviews") throw new Error("Interview not found");
    if (!access.full && row.fields.interviewer !== access.userId) throw new Error("Only whoever gave it, or HR, can remove it");
    const said = saidOn(row.fields);
    if (!said) throw new Error("There is no feedback on it to remove");
    if (row.fields.madeFrom === PANEL) await ctx.db.delete(id);
    else {
      const rest = { ...row.fields };
      delete rest.feedback;
      delete rest.feedbackReceived;
      const status = text(row.fields, "status") === "No Show" ? "Planned" : row.fields.status;
      await ctx.db.patch(id, { fields: { ...rest, status, recommendation: "Pending", lastUpdate: today() }, updatedAt: Date.now() });
    }
    // The candidate's row showed this one: it shows the one before, or nothing.
    const candidateId = ctx.db.normalizeId("hrRecords", text(row.fields, "candidateId"));
    const candidate = candidateId ? await ctx.db.get(candidateId) : null;
    if (!candidate || candidate.tracker !== "pipeline") return;
    if (candidate.fields.latestOutcome !== outcomeLine(said, text(row.fields, "round"), await interviewerName(ctx, row.fields))) return;
    const prior = (await rowsOf(ctx, "interviews"))
      .filter((r) => r._id !== id && r.fields.candidateId === candidate._id && saidOn(r.fields))
      .sort((a, b) => whenOf(b).localeCompare(whenOf(a)))[0];
    const others = { ...candidate.fields };
    delete others.latestOutcome;
    await ctx.db.patch(candidate._id, {
      fields: prior ? { ...others, latestOutcome: outcomeLine(saidOn(prior.fields), text(prior.fields, "round"), await interviewerName(ctx, prior.fields)) } : others,
      updatedAt: Date.now(),
    });
  },
});

/** The interviewer's written feedback. It marks the interview completed. */
export const giveFeedback = mutation({
  args: {
    id: v.id("hrRecords"),
    recommendation,
    feedback: v.string(),
  },
  handler: async (ctx, { id, recommendation, feedback }) => {
    const me = await getAuthUserId(ctx);
    const row = await ctx.db.get(id);
    if (!me || !row || row.tracker !== "interviews" || row.fields.interviewer !== me) {
      throw new Error("This interview is not yours");
    }
    if (row.fields.feedbackReceived || !["Planned", "Completed"].includes(text(row.fields, "status"))) {
      throw new Error("Feedback is closed for this interview. Ask HR if it needs changing.");
    }
    const note = written(feedback);
    await ctx.db.patch(id, {
      fields: {
        ...row.fields,
        status: "Completed",
        recommendation,
        feedback: note,
        feedbackReceived: today(),
        lastUpdate: today(),
      },
      updatedAt: Date.now(),
    });
    const user = await ctx.db.get(me);
    if (user) await feedbackGiven(ctx, user, row.fields.candidateId, text(row.fields, "round"), VERDICT[recommendation]);
  },
});

export const _inviteContext = internalQuery({
  args: { id: v.id("hrRecords") },
  handler: async (ctx, { id }) => {
    const row = await ctx.db.get(id);
    if (!row || row.tracker !== "interviews") return null;
    const interviewerId = ctx.db.normalizeId("users", text(row.fields, "interviewer"));
    const interviewer = interviewerId ? await ctx.db.get(interviewerId) : null;
    if (!interviewer?.email) return null;
    // Booked by the candidate: as long as the slot they picked.
    const booking = await ctx.db
      .query("bookingInvites")
      .withIndex("by_interview", (q) => q.eq("interviewId", id))
      .first();
    return {
      ...(await interviewCard(ctx, row)),
      email: interviewer.email,
      name: interviewer.name ?? interviewer.email,
      updatedAt: row.updatedAt,
      minutes: booking?.minutes ?? 45,
    };
  },
});

/** Email the interviewer a calendar invite (an .ics the mail client offers to add). */
export const sendInterviewInvite = internalAction({
  args: { id: v.id("hrRecords") },
  handler: async (ctx, { id }) => {
    const token = process.env.ZEPTO_API_TOKEN;
    const from = process.env.ZEPTO_FROM_EMAIL ?? "hr@ecultify.com";
    const it = await ctx.runQuery(internal.hrOps._inviteContext, { id });
    if (!token || !it || !it.date) return;

    const title = `Interview: ${it.candidate}${it.role ? ` for ${it.role}` : ""}`;
    const details = [it.round, it.mode, it.meetLink && `Join: ${it.meetLink}`, it.resume && `Resume: ${it.resume}`, "Give your feedback from your tasktracker dashboard."]
      .filter(Boolean)
      .join("\n");
    const ics = icsInvite({
      uid: `${id}@tasktracker.ecultify.com`,
      sequence: Math.floor(it.updatedAt / 1000),
      // The trackers keep India time. The slot's length when booked, 45 minutes otherwise; no time, the whole day.
      when: it.time ? { start: fromIst(it.date, it.time), minutes: it.minutes } : { day: it.date },
      title,
      details,
      location: it.meetLink || undefined,
      organizer: { name: "Ecultify HR", email: from },
      attendee: { name: it.name, email: it.email },
    });

    const res = await fetch("https://api.zeptomail.com/v1.1/email", {
      method: "POST",
      headers: { Authorization: token, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        from: { address: from, name: process.env.ZEPTO_FROM_NAME ?? "HR Team" },
        to: [{ email_address: { address: it.email, name: it.name } }],
        subject: `${title}, ${whenText(it.date, it.time)}`,
        textbody: `${title}\n${whenText(it.date, it.time)}${it.mode ? `, ${it.mode}` : ""}\n\n${details}\n\nOpen the attached invite to add it to your calendar.`,
        attachments: [icsAttachment(ics)],
      }),
    });
    // The notification already reached them in the app; a failed email is logged, not retried.
    if (!res.ok) console.error("interview invite failed", res.status, (await res.text()).slice(0, 300));
  },
});

/* ── Appointment letter ───────────────────────────────────── */

/** What the appointment letter needs from an offer, or what is still missing.
 *  Null when the caller may not see the offer. */
export const letterData = query({
  args: { offerId: v.id("hrRecords") },
  handler: async (ctx, { offerId }) => {
    const access = await recruitAccess(ctx);
    const offer = await ctx.db.get(offerId);
    // The letter is about pay.
    if (!access?.pay || !offer || offer.tracker !== "offers") return null;
    if (!access.full && !scopeOf(await ctx.db.query("hrRecords").collect(), access).has(offerId)) return null;
    const candidateId = ctx.db.normalizeId("hrRecords", text(offer.fields, "candidateId"));
    const candidate = candidateId ? await ctx.db.get(candidateId) : null;
    const num = (key: string) => (typeof offer.fields[key] === "number" ? (offer.fields[key] as number) : null);
    const confirmed = num("approvedCtc");
    const probation = num("probationCtc");
    const data = {
      name: candidate ? text(candidate.fields, "name") : "",
      designation: text(offer.fields, "designation"),
      reportsTo: text(offer.fields, "reportsTo"),
      joiningDate: text(offer.fields, "plannedJoin"),
      confirmedLpa: confirmed,
      // Only a real, lower figure counts as a separate probation salary.
      probationLpa: probation && confirmed && probation < confirmed ? probation : null,
      probationMonths: num("probationMonths"),
    };
    const missing = [
      !data.name && "the candidate",
      !data.designation && "Designation on the letter",
      !data.reportsTo && "Reports to",
      !data.joiningDate && "Planned join date",
      !data.confirmedLpa && "Approved CTC",
      // A letter on the company's letterhead waits for the offer to be approved.
      !["Approved", "Not Required"].includes(text(offer.fields, "approvalStatus")) && "Approval status (it must be Approved)",
    ].filter((x): x is string => !!x);
    return { code: offer.code, data, missing };
  },
});

/* ── Who gets in ───────────────────────────────────────────── */

export const accessList = query({
  args: {},
  handler: async (ctx) => {
    const access = await recruitAccess(ctx);
    if (!access?.full) return null;
    // Positions are handed out by parent role; sub-roles come with their parent.
    const positions = livePositions(await ctx.db.query("recruitJobs").collect())
      .filter((j) => j.parentSourceId == null)
      .map((j) => ({ id: j.sourceId, name: j.name }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const people = (await ctx.db.query("users").collect())
      .filter((u) => u.role !== "client" && u.isReviewer !== true)
      .map((u) => ({
        _id: u._id,
        name: u.name ?? u.email ?? "Unnamed",
        email: u.email ?? "",
        designation: u.designation ?? "",
        role: u.role ?? "employee",
        // HR and super admins always see every position.
        builtIn: u.isHR === true || u.isSuperAdmin === true,
        jobs: u.recruitJobs ?? [],
        pay: u.recruitPay === true,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { positions, people };
  },
});

export const setRecruitAccess = mutation({
  /** Give or take away one position. The list is worked out here, from what is
   *  stored now, so two quick clicks cannot overwrite each other. Taking away
   *  the last one takes recruitment away. */
  args: { userId: v.id("users"), jobSourceId: v.number(), allowed: v.boolean() },
  handler: async (ctx, { userId, jobSourceId, allowed }) => {
    const { full } = await requireAccess(ctx);
    if (!full) throw new Error("Only HR and super admins manage recruitment access");
    const target = await ctx.db.get(userId);
    if (!target || target.role === "client" || target.isReviewer === true) throw new Error("Pick a team member");
    const known = new Set(livePositions(await ctx.db.query("recruitJobs").collect()).map((j) => j.sourceId));
    if (allowed && !known.has(jobSourceId)) throw new Error("That position no longer exists");
    const jobs = (target.recruitJobs ?? []).filter((id) => id !== jobSourceId && known.has(id));
    if (allowed) jobs.push(jobSourceId);
    // Without recruitment there is no pay to see; given back later, it starts hidden again.
    await ctx.db.patch(userId, jobs.length ? { recruitJobs: jobs } : { recruitJobs: undefined, recruitPay: undefined });
  },
});

/** Whether someone sees the current and expected CTC of the applicants they work on. */
export const setRecruitPay = mutation({
  args: { userId: v.id("users"), allowed: v.boolean() },
  handler: async (ctx, { userId, allowed }) => {
    const { full } = await requireAccess(ctx);
    if (!full) throw new Error("Only HR and super admins manage recruitment access");
    const target = await ctx.db.get(userId);
    if (!target || target.role === "client" || target.isReviewer === true || !target.recruitJobs?.length) {
      throw new Error("Give them a position first");
    }
    await ctx.db.patch(userId, { recruitPay: allowed || undefined });
  },
});

/* ── Clearing a list ───────────────────────────────────────── */

/**
 * Empty some trackers without losing them: their rows move under "archived:",
 * which no screen reads. Run by hand; restoreArchived puts them back.
 */
export const archiveTrackers = internalMutation({
  args: { trackers: v.array(v.string()) },
  handler: async (ctx, { trackers }) => {
    const gone = new Set<string>();
    for (const key of trackers) {
      if (!isTracker(key)) throw new Error(`Unknown tracker ${key}`);
      for (const row of await rowsOf(ctx, key)) gone.add(row._id);
    }
    // Nothing that stays may be left pointing at a row that goes.
    for (const row of await ctx.db.query("hrRecords").collect()) {
      if (gone.has(row._id) || !isTracker(row.tracker)) continue;
      if (Object.values(row.fields).some((value) => typeof value === "string" && gone.has(value))) {
        throw new Error(`${row.code} in ${TRACKERS[row.tracker].label} points at a row that would be cleared`);
      }
    }
    const moved: Record<string, number> = {};
    for (const key of trackers) {
      const rows = await rowsOf(ctx, key);
      for (const row of rows) await ctx.db.patch(row._id, { tracker: ARCHIVED + key });
      moved[key] = rows.length;
    }
    return moved;
  },
});

export const restoreArchived = internalMutation({
  args: { trackers: v.array(v.string()) },
  handler: async (ctx, { trackers }) => {
    const back = [];
    for (const key of trackers) {
      if (!isTracker(key)) throw new Error(`Unknown tracker ${key}`);
      for (const row of await rowsOf(ctx, ARCHIVED + key)) back.push({ key, row });
    }
    const ids = new Set<string>(back.map(({ row }) => row._id));
    for (const { key, row } of back) {
      const fields = { ...row.fields };
      for (const field of TRACKERS[key].fields as readonly Field[]) {
        const id = field.type === "ref" && typeof fields[field.key] === "string" && ctx.db.normalizeId("hrRecords", fields[field.key] as string);
        if (!id) continue;
        const target = await ctx.db.get(id);
        // What it pointed at may have been deleted while it was away.
        if (!target) delete fields[field.key];
        else if (target.tracker !== field.ref && !ids.has(id)) throw new Error(`${row.code}: restore ${field.ref} with it`);
      }
      await ctx.db.patch(row._id, { tracker: key, fields });
    }
    return back.length;
  },
});

/* ── Import from the workbook ──────────────────────────────── */

/**
 * Load rows exported from the tracker workbook (scripts/import-hr-tracker.py).
 * A `ref` arrives as the other row's code (REQ-26-012) and is turned into its
 * id here. A row whose code already exists is left alone, so a second run adds
 * nothing.
 */
export const importRows = internalMutation({
  args: { rows: v.array(v.object({ tracker: v.string(), code: v.string(), fields: fieldsValidator })) },
  handler: async (ctx, { rows }) => {
    const existing = await ctx.db.query("hrRecords").collect();
    const idOf = new Map<string, Id<"hrRecords">>(existing.map((r) => [`${r.tracker}:${r.code}`, r._id]));
    // A row that was cleared out of its list is not brought back by an import.
    const cleared = new Set(existing.filter((r) => r.tracker.startsWith(ARCHIVED)).map((r) => `${r.tracker.slice(ARCHIVED.length)}:${r.code}`));
    let added = 0;
    for (const row of rows) {
      if (!isTracker(row.tracker)) throw new Error(`Unknown tracker ${row.tracker}`);
      if (idOf.has(`${row.tracker}:${row.code}`) || cleared.has(`${row.tracker}:${row.code}`)) continue;
      const input: Record<string, string | number | null> = { ...row.fields };
      for (const field of TRACKERS[row.tracker].fields as readonly Field[]) {
        if (field.type !== "ref" || typeof input[field.key] !== "string") continue;
        const target = idOf.get(`${field.ref}:${input[field.key]}`);
        if (!target) throw new Error(`${row.code}: ${field.label} points at ${input[field.key]}, which is not there`);
        input[field.key] = target;
      }
      const now = Date.now();
      const id = await ctx.db.insert("hrRecords", {
        tracker: row.tracker,
        code: row.code,
        fields: cleanFields(row.tracker, input),
        createdAt: now,
        updatedAt: now,
      });
      idOf.set(`${row.tracker}:${row.code}`, id);
      added++;
    }
    return { added, alreadyThere: rows.length - added };
  },
});
