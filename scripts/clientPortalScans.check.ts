// Client portal / JSR reads: the index lookups give the same rows, in the same
// order, as the old whole-table scans, and never another brand's rows.
// Run: npx tsx scripts/clientPortalScans.check.ts
import assert from "node:assert";

// Same as newestActivity in convex/jsr.ts (importing jsr.ts pulls in the auth server, which tsx can't load).
function newestActivity<T extends { timestamp: number; _creationTime: number }>(rows: T[], n: number): T[] {
  return [...rows]
    .sort((a, b) => b.timestamp - a.timestamp || a._creationTime - b._creationTime)
    .slice(0, n);
}

type Row = { _id: string; _creationTime: number };
type Brief = Row & { brandId?: string; status: string };
type Task = Row & { briefId: string };
type Deliverable = Row & { taskId: string; clientStatus?: string };
type Activity = Row & { briefId: string; timestamp: number };

// An index read: rows matching the key, by key then _creationTime (Convex's order).
function index<T extends Row>(rows: T[], match: (r: T) => boolean, key: (r: T) => number = () => 0) {
  return rows.filter(match).sort((a, b) => key(a) - key(b) || a._creationTime - b._creationTime);
}

let t = 0;
const row = (id: string) => ({ _id: id, _creationTime: ++t });

// Two brands, interleaved creation; brand B's rows must never show up for A.
const briefs: Brief[] = [
  { ...row("bA1"), brandId: "A", status: "active" },
  { ...row("bB1"), brandId: "B", status: "active" },
  { ...row("bA2"), brandId: "A", status: "archived" },
  { ...row("bA3"), brandId: "A", status: "completed" },
  { ...row("bX"), status: "active" },
];
const tasks: Task[] = [];
const deliverables: Deliverable[] = [];
const activity: Activity[] = [];
const statuses = [undefined, "pending_client", "client_approved", "client_changes_requested", "client_denied"];
for (let i = 0; i < 40; i++) {
  const brief = briefs[i % briefs.length];
  const task = { ...row(`t${i}`), briefId: brief._id };
  tasks.push(task);
  deliverables.push({ ...row(`d${i}`), taskId: tasks[(i * 7) % tasks.length]._id, clientStatus: statuses[i % 5] });
  // Many equal timestamps (one mutation logs several rows with the same Date.now()).
  for (let k = 0; k < 3; k++) activity.push({ ...row(`a${i}.${k}`), briefId: brief._id, timestamp: 1000 + Math.floor(i / 4) });
}
// A burst of ties right at the cut on brief bA1.
for (let k = 0; k < 9; k++) activity.push({ ...row(`burst${k}`), briefId: "bA1", timestamp: 1009 });

for (const brand of ["A", "B", "Z"]) {
  // ── old: whole-table scans
  const oldBriefs = briefs.filter((b) => b.brandId === brand && b.status !== "archived");
  const oldIds = new Set(oldBriefs.map((b) => b._id));
  const oldTasks = tasks.filter((x) => oldIds.has(x.briefId));
  const oldTaskIds = new Set(oldTasks.map((x) => x._id));
  const oldPending = deliverables.filter((d) => d.clientStatus === "pending_client" && oldTaskIds.has(d.taskId));
  const oldReviewed = deliverables.filter(
    (d) => oldTaskIds.has(d.taskId) && (d.clientStatus === "client_changes_requested" || d.clientStatus === "client_denied")
  );
  const oldActivity = activity
    .filter((a) => oldBriefs.map((b) => b._id).includes(a.briefId))
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, 6);
  const oldDone = oldTasks.map((x) => deliverables.filter((d) => d.taskId === x._id));

  // ── new: index lookups, as in convex/clientPortal.ts and convex/jsr.ts
  const newBriefs = index(briefs, (b) => b.brandId === brand).filter((b) => b.status !== "archived");
  const newTasks = newBriefs
    .flatMap((b) => index(tasks, (x) => x.briefId === b._id))
    .sort((a, b) => a._creationTime - b._creationTime);
  const newTaskIds = new Set(newTasks.map((x) => x._id));
  const newPending = index(deliverables, (d) => d.clientStatus === "pending_client").filter((d) => newTaskIds.has(d.taskId));
  const newReviewed = ["client_changes_requested", "client_denied"]
    .flatMap((cs) => index(deliverables, (d) => d.clientStatus === cs))
    .sort((a, b) => a._creationTime - b._creationTime)
    .filter((d) => newTaskIds.has(d.taskId));
  const perBrief = newBriefs.map((b) => {
    const byTime = (a: Activity) => a.timestamp;
    const top = index(activity, (a) => a.briefId === b._id, byTime).reverse().slice(0, 6);
    if (top.length < 6) return top;
    return index(activity, (a) => a.briefId === b._id && a.timestamp >= top[5].timestamp, byTime);
  });
  const newActivity = newestActivity(perBrief.flat(), 6);
  const newDone = newTasks.map((x) => index(deliverables, (d) => d.taskId === x._id));

  assert.deepEqual(newBriefs, oldBriefs, `briefs ${brand}`);
  assert.deepEqual(newTasks, oldTasks, `tasks ${brand}`);
  assert.deepEqual(newPending, oldPending, `pending ${brand}`);
  assert.deepEqual(newReviewed, oldReviewed, `reviewed ${brand}`);
  assert.deepEqual(newActivity, oldActivity, `activity ${brand}`);
  assert.deepEqual(newDone, oldDone, `deliverables per task ${brand}`);

  // Brand scope: everything reached belongs to this brand's briefs.
  const own = new Set(briefs.filter((b) => b.brandId === brand).map((b) => b._id));
  for (const x of newTasks) assert.ok(own.has(x.briefId));
  for (const a of newActivity) assert.ok(own.has(a.briefId));
  for (const d of [...newPending, ...newReviewed, ...newDone.flat()])
    assert.ok(own.has(tasks.find((x) => x._id === d.taskId)!.briefId));
}

// The data does test the ties: a plain per-brief take(6) without widening would pick other rows.
const naive = newestActivity(
  ["bA1", "bA3"].flatMap((id) =>
    index(activity, (a) => a.briefId === id, (a) => a.timestamp).reverse().slice(0, 6)
  ),
  6
);
const oldA = activity
  .filter((a) => a.briefId === "bA1" || a.briefId === "bA3")
  .sort((a, b) => b.timestamp - a.timestamp)
  .slice(0, 6);
assert.notDeepEqual(naive, oldA);
console.log("clientPortalScans: ok");
