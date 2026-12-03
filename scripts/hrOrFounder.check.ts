// Who an HR task can be given to: HR, or a super admin whose designation says founder.
// Run: npx tsx scripts/hrOrFounder.check.ts
import assert from "node:assert";
import { TRACKERS, hrOrFounder, type Field } from "../convex/lib/hrTrackers";

assert.equal(hrOrFounder({ isHR: true }), true);
assert.equal(hrOrFounder({ isSuperAdmin: true, designation: "Founder & CEO" }), true);
assert.equal(hrOrFounder({ isSuperAdmin: true, designation: "Co-founder" }), true);
// The developer is a super admin but not a founder; a founder by title alone is not a super admin.
assert.equal(hrOrFounder({ isSuperAdmin: true, designation: "Team Member" }), false);
assert.equal(hrOrFounder({ isSuperAdmin: true }), false);
assert.equal(hrOrFounder({ designation: "Founder & CEO" }), false);
assert.equal(hrOrFounder({}), false);

// Only HR tasks' "Assigned to" is held to it: every other people field lists everyone.
const held = Object.entries(TRACKERS).flatMap(([key, t]) => (t.fields as readonly Field[]).filter((f) => f.hrOrFounder).map((f) => `${key}.${f.key}`));
assert.deepEqual(held, ["projects.owner"]);

console.log("hrOrFounder check passed");
