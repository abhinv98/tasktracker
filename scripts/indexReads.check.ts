// Speed-only rewrites read through indexes instead of whole tables. On made-up
// data, the old reads (scan + filter) and the new reads (an index range, as
// Convex orders it: index fields, then _creationTime) must give the same answer.
// Run: npx tsx scripts/indexReads.check.ts
import assert from "node:assert";

let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const pick = <T>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)];
type Row = { _id: string; _creationTime: number } & Record<string, unknown>;
let t = 0;
const row = (o: Record<string, unknown>): Row => ({ _id: `id${++t}`, _creationTime: t, ...o });

/** A Convex index range: equality on leading fields, optional `gt` on the next, sorted by the index then _creationTime. */
function idx(rows: Row[], fields: string[], eq: unknown[], gt?: number): Row[] {
  const key = (r: Row) => [...fields.map((f) => r[f]), r._creationTime];
  const cmp = (a: unknown, b: unknown) => (a === b ? 0 : a === undefined ? -1 : b === undefined ? 1 : (a as number) < (b as number) ? -1 : 1);
  return rows
    .filter((r) => eq.every((v, i) => r[fields[i]] === v) && (gt === undefined || (r[fields[eq.length]] as number) > gt))
    .sort((a, b) => {
      const ka = key(a), kb = key(b);
      for (let i = 0; i < ka.length; i++) if (cmp(ka[i], kb[i])) return cmp(ka[i], kb[i]);
      return 0;
    });
}

const users = ["u1", "u2", "u3", "u4"];
const now = 1_000_000_000;
const H = 3_600_000;
const statuses = ["draft", "active", "in-progress", "review", "completed", "archived", "rejected", "on_hold", "sent_to_client"];
const open = statuses.filter((s) => s !== "completed" && s !== "archived");

for (let round = 0; round < 200; round++) {
  const briefs = Array.from({ length: 12 }, () => row({ status: pick(statuses) }));
  const tasks = Array.from({ length: 40 }, () => row({ briefId: pick(briefs)._id, assigneeId: pick(users), status: pick(["pending", "done", "review", "on-hold"]) }));
  const notifs = Array.from({ length: 300 }, () => {
    const task = rnd() < 0.7 ? pick(tasks) : undefined;
    return row({ recipientId: pick(users), type: pick(["deadline_reminder", "comment"]), taskId: task?._id, briefId: task ? task.briefId : rnd() < 0.5 ? pick(briefs)._id : undefined, createdAt: now - Math.floor(rnd() * 48) * H });
  });

  // Reminder job: tasks to look at, in the same order.
  const oldTasks = tasks.filter((tk) => { const b = briefs.find((x) => x._id === tk.briefId); return b && !["completed", "archived", "on_hold"].includes(b.status as string); });
  const openBriefs = open.flatMap((s) => idx(briefs, ["status"], [s])).sort((a, b) => a._creationTime - b._creationTime);
  const newTasks = openBriefs.flatMap((b) => idx(tasks, ["briefId"], [b._id])).sort((a, b) => a._creationTime - b._creationTime)
    .filter((tk) => openBriefs.find((b) => b._id === tk.briefId)!.status !== "on_hold");
  assert.deepEqual(newTasks.map((x) => x._id), oldTasks.map((x) => x._id));

  // Reminder job: "already sent" for every task, recipient and window.
  for (const tk of tasks) for (const r of users) for (const win of [12, 24]) {
    const old = idx(notifs, ["recipientId"], [r]).some((n) => n.type === "deadline_reminder" && n.taskId === tk._id && (n.createdAt as number) > now - win * H);
    const neu = idx(notifs, ["taskId", "recipientId", "createdAt"], [tk._id, r], now - win * H).some((n) => n.type === "deadline_reminder");
    assert.equal(neu, old);
  }
  for (const b of briefs) for (const r of users) {
    const old = idx(notifs, ["recipientId"], [r]).some((n) => n.type === "deadline_reminder" && n.briefId === b._id && !n.taskId && (n.createdAt as number) > now - 24 * H);
    const neu = idx(notifs, ["briefId", "recipientId", "createdAt"], [b._id, r], now - 24 * H).some((n) => n.type === "deadline_reminder" && !n.taskId);
    assert.equal(neu, old);
    // Deleting a brief removes the same notifications.
    assert.deepEqual(new Set(idx(notifs, ["briefId", "recipientId", "createdAt"], [b._id]).map((n) => n._id)), new Set(notifs.filter((n) => n.briefId === b._id).map((n) => n._id)));
  }

  // Discussion unread counts (admin view): same keys, same order, same numbers.
  const comments = Array.from({ length: 200 }, () => {
    const onTask = rnd() < 0.5;
    return row({ parentType: onTask ? "task" : "brief", parentId: onTask ? pick(tasks)._id : pick(briefs)._id, userId: pick(users), createdAt: Math.floor(rnd() * 100) });
  });
  const lastReadOf = new Map(briefs.map((b) => [b._id, rnd() < 0.3 ? 0 : Math.floor(rnd() * 100)]));
  const me = "u1";
  const unreadCounts = (bs: Row[], ranged: boolean) => {
    const counts: Record<string, number> = {};
    for (const b of bs) {
      if (b.status === "archived") continue;
      const lr = lastReadOf.get(b._id)!;
      const read = (type: string, id: string) => idx(comments, ["parentType", "parentId", "createdAt"], [type, id], ranged ? lr : undefined);
      const cs = [...read("brief", b._id), ...idx(tasks, ["briefId"], [b._id]).flatMap((tk) => read("task", tk._id))];
      const n = cs.filter((c) => (c.createdAt as number) > lr && c.userId !== me).length;
      if (n > 0) counts[b._id] = n;
    }
    return counts;
  };
  const adminBriefs = [...open, "completed"].flatMap((s) => idx(briefs, ["status"], [s])).sort((a, b) => a._creationTime - b._creationTime);
  assert.deepEqual(Object.entries(unreadCounts(adminBriefs, true)), Object.entries(unreadCounts(briefs, false)));
  const mine = new Set(idx(tasks, ["assigneeId"], [me]).map((tk) => tk.briefId));
  const empBriefs = [...mine].map((id) => briefs.find((b) => b._id === id)!).sort((a, b) => a._creationTime - b._creationTime);
  assert.deepEqual(Object.entries(unreadCounts(empBriefs, true)), Object.entries(unreadCounts(briefs.filter((b) => mine.has(b._id)), false)));

  // Running timer and unread DMs: missing field matched by index equality on undefined.
  const entries = Array.from({ length: 30 }, () => row({ userId: pick(users), stoppedAt: rnd() < 0.15 ? undefined : now }));
  const dms = Array.from({ length: 60 }, () => row({ recipientId: pick(users), readAt: rnd() < 0.4 ? undefined : now, createdAt: now }));
  for (const u of users) {
    assert.equal(idx(entries, ["userId", "stoppedAt"], [u, undefined])[0]?._id, idx(entries, ["userId"], [u]).find((e) => !e.stoppedAt)?._id);
    assert.equal(idx(dms, ["recipientId", "readAt"], [u, undefined]).length, idx(dms, ["recipientId", "createdAt"], [u]).filter((m) => !m.readAt).length);
  }
}
console.log("indexReads.check: ok");
