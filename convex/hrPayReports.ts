import { v } from "convex/values";
import { query, QueryCtx } from "./_generated/server";
import { requirePayroll, staffLine } from "./lib/hrms";
import { LABEL, monthlyGross, periodsOfFinancialYear, pick, round } from "./lib/hrPay";
import { isDateKey } from "./lib/hrDates";
import { activeStructure, loanRepaid, payPerson, runFor, slipsOf } from "./hrPayroll";

/**
 * Payroll reports, for payroll people only. Each returns a header, plain rows
 * and a totals row the screen can show and download as CSV. Every number is
 * read off the payslips, so a report always agrees with them.
 */

type Cell = string | number;

/** "Total" under the first column, a sum under every column after the first `labels`. */
function totalsRow(rows: Cell[][], labels: number, width: number): Cell[] {
  return Array.from({ length: width }, (_, i) =>
    i === 0 ? "Total" : i < labels ? "" : round(rows.reduce((s, r) => s + (r[i] as number), 0)),
  );
}

const report = (filename: string, header: string[], rows: Cell[][], labels: number) => ({
  filename,
  header,
  rows,
  totals: totalsRow(rows, labels, header.length),
});

const sumLines = (lines: { amount: number }[] | undefined) => round((lines ?? []).reduce((s, l) => s + l.amount, 0));

/** The period's run and its payslips, whatever state the run is in. */
async function periodSlips(ctx: QueryCtx, periodKey: string) {
  const run = await runFor(ctx, periodKey);
  return { runStatus: run?.status ?? null, slips: run ? await slipsOf(ctx, run._id) : [] };
}

/** Everyone's payslip for a month, line by line. */
export const payRegister = query({
  args: { periodKey: v.string() },
  handler: async (ctx, args) => {
    await requirePayroll(ctx);
    const { runStatus, slips } = await periodSlips(ctx, args.periodKey);
    const labels = (key: "earnings" | "deductions") =>
      Array.from(new Set(slips.flatMap(({ slip }) => slip[key].map((l) => l.label))));
    const earningLabels = labels("earnings");
    const deductionLabels = labels("deductions");
    const rows = slips.map(({ slip }): Cell[] => [
      slip.employeeCode,
      slip.employeeName,
      slip.designation,
      slip.departmentName ?? "",
      slip.workingDays,
      slip.paidDays,
      slip.lopDays,
      ...earningLabels.map((label) => pick(slip.earnings, label)),
      slip.gross,
      ...deductionLabels.map((label) => pick(slip.deductions, label)),
      slip.totalDeductions,
      slip.net,
      sumLines(slip.employerContributions),
    ]);
    const header = [
      "Employee code",
      "Name",
      "Designation",
      "Department",
      "Pay-day base",
      "Paid days",
      "LOP days",
      ...earningLabels,
      "Gross",
      ...deductionLabels,
      "Total deductions",
      "Net",
      "Employer contributions",
    ];
    return { runStatus, ...report(`pay-register-${args.periodKey}.csv`, header, rows, 7) };
  },
});

/** A month's pay by department. */
export const byDepartment = query({
  args: { periodKey: v.string() },
  handler: async (ctx, args) => {
    await requirePayroll(ctx);
    const { runStatus, slips } = await periodSlips(ctx, args.periodKey);
    const groups = new Map<string, number[]>();
    for (const { slip } of slips) {
      const g = groups.get(slip.departmentName ?? "No department") ?? [0, 0, 0, 0, 0];
      const add = [1, slip.gross, slip.totalDeductions, slip.net, sumLines(slip.employerContributions)];
      groups.set(slip.departmentName ?? "No department", g.map((n, i) => round(n + add[i])));
    }
    const rows = [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([name, sums]): Cell[] => [name, ...sums]);
    const header = ["Department", "People", "Gross", "Deductions", "Net", "Employer contributions"];
    return { runStatus, ...report(`pay-by-department-${args.periodKey}.csv`, header, rows, 1) };
  },
});

/** PF, ESI, professional tax and TDS for a month, per person: what goes to each authority. */
export const statutory = query({
  args: { periodKey: v.string() },
  handler: async (ctx, args) => {
    await requirePayroll(ctx);
    const { runStatus, slips } = await periodSlips(ctx, args.periodKey);
    const rows = slips.map(({ slip, row }): Cell[] => [
      slip.employeeCode,
      slip.employeeName,
      row?.panNumber ?? "",
      pick(slip.deductions, LABEL.pf),
      pick(slip.employerContributions, LABEL.pfEmployer),
      pick(slip.deductions, LABEL.esi),
      pick(slip.employerContributions, LABEL.esiEmployer),
      pick(slip.deductions, LABEL.pt),
      pick(slip.deductions, LABEL.tds),
    ]);
    const header = ["Employee code", "Name", "PAN", "PF employee", "PF employer", "ESI employee", "ESI employer", "Professional tax", "TDS"];
    return { runStatus, ...report(`statutory-${args.periodKey}.csv`, header, rows, 3) };
  },
});

/** Approved and paid expense claims by the date the money was spent. */
export const reimbursements = query({
  args: { from: v.string(), to: v.string() },
  handler: async (ctx, args) => {
    await requirePayroll(ctx);
    if (!isDateKey(args.from) || !isDateKey(args.to)) throw new Error("Give both dates as YYYY-MM-DD.");
    const claims = (await ctx.db.query("hrReimbursements").collect())
      .filter((c) => (c.status === "approved" || c.status === "paid") && c.spentOn >= args.from && c.spentOn <= args.to)
      .sort((a, b) => a.spentOn.localeCompare(b.spentOn));
    const rows = await Promise.all(
      claims.map(async (c): Promise<Cell[]> => {
        const { employeeName, employeeCode } = await payPerson(ctx, c.employeeId);
        const run = c.paidInRunId ? await ctx.db.get(c.paidInRunId) : null;
        return [employeeCode, employeeName, c.spentOn, c.category, c.description, c.status, run?.periodKey ?? "", c.amount];
      }),
    );
    const header = ["Employee code", "Name", "Spent on", "Category", "Description", "Status", "Payroll month", "Amount"];
    return report(`reimbursements-${args.from}-to-${args.to}.csv`, header, rows, 7);
  },
});

