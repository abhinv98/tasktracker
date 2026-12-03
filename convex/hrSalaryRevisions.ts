import { v } from "convex/values";
import { mutation, query, MutationCtx, QueryCtx } from "./_generated/server";
import { Doc } from "./_generated/dataModel";
import {
  logAudit,
  mayPayroll,
  nameOf,
  refuseOwnPay,
  requirePayroll,
  requireViewer,
  staffLine,
  staffOne,
} from "./lib/hrms";
import { hrmsRoleOf } from "./lib/hrmsRole";
import { notify, notifyMany } from "./lib/hrNotify";
import { salaryParts } from "./lib/hrValidators";
import { LABEL, arrears, inr, monthlyGross, nextPeriod } from "./lib/hrPay";
import { activeStructure, applyStructure, checkSalary, payPerson } from "./hrPayroll";

/**
 * Salary revisions. A payroll person proposes a new salary for someone else;
 * a super admin approves or rejects it, and nobody decides their own. An
 * approved revision becomes the person's structure from its date. When that
 * date reaches into months whose payroll is already locked, the difference
 * for those months is added to the next month as "Arrears".
 */

type Ctx = QueryCtx | MutationCtx;
const REVISIONS_HREF = "/hrms/payroll?tab=revisions";

async function decorate(ctx: Ctx, revision: Doc<"hrSalaryRevisions">) {
  const { employeeName, employeeCode, designation } = await payPerson(ctx, revision.employeeId);
  const current = await activeStructure(ctx, revision.employeeId);
  return {
    ...revision,
    employeeName,
    employeeCode,
    designation,
    proposedByName: (await payPerson(ctx, revision.proposedBy)).employeeName,
    decidedByName: revision.decidedBy ? (await payPerson(ctx, revision.decidedBy)).employeeName : null,
    monthlyGross: monthlyGross(revision),
    /** What they are on now, to show the change. For a decided revision this is today's, not the old one. */
    current: current && { ctcAnnual: current.ctcAnnual, monthlyGross: monthlyGross(current), effectiveFrom: current.effectiveFrom },
  };
}

const byNewest = <T extends { createdAt: number }>(rows: T[]) => rows.sort((a, b) => b.createdAt - a.createdAt);

export const propose = mutation({
  args: {
    employeeId: v.id("employees"),
    ...salaryParts,
    effectiveFrom: v.string(),
    reason: v.string(),
  },
  handler: async (ctx, args) => {
    const viewer = await requirePayroll(ctx);
    refuseOwnPay(viewer, args.employeeId, "revise your own salary");
    const employee = await staffOne(ctx, args.employeeId);
    if (!employee) throw new Error("Employee not found.");
    if (employee.employmentType === "partner") throw new Error("A partner is not on the payroll, so has no salary here.");
    checkSalary(args);
    const reason = args.reason.trim();
    if (reason.length < 3) throw new Error("Say why the salary is changing.");
    const waiting = await ctx.db
      .query("hrSalaryRevisions")
      .withIndex("by_employee", (q) => q.eq("employeeId", args.employeeId))
      .collect();
    if (waiting.some((r) => r.status === "pending")) {
      throw new Error("A revision for this person is already waiting for approval.");
    }

    const id = await ctx.db.insert("hrSalaryRevisions", {
      ...args,
      reason,
      status: "pending",
      proposedBy: viewer._id,
      createdAt: Date.now(),
    });
    await logAudit(ctx, viewer, {
      action: "salary.revision.proposed",
      entityTable: "hrSalaryRevisions",
      entityId: id,
      employeeId: args.employeeId,
      summary: `Proposed a CTC of ${inr(args.ctcAnnual)} for ${nameOf(employee.user)} from ${args.effectiveFrom}`,
      after: args,
    });
    const superAdmins = (await staffLine(ctx)).filter((e) => hrmsRoleOf(e.user, false) === "admin");
    await notifyMany(ctx, superAdmins.map((e) => e._id), {
      kind: "salary.revision.proposed",
      title: `Salary revision for ${nameOf(employee.user)} to approve`,
      body: reason,
      href: REVISIONS_HREF,
      actorId: viewer._id,
    });
    return id;
  },
});

/** Back pay for the locked months the revision reaches into, as an adjustment in the month after the last locked one. */
async function addArrears(
  ctx: MutationCtx,
  revision: Doc<"hrSalaryRevisions">,
  previous: Doc<"hrSalaryStructures"> | null,
  createdBy: Doc<"hrSalaryRevisions">["proposedBy"],
) {
  // An approved run is as locked as a paid one: its payslip will not be worked out again.
  const locked = (await ctx.db.query("hrPayrollRuns").collect()).filter((r) => r.status !== "draft");
  if (!previous || locked.length === 0) return undefined;
  let months = 0;
  for (const run of locked) {
    if (run.periodKey < revision.effectiveFrom.slice(0, 7)) continue;
    const slip = await ctx.db
      .query("hrPayslips")
      .withIndex("by_employee_and_period", (q) => q.eq("employeeId", revision.employeeId).eq("periodKey", run.periodKey))
      .first();
    if (slip) months += 1;
  }
  const amount = arrears(monthlyGross(previous), monthlyGross(revision), months);
  if (amount <= 0) return undefined;
  const periodKey = nextPeriod(locked.map((r) => r.periodKey).sort().at(-1)!);
  await ctx.db.insert("hrPayrollAdjustments", {
    employeeId: revision.employeeId,
    periodKey,
    kind: "earning",
    label: LABEL.arrears,
    amount,
    note: `Salary revision from ${revision.effectiveFrom}: ${months} ${months === 1 ? "month" : "months"} already paid`,
    createdBy,
    createdAt: Date.now(),
  });
  return { periodKey, months, amount };
}

