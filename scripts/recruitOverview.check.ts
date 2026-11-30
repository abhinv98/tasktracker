// The Overview's counting: dates in a range, a position filter, and forward moves stamped on save.
// Run: npx tsx scripts/recruitOverview.check.ts
import assert from "node:assert";
import { inRange, tally, withMove } from "../convex/lib/recruitOverview";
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

console.log("recruitOverview: all checks passed");
