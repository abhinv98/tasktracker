// Applicant counts kept in recruitCounts: every write to an application, run through the real functions over
// made-up tables, leaves the lists of positions saying exactly what counting every applicant says. Run:
// npx esbuild scripts/applicantCounts.check.ts --bundle --platform=node --format=esm --log-level=error | node --input-type=module -
import assert from "node:assert";
import * as R from "../convex/recruitment";
import * as S from "../convex/recruitSetup";
import * as H from "../convex/hrOps";
import { tally } from "../convex/lib/applicantCounts";
import { livePositions } from "../convex/lib/pipelines";
import { appliedIn } from "../convex/lib/applicantMatch";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = any;
const copy = (x: any) => (x === undefined ? x : JSON.parse(JSON.stringify(x)));

/** A world: documents are copied on read and replaced on write, like the real thing. Index ranges are filters. */
function world(given: Record<string, Row[]>) {
  let n = 0;
  const tables: Record<string, Row[]> = {
    users: [{ _id: "hr", role: "admin", isHR: true, name: "HR" }],
    teams: [],
    ...given,
  };
  const T = (t: string) => (tables[t] ??= []);
  const find = (id: string) => Object.values(tables).flat().find((r) => r._id === id) ?? null;
  const ctx: any = {
    auth: { getUserIdentity: async () => ({ subject: "hr|s" }) },
    scheduler: { runAfter: async () => {} },
    db: {
      query: (t: string) => {
        let rows = [...T(t)];
        const range: any = {
          eq: (k: string, v: any) => ((rows = rows.filter((r) => r[k] === v)), range),
          gte: (k: string, v: any) => ((rows = rows.filter((r) => r[k] != null && r[k] >= v)), range),
          gt: (k: string, v: any) => ((rows = rows.filter((r) => r[k] != null && r[k] > v)), range),
          lte: (k: string, v: any) => ((rows = rows.filter((r) => r[k] != null && r[k] <= v)), range),
          lt: (k: string, v: any) => ((rows = rows.filter((r) => r[k] != null && r[k] < v)), range),
        };
        const api: any = {
          withIndex: (_: string, f?: any) => (f?.(range), api),
          order: () => api,
          collect: async () => copy(rows),
          take: async (k: number) => copy(rows.slice(0, k)),
          first: async () => (rows[0] ? copy(rows[0]) : null),
          unique: async () => {
            assert.ok(rows.length <= 1, `${t}: more than one row for a unique read`);
            return rows[0] ? copy(rows[0]) : null;
          },
          [Symbol.asyncIterator]: async function* () {
            for (const r of copy(rows)) yield r;
          },
        };
        return api;
      },
      insert: async (t: string, doc: Row) => (T(t).push({ _id: `${t}${++n}`, _creationTime: n, ...copy(doc) }), `${t}${n}`),
      patch: async (id: string, change: Row) => {
        for (const rows of Object.values(tables)) {
          const i = rows.findIndex((r) => r._id === id);
          if (i >= 0) rows[i] = copy({ ...rows[i], ...change });
        }
      },
      delete: async (id: string) => Object.keys(tables).forEach((t) => (tables[t] = tables[t].filter((r) => r._id !== id))),
      get: async (id: string) => copy(find(id)),
      normalizeId: (t: string, id: string) => (T(t).some((r) => r._id === id) ? id : null),
    },
  };
  return { tables, run: (fn: any, args: any) => fn._handler(ctx, args) };
}

/** What recruitment.positionsWithCounts answered before recruitCounts, counting every applicant (as it was, for HR). */
function countedEveryone(tables: Record<string, Row[]>, from = "") {
  const live = livePositions(tables.recruitJobs);
  const at = R.positionOfApplicant(live);
  const none = () => ({ total: 0, fresh: 0, shortlisted: 0, onHold: 0, rejected: 0, lastApplied: 0 });
  const counts = new Map<number, ReturnType<typeof none>>();
  for (const c of tables.recruitCandidates.filter((c) => appliedIn(c.createdAt, from))) {
    const acc = counts.get(at(c)) ?? none();
    const st = c.stage ?? "applied";
    acc.total++;
    if (st === "applied") acc.fresh++;
    else if (st === "on_hold") acc.onHold++;
    else if (st === "rejected") acc.rejected++;
    else acc.shortlisted++;
    acc.lastApplied = Math.max(acc.lastApplied, c.createdAt ?? 0);
    counts.set(at(c), acc);
  }
  return live.map((j) => ({ id: j.sourceId, ...(counts.get(j.sourceId) ?? none()) })).sort((a, b) => a.id - b.id);
}
const shown = (jobs: Row[]) =>
  jobs
    .map((j) => ({ id: j.sourceId, total: j.total, fresh: j.fresh, shortlisted: j.shortlisted, onHold: j.onHold, rejected: j.rejected, lastApplied: j.lastApplied }))
    .sort((a, b) => a.id - b.id);

