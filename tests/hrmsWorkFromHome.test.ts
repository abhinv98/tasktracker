/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";
import type { Doc, Id } from "../convex/_generated/dataModel";
import type { MutationCtx } from "../convex/_generated/server";

// Working from home binds the day's mode (only HR's approval makes a day
// remote), and a day marked on leave by hand is recorded with who and when.
const modules = import.meta.glob("../convex/**/*.{ts,js}");

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-15T10:00:00Z")); // Tue 15 Sep 2026, 15:30 in India
});
afterEach(() => {
  vi.useRealTimers();
});

type Account = Pick<Doc<"users">, "role" | "isSuperAdmin" | "isHR" | "isFreelancer" | "isReviewer">;

// person and setup as in tests/hrms.test.ts.
async function person(
  ctx: MutationCtx,
  name: string,
  account: Account = {},
  hrRecord: Partial<Doc<"employees">> = {},
) {
  const user = await ctx.db.insert("users", { name, email: `${name}@example.test`, role: "employee", ...account });
  const employee = await ctx.db.insert("employees", { userId: user, joiningDate: "2026-01-01", ...hrRecord });
  return { user, employee };
}

const OFFICE = { lat: 19.076, lng: 72.8777 };
const north = (m: number, accuracy = 10) => ({ lat: OFFICE.lat + m / 111_195.08, lng: OFFICE.lng, accuracy });

async function setup() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const hr = await person(ctx, "hr", { role: "admin", isHR: true });
    const hr2 = await person(ctx, "hr2", { role: "admin", isHR: true });
    const boss = await person(ctx, "boss", { role: "admin", isSuperAdmin: true });
    const boss2 = await person(ctx, "boss2", { role: "admin", isSuperAdmin: true });
    const manager = await person(ctx, "manager");
    const employee = await person(ctx, "employee", {}, { managerId: manager.employee });
    const other = await person(ctx, "other");
    const leaveType = await ctx.db.insert("hrLeaveTypes", {
      name: "Casual",
      code: "CL",
      annualQuota: 12,
      paid: true,
      active: true,
    });
    await ctx.db.insert("hrSettings", {});
    return { hr, hr2, boss, boss2, manager, employee, other, leaveType };
  });
  const as = (p: { user: Id<"users"> }) => t.withIdentity({ subject: `${p.user}|session`, email: "test@example.test" });
  return {
    t,
    ids,
    hr: as(ids.hr),
    hr2: as(ids.hr2),
    boss: as(ids.boss),
    boss2: as(ids.boss2),
    manager: as(ids.manager),
    employee: as(ids.employee),
    other: as(ids.other),
  };
}
type Env = Awaited<ReturnType<typeof setup>>;

/** Head office and HR's location mode. */
async function locate(env: Env, mode: "record" | "required") {
  await env.hr.mutation(api.hrOffices.create, { name: "Head office", ...OFFICE, radiusMeters: 100 });
  await env.hr.mutation(api.hrAttendance.setLocationSettings, { mode });
}
const rowOf = async (env: Env, employeeId: Id<"employees">, date = "2026-09-15") =>
  await env.t.run((ctx) =>
    ctx.db
      .query("hrAttendance")
      .withIndex("by_employee_and_date", (q) => q.eq("employeeId", employeeId).eq("date", date))
      .unique(),
  );
const audit = (env: Env, prefix: string) =>
  env.t.run(async (ctx) => (await ctx.db.query("hrAuditLog").collect()).filter((a) => a.action.startsWith(prefix)));
const ask = (who: Env["employee"], startDate: string, endDate = startDate, reason = "Plumber at home") =>
  who.mutation(api.hrWorkFromHome.request, { startDate, endDate, reason });
const nextDay = () => vi.advanceTimersByTime(24 * 60 * 60 * 1000);

