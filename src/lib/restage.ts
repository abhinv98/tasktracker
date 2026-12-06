import type { OptimisticUpdate } from "convex/browser";
import type { FunctionArgs } from "convex/server";
import { api } from "../../convex/_generated/api";
import { appliedIn } from "../../convex/lib/applicantMatch";
import { positionStatus, type PositionStatus, type Stage } from "./recruitStages";

// A decision on applicants, shown before the server has it (useMoveApplicants' optimistic update).
// The server's answer replaces all of this; a refusal takes it back.

/** These rows at the stage given, the rest as they were. The same array when none of them is in it. */
export function restaged<T extends { _id: string; stage?: Stage | null }>(rows: T[], ids: ReadonlySet<string>, stage: Stage): T[] {
  return rows.some((r) => ids.has(r._id)) ? rows.map((r) => (ids.has(r._id) ? { ...r, stage } : r)) : rows;
}

/** Someone being moved: the position they are counted under (the server's positionId), the stage they had, when they applied. */
export type Move = { positionId: number; was?: Stage | null; createdAt?: number | null };

const KEY = { new: "fresh", shortlisted: "shortlisted", on_hold: "onHold", rejected: "rejected" } as const satisfies Record<PositionStatus, string>;
type Counts = { sourceId: number; fresh: number; shortlisted: number; onHold: number; rejected: number; inPlay: number; moving: number };

/**
 * A list of positions with these people moved from the decision they had to the new one, counted the way
 * recruitment.positionsWithCounts counts them: each under their own position, and only if they applied in
 * the days asked for. Moves between two stages that read the same (interview and Shortlisted) change nothing.
 */
export function recounted<J extends Counts>(jobs: J[], moves: readonly Move[], stage: Stage, days: { from?: string; to?: string } = {}): J[] {
  const to = KEY[positionStatus(stage)];
  let out = jobs;
  for (const m of moves) {
    const from = KEY[positionStatus(m.was)];
    if (from === to || !appliedIn(m.createdAt, days.from, days.to)) continue;
    out = out.map((j) => {
      if (j.sourceId !== m.positionId) return j;
      const n = { ...j, [from]: j[from] - 1, [to]: j[to] + 1 };
      // The two older counts, for tabs opened before the four above replaced them.
      return { ...n, inPlay: n.fresh + n.shortlisted, moving: n.shortlisted };
    });
  }
  return out;
}

/**
 * Every list and count on screen that shows these people, with them at the new stage the moment it is
 * pressed. The server's answer replaces it; if it refuses, Convex takes it back. Candidates rows (hrOps.all)
 * and the Overview's numbers wait for the server: what they become is worked out there.
 */
export const showMoved: OptimisticUpdate<FunctionArgs<typeof api.recruitment.setStage>> = (store, { candidateIds, stage }) => {
  const r = api.recruitment;
  const ids = new Set<string>(candidateIds);
  // What each of them is now, from whichever list has them: their stage, the position they are counted under, when they applied.
  const moves = new Map<string, Move>();
  const seen = (a: { _id: string; stage?: Stage | null; createdAt?: number | null }, positionId: number) => {
    if (ids.has(a._id) && !moves.has(a._id)) moves.set(a._id, { positionId, was: a.stage, createdAt: a.createdAt });
  };
  // A position's own list holds only the people counted under it.
  for (const { args, value } of store.getAllQueries(r.listCandidates)) for (const a of value ?? []) seen(a, args.jobSourceId);
  for (const { value } of store.getAllQueries(r.recentApplicants)) for (const a of value ?? []) seen(a, a.positionId);
  for (const { value } of store.getAllQueries(r.searchCandidates)) for (const a of value ?? []) seen(a, a.positionId);
  for (const { value } of store.getAllQueries(r.applicantsById)) for (const a of value ?? []) seen(a, a.positionId);
  for (const { value } of store.getAllQueries(r.getCandidate)) if (value) seen(value, value.positionId);

  for (const { args, value } of store.getAllQueries(r.listCandidates)) if (value) store.setQuery(r.listCandidates, args, restaged(value, ids, stage));
  for (const { args, value } of store.getAllQueries(r.recentApplicants)) if (value) store.setQuery(r.recentApplicants, args, restaged(value, ids, stage));
  for (const { args, value } of store.getAllQueries(r.searchCandidates)) if (value) store.setQuery(r.searchCandidates, args, restaged(value, ids, stage));
  for (const { args, value } of store.getAllQueries(r.applicantsById)) if (value) store.setQuery(r.applicantsById, args, restaged(value, ids, stage));
  for (const { args, value } of store.getAllQueries(r.getCandidate)) {
    if (!value || (!ids.has(value._id) && !value.alsoApplied.some((o) => ids.has(o._id)))) continue;
    store.setQuery(r.getCandidate, args, { ...value, stage: ids.has(value._id) ? stage : value.stage, alsoApplied: restaged(value.alsoApplied, ids, stage) });
  }
  const moved = [...moves.values()];
  for (const { args, value } of store.getAllQueries(r.listJobs)) if (value) store.setQuery(r.listJobs, args, recounted(value, moved, stage));
  for (const { args, value } of store.getAllQueries(r.listJobsApplied)) if (value) store.setQuery(r.listJobsApplied, args, recounted(value, moved, stage, args));
};
