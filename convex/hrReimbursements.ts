import { v } from "convex/values";
import { mutation, query, MutationCtx, QueryCtx } from "./_generated/server";
import { Doc, Id } from "./_generated/dataModel";
import {
  logAudit,
  mayPayroll,
  payrollPeople,
  requireViewer,
  staffLine,
  staffOne,
  type Viewer,
} from "./lib/hrms";
import { notify, notifyMany } from "./lib/hrNotify";
import { indiaDate } from "./lib/hrDates";
import { inr } from "./lib/hrPay";
import { payPerson } from "./hrPayroll";

/**
 * Expense claims, brought across from the HRMS app. The reporting manager or
 * a payroll person approves in one step, never the claimant. An approved
 * claim is paid with salary: the next pay run picks it up and marking that
 * run paid marks the claim paid (hrPayroll). There is no paying one by hand.
 */

export const CATEGORIES = ["travel", "meals", "software", "equipment", "other"] as const;

const UNDO_WINDOW_MS = 15 * 60_000;
const EXPENSES_HREF = "/hrms/expenses";

async function decorate(ctx: QueryCtx, claim: Doc<"hrReimbursements">) {
  const { employeeName, employeeCode } = await payPerson(ctx, claim.employeeId);
  return {
    ...claim,
    employeeName,
    employeeCode,
    deciderName: claim.decidedBy ? (await payPerson(ctx, claim.decidedBy)).employeeName : null,
    receiptUrl: claim.receiptStorageId ? await ctx.storage.getUrl(claim.receiptStorageId) : null,
    canUndo:
      (claim.status === "approved" || claim.status === "rejected") &&
      claim.decidedAt !== undefined &&
      Date.now() - claim.decidedAt < UNDO_WINDOW_MS,
  };
}

/** Claims the viewer may act on: payroll people see all, a reporting manager their reports'. */
async function scopedClaims(ctx: QueryCtx, viewer: Viewer, status?: Doc<"hrReimbursements">["status"]) {
  const all = status
    ? await ctx.db
        .query("hrReimbursements")
        .withIndex("by_status", (q) => q.eq("status", status))
        .collect()
    : await ctx.db.query("hrReimbursements").collect();
  if (mayPayroll(viewer.user)) return all;
  const reports = new Set((await staffLine(ctx)).filter((e) => e.managerId === viewer._id).map((e) => e._id));
  return all.filter((c) => reports.has(c.employeeId));
}

// ------------------------------------------------------------- employee side

export const generateReceiptUploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    await requireViewer(ctx);
    return await ctx.storage.generateUploadUrl();
  },
});

export const create = mutation({
  args: {
    category: v.string(),
    amount: v.number(),
    spentOn: v.string(),
    description: v.string(),
    receiptStorageId: v.optional(v.id("_storage")),
  },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    if (!(CATEGORIES as readonly string[]).includes(args.category)) {
      throw new Error("Pick a valid category.");
    }
    if (!(args.amount > 0)) throw new Error("Amount must be more than zero.");
    if (args.amount > 10_000_000) throw new Error("That amount looks wrong.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(args.spentOn)) {
      throw new Error("Enter the date the expense was made.");
    }
    if (args.spentOn > indiaDate()) throw new Error("The expense date cannot be in the future.");
    const description = args.description.trim();
    if (description.length < 3) throw new Error("Describe what the expense was for.");

    const id = await ctx.db.insert("hrReimbursements", {
      employeeId: viewer._id,
      category: args.category,
      amount: Math.round(args.amount * 100) / 100,
      currency: "INR",
      spentOn: args.spentOn,
      description,
      receiptStorageId: args.receiptStorageId,
      status: "pending",
      createdAt: Date.now(),
    });

    await logAudit(ctx, viewer, {
      action: "expense.requested",
      entityTable: "hrReimbursements",
      entityId: id,
      employeeId: viewer._id,
      summary: `Claimed ${inr(args.amount)} for ${args.category}`,
    });

    const recipients = (await payrollPeople(ctx)).map((e) => e._id);
    if (viewer.managerId) recipients.push(viewer.managerId);
    await notifyMany(ctx, recipients, {
      kind: "expense.requested",
      title: `${viewer.name} claimed ${inr(args.amount)}`,
      body: `${args.category} · ${description}`,
      href: EXPENSES_HREF,
      actorId: viewer._id,
    });
    return id;
  },
});

