import { v } from "convex/values";
import { query } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { mayRecruitFor, recruitAccess } from "./lib/guards";
import { livePositions, loadPipelines } from "./lib/pipelines";
import { scopeOf } from "./lib/recruitScope";
import { dayStart, tally, type Dated } from "./lib/recruitOverview";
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
    // a start date only those applicants' logs are read. With none, the log is not read: see the top.
    const since = from ? Date.parse(`${from}T00:00:00+05:30`) : 0;
    const changed = from
      ? (applicants ?? (await ctx.db.query("recruitCandidates").withIndex("by_stage_updated", (q) => q.gte("stageUpdatedAt", since)).collect()).filter(mine)).filter(
          (c) => c.stageUpdatedAt != null && c.stageUpdatedAt >= since
        )
      : [];
    const log = from
      ? (
          await Promise.all(
            changed.map((c) => ctx.db.query("recruitActivity").withIndex("by_candidate", (q) => q.eq("candidateId", c._id).gte("createdAt", since)).collect())
          )
        ).flat()
      : [];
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
    const interviews = of("interviews");

    return {
      newPositions: tally(live.map((j) => ({ at: j.sourceId, when: [j.createdAt] })), range, job),
      newApplicants: tally(created.map((c) => ({ at: roleOf(c), when: [c.createdAt] })), range, job),
      shortlisted: tally(of("pipeline").map((r) => ({ at: book.jobOf(r), when: [text(r.fields, "firstContact")] })), range, job),
      rejected: tally(rejected, range, job),
      assignmentsGiven: tally(
        of("assignments").filter((r) => r.fields.sentDate).map((r) => ({ at: atCandidate(r.fields), when: [text(r.fields, "sentDate")] })),
        range,
        job
      ),
      assignmentsReceived: tally(
        of("assignments").filter((r) => r.fields.receivedDate).map((r) => ({ at: atCandidate(r.fields), when: [text(r.fields, "receivedDate")] })),
        range,
        job
      ),
      offers: tally(of("offers").map((r) => ({ at: atCandidate(r.fields), when: [text(r.fields, "offerSent") || r.createdAt] })), range, job),
      interviewsDone: tally(
        interviews.filter((r) => r.fields.status === "Completed").map((r) => ({ at: atCandidate(r.fields), when: [text(r.fields, "date")] })),
        range,
        job
      ),
      interviewsToday: tally(
        interviews.filter((r) => ["Planned", "Completed"].includes(text(r.fields, "status"))).map((r) => ({ at: atCandidate(r.fields), when: [text(r.fields, "date")] })),
        { from: today, to: today },
        job
      ),
      roundsOpen: tally(
        of("rounds").filter((r) => r.fields.hiringStatus === "Open").map((r) => ({ at: Number(r.fields.job) || null, when: [null] })),
        { from: "", to: "" },
        job
      ),
      moved: tally(of("pipeline").map((r) => ({ at: book.jobOf(r), when: text(r.fields, "movedOn").split(" ").filter(Boolean) })), range, job),
    };
  },
});
