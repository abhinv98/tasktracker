// The Overview's counting: dates in a range, a position filter, and forward moves stamped on save.
// Run: npx tsx scripts/recruitOverview.check.ts
import assert from "node:assert";
import { COUNTED, dayStart, inRange, newest, spread, tally, withMove, type Counted } from "../convex/lib/recruitOverview";
import { appliedIn } from "../convex/lib/applicantMatch";
import { STANDARD_STEPS } from "../convex/lib/hirePipeline";

const NOV = { from: "2026-11-01", to: "2026-11-30" };
const ALL = { from: "", to: "" };

// Days and India-time moments. 31 Oct 19:00 UTC is 1 Nov 00:30 in India.
assert.equal(inRange("2026-11-01", NOV), true);
assert.equal(inRange("2026-10-31", NOV), false);
assert.equal(inRange(Date.parse("2026-10-31T19:00:00Z"), NOV), true);
assert.equal(inRange(Date.parse("2026-10-31T18:00:00Z"), NOV), false);
// Undated (a legacy import) counts only under all time.
assert.equal(inRange(undefined, NOV), false);
assert.equal(inRange(undefined, ALL), true);
assert.equal(inRange("2026-12-01", { from: "2026-11-01", to: "" }), true);

const rows = [
  { at: 1, when: ["2026-11-05"] },
  { at: 2, when: ["2026-11-06"] },
  { at: 2, when: ["2026-10-01"] },
  { at: 1, when: [undefined] },
  // Moved twice, once in the range: one person.
  { at: 2, when: ["2026-10-02", "2026-11-20"] },
  // Never moved.
  { at: 2, when: [] },
];
assert.equal(tally(rows, NOV, undefined), 3);
assert.equal(tally(rows, NOV, 2), 2);
assert.equal(tally(rows, NOV, 1), 1);
assert.equal(tally(rows, ALL, undefined), 5);
// A role is its own position: its people are not the position above's.
assert.equal(tally(rows, ALL, 3), 0);

// What a number counts from the trackers, on which dates: the tile and the list it opens go by the same rule.
{
  const DEC = { from: "2026-12-01", to: "2026-12-31" };
  const hits = (key: Counted, rows: { fields: Record<string, unknown>; createdAt?: number }[], range: typeof DEC) =>
    rows.filter((r) => COUNTED[key].when(r).some((w) => inRange(w, range))).length;
  const interviews = [
    { fields: { status: "Completed", date: "2026-12-02" } },
    { fields: { status: "Completed", date: "2026-11-20" } },
    { fields: { status: "Planned", date: "2026-12-06" } },
    { fields: { status: "Completed" } }, // undated: all time only
  ];
  assert.deepEqual([hits("interviewsDone", interviews, DEC), hits("interviewsDone", interviews, ALL)], [1, 3]);
  const assignments = [{ fields: { sentDate: "2026-12-04" } }, { fields: { sentDate: "2026-12-01", receivedDate: "2026-12-03" } }, { fields: {} }];
  assert.deepEqual([hits("assignmentsGiven", assignments, ALL), hits("assignmentsReceived", assignments, ALL)], [2, 1]);
  // An offer not sent yet counts on the day it was added.
  const offers = [{ fields: { offerSent: "2026-11-30" }, createdAt: Date.parse("2026-12-02T06:00:00Z") }, { fields: {}, createdAt: Date.parse("2026-12-02T06:00:00Z") }];
  assert.deepEqual([hits("offers", offers, DEC), hits("offers", offers, ALL)], [1, 2]);
  // Moved: any of their moves in the range; never moved is never counted.
  const people = [{ fields: { movedOn: "2026-11-20 2026-12-03" } }, { fields: { movedOn: "" } }, { fields: { firstContact: "2026-12-05" } }];
  assert.deepEqual([hits("moved", people, DEC), hits("moved", people, ALL), hits("shortlisted", people, ALL), hits("shortlisted", people, DEC)], [1, 1, 3, 1]);
}