export const mine = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireViewer(ctx);
    const claims = await ctx.db
      .query("hrReimbursements")
      .withIndex("by_employee", (q) => q.eq("employeeId", viewer._id))
      .order("desc")
      .collect();
    // Undo is for whoever decides, never the claimant.
    return await Promise.all(claims.map(async (c) => ({ ...(await decorate(ctx, c)), canUndo: false })));
  },
});

/** The employee withdraws a claim that has not been decided yet. */
export const cancel = mutation({
  args: { id: v.id("hrReimbursements") },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const claim = await ctx.db.get(args.id);
    if (!claim) throw new Error("Claim not found.");
    if (claim.employeeId !== viewer._id && !mayPayroll(viewer.user)) {
      throw new Error("You can only withdraw your own claims.");
    }
    if (claim.status !== "pending") throw new Error("Only a pending claim can be withdrawn.");
    await ctx.db.delete(claim._id);
    await logAudit(ctx, viewer, {
      action: "expense.withdrawn",
      entityTable: "hrReimbursements",
      entityId: args.id,
      employeeId: claim.employeeId,
      summary: `Withdrew a ${inr(claim.amount)} ${claim.category} claim`,
      before: claim,
    });
  },
});

// ------------------------------------------------------------- approver side

/** Pending claims the viewer can decide: never their own. Plain helper for the Inbox. */
export async function pendingReimbursementsFor(ctx: QueryCtx, viewer: Viewer) {
  const claims = (await scopedClaims(ctx, viewer, "pending")).filter((c) => c.employeeId !== viewer._id);
  const rows = await Promise.all(claims.map((c) => decorate(ctx, c)));
  return rows.sort((a, b) => a.createdAt - b.createdAt);
}

export const pending = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireViewer(ctx);
    return await pendingReimbursementsFor(ctx, viewer);
  },
});

function requireQueue(viewer: Viewer, what: string) {
  if (viewer.role === "employee" && !mayPayroll(viewer.user)) {
    throw new Error(`Only reporting managers and payroll people can see ${what}.`);
  }
}

/** Every claim in the viewer's scope, optionally by status: the payroll queue. */
export const list = query({
  args: {
    status: v.optional(
      v.union(v.literal("pending"), v.literal("approved"), v.literal("rejected"), v.literal("paid")),
    ),
  },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    requireQueue(viewer, "the claims queue");
    const claims = await scopedClaims(ctx, viewer, args.status);
    const rows = await Promise.all(
      claims.map(async (c) => {
        const row = await decorate(ctx, c);
        const mayUndo = c.employeeId !== viewer._id && (c.decidedBy === viewer._id || mayPayroll(viewer.user));
        return { ...row, canUndo: row.canUndo && mayUndo };
      }),
    );
    return rows.sort((a, b) => b.createdAt - a.createdAt);
  },
});

/** Approved + paid spend for a month (by expense date), grouped by category. */
export const monthlyTotals = query({
  args: { periodKey: v.string() },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    requireQueue(viewer, "spend totals");
    const claims = (await scopedClaims(ctx, viewer)).filter(
      (c) => c.spentOn.startsWith(args.periodKey) && (c.status === "approved" || c.status === "paid"),
    );
    const byCategory = new Map<string, number>();
    for (const c of claims) byCategory.set(c.category, (byCategory.get(c.category) ?? 0) + c.amount);
    const items = CATEGORIES.map((category) => ({
      label: category,
      value: Math.round(byCategory.get(category) ?? 0),
    })).filter((i) => i.value > 0);
    return {
      items,
      total: Math.round(claims.reduce((s, c) => s + c.amount, 0)),
      count: claims.length,
    };
  },
});