describe("the day's mode at check-in", () => {
  it("cannot be sent by the client", async () => {
    const env = await setup();
    await expect(
      env.employee.mutation(api.hrAttendance.checkIn, { mode: "remote" } as never),
    ).rejects.toThrow("Unexpected field `mode`");
    expect(await rowOf(env, env.ids.employee.employee)).toBeNull();
  });

  it("is office with no request, so required mode refuses a far-away point; hybrid is office too", async () => {
    const env = await setup();
    await locate(env, "required");
    await env.employee.mutation(api.hrAttendance.agreeLocation, {});
    expect((await env.employee.query(api.hrAttendance.today, {})).workMode).toEqual({ mode: "office", approvedBy: null });
    await expect(env.employee.mutation(api.hrAttendance.checkIn, { geo: north(5000) })).rejects.toThrow(
      "You are about 5000 m from Head office.",
    );
    await expect(env.employee.mutation(api.hrAttendance.checkIn, {})).rejects.toThrow("Turn on location");
    await env.t.run((ctx) => ctx.db.patch(env.ids.other.employee, { workMode: "hybrid" }));
    await expect(env.other.mutation(api.hrAttendance.checkIn, {})).rejects.toThrow("Turn on location");
    // With location on and no office rule broken, the day is recorded office.
    await env.employee.mutation(api.hrAttendance.checkIn, { geo: north(20) });
    expect(await rowOf(env, env.ids.employee.employee)).toMatchObject({ mode: "office", inside: true });
  });

  it("is remote on a day HR approved: from anywhere, no location, on the usual shift", async () => {
    const env = await setup();
    await locate(env, "required");
    const requestId = await ask(env.employee, "2026-09-15");
    await env.hr.mutation(api.hrWorkFromHome.decide, { requestId, approve: true });
    expect((await env.employee.query(api.hrAttendance.today, {})).workMode).toEqual({ mode: "remote", approvedBy: "hr" });
    await env.employee.mutation(api.hrAttendance.checkIn, {});
    const row = await rowOf(env, env.ids.employee.employee);
    expect(row).toMatchObject({ mode: "remote", status: "present" });
    // The usual shift still applies: 15:30 in India is late for a 09:30 start.
    expect(row?.lateMinutes).toBeGreaterThan(0);
    expect(row?.officeId).toBeUndefined();
    // Check-out from anywhere too.
    await env.employee.mutation(api.hrAttendance.checkOut, {});
    expect((await rowOf(env, env.ids.employee.employee))?.checkOutAt).toBeDefined();

    // A far-away point, from someone who agreed: still remote, and no office kept.
    const other = await ask(env.other, "2026-09-15");
    await env.boss.mutation(api.hrWorkFromHome.decide, { requestId: other, approve: true });
    await env.other.mutation(api.hrAttendance.agreeLocation, {});
    await env.other.mutation(api.hrAttendance.checkIn, { geo: north(50_000) });
    expect(await rowOf(env, env.ids.other.employee)).toMatchObject({ mode: "remote", geo: north(50_000) });
    expect((await rowOf(env, env.ids.other.employee))?.officeId).toBeUndefined();
  });

  it("is office when the point on an approved day is inside an office", async () => {
    const env = await setup();
    await locate(env, "required");
    const requestId = await ask(env.employee, "2026-09-15");
    await env.hr.mutation(api.hrWorkFromHome.decide, { requestId, approve: true });
    await env.employee.mutation(api.hrAttendance.agreeLocation, {});
    await env.employee.mutation(api.hrAttendance.checkIn, { geo: north(20) });
    expect(await rowOf(env, env.ids.employee.employee)).toMatchObject({ mode: "office", inside: true, distanceMeters: 20 });
    // Still allowed home that day: check-out needs no location.
    await env.employee.mutation(api.hrAttendance.checkOut, {});
  });

  it("stays office while a request is pending or rejected, and on a day the request does not cover", async () => {
    const env = await setup();
    await locate(env, "required");
    const today = await ask(env.employee, "2026-09-15");
    await expect(env.employee.mutation(api.hrAttendance.checkIn, {})).rejects.toThrow("Turn on location");
    await env.hr.mutation(api.hrWorkFromHome.decide, { requestId: today, approve: false, note: "Team day" });
    await expect(env.employee.mutation(api.hrAttendance.checkIn, {})).rejects.toThrow("Turn on location");

    const tomorrow = await ask(env.other, "2026-09-16");
    await env.hr.mutation(api.hrWorkFromHome.decide, { requestId: tomorrow, approve: true });
    await expect(env.other.mutation(api.hrAttendance.checkIn, {})).rejects.toThrow("Turn on location");
    nextDay();
    await env.other.mutation(api.hrAttendance.checkIn, {});
    expect(await rowOf(env, env.ids.other.employee, "2026-09-16")).toMatchObject({ mode: "remote" });
  });

  it("is remote with no request for someone HR set remote, who has nothing to ask for", async () => {
    const env = await setup();
    await locate(env, "required");
    await env.t.run((ctx) => ctx.db.patch(env.ids.employee.employee, { workMode: "remote" }));
    expect((await env.employee.query(api.hrAttendance.today, {})).workMode).toEqual({ mode: "remote", approvedBy: null });
    await env.employee.mutation(api.hrAttendance.checkIn, {});
    expect(await rowOf(env, env.ids.employee.employee)).toMatchObject({ mode: "remote" });
    await expect(ask(env.employee, "2026-09-16")).rejects.toThrow("HR has set you as working remotely");
  });
});

