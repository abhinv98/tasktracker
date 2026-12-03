import { v } from "convex/values";
import { mutation, query, MutationCtx, QueryCtx } from "./_generated/server";
import { Doc, Id } from "./_generated/dataModel";
import {
  logAudit,
  mayPayroll,
  refuseOwnPay,
  requirePayroll,
  requireViewer,
  staffLine,
  staffOne,
  type Viewer,
} from "./lib/hrms";
import { hrmsRoleOf } from "./lib/hrmsRole";
import { notify, notifyMany } from "./lib/hrNotify";
import { inr, round } from "./lib/hrPay";
import { isPeriodKey } from "./lib/hrDates";
import { loanHolds, loanRepaid, markStale, payPerson } from "./hrPayroll";

/**
 * Loans and salary advances. An employee asks for one, or a payroll person
 * sets one up for them; either way a super admin approves it, and never their
 * own. An active loan is recovered by the pay run (hrPayroll.generateRun): an
 * instalment a month, the whole balance in someone's last month. What is
 * still owed is the principal less what PAID runs took; the run that takes the
 * last of it closes the loan.
 */

type Ctx = QueryCtx | MutationCtx;
const LOANS_HREF = "/hrms/payroll?tab=loans";

const loanFields = {
  kind: v.union(v.literal("loan"), v.literal("advance")),
  principal: v.number(),
  instalment: v.number(),
  startPeriod: v.string(),
  reason: v.string(),
};

const word = (loan: { kind: "loan" | "advance" }) => (loan.kind === "advance" ? "salary advance" : "loan");

function clean(args: { principal: number; instalment: number; startPeriod: string; reason: string }) {
  if (!(args.principal > 0) || !Number.isFinite(args.principal)) throw new Error("The amount must be more than zero.");
  if (!(args.instalment > 0) || args.instalment > args.principal) {
    throw new Error("The monthly instalment must be more than zero and no more than the amount.");
  }
  if (!isPeriodKey(args.startPeriod)) throw new Error("Give the first month of recovery as YYYY-MM.");
  const reason = args.reason.trim();
  if (reason.length < 3) throw new Error("Say what it is for.");
  return { principal: round(args.principal), instalment: round(args.instalment), startPeriod: args.startPeriod, reason };
}

/** What is still owed: nothing once closed or rejected, else the principal less what paid runs took. */
async function balance(ctx: Ctx, loan: Doc<"hrLoans">) {
  const repaid = await loanRepaid(ctx, loan._id);
  const over = loan.status === "closed" || loan.status === "rejected";
  return { repaid, outstanding: over ? 0 : round(loan.principal - repaid) };
}

async function decorate(ctx: Ctx, loan: Doc<"hrLoans">) {
  const { employeeName, employeeCode } = await payPerson(ctx, loan.employeeId);
  return {
    ...loan,
    ...(await balance(ctx, loan)),
    employeeName,
    employeeCode,
    requestedByName: (await payPerson(ctx, loan.requestedBy)).employeeName,
    decidedByName: loan.decidedBy ? (await payPerson(ctx, loan.decidedBy)).employeeName : null,
  };
}

/**
 * A loan starting, pausing, resuming or closing changes what generateRun takes
 * for it: in every month from its first one, and in the person's last month
 * whatever its state. Drafts for those months are generated again.
 */
async function markLoanStale(ctx: MutationCtx, loan: Doc<"hrLoans">) {
  const lastMonth = (await ctx.db.get(loan.employeeId))?.exitDate?.slice(0, 7);
  await markStale(ctx, (p) => p >= loan.startPeriod || p === lastMonth);
}

async function superAdmins(ctx: Ctx) {
  return (await staffLine(ctx)).filter((e) => hrmsRoleOf(e.user, false) === "admin").map((e) => e._id);
}

