// A decision shown before the server answers. Run: npx tsx scripts/restage.check.ts
import assert from "node:assert";
import type { OptimisticLocalStore } from "convex/browser";
import { getFunctionName, type FunctionReference } from "convex/server";
import { api } from "../convex/_generated/api";
import { recounted, restaged, showMoved } from "../src/lib/restage";

const rows = [
  { _id: "a", stage: "applied" as const },
  { _id: "b", stage: undefined },
  { _id: "c", stage: "interview" as const },
];
assert.strictEqual(restaged(rows, new Set(["x"]), "rejected"), rows, "nobody of theirs: the same list");
assert.deepEqual(
  restaged(rows, new Set(["b", "c"]), "on_hold").map((r) => r.stage),
  ["applied", "on_hold", "on_hold"]
);
assert.equal(rows[1].stage, undefined, "the list given is not changed");

const job = (sourceId: number) => ({ sourceId, total: 5, fresh: 2, shortlisted: 1, onHold: 1, rejected: 1, inPlay: 3, moving: 1 });
const jobs = [job(1), job(2)];
const may = Date.parse("2026-05-10T12:00:00+05:30");

// New to Shortlisted, under position 2 only.
const one = recounted(jobs, [{ positionId: 2, was: "applied", createdAt: may }], "screened");
assert.deepEqual(one[0], jobs[0]);
assert.deepEqual(one[1], { ...job(2), fresh: 1, shortlisted: 2, inPlay: 3, moving: 2 });
assert.equal(jobs[1].fresh, 2, "the list given is not changed");
// No stage is New, as the server counts it.
assert.equal(recounted(jobs, [{ positionId: 1, was: undefined }], "rejected")[0].rejected, 2);
// Interview to Shortlisted reads the same: nothing moves.
assert.deepEqual(recounted(jobs, [{ positionId: 1, was: "interview" }], "screened"), jobs);
// Two people, one of them in a position not on the list.
const two = recounted(jobs, [{ positionId: 1, was: "rejected" }, { positionId: 9, was: "applied" }], "applied");
assert.deepEqual(two[0], { ...job(1), fresh: 3, rejected: 0, inPlay: 4 });
// A list counting only some days: who applied outside them, or never said when, is not in its counts.
assert.deepEqual(recounted(jobs, [{ positionId: 1, was: "applied", createdAt: may }], "rejected", { from: "2026-06-01" }), jobs);
assert.deepEqual(recounted(jobs, [{ positionId: 1, was: "applied", createdAt: null }], "rejected", { to: "2026-06-01" }), jobs);
assert.equal(recounted(jobs, [{ positionId: 1, was: "applied", createdAt: may }], "rejected", { from: "2026-05-10", to: "2026-05-10" })[0].rejected, 2);
assert.equal(recounted(jobs, [{ positionId: 1, was: "applied", createdAt: null }], "rejected")[0].rejected, 2, "all time counts the undated");

// The optimistic update itself, on a stand-in for the client's store: every cached list, every set of args.
const cached = new Map<string, { args: Record<string, unknown>; value: unknown }[]>();
const put = (q: FunctionReference<"query">, args: Record<string, unknown>, value: unknown) =>
  cached.set(getFunctionName(q), [...(cached.get(getFunctionName(q)) ?? []), { args, value }]);
const store = {
  getAllQueries: (q: FunctionReference<"query">) => cached.get(getFunctionName(q)) ?? [],
  getQuery: (q: FunctionReference<"query">, args: Record<string, unknown>) => cached.get(getFunctionName(q))?.find((e) => JSON.stringify(e.args) === JSON.stringify(args))?.value,
  setQuery: (q: FunctionReference<"query">, args: Record<string, unknown>, value: unknown) => {
    const list = cached.get(getFunctionName(q))!;
    list[list.findIndex((e) => JSON.stringify(e.args) === JSON.stringify(args))] = { args, value };
  },
} as unknown as OptimisticLocalStore;
const get = (q: FunctionReference<"query">, i = 0) => cached.get(getFunctionName(q))![i].value as never;

const x = { _id: "x", stage: "applied", createdAt: may, jobSourceId: 1 };
const y = { _id: "y", stage: "rejected", createdAt: null, jobSourceId: 1 };
put(api.recruitment.listCandidates, { jobSourceId: 2 }, [x, y]);
put(api.recruitment.recentApplicants, { limit: 8 }, [{ ...x, positionId: 2 }]);
put(api.recruitment.recentApplicants, { limit: 200, status: "new" }, [{ ...x, positionId: 2 }]);
put(api.recruitment.searchCandidates, { search: "zz" }, [{ _id: "z", stage: "applied", positionId: 1 }]);
put(api.recruitment.applicantsById, { ids: ["y"] }, [{ ...y, positionId: 2 }]);
put(api.recruitment.getCandidate, { candidateId: "x" }, { ...x, positionId: 2, alsoApplied: [{ _id: "y", stage: "rejected" }] });
put(api.recruitment.getCandidate, { candidateId: "z" }, { _id: "z", stage: "applied", positionId: 1, alsoApplied: [] });
put(api.recruitment.listJobs, {}, jobs);
put(api.recruitment.listJobsApplied, {}, jobs);
put(api.recruitment.listJobsApplied, { from: "2026-06-01" }, jobs);
const untouched = get(api.recruitment.getCandidate, 1);

showMoved(store, { candidateIds: ["x", "y"] as never, stage: "screened" });
const stages = (rows: { stage?: string }[]) => rows.map((r) => r.stage);
assert.deepEqual(stages(get(api.recruitment.listCandidates)), ["screened", "screened"]);
assert.deepEqual(stages(get(api.recruitment.recentApplicants, 0)), ["screened"]);
assert.deepEqual(stages(get(api.recruitment.recentApplicants, 1)), ["screened"], "a list for New keeps them in place until the server answers");
assert.deepEqual(stages(get(api.recruitment.searchCandidates)), ["applied"], "someone else is left alone");
assert.deepEqual(stages(get(api.recruitment.applicantsById)), ["screened"]);
const panel = get(api.recruitment.getCandidate, 0) as { stage: string; alsoApplied: { stage: string }[] };
assert.equal(panel.stage, "screened");
assert.deepEqual(stages(panel.alsoApplied), ["screened"], "their other application, also moved");
assert.strictEqual(get(api.recruitment.getCandidate, 1), untouched, "a panel on someone else is not touched");
// x was New and y Rejected, both counted under position 2 (the position page's own list says so).
const counted = (i: number) => (get(api.recruitment.listJobsApplied, i) as typeof jobs)[1];
assert.deepEqual((get(api.recruitment.listJobs) as typeof jobs)[1], { ...job(2), fresh: 1, rejected: 0, shortlisted: 3, inPlay: 4, moving: 3 });
assert.deepEqual(counted(0), (get(api.recruitment.listJobs) as typeof jobs)[1]);
// From June: x applied in May and y never said when, so neither is in those counts.
assert.deepEqual(counted(1), job(2));
console.log("restage: ok");
