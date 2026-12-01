// Who someone is in HRMS, and the reports-to loop check. Run: npx tsx scripts/hrmsRole.check.ts
import assert from "node:assert";
import { atLeast, cleanLine, closesLoop, hrmsRoleOf, maySetManager } from "../convex/lib/hrmsRole";

// Worked out from the task tracker account.
assert.equal(hrmsRoleOf({ role: "admin", isSuperAdmin: true }, false), "admin");
assert.equal(hrmsRoleOf({ role: "admin", isSuperAdmin: true, isHR: true }, true), "admin");
assert.equal(hrmsRoleOf({ role: "admin", isHR: true }, false), "hr");
assert.equal(hrmsRoleOf({ role: "admin" }, false), "employee", "a brand manager with no reports");
assert.equal(hrmsRoleOf({ role: "admin" }, true), "manager");
assert.equal(hrmsRoleOf({ role: "employee" }, true), "manager", "a team lead who is not a brand manager");
assert.equal(hrmsRoleOf({ role: "employee" }, false), "employee");
assert.equal(hrmsRoleOf({}, false), "employee", "role not set yet reads as employee, as elsewhere");
// The flags ride on the admin role: a demoted account keeps no HR power.
assert.equal(hrmsRoleOf({ role: "employee", isSuperAdmin: true }, false), "employee");
assert.equal(hrmsRoleOf({ role: "employee", isHR: true }, false), "employee");
// No HRMS at all.
for (const user of [null, undefined, { role: "client" }, { role: "employee", isReviewer: true }, { role: "employee", isFreelancer: true }, { role: "admin", isSuperAdmin: true, isReviewer: true }]) {
  assert.equal(hrmsRoleOf(user, true), null, JSON.stringify(user));
}

assert.ok(atLeast("admin", "hr") && atLeast("hr", "hr") && !atLeast("manager", "hr") && !atLeast("employee", "manager"));

// c reports to b, b reports to a.
const line = new Map<string, string | undefined>([["a", undefined], ["b", "a"], ["c", "b"], ["d", undefined]]);
assert.equal(closesLoop(line, "a", "c"), true, "a under c, who is under a");
assert.equal(closesLoop(line, "a", "b"), true);
assert.equal(closesLoop(line, "a", "a"), true, "nobody reports to themselves");
assert.equal(closesLoop(line, "d", "c"), false, "joining the bottom of a line");
assert.equal(closesLoop(line, "c", "d"), false);
assert.equal(closesLoop(line, "b", "d"), false, "moving to another manager");
// A loop already in the data must not hang the check.
const broken = new Map<string, string | undefined>([["x", "y"], ["y", "x"], ["z", undefined]]);
assert.equal(closesLoop(broken, "z", "x"), false);

// The line read through people who left: A reported to B, B reported to C, then
// B left (not in the staff rows). A reads as not set, and C may report to A.
const left = cleanLine([
  { _id: "A", managerId: "B" },
  { _id: "C", managerId: undefined },
  { _id: "D", managerId: "C" },
]);
assert.deepEqual(left.map((r) => r.managerId), [undefined, undefined, "C"], "a link to someone still here stays");
const managerOf = new Map(left.map((r) => [r._id, r.managerId]));
assert.equal(closesLoop(managerOf, "C", "A"), false, "the old link through B makes no loop");
assert.equal(closesLoop(managerOf, "C", "D"), true, "D still reports to C");

// Only a super admin changes a super admin's line.
const superAdmin = { role: "admin", isSuperAdmin: true };
assert.equal(maySetManager("hr", superAdmin), false);
assert.equal(maySetManager("admin", superAdmin), true);
assert.equal(maySetManager("hr", { role: "admin", isHR: true }), true);
assert.equal(maySetManager("hr", { role: "employee" }), true);
assert.equal(maySetManager("manager", { role: "employee" }), false, "below HR changes nobody's line");
console.log("hrmsRole: ok");