describe("work-from-home requests", () => {
  it("checks the dates and reason, and refuses overlapping days", async () => {
    const env = await setup();
    await expect(ask(env.employee, "2026-09-14")).rejects.toThrow("Ask for today or a later day.");
    await expect(ask(env.employee, "2026-09-18", "2026-09-17")).rejects.toThrow("on or after the first");
    await expect(ask(env.employee, "2026-09-15", "2026-10-16")).rejects.toThrow("up to 31 days");
    await expect(ask(env.employee, "2026-9-15")).rejects.toThrow("YYYY-MM-DD");
    await expect(ask(env.employee, "2026-09-16", "2026-09-16", "  ")).rejects.toThrow("Say why");
    await ask(env.employee, "2026-09-15", "2026-10-15"); // 31 days is fine

    const first = await ask(env.other, "2026-09-16", "2026-09-18");
    await expect(ask(env.other, "2026-09-18", "2026-09-20")).rejects.toThrow("already asked");
    await expect(ask(env.other, "2026-09-15", "2026-09-16")).rejects.toThrow("already asked");
    await env.hr.mutation(api.hrWorkFromHome.decide, { requestId: first, approve: true });
    await expect(ask(env.other, "2026-09-17")).rejects.toThrow("already asked");
    await ask(env.other, "2026-09-19");
    // Someone else's days never clash with yours.
    await ask(env.manager, "2026-09-16", "2026-09-18");
  });

  it("is decided by HR or a super admin, never the requester or a plain manager", async () => {
    const env = await setup();
    const mine = await ask(env.employee, "2026-09-16");
    await expect(env.employee.mutation(api.hrWorkFromHome.decide, { requestId: mine, approve: true })).rejects.toThrow(
      "Not authorized",
    );
    await expect(env.manager.mutation(api.hrWorkFromHome.decide, { requestId: mine, approve: true })).rejects.toThrow(
      "Not authorized",
    );
    await env.hr.mutation(api.hrWorkFromHome.decide, { requestId: mine, approve: true, note: " Fine " });
    await expect(env.hr2.mutation(api.hrWorkFromHome.decide, { requestId: mine, approve: false })).rejects.toThrow(
      "already been decided",
    );
    expect(await env.t.run((ctx) => ctx.db.get(mine))).toMatchObject({
      status: "approved",
      decidedBy: env.ids.hr.employee,
      decisionNote: "Fine",
    });

    // HR's own: another HR person or a super admin.
    const hrs = await ask(env.hr, "2026-09-16");
    await expect(env.hr.mutation(api.hrWorkFromHome.decide, { requestId: hrs, approve: true })).rejects.toThrow(
      "Someone else has to decide your own request.",
    );
    await env.hr2.mutation(api.hrWorkFromHome.decide, { requestId: hrs, approve: true });
    // A super admin's own: another super admin (or HR), never themselves.
    const boss = await ask(env.boss, "2026-09-16");
    await expect(env.boss.mutation(api.hrWorkFromHome.decide, { requestId: boss, approve: true })).rejects.toThrow(
      "Someone else has to decide your own request.",
    );
    await env.boss2.mutation(api.hrWorkFromHome.decide, { requestId: boss, approve: false });

    // A day already over cannot be approved.
    const stale = await ask(env.other, "2026-09-15");
    nextDay();
    await expect(env.hr.mutation(api.hrWorkFromHome.decide, { requestId: stale, approve: true })).rejects.toThrow(
      "Every day of this request has passed.",
    );

    const decisions = await audit(env, "attendance.wfh.");
    expect(decisions.map((a) => [a.action, a.summary])).toContainEqual([
      "attendance.wfh.approve",
      "Approved employee working from home on 16 Sept 2026 — Fine",
    ]);
    expect(decisions.map((a) => a.action)).toContain("attendance.wfh.reject");
  });

  it("tells HR and the reporting manager when asked, and the person and manager when decided", async () => {
    const env = await setup();
    const requestId = await ask(env.employee, "2026-09-16", "2026-09-18");
    const sent = async () =>
      await env.t.run(async (ctx) =>
        (await ctx.db.query("notifications").collect()).map((n) => ({ to: n.recipientId, kind: n.kind, title: n.title })),
      );
    const asked = await sent();
    expect(asked.map((n) => n.to).sort()).toEqual(
      [env.ids.manager.user, env.ids.hr.user, env.ids.hr2.user, env.ids.boss.user, env.ids.boss2.user].sort(),
    );
    expect(asked[0]).toMatchObject({
      kind: "attendance.wfh",
      title: "employee asked to work from home on 16 Sept 2026 to 18 Sept 2026",
    });
    await env.hr.mutation(api.hrWorkFromHome.decide, { requestId, approve: true });
    expect((await sent()).slice(asked.length)).toEqual([
      {
        to: env.ids.employee.user,
        kind: "attendance.wfh.decided",
        title: "Your request to work from home on 16 Sept 2026 to 18 Sept 2026 was approved",
      },
      {
        to: env.ids.manager.user,
        kind: "attendance.wfh.decided",
        title: "employee's request to work from home on 16 Sept 2026 to 18 Sept 2026 was approved",
      },
    ]);
  });

  it("shows HR the queue to decide, the manager their reports' to read, and nobody else anything", async () => {
    const env = await setup();
    await ask(env.employee, "2026-09-16");
    const hrOwn = await ask(env.hr, "2026-09-17");
    const hrView = await env.hr.query(api.hrWorkFromHome.team, {});
    expect(hrView.map((r) => [r.employeeName, r.canDecide])).toEqual([["employee", true]]);
    expect(hrView.find((r) => r._id === hrOwn)).toBeUndefined();
    expect((await env.hr2.query(api.hrWorkFromHome.team, {})).map((r) => r.employeeName)).toEqual(["employee", "hr"]);
    expect((await env.manager.query(api.hrWorkFromHome.team, {})).map((r) => [r.employeeName, r.canDecide, r.canUndo])).toEqual([
      ["employee", false, false],
    ]);
    expect(await env.other.query(api.hrWorkFromHome.team, {})).toEqual([]);
    expect(await env.employee.query(api.hrWorkFromHome.team, {})).toEqual([]);
    expect((await env.employee.query(api.hrWorkFromHome.mine, {})).map((r) => [r.status, r.canCancel])).toEqual([
      ["pending", true],
    ]);
  });

  it("lets the person cancel a pending one or the days ahead of an approved one, and HR undo an approval the same way", async () => {
    const env = await setup();
    await locate(env, "required");
    const mine = (who = env.employee) => who.query(api.hrWorkFromHome.mine, {});
    // Pending: withdrawn.
    const pending = await ask(env.employee, "2026-09-20");
    await expect(env.other.mutation(api.hrWorkFromHome.cancel, { requestId: pending })).rejects.toThrow("Request not found.");
    await env.employee.mutation(api.hrWorkFromHome.cancel, { requestId: pending });
    expect((await env.t.run((ctx) => ctx.db.get(pending)))?.status).toBe("cancelled");
    await expect(env.employee.mutation(api.hrWorkFromHome.cancel, { requestId: pending })).rejects.toThrow(
      "Only a pending or approved request can be cancelled.",
    );

    // Approved, not started: all of it.
    const ahead = await ask(env.employee, "2026-09-21", "2026-09-22");
    await env.hr.mutation(api.hrWorkFromHome.decide, { requestId: ahead, approve: true });
    await env.employee.mutation(api.hrWorkFromHome.cancel, { requestId: ahead });
    expect((await env.t.run((ctx) => ctx.db.get(ahead)))?.status).toBe("cancelled");

    // Approved and started: today stays, as does today's remote check-in; the rest goes.
    const running = await ask(env.employee, "2026-09-15", "2026-09-17");
    await env.hr.mutation(api.hrWorkFromHome.decide, { requestId: running, approve: true });
    await env.employee.mutation(api.hrAttendance.checkIn, {});
    await env.employee.mutation(api.hrWorkFromHome.cancel, { requestId: running });
    expect(await env.t.run((ctx) => ctx.db.get(running))).toMatchObject({ status: "approved", endDate: "2026-09-15" });
    expect(await rowOf(env, env.ids.employee.employee)).toMatchObject({ mode: "remote" });
    expect((await mine()).find((r) => r._id === running)?.canCancel).toBe(false);
    await expect(env.employee.mutation(api.hrWorkFromHome.cancel, { requestId: running })).rejects.toThrow(
      "Every day of this request has started.",
    );
    nextDay();
    await expect(env.employee.mutation(api.hrAttendance.checkIn, {})).rejects.toThrow("Turn on location");

    // HR's undo: an approval not started goes back to pending; a started one ends today.
    const later = await ask(env.other, "2026-09-20");
    await env.hr.mutation(api.hrWorkFromHome.decide, { requestId: later, approve: true });
    await expect(env.manager.mutation(api.hrWorkFromHome.undoApproval, { requestId: later })).rejects.toThrow("Not authorized");
    await expect(env.other.mutation(api.hrWorkFromHome.undoApproval, { requestId: later })).rejects.toThrow("Not authorized");
    await env.hr2.mutation(api.hrWorkFromHome.undoApproval, { requestId: later });
    const reopened = await env.t.run((ctx) => ctx.db.get(later));
    expect(reopened?.status).toBe("pending");
    expect(reopened?.decidedBy).toBeUndefined();
    await expect(env.hr2.mutation(api.hrWorkFromHome.undoApproval, { requestId: later })).rejects.toThrow(
      "Only an approved request can be undone.",
    );

    const week = await ask(env.other, "2026-09-16", "2026-09-19");
    await env.hr.mutation(api.hrWorkFromHome.decide, { requestId: week, approve: true });
    await env.other.mutation(api.hrAttendance.checkIn, {});
    await env.hr.mutation(api.hrWorkFromHome.undoApproval, { requestId: week });
    expect(await env.t.run((ctx) => ctx.db.get(week))).toMatchObject({ status: "approved", endDate: "2026-09-16" });
    expect(await rowOf(env, env.ids.other.employee, "2026-09-16")).toMatchObject({ mode: "remote" });
    expect((await env.hr.query(api.hrWorkFromHome.team, {})).find((r) => r._id === week)).toBeUndefined();
    await expect(env.hr.mutation(api.hrWorkFromHome.undoApproval, { requestId: week })).rejects.toThrow(
      "Every day of this request has started.",
    );

    // Nobody undoes a decision on their own request.
    const hrs = await ask(env.hr, "2026-09-25");
    await env.hr2.mutation(api.hrWorkFromHome.decide, { requestId: hrs, approve: true });
    await expect(env.hr.mutation(api.hrWorkFromHome.undoApproval, { requestId: hrs })).rejects.toThrow(
      "Someone else has to undo a decision on your own request.",
    );

    expect((await audit(env, "attendance.wfh.")).map((a) => [a.action, a.summary]).filter(([a]) => a !== "attendance.wfh.request" && a !== "attendance.wfh.approve")).toEqual([
      ["attendance.wfh.cancel", "Cancelled working from home on 20 Sept 2026"],
      ["attendance.wfh.cancel", "Cancelled working from home on 21 Sept 2026 to 22 Sept 2026"],
      ["attendance.wfh.cancel", "Cancelled working from home on 16 Sept 2026 to 17 Sept 2026"],
      ["attendance.wfh.undo", "Took back the approval of other working from home on 20 Sept 2026"],
      ["attendance.wfh.undo", "Took back the approval of other working from home on 17 Sept 2026 to 19 Sept 2026"],
    ]);
  });
});