async function open(
  ctx: MutationCtx,
  viewer: Viewer,
  employeeId: Id<"employees">,
  args: Parameters<typeof clean>[0] & { kind: "loan" | "advance" },
) {
  const fields = clean(args);
  const id = await ctx.db.insert("hrLoans", {
    employeeId,
    kind: args.kind,
    ...fields,
    status: "pending",
    requestedBy: viewer._id,
    createdAt: Date.now(),
  });
  const { employeeName } = await payPerson(ctx, employeeId);
  await logAudit(ctx, viewer, {
    action: "loan.requested",
    entityTable: "hrLoans",
    entityId: id,
    employeeId,
    summary: `${viewer._id === employeeId ? "Asked for" : `Set up for ${employeeName}`} a ${word(args)} of ${inr(fields.principal)}, ${inr(fields.instalment)} a month from ${fields.startPeriod}`,
    after: { kind: args.kind, ...fields },
  });
  await notifyMany(ctx, await superAdmins(ctx), {
    kind: "loan.requested",
    title: `${employeeName}: ${word(args)} of ${inr(fields.principal)} to approve`,
    body: fields.reason,
    href: LOANS_HREF,
    actorId: viewer._id,
  });
  return id;
}

/** Ask for a loan or an advance for yourself. A super admin decides. */
export const request = mutation({
  args: loanFields,
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    return await open(ctx, viewer, viewer._id, args);
  },
});

/** A payroll person sets one up for somebody else. Still waits for a super admin. */
export const create = mutation({
  args: { employeeId: v.id("employees"), ...loanFields },
  handler: async (ctx, { employeeId, ...args }) => {
    const viewer = await requirePayroll(ctx);
    refuseOwnPay(viewer, employeeId, "set up your own loan here");
    if (!(await staffOne(ctx, employeeId))) throw new Error("Employee not found.");
    return await open(ctx, viewer, employeeId, args);
  },
});

/** A super admin approves (it starts being recovered) or rejects. Never their own. */
export const decide = mutation({
  args: { id: v.id("hrLoans"), approve: v.boolean(), note: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    if (viewer.role !== "admin") throw new Error("Only a super admin can approve a loan.");
    const loan = await ctx.db.get(args.id);
    if (!loan) throw new Error("Loan not found.");
    if (loan.status !== "pending") throw new Error("This request has already been decided.");
    refuseOwnPay(viewer, loan.employeeId, "approve your own loan");
    const note = args.note?.trim() || undefined;
    if (!args.approve && !note) throw new Error("Add a short note so the person knows why.");

    const status = args.approve ? ("active" as const) : ("rejected" as const);
    await ctx.db.patch(args.id, { status, decidedBy: viewer._id, decidedAt: Date.now(), note });
    if (args.approve) await markLoanStale(ctx, loan);
    await logAudit(ctx, viewer, {
      action: `loan.${args.approve ? "approved" : "rejected"}`,
      entityTable: "hrLoans",
      entityId: args.id,
      employeeId: loan.employeeId,
      summary: `${args.approve ? "Approved" : "Rejected"} a ${word(loan)} of ${inr(loan.principal)} for ${(await payPerson(ctx, loan.employeeId)).employeeName}`,
      before: { status: "pending" },
      after: { status, note },
    });
    await notify(ctx, {
      recipientId: loan.employeeId,
      kind: "loan.decided",
      title: `Your ${word(loan)} of ${inr(loan.principal)} was ${args.approve ? "approved" : "rejected"}`,
      body: note ?? (args.approve ? `${inr(loan.instalment)} a month comes off your pay from ${loan.startPeriod}.` : undefined),
      href: LOANS_HREF,
      actorId: viewer._id,
    });
    return status;
  },
});

/** A payroll person changing a running loan: never their own. */
async function running(ctx: MutationCtx, id: Id<"hrLoans">, what: string) {
  const viewer = await requirePayroll(ctx);
  const loan = await ctx.db.get(id);
  if (!loan) throw new Error("Loan not found.");
  refuseOwnPay(viewer, loan.employeeId, `${what} your own loan`);
  return { viewer, loan };
}

async function setStatus(ctx: MutationCtx, viewer: Viewer, loan: Doc<"hrLoans">, status: "active" | "paused", summary: string) {
  await ctx.db.patch(loan._id, { status });
  await markLoanStale(ctx, loan);
  await logAudit(ctx, viewer, {
    action: `loan.${status === "paused" ? "paused" : "resumed"}`,
    entityTable: "hrLoans",
    entityId: loan._id,
    employeeId: loan.employeeId,
    summary: `${summary} a ${word(loan)} of ${inr(loan.principal)} for ${(await payPerson(ctx, loan.employeeId)).employeeName}`,
    before: { status: loan.status },
    after: { status },
  });
}