// Forward moves only, between steps of one pipeline.
assert.equal(withMove(STANDARD_STEPS, "Screening", "Interview 1", undefined, "2026-11-30"), "2026-11-30");
assert.equal(withMove(STANDARD_STEPS, "Interview 1", "Offer", "2026-11-29", "2026-11-30"), "2026-11-29 2026-11-30");
assert.equal(withMove(STANDARD_STEPS, "Interview 2", "Interview 1", "2026-11-29", "2026-11-30"), undefined);
assert.equal(withMove(STANDARD_STEPS, "Rejected", "Screening", "", "2026-11-30"), undefined);
assert.equal(withMove(STANDARD_STEPS, "Offer", "Joined", "", "2026-11-30"), undefined);
assert.equal(withMove(STANDARD_STEPS, "", "Screening", "", "2026-11-30"), undefined);
// Kept short.
const many = Array.from({ length: 40 }, (_, i) => `2026-10-${String((i % 28) + 1).padStart(2, "0")}`).join(" ");
assert.equal(withMove(STANDARD_STEPS, "Sourced", "Contacted", many, "2026-11-30")!.split(" ").length, 30);

// dayStart: an index bound that says exactly what appliedIn says about "on or after".
assert.equal(dayStart(""), null);
assert.equal(dayStart(undefined), null);
assert.equal(dayStart("2026-02-30"), null);
assert.equal(dayStart("2026-11"), null);
for (const at of [Date.parse("2026-10-31T18:29:59.999Z"), Date.parse("2026-10-31T18:30:00Z"), Date.parse("2026-11-15T10:00:00Z")]) {
  assert.equal(at >= dayStart("2026-11-01")!, appliedIn(at, "2026-11-01", ""));
}

// newest: reading by_created newest first and stopping gives what filter, sort and slice of everything gave.
const runs: Promise<void>[] = [];
let early = 0;
{
  let seed = 7;
  const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);
  // by_created order: numbers above null above a missing field, then _creationTime; read newest first.
  const rank = (c: number | null | undefined) => (c === undefined ? -2 : c === null ? -1 : c);
  for (let round = 0; round < 300; round++) {
    const rows = Array.from({ length: rand(40) }, (_, i) => {
      const pick = rand(10);
      return { _creationTime: i, createdAt: pick === 0 ? null : pick === 1 ? undefined : 1000 + rand(15), ok: rand(3) > 0 };
    });
    const desc = [...rows].sort((a, b) => rank(b.createdAt) - rank(a.createdAt) || b._creationTime - a._creationTime);
    const n = rand(12);
    const before = rows
      .filter((r) => r.ok)
      .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
      .slice(0, n);
    let read = 0;
    const counted = (function* () {
      for (const r of desc) {
        read++;
        yield r;
      }
    })();
    runs.push(
      newest(counted, (r) => r.ok, n).then((got) => {
        assert.deepEqual(got, before);
        if (read < desc.length) early++;
      })
    );
  }
}

void Promise.all(runs).then(() => {
  assert.ok(early > 50, `stopped early in ${early} of 300`);
// The sparkline's series: the range cut into at most 12 stretches, oldest first.
{
  const rows = [
    { at: 1, when: ["2026-11-01"] },
    { at: 1, when: ["2026-11-30"] },
    { at: 2, when: ["2026-11-15", "2026-11-16"] },
    { at: 1, when: ["2026-10-31", undefined, ""] }, // before the range, and undated: not drawn
  ];
  // 30 days in stretches of 3 days: 10 of them.
  const nov = spread(rows, NOV, undefined, "2026-12-04");
  assert.equal(nov.length, 10);
  assert.equal(nov[0], 1);
  assert.equal(nov[9], 1);
  // One row with two dates is one, at its later date (16 Nov, the sixth stretch), as the tile counts it once.
  assert.equal(nov[4], 0);
  assert.equal(nov[5], 1);
  assert.equal(nov.reduce((a, b) => a + b, 0), 3);
  assert.equal(nov.reduce((a, b) => a + b, 0), tally(rows, NOV, undefined), "the line adds up to the tile");
  // One position only.
  assert.equal(spread(rows, NOV, 2, "2026-12-04").reduce((a, b) => a + b, 0), 1);
  // A single day is one stretch.
  assert.deepEqual(spread(rows, { from: "2026-11-30", to: "2026-11-30" }, undefined, "2026-12-04"), [1]);
  // No start: the 12 weeks up to the end (84 days, 7 to a stretch), today when there is no end either.
  const open = spread(rows, ALL, undefined, "2026-12-04");
  assert.equal(open.length, 12);
  assert.equal(open.reduce((a, b) => a + b, 0), 4);
  // A range that ends before it starts draws nothing.
  assert.deepEqual(spread(rows, { from: "2026-12-01", to: "2026-11-01" }, undefined, "2026-12-04"), []);
}
  console.log("recruitOverview: all checks passed");
});
