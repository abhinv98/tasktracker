// Who may change roles, invite, delete people and manage a brand; and what deleting or holding a brand
// takes with it. The real functions over made-up tables. Run:
// npx esbuild scripts/userAdmin.check.ts --bundle --platform=node --format=esm --log-level=error | node --input-type=module -
import assert from "node:assert";
import * as U from "../convex/users";
import * as B from "../convex/brands";
import { today } from "../convex/lib/candidates";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = any;
const copy = (x: any) => JSON.parse(JSON.stringify(x));

function world(given: Record<string, Row[]> = {}) {
  let n = 0;
  let me = "sa";
  const tables: Record<string, Row[]> = {
    users: [
      { _id: "sa", role: "admin", isSuperAdmin: true, name: "Super" },
      { _id: "bm", role: "admin", name: "Brand manager" },
      { _id: "bm2", role: "admin", name: "Other manager" },
      { _id: "hr", role: "admin", isHR: true, name: "HR" },
      { _id: "acc", role: "admin", isAccountant: true, name: "Accounts" },
      { _id: "emp", role: "employee", name: "Employee" },
      { _id: "cl", role: "client", clientBrandId: "brand", name: "Client" },
    ],
    ...given,
  };
  const T = (t: string) => (tables[t] ??= []);
  const find = (id: string) => Object.values(tables).flat().find((r) => r._id === id) ?? null;
  const ctx: any = {
    auth: { getUserIdentity: async () => ({ subject: `${me}|s` }) },
    scheduler: { runAfter: async () => {} },
    storage: { delete: async (id: string) => void (tables._deletedFiles ??= []).push({ _id: `f${id}`, id }) },
    db: {
      query: (t: string) => {
        let rows = [...T(t)];
        const eq: any = { eq: (k: string, v: any) => ((rows = rows.filter((r) => r[k] === v)), eq) };
        const api: any = { withIndex: (_: string, f?: any) => (f?.(eq), api), order: () => api, collect: async () => copy(rows), take: async (k: number) => copy(rows.slice(0, k)), first: async () => (rows[0] ? copy(rows[0]) : null) };
        return api;
      },
      insert: async (t: string, doc: Row) => (T(t).push({ _id: `${t}${++n}`, ...copy(doc) }), `${t}${n}`),
      patch: async (id: string, change: Row) => {
        for (const rows of Object.values(tables)) {
          const i = rows.findIndex((r) => r._id === id);
          if (i >= 0) rows[i] = copy({ ...rows[i], ...change });
        }
      },
      delete: async (id: string) => Object.keys(tables).forEach((t) => (tables[t] = tables[t].filter((r) => r._id !== id))),
      get: async (id: string) => (find(id) ? copy(find(id)) : null),
      normalizeId: (t: string, id: string) => (T(t).some((r) => r._id === id) ? id : null),
    },
  };
  return { tables, as: (id: string) => (me = id), row: (id: string) => find(id), run: (fn: any, args: any) => fn._handler(ctx, args) };
}
const fails = (p: Promise<any>, why: RegExp) => assert.rejects(p, (e: any) => why.test(String(e.data ?? e.message)));
const role = (w: ReturnType<typeof world>, id: string) => w.row(id)?.role;

