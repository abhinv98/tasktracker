import { v } from "convex/values";
import { mutation, query, MutationCtx, QueryCtx } from "./_generated/server";
import { Doc } from "./_generated/dataModel";
import {
  logAudit,
  mayPayroll,
  payrollPeople,
  readSettings,
  refuseOwnPay,
  requirePayroll,
  requireViewer,
} from "./lib/hrms";
import { notify, notifyMany } from "./lib/hrNotify";
import { indiaDate, monthRange } from "./lib/hrDates";
import { SECTIONS, estimateTax, financialYearOf, inr, paySettings, round, structureForPeriod } from "./lib/hrPay";
import { activeStructure, declaredTds, markStale, openPeriod, payPerson } from "./hrPayroll";

/**
 * Investment declarations for the financial year, brought across from the
 * HRMS app. An employee declares and attaches proofs; a payroll person
 * verifies each section, never their own. A verified declaration sets the
 * person's TDS in the pay run (hrPayroll.generateRun). Payroll settings may
 * give a declaration window and a proof window; outside them amounts and
 * proofs cannot be changed.
 */

export { SECTIONS };

const PAYROLL_HREF = "/hrms/payroll";

/** The current Indian financial year, e.g. "2026-27". April to March, India's date. */
export const currentFinancialYear = () => financialYearOf(indiaDate().slice(0, 7));

async function windows(ctx: QueryCtx) {
  const s = (await readSettings(ctx))?.payroll;
  const today = indiaDate();
  const open = (opens?: string, closes?: string) =>
    (opens === undefined || today >= opens) && (closes === undefined || today <= closes);
  return {
    declarationOpensOn: s?.declarationOpensOn ?? null,
    declarationClosesOn: s?.declarationClosesOn ?? null,
    declarationOpen: open(s?.declarationOpensOn, s?.declarationClosesOn),
    proofOpensOn: s?.proofOpensOn ?? null,
    proofClosesOn: s?.proofClosesOn ?? null,
    proofOpen: open(s?.proofOpensOn, s?.proofClosesOn),
  };
}

async function withProofUrls(ctx: QueryCtx, declaration: Doc<"hrTaxDeclarations">) {
  const sections = await Promise.all(
    declaration.sections.map(async (s) => ({
      ...s,
      proofUrl: s.proofStorageId ? await ctx.storage.getUrl(s.proofStorageId) : null,
    })),
  );
  return { ...declaration, sections };
}

async function declarationOf(ctx: QueryCtx, employeeId: Doc<"employees">["_id"], financialYear: string) {
  return await ctx.db
    .query("hrTaxDeclarations")
    .withIndex("by_employee_year", (q) => q.eq("employeeId", employeeId).eq("financialYear", financialYear))
    .unique();
}

// ----------------------------------------------------------------- employee

export const mine = query({
  args: { financialYear: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const financialYear = args.financialYear ?? currentFinancialYear();
    const declaration = await declarationOf(ctx, viewer._id, financialYear);
    return {
      financialYear,
      sections: SECTIONS,
      windows: await windows(ctx),
      declaration: declaration ? await withProofUrls(ctx, declaration) : null,
    };
  },
});

export const generateProofUploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    await requireViewer(ctx);
    return await ctx.storage.generateUploadUrl();
  },
});