/** A super admin approves or rejects. Never for their own salary. */
export const decide = mutation({
  args: { id: v.id("hrSalaryRevisions"), approve: v.boolean(), note: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    if (viewer.role !== "admin") throw new Error("Only a super admin can approve a salary revision.");
    const revision = await ctx.db.get(args.id);
    if (!revision) throw new Error("Revision not found.");
    if (revision.status !== "pending") throw new Error("This revision has already been decided.");
    refuseOwnPay(viewer, revision.employeeId, "approve your own salary revision");
    const note = args.note?.trim() || undefined;
    if (!args.approve && !note) throw new Error("Add a short note so payroll knows why.");
    const { employeeName } = await payPerson(ctx, revision.employeeId);

    let owed: Awaited<ReturnType<typeof addArrears>>;
    if (args.approve) {
      const previous = await activeStructure(ctx, revision.employeeId);
      const { ctcAnnual, basic, hra, conveyance, specialAllowance, pfEmployee, pfEmployer, professionalTax, incomeTax } = revision;
      await applyStructure(
        ctx,
        viewer,
        {
          employeeId: revision.employeeId,
          effectiveFrom: revision.effectiveFrom,
          currency: previous?.currency ?? "INR",
          ctcAnnual,
          basic,
          hra,
          conveyance,
          specialAllowance,
          pfEmployee,
          pfEmployer,
          professionalTax,
          incomeTax,
        },
        `Salary revised for ${employeeName} from ${revision.effectiveFrom}`,
      );
      owed = await addArrears(ctx, revision, previous, viewer._id);
    }

    const status = args.approve ? ("approved" as const) : ("rejected" as const);
    await ctx.db.patch(args.id, {
      status,
      decidedBy: viewer._id,
      decidedAt: Date.now(),
      decisionNote: note,
      arrears: owed,
    });
    await logAudit(ctx, viewer, {
      action: `salary.revision.${status}`,
      entityTable: "hrSalaryRevisions",
      entityId: args.id,
      employeeId: revision.employeeId,
      summary: `${args.approve ? "Approved" : "Rejected"} the salary revision for ${employeeName}${owed ? `, with ${inr(owed.amount)} arrears in ${owed.periodKey}` : ""}`,
      before: { status: "pending" },
      after: { status, note, arrears: owed },
    });
    await notify(ctx, {
      recipientId: revision.proposedBy,
      kind: "salary.revision.decided",
      title: `The salary revision for ${employeeName} was ${status}`,
      body: note,
      href: REVISIONS_HREF,
      actorId: viewer._id,
    });
    if (args.approve) {
      await notify(ctx, {
        recipientId: revision.employeeId,
        kind: "salary.revised",
        title: `Your salary is revised from ${revision.effectiveFrom}`,
        href: "/hrms/payroll",
        actorId: viewer._id,
      });
    }
    return status;
  },
});

/** Payroll takes back a proposal nobody has decided yet. */
export const cancel = mutation({
  args: { id: v.id("hrSalaryRevisions") },
  handler: async (ctx, args) => {
    const viewer = await requirePayroll(ctx);
    const revision = await ctx.db.get(args.id);
    if (!revision) throw new Error("Revision not found.");
    if (revision.status !== "pending") throw new Error("Only a pending revision can be cancelled.");
    refuseOwnPay(viewer, revision.employeeId, "cancel a revision of your own salary");
    await ctx.db.patch(args.id, { status: "cancelled", decidedBy: viewer._id, decidedAt: Date.now() });
    await logAudit(ctx, viewer, {
      action: "salary.revision.cancelled",
      entityTable: "hrSalaryRevisions",
      entityId: args.id,
      employeeId: revision.employeeId,
      summary: `Cancelled the salary revision for ${(await payPerson(ctx, revision.employeeId)).employeeName}`,
      before: { status: "pending" },
      after: { status: "cancelled" },
    });
  },
});

/** Proposals waiting for a super admin. Payroll people. */
export const pending = query({
  args: {},
  handler: async (ctx) => {
    await requirePayroll(ctx);
    const rows = await ctx.db
      .query("hrSalaryRevisions")
      .withIndex("by_status", (q) => q.eq("status", "pending"))
      .collect();
    return byNewest(await Promise.all(rows.map((r) => decorate(ctx, r))));
  },
});

/**
 * One person's revisions. Payroll people see every one; the person themselves
 * sees the approved ones only, so a proposal that was turned down or is still
 * being weighed stays with payroll, and without payroll's own words: the
 * reason, the decision note and who proposed it.
 */
async function revisionsOf(ctx: QueryCtx, employeeId: Doc<"hrSalaryRevisions">["employeeId"], everything: boolean) {
  const rows = await ctx.db
    .query("hrSalaryRevisions")
    .withIndex("by_employee", (q) => q.eq("employeeId", employeeId))
    .collect();
  const shown = rows.filter((r) => everything || r.status === "approved");
  const decorated = byNewest(await Promise.all(shown.map((r) => decorate(ctx, r))));
  // Undefined fields are not sent at all.
  return decorated.map((r) =>
    everything ? r : { ...r, reason: undefined, decisionNote: undefined, proposedBy: undefined, proposedByName: undefined },
  );
}

export const history = query({
  args: { employeeId: v.id("employees") },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    if (viewer._id !== args.employeeId && !mayPayroll(viewer.user)) {
      throw new Error("Only payroll people can view another employee's salary.");
    }
    return await revisionsOf(ctx, args.employeeId, viewer._id !== args.employeeId);
  },
});

export const mine = query({
  args: {},
  handler: async (ctx) => await revisionsOf(ctx, (await requireViewer(ctx))._id, false),
});