async function main() {
  // Roles: a brand manager handles employees only; a super admin does the rest; nobody does their own.
  let w = world();
  w.as("bm");
  await fails(w.run(U.updateUserRole, { userId: "emp", newRole: "admin" }), /super admins/);
  await fails(w.run(U.updateUserRole, { userId: "bm2", newRole: "employee" }), /super admins/);
  await fails(w.run(U.updateUserRole, { userId: "cl", newRole: "employee" }), /client login/);
  await fails(w.run(U.updateUserRole, { userId: "bm", newRole: "employee" }), /your own role/);
  await w.run(U.updateUserRole, { userId: "emp", newRole: "employee", isFreelancer: true });
  assert.equal(w.row("emp").isFreelancer, true, "an employee's details are still theirs to change");
  w.as("sa");
  await fails(w.run(U.updateUserRole, { userId: "sa", newRole: "employee" }), /your own role/);
  await w.run(U.updateUserRole, { userId: "emp", newRole: "admin" });
  await w.run(U.updateUserRole, { userId: "cl", newRole: "employee" });
  assert.deepEqual([role(w, "emp"), role(w, "cl")], ["admin", "employee"]);

  // Invites: a Brand Manager only from a super admin.
  w = world();
  w.as("bm");
  await fails(w.run(U.createInvite, { email: "a@x.in", name: "A", role: "admin" }), /super admins/);
  await w.run(U.createInvite, { email: "b@x.in", name: "B", role: "employee" });
  w.as("sa");
  await w.run(U.createInvite, { email: "c@x.in", name: "C", role: "admin" });
  assert.equal(w.tables.invites.length, 2);

  // Deleting: managers, HR and Accountants only by a super admin.
  w = world();
  w.as("bm");
  for (const id of ["bm2", "hr", "acc"]) await fails(w.run(U.deleteUser, { userId: id }), /super admins/);
  await w.run(U.deleteUser, { userId: "emp" });
  assert.equal(w.row("emp"), null);

  // Not while they are an interviewer still to come, on a live booking link, or managing an open brief.
  const day = today();
  const later = Date.now() + 86_400_000;
  const iv = (id: string, fields: any) => ({ _id: id, tracker: "interviews", code: id, fields: { interviewer: "emp", status: "Planned", ...fields } });
  const cand = (id: string, stage: string) => ({ _id: id, tracker: "pipeline", code: id, fields: { status: "Active", stage } });
  const link = (id: string, x: any) => ({ _id: id, token: id, candidateId: "c1", interviewerId: "emp", round: "1", createdBy: "hr", createdAt: 1, expiresAt: later, ...x });
  const gone = async (given: Record<string, Row[]>, why?: RegExp) => {
    const x = world({ hrRecords: [cand("c1", "Interview 1"), cand("c2", "Rejected")], ...given });
    x.as("sa");
    if (why) await fails(x.run(U.deleteUser, { userId: "emp" }), why);
    else await x.run(U.deleteUser, { userId: "emp" });
    return x.row("emp") === null;
  };
  assert.equal(await gone({ hrRecords: [cand("c1", "Interview 1"), iv("i1", { date: day })] }, /coming interview/), false);
  assert.equal(await gone({ hrRecords: [cand("c1", "Interview 1"), iv("i1", { date: "2020-01-01" }), iv("i2", { date: day, status: "Cancelled" })] }), true);
  assert.equal(await gone({ bookingInvites: [link("b1", {})] }, /booking link/), false);
  assert.equal(await gone({ bookingInvites: [link("b1", { expiresAt: 1 }), link("b2", { candidateId: "c2" }), link("b3", { interviewId: "i9" })] }), true, "expired, out of the running, or booked");
  assert.equal(await gone({ briefs: [{ _id: "br", title: "Calendar", status: "active", assignedManagerId: "emp" }] }, /new manager for Calendar/), false);
  assert.equal(await gone({ briefs: [{ _id: "br", title: "Old", status: "completed", assignedManagerId: "emp" }] }), true);

  // Brand managers: added and removed by a super admin or that brand's own managers, and only Brand Managers added.
  w = world({ brands: [{ _id: "brand", name: "Brand" }], brandManagers: [{ _id: "m1", brandId: "brand", managerId: "bm2" }] });
  w.as("bm");
  await fails(w.run(B.assignManagerToBrand, { brandId: "brand", managerId: "bm" }), /this brand's managers/);
  await fails(w.run(B.removeManagerFromBrand, { brandId: "brand", managerId: "bm2" }), /this brand's managers/);
  w.as("bm2");
  await fails(w.run(B.assignManagerToBrand, { brandId: "brand", managerId: "emp" }), /Only a Brand Manager/);
  await w.run(B.assignManagerToBrand, { brandId: "brand", managerId: "bm" });
  w.as("sa");
  await w.run(B.removeManagerFromBrand, { brandId: "brand", managerId: "bm2" });
  assert.deepEqual(w.tables.brandManagers.map((m) => m.managerId), ["bm"]);

  // On hold: the brand's tasks stop their timers. Deleted: its portal closes and its tasks take everything with them.
  w = world({
    brands: [{ _id: "brand", name: "Brand" }],
    briefs: [{ _id: "br", title: "B", status: "active", brandId: "brand" }],
    tasks: [{ _id: "t1", briefId: "br" }, { _id: "t2", briefId: "br", parentTaskId: "t1" }],
    timeEntries: [{ _id: "te", taskId: "t2", startedAt: Date.now() - 600_000 }],
    taskOversight: [{ _id: "o1", taskId: "t1" }],
    scheduleBlocks: [{ _id: "s1", taskId: "t2" }],
    deliverables: [{ _id: "d1", taskId: "t1", fileIds: ["file1"] }],
    clientPortals: [{ _id: "p1", brandId: "brand", isActive: true }],
  });
  await w.run(B.setBrandOnHold, { brandId: "brand", onHold: true });
  assert.equal(w.row("te").durationMinutes, 10);
  await w.run(B.deleteBrand, { brandId: "brand" });
  assert.equal(w.row("p1").isActive, false);
  for (const id of ["t1", "t2", "te", "o1", "s1", "d1", "br", "brand"]) assert.equal(w.row(id), null, `${id} is left behind`);
  assert.deepEqual(w.tables._deletedFiles.map((f) => f.id), ["file1"], "its stored files go too");

  console.log("userAdmin: ok");
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