export const save = mutation({
  args: {
    financialYear: v.string(),
    regime: v.union(v.literal("old"), v.literal("new")),
    sections: v.array(
      v.object({
        code: v.string(),
        declared: v.number(),
        proofStorageId: v.optional(v.id("_storage")),
      }),
    ),
  },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    if (!/^\d{4}-\d{2}$/.test(args.financialYear)) throw new Error("Bad financial year.");
    const known = new Map(SECTIONS.map((s) => [s.code, s]));
    for (const s of args.sections) {
      if (!known.has(s.code)) throw new Error(`Unknown section ${s.code}.`);
      if (s.declared < 0 || !Number.isFinite(s.declared)) {
        throw new Error("Declared amounts must be zero or more.");
      }
    }

    const existing = await declarationOf(ctx, viewer._id, args.financialYear);
    if (existing?.status === "verified") {
      throw new Error("This declaration has been verified. Ask payroll to reopen it.");
    }

    const previous = new Map((existing?.sections ?? []).map((s) => [s.code, s]));
    const sections = args.sections
      .filter((s) => s.declared > 0 || s.proofStorageId)
      .map((s) => {
        const before = previous.get(s.code);
        const declared = Math.round(s.declared);
        const unchanged = before && before.declared === declared && before.proofStorageId === s.proofStorageId;
        return {
          code: s.code,
          label: known.get(s.code)!.label,
          declared,
          proofStorageId: s.proofStorageId,
          // A changed amount or proof needs payroll's eyes again.
          verified: unchanged ? before.verified : undefined,
        };
      });

    // What changed decides which window has to be open.
    const next = new Map(sections.map((s) => [s.code, s]));
    const codes = new Set([...previous.keys(), ...next.keys()]);
    const differs = (field: "declared" | "proofStorageId") =>
      [...codes].some((code) => previous.get(code)?.[field] !== next.get(code)?.[field]);
    const open = await windows(ctx);
    if (!open.declarationOpen && (differs("declared") || (existing ?? args).regime !== args.regime || !existing)) {
      throw new Error("The declaration window is closed. Amounts cannot be changed now.");
    }
    if (!open.proofOpen && differs("proofStorageId")) {
      throw new Error("The proof window is closed. Proofs cannot be changed now.");
    }

    let id = existing?._id;
    if (id) await ctx.db.patch(id, { regime: args.regime, sections, updatedAt: Date.now() });
    else {
      id = await ctx.db.insert("hrTaxDeclarations", {
        employeeId: viewer._id,
        financialYear: args.financialYear,
        regime: args.regime,
        sections,
        status: "draft",
        updatedAt: Date.now(),
      });
    }
    await logAudit(ctx, viewer, {
      action: "tax.saved",
      entityTable: "hrTaxDeclarations",
      entityId: id,
      employeeId: viewer._id,
      summary: `Saved ${args.financialYear} tax declaration (${args.regime} regime), ${inr(sections.reduce((s, x) => s + x.declared, 0))} declared`,
      before: existing && { regime: existing.regime, sections: existing.sections },
      after: { regime: args.regime, sections },
    });
    return id;
  },
});

export const submit = mutation({
  args: { financialYear: v.string() },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const declaration = await declarationOf(ctx, viewer._id, args.financialYear);
    if (!declaration) throw new Error("Save your declaration first.");
    if (declaration.status === "verified") throw new Error("Already verified.");
    const open = await windows(ctx);
    if (!open.declarationOpen && !open.proofOpen) throw new Error("The declaration window is closed.");
    await ctx.db.patch(declaration._id, {
      status: "submitted",
      submittedAt: Date.now(),
      updatedAt: Date.now(),
    });
    await logAudit(ctx, viewer, {
      action: "tax.submitted",
      entityTable: "hrTaxDeclarations",
      entityId: declaration._id,
      employeeId: viewer._id,
      summary: `Submitted ${args.financialYear} tax declaration (${declaration.regime} regime)`,
    });
    await notifyMany(ctx, (await payrollPeople(ctx)).map((e) => e._id), {
      kind: "tax.submitted",
      title: `${viewer.name} submitted a tax declaration`,
      body: `${args.financialYear} · ${declaration.regime} regime · ${declaration.sections.length} sections`,
      href: PAYROLL_HREF,
      actorId: viewer._id,
    });
  },
});

// ------------------------------------------------------------------ payroll

/** A declaration becoming verified, or no longer verified, changes the TDS of every draft month in its year (declaredTds). */
const markYearStale = (ctx: MutationCtx, financialYear: string) => markStale(ctx, (p) => financialYearOf(p) === financialYear);

export const listForYear = query({
  args: {
    financialYear: v.string(),
    status: v.optional(v.union(v.literal("draft"), v.literal("submitted"), v.literal("verified"))),
  },
  handler: async (ctx, args) => {
    await requirePayroll(ctx);
    const rows = args.status
      ? await ctx.db
          .query("hrTaxDeclarations")
          .withIndex("by_year_status", (q) => q.eq("financialYear", args.financialYear).eq("status", args.status!))
          .collect()
      : await ctx.db
          .query("hrTaxDeclarations")
          .withIndex("by_year_status", (q) => q.eq("financialYear", args.financialYear))
          .collect();
    const decorated = await Promise.all(
      rows.map(async (d) => {
        const { employeeName, employeeCode } = await payPerson(ctx, d.employeeId);
        return {
          ...(await withProofUrls(ctx, d)),
          employeeName,
          employeeCode,
          totalDeclared: d.sections.reduce((s, x) => s + x.declared, 0),
          verifiedCount: d.sections.filter((s) => s.verified).length,
        };
      }),
    );
    return decorated.sort((a, b) => (b.submittedAt ?? b.updatedAt) - (a.submittedAt ?? a.updatedAt));
  },
});