const job = (sourceId: number, name: string, x: any = {}) => ({ _id: `j${sourceId}`, sourceId, name, description: "", formUrl: "", status: "open", createdAt: 1, ...x });
const day = (d: number) => Date.UTC(2026, 10, d, 6);
const app = (id: string, jobSourceId: number, position: string, stage: string | undefined, createdAt: number | null) => ({
  _id: id, _creationTime: 0, jobSourceId, position, stage, createdAt, name: id, email: `${id}@x.in`, number: "", status: "active",
  resume: "", portfolioLink: "", experience: "", currentCtc: "", expectedCtc: "", noticePeriod: "", age: null, statusUpdatedAt: null,
});

async function main() {
  const w = world({
    recruitJobs: [job(1, "Design"), job(2, "Motion", { parentSourceId: 1 }), job(3, "Copy"), job(4, "Gone", { removedAt: 5 })],
    recruitCandidates: [
      app("a", 1, "", "applied", day(1)),
      app("b", 1, " motion ", "screened", day(2)), // the role, however it was typed
      app("c", 1, "Motion", undefined, null), // no stage is New; no date
      app("d", 1, "Illustration", "rejected", day(3)), // a role that does not exist: the position's
      app("e", 3, "", "interview", day(4)),
      app("f", 3, "", "on_hold", day(5)),
      app("g", 4, "", "applied", day(6)), // filed under a removed position: counted, not shown
    ],
    hrRecords: [{ _id: "r1", tracker: "rounds", code: "REQ-26-001", fields: { role: "Design", hiringStatus: "Open", job: "1" } }],
  });
  const listed = async () => shown(await w.run(R.listJobs, {}));
  const same = async (what: string) => {
    assert.deepEqual(await listed(), countedEveryone(w.tables), `${what}: listJobs`);
    assert.deepEqual(shown(await w.run(R.listJobsApplied, {})), countedEveryone(w.tables), `${what}: listJobsApplied`);
    assert.deepEqual(shown(await w.run(R.listJobsApplied, { from: "2026-11-03" })), countedEveryone(w.tables, "2026-11-03"), `${what}: listJobsApplied for some days`);
    const setup = (await w.run(S.overview, {})).positions.filter((p: Row) => !p.removed).map((p: Row) => [p.id, p.counts]);
    assert.deepEqual(
      setup.sort((a: Row, b: Row) => a[0] - b[0]),
      countedEveryone(w.tables).map((c) => [c.id, { new: c.fresh, shortlisted: c.shortlisted, on_hold: c.onHold, rejected: c.rejected }]),
      `${what}: Setup`
    );
  };

  // Not built: every applicant is read, as before, and writes leave the empty table alone.
  await same("before the counts are built");
  await w.run(R.setStage, { candidateIds: ["a"], stage: "on_hold" });
  assert.equal(w.tables.recruitCounts?.length ?? 0, 0, "nothing is counted ahead until it is built");
  await same("a decision before it is built");

  // Built: the lists read the kept counts, and they say the same.
  assert.deepEqual(await w.run(R.recountApplicants, {}), { groups: 5, changed: 5 });
  await same("built");
  const reads: string[] = [];
  const drift = async (what: string) => {
    await same(what);
    reads.push(what);
    assert.deepEqual((await w.run(R.recountApplicants, {})).changed, 0, `${what}: counting again changes nothing`);
  };

  await w.run(R.setStage, { candidateIds: ["a", "c", "a"], stage: "screened" });
  await drift("shortlisted, twice in one press");
  await w.run(R.setStage, { candidateIds: ["b"], stage: "applied" });
  await drift("back to New");
  await w.run(R.setStage, { candidateIds: ["e"], stage: "screened" });
  await drift("interview to Shortlisted reads the same");
  await w.run(R.setStage, { candidateIds: ["d", "f"], stage: "rejected" });
  await drift("rejected");
  await w.run(R.apply, { jobSourceId: 2, name: "Hari", email: "hari@x.in" });
  await drift("applied on the website for a role");
  await w.run(R.apply, { jobSourceId: 3, name: "Ira", email: "ira@x.in" });
  await drift("applied on the website for a position");
  await w.run(R.addCandidate, { jobSourceId: 3, name: "Jo", email: "jo@x.in", position: "New role text" });
  await drift("added by hand with a role text never seen");
  await w.run(R.importApplicants, { jobSourceId: 2, rows: [{ name: "K", email: "k@x.in", appliedOn: day(9) }, { name: "L", email: "l@x.in" }, { name: "", email: "bad" }] });
  await drift("a CSV into a role");
  await w.run(S.moveApplicants, { candidateIds: ["b", "f"], to: 3 });
  await drift("moved to another position");
  await w.run(S.moveApplicants, { candidateIds: ["e"], to: 2 });
  await drift("moved into a role");
  await w.run(H.addApplicants, { candidateIds: ["f", "g"].filter((id) => w.tables.recruitCandidates.some((c) => c._id === id && c.jobSourceId !== 4)), roundId: "r1" });
  await drift("put into a hiring round");
  const pipelineRow = w.tables.hrRecords.find((r) => r.tracker === "pipeline" && r.fields.applicantId === "f");
  assert.ok(pipelineRow, "f is on Candidates");
  await w.run(H.save, { tracker: "pipeline", id: pipelineRow._id, fields: { ...pipelineRow.fields, status: "Rejected" } });
  assert.equal(w.tables.recruitCandidates.find((c) => c._id === "f").stage, "rejected", "the application followed Candidates");
  await drift("rejected on Candidates");
  await w.run(S.savePosition, { id: 2, name: "Motion design" });
  await drift("a role renamed");
  await w.run(R.deleteCandidates, { candidateIds: ["a", "d"] });
  await drift("deleted");
  await w.run(R.importFromCultform, {
    candidates: [
      { sourceId: 900, jobSourceId: 3, name: "M", number: "", email: "m@x.in", age: null, experience: "", resume: "", portfolioLink: "", position: "", currentCtc: "", expectedCtc: "", noticePeriod: "", status: "shortlisted", statusUpdatedAt: day(10), createdAt: day(10) },
      { sourceId: 901, jobSourceId: 1, name: "N", number: "", email: "n@x.in", age: null, experience: "", resume: "", portfolioLink: "", position: "Motion design", currentCtc: "", expectedCtc: "", noticePeriod: "", status: "active", statusUpdatedAt: null, createdAt: null },
    ],
  });
  await drift("imported from cultform");
  await w.run(R.importFromCultform, {
    candidates: [{ sourceId: 900, jobSourceId: 3, name: "M", number: "", email: "m@x.in", age: null, experience: "", resume: "", portfolioLink: "", position: "", currentCtc: "", expectedCtc: "", noticePeriod: "", status: "rejected", statusUpdatedAt: day(11), createdAt: day(1) }],
  });
  await drift("imported again with another status and an earlier date");
  w.tables.recruitCandidates.push(app("o", 3, "", undefined, day(12)));
  // o, and the three added by hand or from the CSV (those are given no stage), get one.
  assert.equal((await w.run(R.backfillStages, {})).updated, 4);
  // o was written around the counts (pushed into the table), so one row is put right; after that nothing drifts.
  assert.equal((await w.run(R.recountApplicants, {})).changed, 1, "something written around the counts is put right");
  await drift("given a stage by the backfill");

  // A second row for one group, as only a hand edit could leave: the nightly count takes it out again.
  const one = w.tables.recruitCounts[0];
  w.tables.recruitCounts.push({ ...one, _id: "twin" });
  assert.equal((await w.run(R.recountApplicants, {})).changed, 1);
  await drift("a stray second row removed");

  // Everyone deleted: the table empties, and the lists count the applicants themselves again.
  await w.run(R.deleteCandidates, { candidateIds: w.tables.recruitCandidates.map((c) => c._id) });
  assert.equal(w.tables.recruitCounts.length, 0);
  await same("nobody left");

  // The grouping itself: role text compared as positionOfApplicant compares it.
  assert.deepEqual([...tally([app("x", 1, " Motion", "applied", 5), app("y", 1, "motion ", "screened", null)]).values()], [
    { jobSourceId: 1, position: "motion", counts: { fresh: 1, shortlisted: 1, onHold: 0, rejected: 0, lastApplied: 5 } },
  ]);
  console.log(`applicantCounts: ok (${reads.length} kinds of write)`);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