/** Stop recovering for now. A draft run already generated has to be generated again before it is approved. */
export const pause = mutation({
  args: { id: v.id("hrLoans") },
  handler: async (ctx, args) => {
    const { viewer, loan } = await running(ctx, args.id, "pause");
    if (loan.status !== "active") throw new Error("Only an active loan can be paused.");
    await setStatus(ctx, viewer, loan, "paused", "Paused");
  },
});

export const resume = mutation({
  args: { id: v.id("hrLoans") },
  handler: async (ctx, args) => {
    const { viewer, loan } = await running(ctx, args.id, "resume");
    if (loan.status !== "paused") throw new Error("Only a paused loan can be resumed.");
    await setStatus(ctx, viewer, loan, "active", "Resumed");
  },
});

/**
 * Close a loan by hand. `settlementAmount` is what the person paid back
 * outside payroll, from zero up to what is owed. Any payroll person closes
 * one settled in full; for less, the rest is written off, and that is a
 * super admin's to do. Never your own.
 */
export const close = mutation({
  args: { id: v.id("hrLoans"), settlementAmount: v.number(), note: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const { viewer, loan } = await running(ctx, args.id, "close");
    if (loan.status !== "active" && loan.status !== "paused") throw new Error("Only a running loan can be closed.");
    if ((await loanHolds(ctx)).get(loan._id)?.locked) {
      throw new Error("An approved pay run is about to take an instalment of this loan. Mark that run paid first.");
    }
    const { outstanding } = await balance(ctx, loan);
    if (!(args.settlementAmount >= 0) || args.settlementAmount > outstanding) {
      throw new Error(`The settlement must be between zero and the ${inr(outstanding)} still owed.`);
    }
    const settledAmount = round(args.settlementAmount);
    if (settledAmount < outstanding && viewer.role !== "admin") {
      throw new Error(`Only a super admin can close it for less than the ${inr(outstanding)} still owed.`);
    }
    const note = args.note?.trim() || loan.note;
    await ctx.db.patch(loan._id, { status: "closed", settledAmount, closedAt: Date.now(), note });
    await markLoanStale(ctx, loan);
    await logAudit(ctx, viewer, {
      action: "loan.closed",
      entityTable: "hrLoans",
      entityId: loan._id,
      employeeId: loan.employeeId,
      summary: `Closed a ${word(loan)} for ${(await payPerson(ctx, loan.employeeId)).employeeName}: ${inr(settledAmount)} settled of ${inr(outstanding)} owed`,
      before: { status: loan.status, outstanding },
      after: { status: "closed", settledAmount },
    });
    await notify(ctx, {
      recipientId: loan.employeeId,
      kind: "loan.closed",
      title: `Your ${word(loan)} of ${inr(loan.principal)} is closed`,
      href: LOANS_HREF,
      actorId: viewer._id,
    });
  },
});

const byNewest = <T extends { createdAt: number }>(rows: T[]) => rows.sort((a, b) => b.createdAt - a.createdAt);

/** Every loan with what is still owed. Payroll people. */
export const all = query({
  args: {},
  handler: async (ctx) => {
    await requirePayroll(ctx);
    const loans = await ctx.db.query("hrLoans").collect();
    return byNewest(await Promise.all(loans.map((l) => decorate(ctx, l))));
  },
});

async function loansOf(ctx: QueryCtx, employeeId: Id<"employees">) {
  const loans = await ctx.db
    .query("hrLoans")
    .withIndex("by_employee", (q) => q.eq("employeeId", employeeId))
    .collect();
  return byNewest(await Promise.all(loans.map((l) => decorate(ctx, l))));
}

export const mine = query({
  args: {},
  handler: async (ctx) => await loansOf(ctx, (await requireViewer(ctx))._id),
});

/** One person's loans: payroll people, and the person themselves. */
export const forEmployee = query({
  args: { employeeId: v.id("employees") },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    if (viewer._id !== args.employeeId && !mayPayroll(viewer.user)) {
      throw new Error("Only payroll people can view another employee's loans.");
    }
    return await loansOf(ctx, args.employeeId);
  },
});