/** A payroll person marks sections as verified; once all are, the declaration is verified. Never their own. */
export const verify = mutation({
  args: {
    id: v.id("hrTaxDeclarations"),
    codes: v.array(v.string()),
    verified: v.boolean(),
  },
  handler: async (ctx, args) => {
    const viewer = await requirePayroll(ctx);
    const declaration = await ctx.db.get(args.id);
    if (!declaration) throw new Error("Declaration not found.");
    refuseOwnPay(viewer, declaration.employeeId, "verify your own declaration");
    if (declaration.status === "draft") throw new Error("This declaration is not submitted yet. It can be verified once the person submits it.");
    const codes = new Set(args.codes);
    const sections = declaration.sections.map((s) => (codes.has(s.code) ? { ...s, verified: args.verified } : s));
    // A declaration with no sections (the new regime, nothing claimed) has nothing to check one by one:
    // verifying it is the whole job, and anything else leaves it unverified.
    const allVerified = sections.length > 0 ? sections.every((s) => s.verified) : args.verified;
    const status = allVerified ? "verified" : declaration.status === "verified" ? "submitted" : declaration.status;
    if ((status === "verified") !== (declaration.status === "verified")) await markYearStale(ctx, declaration.financialYear);
    await ctx.db.patch(args.id, {
      sections,
      status,
      verifiedBy: allVerified ? viewer._id : undefined,
      verifiedAt: allVerified ? Date.now() : undefined,
      updatedAt: Date.now(),
    });
    await logAudit(ctx, viewer, {
      action: args.verified ? "tax.section.verified" : "tax.section.unverified",
      entityTable: "hrTaxDeclarations",
      entityId: args.id,
      employeeId: declaration.employeeId,
      summary: `${args.verified ? "Verified" : "Unverified"} ${args.codes.join(", ")} on the ${declaration.financialYear} declaration`,
    });
    if (allVerified && declaration.status !== "verified") {
      await notify(ctx, {
        recipientId: declaration.employeeId,
        kind: "tax.verified",
        title: `Your ${declaration.financialYear} tax declaration is verified`,
        href: PAYROLL_HREF,
        actorId: viewer._id,
      });
    }
  },
});

/** Reopen a verified declaration so the employee can amend it. Never your own. */
export const reopen = mutation({
  args: { id: v.id("hrTaxDeclarations") },
  handler: async (ctx, args) => {
    const viewer = await requirePayroll(ctx);
    const declaration = await ctx.db.get(args.id);
    if (!declaration) throw new Error("Declaration not found.");
    refuseOwnPay(viewer, declaration.employeeId, "reopen your own declaration");
    if (declaration.status === "verified") await markYearStale(ctx, declaration.financialYear);
    await ctx.db.patch(args.id, {
      status: "draft",
      verifiedBy: undefined,
      verifiedAt: undefined,
      updatedAt: Date.now(),
    });
    await logAudit(ctx, viewer, {
      action: "tax.reopened",
      entityTable: "hrTaxDeclarations",
      entityId: args.id,
      employeeId: declaration.employeeId,
      summary: `Reopened the ${declaration.financialYear} declaration`,
    });
  },
});

// ------------------------------------------------------------ TDS estimate

/**
 * A rough annual tax figure from the active salary structure and the
 * declaration (lib/hrPay estimateTax). An estimate, labelled as such on screen.
 * `monthlyTds` is that year's figure over 12 and `currentMonthlyTds` the
 * structure's; neither is always what a payslip takes. `next` is: the TDS the
 * pay run would put on the next month's payslip (generateRun's own rule), or
 * null when there is no salary for that month.
 */
export const estimateTds = query({
  args: {
    employeeId: v.id("employees"),
    financialYear: v.optional(v.string()),
    regime: v.optional(v.union(v.literal("old"), v.literal("new"))),
  },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    if (viewer._id !== args.employeeId && !mayPayroll(viewer.user)) {
      throw new Error("Only payroll people can see another employee's tax estimate.");
    }
    const financialYear = args.financialYear ?? currentFinancialYear();
    const structure = await activeStructure(ctx, args.employeeId);
    if (!structure) return null;
    const declaration = await declarationOf(ctx, args.employeeId, financialYear);

    const periodKey = await openPeriod(ctx);
    const paidOn = structureForPeriod(
      await ctx.db
        .query("hrSalaryStructures")
        .withIndex("by_employee", (q) => q.eq("employeeId", args.employeeId))
        .collect(),
      monthRange(Number(periodKey.slice(0, 4)), Number(periodKey.slice(5, 7))).end,
    );
    const fromDeclaration =
      paidOn &&
      (await declaredTds(ctx, args.employeeId, paidOn, periodKey, paySettings((await readSettings(ctx))?.payroll).tdsFromDeclarations));
    return {
      financialYear,
      ...estimateTax(structure, declaration?.sections ?? [], args.regime ?? declaration?.regime ?? "new"),
      currentMonthlyTds: structure.incomeTax,
      next: paidOn && { periodKey, tds: round(fromDeclaration ?? paidOn.incomeTax) },
      currency: structure.currency,
    };
  },
});