/**
 * Approve or reject a claim. Exported as a plain helper so the Inbox can act
 * on a claim without going through the public mutation.
 */
export async function decideReimbursement(
  ctx: MutationCtx,
  viewer: Viewer,
  id: Id<"hrReimbursements">,
  approve: boolean,
  note?: string,
) {
  const claim = await ctx.db.get(id);
  if (!claim) throw new Error("Claim not found.");
  if (claim.status !== "pending") throw new Error("This claim has already been decided.");
  if (claim.employeeId === viewer._id) throw new Error("You cannot approve your own claim.");
  const employee = await staffOne(ctx, claim.employeeId);
  if (employee?.managerId !== viewer._id && !mayPayroll(viewer.user)) {
    throw new Error("Only the reporting manager or a payroll person can decide this.");
  }
  if (!approve && !note?.trim()) throw new Error("Add a short note so the person knows why.");

  const status = approve ? "approved" : "rejected";
  await ctx.db.patch(id, {
    status,
    decidedBy: viewer._id,
    decidedAt: Date.now(),
    decisionNote: note?.trim() || undefined,
  });
  await logAudit(ctx, viewer, {
    action: `expense.${status}`,
    entityTable: "hrReimbursements",
    entityId: id,
    employeeId: claim.employeeId,
    summary: `${approve ? "Approved" : "Rejected"} ${inr(claim.amount)} ${claim.category} claim for ${(await payPerson(ctx, claim.employeeId)).employeeName}`,
    before: { status: "pending" },
    after: { status, decisionNote: note },
  });
  await notify(ctx, {
    recipientId: claim.employeeId,
    kind: "expense.decided",
    title: `Your ${inr(claim.amount)} claim was ${status}`,
    body: note?.trim() || claim.description,
    href: EXPENSES_HREF,
    actorId: viewer._id,
  });
  return status;
}

export const decide = mutation({
  args: {
    id: v.id("hrReimbursements"),
    approve: v.boolean(),
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    return await decideReimbursement(ctx, viewer, args.id, args.approve, args.note);
  },
});

/** Reverse a decision made in the last 15 minutes. Not once the claim sits in a locked pay run. */
export const undoDecision = mutation({
  args: { id: v.id("hrReimbursements") },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const claim = await ctx.db.get(args.id);
    if (!claim) throw new Error("Claim not found.");
    if (claim.status !== "approved" && claim.status !== "rejected") {
      throw new Error("Only a decided, unpaid claim can be undone.");
    }
    if (claim.employeeId === viewer._id) throw new Error("You cannot reopen your own claim.");
    if (claim.decidedBy !== viewer._id && !mayPayroll(viewer.user)) {
      throw new Error("Only the approver or a payroll person can undo this.");
    }
    if (!claim.decidedAt || Date.now() - claim.decidedAt > UNDO_WINDOW_MS) {
      throw new Error("The undo window has passed.");
    }
    const run = claim.paidInRunId ? await ctx.db.get(claim.paidInRunId) : null;
    if (run && run.status !== "draft") {
      throw new Error(`This claim is in the approved payroll for ${run.periodKey} and will be paid with it.`);
    }
    const previous = claim.status;
    // A draft run that already counted it must be generated again: approving
    // that run checks its claims and says so (hrPayroll.setRunStatus).
    await ctx.db.patch(args.id, {
      status: "pending",
      decidedBy: undefined,
      decidedAt: undefined,
      decisionNote: undefined,
      paidInRunId: undefined,
    });
    await logAudit(ctx, viewer, {
      action: "expense.undo",
      entityTable: "hrReimbursements",
      entityId: args.id,
      employeeId: claim.employeeId,
      summary: `Reopened a ${previous} ${inr(claim.amount)} claim`,
      before: { status: previous },
      after: { status: "pending" },
    });
  },
});
