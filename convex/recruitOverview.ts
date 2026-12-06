import { v } from "convex/values";
import { query } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { mayRecruitFor, recruitAccess } from "./lib/guards";
import { livePositions, loadPipelines } from "./lib/pipelines";
import { scopeOf } from "./lib/recruitScope";
import { COUNTED, dayStart, spread, tally, type Dated } from "./lib/recruitOverview";
import { byApplied } from "./recruitment";

// The Overview's numbers for a date range and a position. Each one is counted
// from where its own date lives:
//   new positions       recruitJobs.createdAt
//   new applicants      recruitCandidates.createdAt (legacy imports have none: all time only)
//   shortlisted         a Candidates row's "Shortlisted on" (firstContact)
//   rejected            recruitActivity, a stage change to rejected (Positions, or Candidates for a website applicant);
//                       with no start date, applicants whose stage is rejected now (stageUpdatedAt), as the
//                       whole log could pass a query's read limit
//   assignments         sentDate, receivedDate
//   offers              offerSent, else the day the offer row was added
//   interviews done     a Completed interview's date
//   moved to next round movedOn, stamped by hrOps.save on every forward step from 30 Nov 2026 on
//   hiring rounds open  now, whatever the dates

const text = (fields: Record<string, unknown>, key: string) => String(fields[key] ?? "");

export const stats = query({
  args: { from: v.string(), to: v.string(), today: v.string(), job: v.optional(v.number()) },
  handler: async (ctx, { from, to, today, job }) => {
    // The same rule as recruitment.getStats: HR sees everything, anyone else their positions.
    const access = await recruitAccess(ctx);
    if (!access) return null;
    const range = { from, to };
    const book = await loadPipelines(ctx);
    const live = livePositions(book.jobs).filter((j) => mayRecruitFor(access, j.sourceId));
    const here = new Set(live.map((j) => j.sourceId));
    const roleOf = (c: { jobSourceId: number; position?: string }) => book.roleOf(c.jobSourceId, c.position ?? "")?.sourceId ?? c.jobSourceId;

    const mine = (c: Doc<"recruitCandidates">) => mayRecruitFor(access, c.jobSourceId) && here.has(c.jobSourceId);
    // With a start day, who applied from it on (by_created) and whose stage changed from it on (by_stage_updated)
    // are read, not everyone. With none, everyone is: see the top.
    const start = dayStart(from);
    const applicants = start === null ? (await ctx.db.query("recruitCandidates").collect()).filter(mine) : null;
    const created = applicants ?? (await byApplied(ctx, from).collect()).filter(mine);
    // A stage change in the range leaves the applicant's last one (stageUpdatedAt) in it or later, so with
    // a start date only those applicants' moves are counted. With none, the log is not read: see the top.
    const since = from ? Date.parse(`${from}T00:00:00+05:30`) : 0;
    const changed = from
      ? (applicants ?? (await ctx.db.query("recruitCandidates").withIndex("by_stage_updated", (q) => q.gte("stageUpdatedAt", since)).collect()).filter(mine)).filter(
          (c) => c.stageUpdatedAt != null && c.stageUpdatedAt >= since
        )
      : [];
    // Their history from the start day on, in one read of everyone's (by_created) rather than one read per applicant;
    // whoever is not one of them is passed over below. Either way it is each of their moves from that day on.
    const log = from && changed.length ? await ctx.db.query("recruitActivity").withIndex("by_created", (q) => q.gte("createdAt", since)).collect() : [];
    const byId = new Map(changed.map((c) => [String(c._id), c]));
    const rejections = new Map<string, Dated>();
    for (const a of log) {
      const c = byId.get(String(a.candidateId));
      if (!c || a.kind !== "stage" || a.toStage !== "rejected") continue;
      const row = rejections.get(String(c._id)) ?? { at: roleOf(c), when: [] };
      row.when.push(a.createdAt);
      rejections.set(String(c._id), row);
    }
    const rejected: Dated[] = from
      ? [...rejections.values()]
      : (applicants ?? []).filter((c) => c.stage === "rejected").map((c) => ({ at: roleOf(c), when: [c.stageUpdatedAt] }));

    // Only the trackers counted here (and that their scope is worked out from: rounds, pipeline). The rest are HR's only.
    const every = (
      await Promise.all(
        ["rounds", "pipeline", "interviews", "assignments", "offers"].map((t) => ctx.db.query("hrRecords").withIndex("by_tracker", (q) => q.eq("tracker", t)).collect())
      )
    ).flat();
    const seen = access.full ? null : scopeOf(every, access);
    const rows = every.filter((r) => !seen || seen.has(r._id));
    const of = (tracker: string) => rows.filter((r) => r.tracker === tracker);
    const people = new Map(of("pipeline").map((r) => [String(r._id), r]));
    const atCandidate = (fields: Record<string, unknown>) => {
      const c = people.get(text(fields, "candidateId"));
      return c ? book.jobOf(c) : null;
    };
    /** One of the numbers counted from the trackers, by the rule the list it opens filters by. */
    const tracked = (key: keyof typeof COUNTED) =>
      of(COUNTED[key].tracker).map((r) => ({ at: r.tracker === "pipeline" ? book.jobOf(r) : atCandidate(r.fields), when: COUNTED[key].when(r) }));

    // Everything counted over the range, each with its dates: counted for the tiles' numbers, and spread over
    // the range for their sparklines.
    const dated = {
      newPositions: live.map((j) => ({ at: j.sourceId, when: [j.createdAt] })),
      newApplicants: created.map((c) => ({ at: roleOf(c), when: [c.createdAt] })),
      shortlisted: tracked("shortlisted"),
      rejected,
      assignmentsGiven: tracked("assignmentsGiven"),
      assignmentsReceived: tracked("assignmentsReceived"),
      offers: tracked("offers"),
      interviewsDone: tracked("interviewsDone"),
      moved: tracked("moved"),
    } satisfies Record<string, Dated[]>;
    type Counted = keyof typeof dated;
    const each = <T,>(make: (rows: Dated[]) => T) => Object.fromEntries(Object.entries(dated).map(([key, rows]) => [key, make(rows)])) as Record<Counted, T>;

    return {
      ...each((rows) => tally(rows, range, job)),
      // Under "Interviews done": done ones only, as the tile counts.
      interviewsToday: tally(
        dated.interviewsDone,
        { from: today, to: today },
        job
      ),
      // Every round not closed, as the Hiring rounds panel and the Candidates rail count them (On Hold, To Confirm too).
      roundsOpen: tally(
        of("rounds").filter((r) => !text(r.fields, "hiringStatus").startsWith("Closed")).map((r) => ({ at: Number(r.fields.job) || null, when: [null] })),
        { from: "", to: "" },
        job
      ),
      /** Each of the range's counts spread over it, oldest first (lib/recruitOverview spread). */
      series: each((rows) => spread(rows, range, job, today)),
    };
  },
});