describe("a day marked on leave by hand", () => {
  it("lets the reporting manager mark a report's past day on leave through a fix, drawing no balance, and records it", async () => {
    const env = await setup();
    const balances = () => env.employee.query(api.hrLeaves.myBalances, {});
    const before = await balances();
    const requestId = await env.employee.mutation(api.hrRegularizations.request, {
      date: "2026-09-10",
      requestedStatus: "on_leave",
      reason: "Was unwell",
    });
    await env.manager.mutation(api.hrRegularizations.decide, { requestId, approve: true });

    const row = await rowOf(env, env.ids.employee.employee, "2026-09-10");
    expect(row).toMatchObject({
      status: "on_leave",
      source: "manual",
      markedBy: env.ids.manager.employee,
      markedOn: "2026-09-15",
    });
    expect(await audit(env, "attendance.markLeave")).toMatchObject([
      {
        actorId: env.ids.manager.employee,
        employeeId: env.ids.employee.employee,
        entityId: row!._id,
        summary: "manager marked 10 Sept 2026 as on leave for employee, on 15 Sept 2026",
      },
    ]);
    expect(await balances()).toEqual(before);
    expect(await env.t.run((ctx) => ctx.db.query("hrLeaveBalances").collect())).toEqual([]);

    // The person, their manager and HR see who marked it and when.
    const line = "Marked on leave by manager on 15 Sept 2026";
    const range = { start: "2026-09-07", end: "2026-09-13", employeeId: env.ids.employee.employee };
    const cell = async (who: Env["hr"]) =>
      (await who.query(api.hrAttendance.rangeMatrix, range)).rows[0].cells.find((c) => c.date === "2026-09-10")?.marked;
    expect(await cell(env.employee)).toBe(line);
    expect(await cell(env.manager)).toBe(line);
    expect(await cell(env.hr)).toBe(line);
    const month = await env.employee.query(api.hrAttendance.forEmployeeMonth, { year: 2026, month: 9 });
    expect(month.days.find((d) => d.date === "2026-09-10")?.marked).toBe(line);
    expect(month.days.find((d) => d.date === "2026-09-11")?.marked).toBeNull();
    const roster = await env.manager.query(api.hrAttendance.rosterForDay, { date: "2026-09-10" });
    expect(roster.rows.find((r) => r.employeeId === env.ids.employee.employee)?.marked).toBe(line);

    // Undone, the day goes back to how it was: no row, nothing marked.
    await env.manager.mutation(api.hrRegularizations.undoDecision, { requestId });
    expect(await rowOf(env, env.ids.employee.employee, "2026-09-10")).toBeNull();
  });

  it("is recorded the same way when HR marks it, and cleared when HR sets the day to something else", async () => {
    const env = await setup();
    nextDay(); // done on 16 Sep
    await env.hr.mutation(api.hrAttendance.upsertManual, {
      employeeId: env.ids.employee.employee,
      date: "2026-09-14",
      status: "on_leave",
    });
    expect(await rowOf(env, env.ids.employee.employee, "2026-09-14")).toMatchObject({
      markedBy: env.ids.hr.employee,
      markedOn: "2026-09-16",
    });
    expect((await audit(env, "attendance.markLeave")).map((a) => a.summary)).toEqual([
      "hr marked 14 Sept 2026 as on leave for employee, on 16 Sept 2026",
    ]);

    // A fix approved over a marked day keeps what was there, so undoing it puts the mark back.
    const requestId = await env.employee.mutation(api.hrRegularizations.request, {
      date: "2026-09-14",
      requestedStatus: "present",
      reason: "I was in after all",
    });
    await env.manager.mutation(api.hrRegularizations.decide, { requestId, approve: true });
    expect((await rowOf(env, env.ids.employee.employee, "2026-09-14"))?.markedBy).toBeUndefined();
    await env.manager.mutation(api.hrRegularizations.undoDecision, { requestId });
    expect(await rowOf(env, env.ids.employee.employee, "2026-09-14")).toMatchObject({
      status: "on_leave",
      markedBy: env.ids.hr.employee,
      markedOn: "2026-09-16",
    });

    await env.hr.mutation(api.hrAttendance.upsertManual, {
      employeeId: env.ids.employee.employee,
      date: "2026-09-14",
      status: "absent",
    });
    const row = await rowOf(env, env.ids.employee.employee, "2026-09-14");
    expect(row?.markedBy).toBeUndefined();
    expect(row?.markedOn).toBeUndefined();
    expect((await audit(env, "attendance.markLeave")).length).toBe(1);
  });
});