/** Loans and advances still being recovered. */
export const loansOutstanding = query({
  args: {},
  handler: async (ctx) => {
    await requirePayroll(ctx);
    const loans = (await ctx.db.query("hrLoans").collect()).filter((l) => l.status === "active" || l.status === "paused");
    const rows = await Promise.all(
      loans.map(async (l): Promise<Cell[]> => {
        const { employeeName, employeeCode } = await payPerson(ctx, l.employeeId);
        const repaid = await loanRepaid(ctx, l._id);
        return [employeeCode, employeeName, l.kind, l.status, l.startPeriod, l.principal, l.instalment, repaid, round(l.principal - repaid)];
      }),
    );
    rows.sort((a, b) => String(a[1]).localeCompare(String(b[1])));
    const header = ["Employee code", "Name", "Kind", "Status", "First month", "Principal", "Instalment", "Repaid", "Outstanding"];
    return report("loans-outstanding.csv", header, rows, 5);
  },
});

/** What each person was paid over a financial year, from the runs marked paid. */
export const yearToDate = query({
  args: { financialYear: v.string() },
  handler: async (ctx, args) => {
    await requirePayroll(ctx);
    if (!/^\d{4}-\d{2}$/.test(args.financialYear)) throw new Error("Bad financial year.");
    const people = new Map<string, { code: string; name: string; sums: number[] }>();
    for (const periodKey of periodsOfFinancialYear(args.financialYear)) {
      const { runStatus, slips } = await periodSlips(ctx, periodKey);
      if (runStatus !== "paid") continue;
      for (const { slip } of slips) {
        const p = people.get(slip.employeeId) ?? { code: slip.employeeCode, name: slip.employeeName, sums: Array(10).fill(0) };
        const statutoryLines = [LABEL.pf, LABEL.esi, LABEL.pt, LABEL.tds].map((label) => pick(slip.deductions, label));
        const add = [
          1,
          slip.gross,
          ...statutoryLines,
          round(slip.totalDeductions - statutoryLines.reduce((s, n) => s + n, 0)),
          slip.totalDeductions,
          slip.net,
          sumLines(slip.employerContributions),
        ];
        people.set(slip.employeeId, { ...p, sums: p.sums.map((n, i) => round(n + add[i])) });
      }
    }
    const rows = [...people.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((p): Cell[] => [p.code, p.name, ...p.sums]);
    const header = [
      "Employee code",
      "Name",
      "Months paid",
      "Gross",
      "PF",
      "ESI",
      "Professional tax",
      "TDS",
      "Other deductions",
      "Total deductions",
      "Net",
      "Employer contributions",
    ];
    return report(`year-to-date-${args.financialYear}.csv`, header, rows, 2);
  },
});

/** Everyone's current salary, part by part. */
export const ctc = query({
  args: {},
  handler: async (ctx) => {
    await requirePayroll(ctx);
    const rows: Cell[][] = [];
    for (const e of await staffLine(ctx)) {
      const s = await activeStructure(ctx, e._id);
      if (!s) continue;
      const { employeeName, employeeCode, designation, departmentName } = await payPerson(ctx, e._id);
      rows.push([
        employeeCode,
        employeeName,
        designation,
        departmentName ?? "",
        s.effectiveFrom,
        s.ctcAnnual,
        round(monthlyGross(s)),
        s.basic,
        s.hra,
        s.conveyance,
        s.specialAllowance,
        s.pfEmployee,
        s.pfEmployer ?? s.pfEmployee,
        s.professionalTax,
        s.incomeTax,
      ]);
    }
    rows.sort((a, b) => String(a[1]).localeCompare(String(b[1])));
    const header = [
      "Employee code",
      "Name",
      "Designation",
      "Department",
      "Effective from",
      "Annual CTC",
      "Monthly gross",
      "Basic",
      "HRA",
      "Conveyance",
      "Special allowance",
      "PF employee",
      "PF employer",
      "Professional tax",
      "TDS",
    ];
    return report("ctc.csv", header, rows, 5);
  },
});

/** One person's declaration for a year in the shape of Form 12BB: each section, what was declared, what payroll verified. */
export const form12bb = query({
  args: { employeeId: v.id("employees"), financialYear: v.string() },
  handler: async (ctx, args) => {
    await requirePayroll(ctx);
    const declaration = await ctx.db
      .query("hrTaxDeclarations")
      .withIndex("by_employee_year", (q) => q.eq("employeeId", args.employeeId).eq("financialYear", args.financialYear))
      .unique();
    const { row, employeeName, employeeCode, designation } = await payPerson(ctx, args.employeeId);
    const rows = (declaration?.sections ?? []).map((s): Cell[] => [
      s.label,
      s.proofStorageId ? "Yes" : "No",
      s.declared,
      s.verified ? s.declared : 0,
    ]);
    return {
      employee: { name: employeeName, employeeCode, designation, panNumber: row?.panNumber ?? null },
      financialYear: args.financialYear,
      regime: declaration?.regime ?? null,
      status: declaration?.status ?? null,
      ...report(`form-12bb-${employeeCode || employeeName}-${args.financialYear}.csv`, ["Section", "Proof attached", "Declared", "Verified"], rows, 2),
    };
  },
});
