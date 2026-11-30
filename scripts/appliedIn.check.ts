// The server's date filter (appliedIn) says what the lists' (inRange) says, India time, undated only under All time.
// Run: npx tsx scripts/appliedIn.check.ts
import assert from "node:assert";
import { appliedIn } from "../convex/lib/applicantMatch";
import { ALL_TIME, inRange } from "../src/components/recruitment/DateRange";

const ist = (s: string) => Date.parse(`${s}+05:30`);
const late = ist("2026-11-20T23:50:00"); // 18:20 UTC: still the 20th in India
const ranges = [ALL_TIME, { from: "2026-11-20", to: "" }, { from: "", to: "2026-11-19" }, { from: "2026-11-20", to: "2026-11-20" }, { from: "2026-11-21", to: "2026-11-30" }];

for (const r of ranges) {
  for (const at of [late, ist("2026-11-21T00:10:00"), ist("2026-01-01T12:00:00"), undefined, null]) {
    assert.equal(appliedIn(at, r.from, r.to), inRange(at, r), `${at} in ${JSON.stringify(r)}`);
  }
}
assert.equal(appliedIn(late, "2026-11-20", "2026-11-20"), true);
assert.equal(appliedIn(late, "2026-11-21"), false);
assert.equal(appliedIn(undefined), true);
assert.equal(appliedIn(undefined, "2026-11-01"), false);
console.log("appliedIn: ok");
