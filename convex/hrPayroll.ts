import { v } from "convex/values";
import { mutation, query, MutationCtx, QueryCtx } from "./_generated/server";
import { Doc, Id } from "./_generated/dataModel";
import {
  joiningDateOf,
  logAudit,
  mayPayroll,
  nameOf,
  payrollPeople,
  readSettings,
  refuseOwnPay,
  requirePayroll,
  requireRole,
  requireViewer,
  staffLine,
  staffOne,
  writeSettings,
  type Viewer,
} from "./lib/hrms";
import { notify } from "./lib/hrNotify";
import { indiaDate, isDateKey, isPeriodKey, monthRange, toPeriodKey } from "./lib/hrDates";
import { paySettingsFields, salaryParts } from "./lib/hrValidators";
import {
  BUILT_IN_SPLIT,
  LABEL,
  PAY_DEFAULTS,
  breakdown,
  buildPayslip,
  estimateTax,
  financialYearOf,
  inr,
  nextPeriod,
  payDayOf,
  payDays,
  paySettings,
  pick,
  round,
  spreadTds,
  structureForPeriod,
  type SalaryParts,
} from "./lib/hrPay";
import { resolveShift } from "./hrShifts";

/**
 * Payroll, brought across from the HRMS app and extended. Payroll people
 * (super admins, HR, the accountant: lib/hrms mayPayroll) see and run it all.
 * Everyone else sees only their own salary and their own payslips, and a
 * payslip only once its run is marked paid. A reporting manager sees no pay.
 * Nobody sets or adjusts their own pay. The sums are in lib/hrPay.
 */

type Ctx = QueryCtx | MutationCtx;

/**
 * Who a pay row is about, for lists and exports. Read straight from the HR
 * record, for display only: someone who left keeps their name on old payslips.
 */
export async function payPerson(ctx: Ctx, id: Id<"employees">) {
  const row = await ctx.db.get(id);
  const user = row ? await ctx.db.get(row.userId) : null;
  const department = row?.departmentId ? await ctx.db.get(row.departmentId) : null;
  return {
    row,
    employeeName: user ? nameOf(user) : "Former employee",
    employeeCode: row?.employeeCode ?? "",
    designation: user?.designation ?? "",
    departmentName: department?.name ?? null,
  };
}

export async function runFor(ctx: Ctx, periodKey: string) {
  return await ctx.db
    .query("hrPayrollRuns")
    .withIndex("by_periodKey", (q) => q.eq("periodKey", periodKey))
    .unique();
}

/**
 * A draft run is worked out from what stood when it was generated: salaries,
 * adjustments, attendance, leave, loans, verified tax declarations and the
 * payroll settings. When one of those changes for a month a draft covers, the
 * draft cannot be approved until it is generated again, or the change would
 * never be paid. Every function that changes one calls this for the months it
 * touches; approved and paid runs are locked and left alone.
 */
export async function markStale(ctx: MutationCtx, covers: (periodKey: string) => boolean) {
  for (const run of await ctx.db.query("hrPayrollRuns").collect()) {
    if (run.status === "draft" && !run.stale && covers(run.periodKey)) await ctx.db.patch(run._id, { stale: true });
  }
}

type DayRow = Pick<Doc<"hrAttendance">, "status" | "leaveRequestId"> | null | undefined;

/** What one attendance row costs in generateRun: a day absent, half a day short (a half day from leave is the leave's). */
const unpaidPart = (r: DayRow) => (r?.status === "absent" ? 1 : r?.status === "half_day" && !r.leaveRequestId ? 0.5 : 0);

/** markStale for one day's attendance going from `before` to `after` (null when there is no row), when what it costs changed. */
export async function markDayStale(ctx: MutationCtx, date: string, before: DayRow, after: DayRow) {
  if (unpaidPart(before) !== unpaidPart(after)) await markStale(ctx, (p) => p === date.slice(0, 7));
}

/** Staff on the payroll today: not a partner, not someone who has left. */
export async function payableStaff(ctx: Ctx) {
  return (await staffLine(ctx)).filter(
    (e) => e.employmentType !== "partner" && e.status !== "resigned" && e.status !== "terminated",
  );
}

// ------------------------------------------------------- salary structures

export async function activeStructure(ctx: Ctx, employeeId: Id<"employees">) {
  return await ctx.db
    .query("hrSalaryStructures")
    .withIndex("by_employee_and_active", (q) => q.eq("employeeId", employeeId).eq("active", true))
    .unique();
}

export const structureFor = query({
  args: { employeeId: v.id("employees") },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    if (viewer._id !== args.employeeId && !mayPayroll(viewer.user)) {
      throw new Error("Only payroll people can view another employee's salary.");
    }
    return await activeStructure(ctx, args.employeeId);
  },
});

/** Who the pay run pays (payableStaff), for the payroll Employees page: never a partner. */
export const listPayable = query({
  args: {},
  handler: async (ctx) => {
    await requirePayroll(ctx);
    return (await payableStaff(ctx))
      .map((e) => ({ _id: e._id, name: nameOf(e.user), designation: e.user.designation ?? "" }))
      .sort((a, b) => a.name.localeCompare(b.name));
  },
});

export const listStructures = query({
  args: {},
  handler: async (ctx) => {
    await requirePayroll(ctx);
    const staff = new Set((await staffLine(ctx)).map((e) => e._id));
    const structures = (await ctx.db.query("hrSalaryStructures").collect()).filter(
      (s) => s.active && staff.has(s.employeeId),
    );
    return await Promise.all(
      structures.map(async (s) => {
        const { employeeName, employeeCode, designation } = await payPerson(ctx, s.employeeId);
        return { ...s, employeeName, employeeCode, designation };
      }),
    );
  },
});

type StructureInput = { employeeId: Id<"employees">; effectiveFrom: string; currency: string; ctcAnnual: number } & SalaryParts;

export function checkSalary(args: Omit<StructureInput, "employeeId" | "currency">) {
  if (!isDateKey(args.effectiveFrom)) throw new Error("Give the date the salary starts as YYYY-MM-DD.");
  const amounts = [
    args.ctcAnnual,
    args.basic,
    args.hra,
    args.conveyance,
    args.specialAllowance,
    args.pfEmployee,
    args.pfEmployer ?? 0,
    args.professionalTax,
    args.incomeTax,
  ];
  if (amounts.some((n) => !Number.isFinite(n) || n < 0)) throw new Error("Salary amounts must be zero or more.");
  if (!(args.ctcAnnual > 0)) throw new Error("The annual CTC must be more than zero.");
}

/**
 * Makes this the person's current salary. The one before is kept for history
 * but marked inactive, so old payslips still reconcile. Shared by setStructure
 * and an approved revision; the caller has already checked who is asking.
 */
export async function applyStructure(ctx: MutationCtx, viewer: Viewer, args: StructureInput, summary: string) {
  checkSalary(args);
  const previous = await ctx.db
    .query("hrSalaryStructures")
    .withIndex("by_employee_and_active", (q) => q.eq("employeeId", args.employeeId).eq("active", true))
    .collect();
  for (const p of previous) await ctx.db.patch(p._id, { active: false });
  const id = await ctx.db.insert("hrSalaryStructures", { ...args, active: true });
  await markStale(ctx, (p) => p >= args.effectiveFrom.slice(0, 7));
  await logAudit(ctx, viewer, {
    action: "salary.updated",
    entityTable: "hrSalaryStructures",
    entityId: id,
    employeeId: args.employeeId,
    summary,
    before: previous[0],
    after: args,
  });
  return id;
}

/**
 * Sets a salary directly. Any payroll person gives someone their first one;
 * after that a change is a revision (hrSalaryRevisions) that a super admin
 * approves, so only a super admin may still set it here. Never your own.
 */
export const setStructure = mutation({
  args: {
    employeeId: v.id("employees"),
    effectiveFrom: v.string(),
    currency: v.string(),
    ...salaryParts,
  },
  handler: async (ctx, args) => {
    const viewer = await requirePayroll(ctx);
    refuseOwnPay(viewer, args.employeeId, "set your own salary");
    const employee = await staffOne(ctx, args.employeeId);
    if (!employee) throw new Error("Employee not found.");
    // The pay run never pays a partner (generateRun, payableStaff), so nor is one given a salary.
    if (employee.employmentType === "partner") throw new Error("A partner is not on the payroll, so has no salary here.");
    if (viewer.role !== "admin" && (await activeStructure(ctx, args.employeeId))) {
      throw new Error("A salary change needs a super admin's approval. Propose a revision instead.");
    }
    return await applyStructure(ctx, viewer, args, `Updated salary structure for ${nameOf(employee.user)}`);
  },
});

/** Splits an annual CTC into the component breakdown: a template's split, else the built-in one. */
export const suggestBreakdown = query({
  args: { ctcAnnual: v.number(), templateId: v.optional(v.id("hrSalaryTemplates")) },
  handler: async (ctx, args) => {
    await requirePayroll(ctx);
    const template = args.templateId ? await ctx.db.get(args.templateId) : null;
    return breakdown(args.ctcAnnual, template ?? BUILT_IN_SPLIT, paySettings((await readSettings(ctx))?.payroll));
  },
});

// ---------------------------------------------------------------- templates
// Every payroll person reads them; changing them is a settings change, so it
// takes saveSettings' guard: super admins and HR, not the accountant.

const templateFields = {
  name: v.string(),
  basicPercent: v.number(),
  hraPercent: v.number(),
  conveyanceCap: v.number(),
};

function cleanTemplate(args: { name: string; basicPercent: number; hraPercent: number; conveyanceCap: number }) {
  const name = args.name.trim();
  if (!name) throw new Error("Give the template a name.");
  const percent = (n: number) => Number.isFinite(n) && n >= 0 && n <= 100;
  if (!percent(args.basicPercent) || !percent(args.hraPercent)) throw new Error("Percentages must be between 0 and 100.");
  if (!Number.isFinite(args.conveyanceCap) || args.conveyanceCap < 0) throw new Error("The conveyance cap must be zero or more.");
  return { name, basicPercent: args.basicPercent, hraPercent: args.hraPercent, conveyanceCap: args.conveyanceCap };
}

export const listTemplates = query({
  args: {},
  handler: async (ctx) => {
    await requirePayroll(ctx);
    return (await ctx.db.query("hrSalaryTemplates").collect()).filter((t) => t.active);
  },
});

export const createTemplate = mutation({
  args: templateFields,
  handler: async (ctx, args) => {
    const viewer = await requireRole(ctx, "hr");
    const fields = cleanTemplate(args);
    const id = await ctx.db.insert("hrSalaryTemplates", { ...fields, active: true });
    await logAudit(ctx, viewer, {
      action: "salary.template.created",
      entityTable: "hrSalaryTemplates",
      entityId: id,
      summary: `Added salary template "${fields.name}"`,
      after: fields,
    });
    return id;
  },
});

export const updateTemplate = mutation({
  args: { id: v.id("hrSalaryTemplates"), ...templateFields },
  handler: async (ctx, { id, ...args }) => {
    const viewer = await requireRole(ctx, "hr");
    const template = await ctx.db.get(id);
    if (!template) throw new Error("Template not found.");
    const fields = cleanTemplate(args);
    await ctx.db.patch(id, fields);
    await logAudit(ctx, viewer, {
      action: "salary.template.updated",
      entityTable: "hrSalaryTemplates",
      entityId: id,
      summary: `Changed salary template "${fields.name}"`,
      before: template,
      after: fields,
    });
  },
});

export const archiveTemplate = mutation({
  args: { id: v.id("hrSalaryTemplates") },
  handler: async (ctx, args) => {
    const viewer = await requireRole(ctx, "hr");
    const template = await ctx.db.get(args.id);
    if (!template?.active) return;
    await ctx.db.patch(args.id, { active: false });
    await logAudit(ctx, viewer, {
      action: "salary.template.archived",
      entityTable: "hrSalaryTemplates",
      entityId: args.id,
      summary: `Archived salary template "${template.name}"`,
    });
  },
});

// -------------------------------------------------------------------- loans

/** What paid runs have recovered against a loan. */
export async function loanRepaid(ctx: Ctx, loanId: Id<"hrLoans">) {
  const rows = await ctx.db
    .query("hrLoanRepayments")
    .withIndex("by_loan", (q) => q.eq("loanId", loanId))
    .collect();
  return round(rows.reduce((s, r) => s + r.amount, 0));
}

/**
 * Loan deductions sitting on payslips of runs that are not paid yet, by loan,
 * with whether any of those runs is approved (locked). A run being generated
 * leaves itself out. Without this, two open months could both take a loan's
 * last instalment.
 */
export async function loanHolds(ctx: Ctx, exceptRunId?: Id<"hrPayrollRuns">) {
  const holds = new Map<Id<"hrLoans">, { amount: number; locked: boolean }>();
  for (const run of await ctx.db.query("hrPayrollRuns").collect()) {
    if (run.status === "paid" || run._id === exceptRunId) continue;
    const slips = await ctx.db
      .query("hrPayslips")
      .withIndex("by_run", (q) => q.eq("runId", run._id))
      .collect();
    for (const line of slips.flatMap((s) => s.loans ?? [])) {
      const held = holds.get(line.loanId) ?? { amount: 0, locked: false };
      holds.set(line.loanId, {
        amount: round(held.amount + line.amount),
        locked: held.locked || run.status === "approved",
      });
    }
  }
  return holds;
}

// ------------------------------------------------------------- payroll runs

export const listRuns = query({
  args: {},
  handler: async (ctx) => {
    await requirePayroll(ctx);
    return (await ctx.db.query("hrPayrollRuns").collect()).sort((a, b) => b.periodKey.localeCompare(a.periodKey));
  },
});

/** A run's payslips with who each is for, by name. `row` is the HR record (bank, PAN): keep it off lists. */
export async function slipsOf(ctx: Ctx, runId: Id<"hrPayrollRuns">) {
  const slips = await ctx.db
    .query("hrPayslips")
    .withIndex("by_run", (q) => q.eq("runId", runId))
    .collect();
  const rows = await Promise.all(
    slips.map(async (s) => {
      const { row, ...person } = await payPerson(ctx, s.employeeId);
      return { slip: { ...s, ...person }, row };
    }),
  );
  return rows.sort((a, b) => a.slip.employeeName.localeCompare(b.slip.employeeName));
}

/** One run with its payslips. Takes the id as the page's URL has it: one that is not a run's reads as not found. */
export const getRun = query({
  args: { runId: v.string() },
  handler: async (ctx, args) => {
    await requirePayroll(ctx);
    const runId = ctx.db.normalizeId("hrPayrollRuns", args.runId);
    const run = runId && (await ctx.db.get(runId));
    if (!run) return null;
    return { run, payslips: (await slipsOf(ctx, run._id)).map((r) => r.slip) };
  },
});

/**
 * A month's TDS from a verified declaration: the year's estimate less what
 * earlier months' payslips took, spread over the months left. Null when the
 * structure's own amount applies (no verified declaration, or switched off).
 */
export async function declaredTds(
  ctx: Ctx,
  employeeId: Id<"employees">,
  structure: SalaryParts,
  periodKey: string,
  tdsFromDeclarations: boolean,
) {
  if (!tdsFromDeclarations) return null;
  const financialYear = financialYearOf(periodKey);
  const declaration = await ctx.db
    .query("hrTaxDeclarations")
    .withIndex("by_employee_year", (q) => q.eq("employeeId", employeeId).eq("financialYear", financialYear))
    .unique();
  if (declaration?.status !== "verified") return null;
  const earlier = (
    await ctx.db
      .query("hrPayslips")
      .withIndex("by_employee", (q) => q.eq("employeeId", employeeId))
      .collect()
  ).filter((s) => s.periodKey < periodKey && financialYearOf(s.periodKey) === financialYear);
  const already = earlier.reduce((s, slip) => s + pick(slip.deductions, LABEL.tds), 0);
  return spreadTds(estimateTax(structure, declaration.sections, declaration.regime).annualTds, already, Number(periodKey.slice(5, 7)));
}

/**
 * Generates draft payslips for a month. Running a draft month again replaces
 * its slips, so payroll can fix attendance and recalculate. An approved or
 * paid month is locked.
 *
 * Paid: staff who are active, on probation or on notice, and anyone whose last
 * working day is in this month or later even if their login is already off,
 * so a leaver's final month is not skipped. Never a partner, and only with a
 * salary that has started by the month's end.
 */
export const generateRun = mutation({
  args: { year: v.number(), month: v.number() },
  handler: async (ctx, args) => {
    const viewer = await requirePayroll(ctx);
    if (!Number.isInteger(args.year) || !Number.isInteger(args.month) || args.month < 1 || args.month > 12) {
      throw new Error("Pick a month.");
    }
    const periodKey = toPeriodKey(args.year, args.month);
    const existing = await runFor(ctx, periodKey);
    if (existing && existing.status !== "draft") {
      throw new Error(`Payroll for ${periodKey} is already ${existing.status} and cannot be regenerated.`);
    }
    if (existing) {
      const old = await ctx.db
        .query("hrPayslips")
        .withIndex("by_run", (q) => q.eq("runId", existing._id))
        .collect();
      for (const slip of old) await ctx.db.delete(slip._id);
    }

    const { start, end } = monthRange(args.year, args.month);
    const settings = paySettings((await readSettings(ctx))?.payroll);
    const runId =
      existing?._id ??
      (await ctx.db.insert("hrPayrollRuns", {
        periodKey,
        month: args.month,
        year: args.year,
        status: "draft",
        employeeCount: 0,
        totalGross: 0,
        totalDeductions: 0,
        totalNet: 0,
        currency: "INR",
        createdBy: viewer._id,
        createdAt: Date.now(),
      }));

    // Anything linked to a previous draft of this run is released first so a
    // regenerate picks up the current set of approved claims.
    const approvedClaims = await ctx.db
      .query("hrReimbursements")
      .withIndex("by_status", (q) => q.eq("status", "approved"))
      .collect();
    for (const c of approvedClaims) {
      if (c.paidInRunId === runId) await ctx.db.patch(c._id, { paidInRunId: undefined });
    }
    const unpaidClaims = approvedClaims.filter((c) => c.paidInRunId === undefined || c.paidInRunId === runId);

    const adjustments = await ctx.db
      .query("hrPayrollAdjustments")
      .withIndex("by_period", (q) => q.eq("periodKey", periodKey))
      .collect();
    const unpaidTypes = new Set(
      (await ctx.db.query("hrLeaveTypes").collect()).filter((t) => !t.paid).map((t) => t._id),
    );
    const holidays = (
      await ctx.db
        .query("hrHolidays")
        .withIndex("by_year", (q) => q.eq("year", args.year))
        .collect()
    ).filter((h) => h.date >= start && h.date <= end);
    const mandatory = holidays.filter((h) => !h.optional).map((h) => h.date);
    const optional = new Map(holidays.filter((h) => h.optional).map((h) => [h._id, h.date]));
    const holds = await loanHolds(ctx, runId);
    const onStaff = new Set((await staffLine(ctx)).map((e) => e._id));

    let totalGross = 0;
    let totalDeductions = 0;
    let totalNet = 0;
    let totalEmployer = 0;
    let count = 0;
    let currency = "INR";

    // The HR records are read directly, as hrJobs.processExits does: someone
    // whose last day has passed is off the staff line but is still owed the month.
    for (const employee of await ctx.db.query("employees").collect()) {
      if (employee.employmentType === "partner") continue;
      const left = employee.status === "resigned" || employee.status === "terminated";
      if ((left || !onStaff.has(employee._id)) && !employee.exitDate) continue;
      if (employee.exitDate !== undefined && employee.exitDate < start) continue;
      if (joiningDateOf(employee) > end) continue;

      const structure = structureForPeriod(
        await ctx.db
          .query("hrSalaryStructures")
          .withIndex("by_employee", (q) => q.eq("employeeId", employee._id))
          .collect(),
        end,
      );
      if (!structure) continue; // no salary on file yet: the dashboard lists them

      const attendance = await ctx.db
        .query("hrAttendance")
        .withIndex("by_employee_and_date", (q) => q.eq("employeeId", employee._id).gte("date", start).lte("date", end))
        .collect();
      const elections =
        optional.size === 0
          ? []
          : await ctx.db
              .query("hrHolidayElections")
              .withIndex("by_employee_year", (q) => q.eq("employeeId", employee._id).eq("year", args.year))
              .collect();
      const leave = (
        await ctx.db
          .query("hrLeaveRequests")
          .withIndex("by_employee", (q) => q.eq("employeeId", employee._id))
          .collect()
      ).filter(
        (r) => r.status === "approved" && unpaidTypes.has(r.leaveTypeId) && r.endDate >= start && r.startDate <= end,
      );
      const days = payDays({
        basis: settings.payDaysBasis,
        year: args.year,
        month: args.month,
        workingWeekdays: (await resolveShift(ctx, employee)).workingDays,
        holidays: [...mandatory, ...elections.flatMap((e) => optional.get(e.holidayId) ?? [])],
        joiningDate: joiningDateOf(employee),
        exitDate: employee.exitDate,
        absent: attendance.filter((a) => a.status === "absent").map((a) => a.date),
        // A half day that came from leave is the leave's to count, paid or not.
        halfDay: attendance.filter((a) => a.status === "half_day" && !a.leaveRequestId).map((a) => a.date),
        unpaidLeave: leave.map((r) => ({ start: r.startDate, end: r.endDate, half: r.halfDay !== undefined })),
      });

      const tds = await declaredTds(ctx, employee._id, structure, periodKey, settings.tdsFromDeclarations);

      const leaving = employee.exitDate !== undefined && employee.exitDate <= end;
      const loans: Parameters<typeof buildPayslip<Id<"hrLoans">>>[0]["loans"] = [];
      for (const loan of await ctx.db
        .query("hrLoans")
        .withIndex("by_employee", (q) => q.eq("employeeId", employee._id))
        .collect()) {
        // In someone's last month everything still owed comes back, paused or not yet started.
        const due = leaving
          ? loan.status === "active" || loan.status === "paused"
          : loan.status === "active" && loan.startPeriod <= periodKey;
        if (!due) continue;
        const outstanding = round(
          loan.principal - (await loanRepaid(ctx, loan._id)) - (holds.get(loan._id)?.amount ?? 0),
        );
        if (outstanding > 0) loans.push({ loanId: loan._id, kind: loan.kind, instalment: loan.instalment, outstanding });
      }

      // Approved expense claims ride along as an earning and are linked to
      // this run so they flip to paid when the run does.
      const claims = unpaidClaims.filter((c) => c.employeeId === employee._id);
      for (const c of claims) await ctx.db.patch(c._id, { paidInRunId: runId });

      const slip = buildPayslip({
        structure,
        proration: days.proration,
        paidDays: days.paidDays,
        settings,
        tds,
        adjustments: adjustments.filter((a) => a.employeeId === employee._id),
        claimTotal: round(claims.reduce((s, c) => s + c.amount, 0)),
        loans,
        leaving,
      });
      currency = structure.currency;

      await ctx.db.insert("hrPayslips", {
        runId,
        employeeId: employee._id,
        periodKey,
        month: args.month,
        year: args.year,
        workingDays: days.workingDays,
        paidDays: days.paidDays,
        lopDays: days.lopDays,
        earnings: slip.earnings,
        deductions: slip.deductions,
        employerContributions: slip.employerContributions,
        loans: slip.loans,
        notes: slip.notes,
        gross: slip.gross,
        totalDeductions: slip.totalDeductions,
        net: slip.net,
        currency: structure.currency,
      });

      totalGross += slip.gross;
      totalDeductions += slip.totalDeductions;
      totalNet += slip.net;
      totalEmployer += slip.employerContributions.reduce((s, l) => s + l.amount, 0);
      count += 1;
    }

    if (count === 0) {
      throw new Error("Nobody has a salary for this month. Add salaries before running payroll.");
    }
    const totals = {
      employeeCount: count,
      totalGross: round(totalGross),
      totalDeductions: round(totalDeductions),
      totalNet: round(totalNet),
      totalEmployer: round(totalEmployer),
    };
    // createdAt is when it was last generated, shown as "Generated"; _creationTime keeps the first time.
    await ctx.db.patch(runId, { ...totals, currency, status: "draft", stale: undefined, createdBy: viewer._id, createdAt: Date.now() });
    await logAudit(ctx, viewer, {
      action: "payroll.generated",
      entityTable: "hrPayrollRuns",
      entityId: runId,
      summary: `${existing ? "Regenerated" : "Generated"} payroll for ${periodKey}: ${count} ${count === 1 ? "payslip" : "payslips"}, net ${inr(totals.totalNet)}`,
      after: totals,
    });
    return runId;
  },
});

/**
 * Draft to approved to paid, one way: an approved run is locked and there is
 * no unlocking. A payroll person other than whoever generated it approves; a
 * super admin marks it paid. Paying a run settles the claims in it and
 * records what it took against each loan; a loan with nothing left closes itself.
 */
export const setRunStatus = mutation({
  args: {
    runId: v.id("hrPayrollRuns"),
    status: v.union(v.literal("approved"), v.literal("paid")),
  },
  handler: async (ctx, args) => {
    const viewer = await requirePayroll(ctx);
    const run = await ctx.db.get(args.runId);
    if (!run) throw new Error("Payroll run not found.");
    if (args.status === "approved" && run.status !== "draft") {
      throw new Error(`Payroll for ${run.periodKey} is already ${run.status}.`);
    }
    if (args.status === "paid" && run.status !== "approved") {
      throw new Error(run.status === "paid" ? `Payroll for ${run.periodKey} is already paid.` : "Approve the run before marking it paid.");
    }
    // Paying is a super admin's. Approving is any payroll person's but not
    // the one who generated it, unless nobody else does payroll.
    if (args.status === "paid" && viewer.role !== "admin") throw new Error("Only a super admin can mark a run paid.");
    if (
      args.status === "approved" &&
      run.createdBy === viewer._id &&
      (await payrollPeople(ctx)).some((e) => e._id !== viewer._id)
    ) {
      throw new Error("You generated this run. Another payroll person approves it.");
    }
    const slips = await ctx.db
      .query("hrPayslips")
      .withIndex("by_run", (q) => q.eq("runId", args.runId))
      .collect();
    const linked = (
      await ctx.db
        .query("hrReimbursements")
        .withIndex("by_status", (q) => q.eq("status", "approved"))
        .collect()
    ).filter((c) => c.paidInRunId === args.runId);

    if (args.status === "approved") {
      // The slips were worked out when the run was generated. If a claim or a
      // loan has changed since, they are stale: locking them would pay the wrong amount.
      // Those two are checked first for the plainer message; markStale covers the rest.
      const { start, end } = monthRange(run.year, run.month);
      for (const slip of slips) {
        const claimed = round(linked.filter((c) => c.employeeId === slip.employeeId).reduce((s, c) => s + c.amount, 0));
        if (claimed !== pick(slip.earnings, LABEL.claims)) {
          throw new Error("An expense claim changed after this run was generated. Generate it again before approving.");
        }
        const person = await ctx.db.get(slip.employeeId);
        const leaving = !!person?.exitDate && person.exitDate >= start && person.exitDate <= end;
        for (const line of slip.loans ?? []) {
          const loan = await ctx.db.get(line.loanId);
          const open = loan?.status === "active" || (leaving && loan?.status === "paused");
          if (!loan || !open || line.amount > round(loan.principal - (await loanRepaid(ctx, loan._id)))) {
            throw new Error("A loan changed after this run was generated. Generate it again before approving.");
          }
        }
      }
      if (run.stale) {
        throw new Error(
          "Something this run is worked out from changed after it was generated: a salary, an adjustment, attendance, leave, a loan, a tax declaration or the payroll settings. Generate it again before approving.",
        );
      }
    }

    const now = Date.now();
    await ctx.db.patch(args.runId, {
      status: args.status,
      ...(args.status === "approved" ? { approvedAt: now } : { paidAt: now }),
    });
    await logAudit(ctx, viewer, {
      action: `payroll.${args.status}`,
      entityTable: "hrPayrollRuns",
      entityId: args.runId,
      summary: `${args.status === "approved" ? "Approved" : "Marked paid"} payroll for ${run.periodKey}`,
      before: { status: run.status },
      after: { status: args.status },
    });
    if (args.status !== "paid") return;

    // Claims folded into this run are settled with it.
    for (const claim of linked) {
      await ctx.db.patch(claim._id, { status: "paid", paidAt: now });
      await notify(ctx, {
        recipientId: claim.employeeId,
        kind: "expense.paid",
        title: `${inr(claim.amount)} reimbursement paid with salary`,
        body: claim.description,
        href: "/hrms/expenses",
        actorId: viewer._id,
      });
    }
    for (const slip of slips) {
      for (const line of slip.loans ?? []) {
        await ctx.db.insert("hrLoanRepayments", {
          loanId: line.loanId,
          runId: args.runId,
          periodKey: run.periodKey,
          amount: line.amount,
        });
        const loan = await ctx.db.get(line.loanId);
        if (!loan || loan.status === "closed") continue;
        if (round(loan.principal - (await loanRepaid(ctx, loan._id))) > 0) continue;
        await ctx.db.patch(loan._id, { status: "closed", closedAt: now });
        await logAudit(ctx, viewer, {
          action: "loan.closed",
          entityTable: "hrLoans",
          entityId: loan._id,
          employeeId: loan.employeeId,
          summary: `${loan.kind === "advance" ? "Advance" : "Loan"} of ${inr(loan.principal)} fully recovered with payroll for ${run.periodKey}`,
          before: { status: loan.status },
          after: { status: "closed" },
        });
      }
    }
  },
});

// ----------------------------------------------------------------- payslips

export const myPayslips = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireViewer(ctx);
    const slips = await ctx.db
      .query("hrPayslips")
      .withIndex("by_employee", (q) => q.eq("employeeId", viewer._id))
      .collect();
    const visible = [];
    for (const slip of slips) {
      const run = await ctx.db.get(slip.runId);
      // A payslip is the employee's to see once the run is paid.
      if (run?.status === "paid") visible.push({ ...slip, runStatus: run.status });
    }
    return visible.sort((a, b) => b.periodKey.localeCompare(a.periodKey));
  },
});

/** One payslip. Takes the id as the page's URL has it: one that is not a payslip's reads as not found. */
export const payslip = query({
  args: { payslipId: v.string() },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const payslipId = ctx.db.normalizeId("hrPayslips", args.payslipId);
    const slip = payslipId && (await ctx.db.get(payslipId));
    if (!slip) return null;
    const run = await ctx.db.get(slip.runId);
    const own = slip.employeeId === viewer._id && run?.status === "paid";
    if (!own && !mayPayroll(viewer.user)) throw new Error("You cannot view this payslip.");
    const { row, ...person } = await payPerson(ctx, slip.employeeId);
    const s = (await readSettings(ctx))?.payroll;
    return {
      ...slip,
      ...person,
      runStatus: run?.status ?? null,
      panNumber: row?.panNumber ?? null,
      bankName: row?.bankName ?? null,
      bankAccountNumber: row?.bankAccountNumber ?? null,
      joiningDate: row ? joiningDateOf(row) : null,
      organisation: {
        legalName: s?.legalName ?? null,
        address: s?.address ?? null,
        pan: s?.pan ?? null,
        tan: s?.tan ?? null,
        pfNumber: s?.pfNumber ?? null,
        esiNumber: s?.esiNumber ?? null,
        ptNumber: s?.ptNumber ?? null,
      },
      footer: s?.payslipFooter ?? null,
    };
  },
});

// -------------------------------------------------------------- adjustments

/** Lines payroll writes itself and matches by name when a run is locked or paid. */
const RESERVED_LABELS: string[] = [LABEL.claims, LABEL.loan, LABEL.advance];

export const adjustmentsForPeriod = query({
  args: { periodKey: v.string() },
  handler: async (ctx, args) => {
    await requirePayroll(ctx);
    const rows = await ctx.db
      .query("hrPayrollAdjustments")
      .withIndex("by_period", (q) => q.eq("periodKey", args.periodKey))
      .collect();
    const run = await runFor(ctx, args.periodKey);
    const decorated = await Promise.all(
      rows.map(async (row) => {
        const { employeeName, employeeCode } = await payPerson(ctx, row.employeeId);
        return {
          ...row,
          employeeName,
          employeeCode,
          createdByName: (await payPerson(ctx, row.createdBy)).employeeName,
        };
      }),
    );
    return {
      rows: decorated.sort((a, b) => a.employeeName.localeCompare(b.employeeName) || a.createdAt - b.createdAt),
      runStatus: run?.status ?? null,
      locked: run !== null && run.status !== "draft",
    };
  },
});

export const addAdjustment = mutation({
  args: {
    employeeId: v.id("employees"),
    periodKey: v.string(),
    kind: v.union(v.literal("earning"), v.literal("deduction")),
    label: v.string(),
    amount: v.number(),
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const viewer = await requirePayroll(ctx);
    refuseOwnPay(viewer, args.employeeId, "adjust your own pay");
    if (!isPeriodKey(args.periodKey)) throw new Error("Bad period.");
    if (!(args.amount > 0) || !Number.isFinite(args.amount)) throw new Error("Amount must be more than zero.");
    const label = args.label.trim();
    if (!label) throw new Error("Give the adjustment a label.");
    if (RESERVED_LABELS.some((l) => l.toLowerCase() === label.toLowerCase())) {
      throw new Error(`"${label}" is a line payroll adds itself. Pick another label.`);
    }
    const run = await runFor(ctx, args.periodKey);
    if (run && run.status !== "draft") {
      throw new Error(`Payroll for ${args.periodKey} is ${run.status}; add it to the next month.`);
    }
    // Not staffOne: a leaver's final month still takes adjustments.
    const { row, employeeName } = await payPerson(ctx, args.employeeId);
    if (!row) throw new Error("Employee not found.");

    const id = await ctx.db.insert("hrPayrollAdjustments", {
      employeeId: args.employeeId,
      periodKey: args.periodKey,
      kind: args.kind,
      label,
      amount: round(args.amount),
      note: args.note?.trim() || undefined,
      createdBy: viewer._id,
      createdAt: Date.now(),
    });
    if (run) await ctx.db.patch(run._id, { stale: true });
    await logAudit(ctx, viewer, {
      action: "payroll.adjustment.added",
      entityTable: "hrPayrollAdjustments",
      entityId: id,
      employeeId: args.employeeId,
      summary: `Added ${args.kind} "${label}" of ${inr(args.amount)} for ${employeeName} in ${args.periodKey}`,
    });
    return id;
  },
});

export const removeAdjustment = mutation({
  args: { id: v.id("hrPayrollAdjustments") },
  handler: async (ctx, args) => {
    const viewer = await requirePayroll(ctx);
    const row = await ctx.db.get(args.id);
    if (!row) return;
    refuseOwnPay(viewer, row.employeeId, "adjust your own pay");
    const run = await runFor(ctx, row.periodKey);
    if (run && run.status !== "draft") throw new Error("That month's payroll is locked.");
    await ctx.db.delete(args.id);
    if (run) await ctx.db.patch(run._id, { stale: true });
    await logAudit(ctx, viewer, {
      action: "payroll.adjustment.removed",
      entityTable: "hrPayrollAdjustments",
      entityId: args.id,
      employeeId: row.employeeId,
      summary: `Removed ${row.kind} "${row.label}" of ${inr(row.amount)} from ${row.periodKey}`,
      before: row,
    });
  },
});

// ------------------------------------------------------------------ exports

type Cell = string | number;

/** Name, bank and net pay for each payslip of a locked run, with who cannot be paid by transfer yet. */
async function bankRows(ctx: QueryCtx, runId: Id<"hrPayrollRuns">) {
  const run = await ctx.db.get(runId);
  if (!run) throw new Error("Payroll run not found.");
  if (run.status === "draft") throw new Error("Approve the run before taking the bank sheet.");
  const rows = (await slipsOf(ctx, runId)).map(({ slip, row }) => ({
    employeeId: slip.employeeId,
    employeeCode: slip.employeeCode,
    name: slip.employeeName,
    bankName: row?.bankName ?? "",
    accountNumber: row?.bankAccountNumber ?? "",
    ifsc: row?.ifscCode ?? "",
    net: slip.net,
    missingBankDetails: !row?.bankAccountNumber || !row?.ifscCode,
  }));
  return { run, rows };
}

/** The sheet handed to the bank. Approved or paid runs only. */
export const bankSheet = query({
  args: { runId: v.id("hrPayrollRuns") },
  handler: async (ctx, args) => {
    await requirePayroll(ctx);
    const { run, rows } = await bankRows(ctx, args.runId);
    return {
      periodKey: run.periodKey,
      status: run.status,
      rows,
      totalNet: round(rows.reduce((s, r) => s + r.net, 0)),
      missingBankDetails: rows.filter((r) => r.missingBankDetails).map((r) => r.name),
    };
  },
});

/**
 * Rows for the three CSVs payroll hands to the bank and the accountant. The
 * client only formats and downloads; every number here is what the payslips say.
 */
export const exportRows = query({
  args: {
    runId: v.id("hrPayrollRuns"),
    kind: v.union(v.literal("bank"), v.literal("journal"), v.literal("register")),
  },
  handler: async (ctx, args) => {
    await requirePayroll(ctx);
    const run = await ctx.db.get(args.runId);
    if (!run) throw new Error("Payroll run not found.");
    const stem = `payroll-${run.periodKey}`;

    if (args.kind === "bank") {
      const { rows } = await bankRows(ctx, args.runId);
      return {
        filename: `${stem}-bank-transfer.csv`,
        header: ["Employee code", "Name", "Bank", "Account number", "IFSC", "Net pay"],
        rows: rows.map((r): Cell[] => [r.employeeCode, r.name, r.bankName, r.accountNumber, r.ifsc, r.net]),
        missingBankDetails: rows.filter((r) => r.missingBankDetails).map((r) => r.name),
      };
    }

    const slips = (await slipsOf(ctx, args.runId)).map((r) => r.slip);
    const earningLabels = Array.from(new Set(slips.flatMap((s) => s.earnings.map((l) => l.label))));
    const deductionLabels = Array.from(new Set(slips.flatMap((s) => s.deductions.map((l) => l.label))));

    if (args.kind === "journal") {
      const body = slips.map((slip): Cell[] => [
        slip.employeeCode,
        slip.employeeName,
        slip.gross,
        ...deductionLabels.map((label) => pick(slip.deductions, label)),
        slip.totalDeductions,
        slip.net,
      ]);
      const totals: Cell[] = [
        "",
        "Total",
        round(slips.reduce((s, slip) => s + slip.gross, 0)),
        ...deductionLabels.map((label) => round(slips.reduce((s, slip) => s + pick(slip.deductions, label), 0))),
        round(slips.reduce((s, slip) => s + slip.totalDeductions, 0)),
        round(slips.reduce((s, slip) => s + slip.net, 0)),
      ];
      return {
        filename: `${stem}-journal.csv`,
        header: ["Employee code", "Name", "Gross", ...deductionLabels, "Total deductions", "Net"],
        rows: [...body, totals],
        missingBankDetails: [] as string[],
      };
    }

    return {
      filename: `${stem}-payslip-register.csv`,
      header: [
        "Employee code",
        "Name",
        "Designation",
        "Working days",
        "Paid days",
        "LOP days",
        ...earningLabels,
        "Gross",
        ...deductionLabels,
        "Total deductions",
        "Net",
      ],
      rows: slips.map((slip): Cell[] => [
        slip.employeeCode,
        slip.employeeName,
        slip.designation,
        slip.workingDays,
        slip.paidDays,
        slip.lopDays,
        ...earningLabels.map((label) => pick(slip.earnings, label)),
        slip.gross,
        ...deductionLabels.map((label) => pick(slip.deductions, label)),
        slip.totalDeductions,
        slip.net,
      ]),
      missingBankDetails: [] as string[],
    };
  },
});

/** The month payroll would run next: the open draft, else the month after the last locked one, never before this month. */
export async function openPeriod(ctx: Ctx) {
  const latest = (await ctx.db.query("hrPayrollRuns").collect()).sort((a, b) => b.periodKey.localeCompare(a.periodKey))[0];
  const current = indiaDate().slice(0, 7);
  if (!latest || latest.status === "draft") return latest?.periodKey ?? current;
  const next = nextPeriod(latest.periodKey);
  return next > current ? next : current;
}

/** The next month payroll would run, for the Adjustments tab default. */
export const upcomingPeriod = query({
  args: {},
  handler: async (ctx) => {
    await requirePayroll(ctx);
    return await openPeriod(ctx);
  },
});

// ----------------------------------------------------------------- settings

/** Payroll settings with the defaults filled in. */
export const settings = query({
  args: {},
  handler: async (ctx) => {
    await requirePayroll(ctx);
    return paySettings((await readSettings(ctx))?.payroll);
  },
});

/** Saves the whole settings form: a field left out goes back to its default. Super admins and HR. */
export const saveSettings = mutation({
  args: paySettingsFields,
  handler: async (ctx, args) => {
    const viewer = await requireRole(ctx, "hr");
    const percent = (n: number | undefined) => n === undefined || (Number.isFinite(n) && n >= 0 && n <= 100);
    if (!percent(args.pfRate) || !percent(args.esiEmployeeRate) || !percent(args.esiEmployerRate)) {
      throw new Error("Rates are percentages between 0 and 100.");
    }
    const amount = (n: number | undefined) => n === undefined || (Number.isFinite(n) && n >= 0);
    if (!amount(args.pfWageCeiling) || !amount(args.esiCeiling)) throw new Error("A ceiling must be zero or more.");
    if (args.payDay !== undefined && (!Number.isInteger(args.payDay) || args.payDay < 1 || args.payDay > 31)) {
      throw new Error("The pay day is a day of the month, 1 to 31.");
    }
    const dates = [args.declarationOpensOn, args.declarationClosesOn, args.proofOpensOn, args.proofClosesOn];
    if (dates.some((d) => d !== undefined && !isDateKey(d))) throw new Error("Give window dates as YYYY-MM-DD.");
    const backwards = (opens?: string, closes?: string) => opens !== undefined && closes !== undefined && opens > closes;
    if (backwards(args.declarationOpensOn, args.declarationClosesOn) || backwards(args.proofOpensOn, args.proofClosesOn)) {
      throw new Error("A window cannot close before it opens.");
    }
    // Blank text reads as not set.
    const next = Object.fromEntries(
      Object.entries(args)
        .map(([k, value]) => [k, typeof value === "string" ? value.trim() : value])
        .filter(([, value]) => value !== undefined && value !== ""),
    ) as typeof args;
    const before = (await readSettings(ctx))?.payroll;
    await writeSettings(ctx, { payroll: next });
    // The statutory settings and the pay-day basis change every draft; the organisation, pay day and windows do not.
    const keys = Object.keys(PAY_DEFAULTS) as (keyof typeof PAY_DEFAULTS)[];
    if (keys.some((k) => paySettings(before)[k] !== paySettings(next)[k])) await markStale(ctx, () => true);
    await logAudit(ctx, viewer, {
      action: "payroll.settings",
      entityTable: "hrSettings",
      entityId: "payroll",
      summary: "Changed payroll settings",
      before,
      after: next,
    });
  },
});

// ---------------------------------------------------------------- dashboard

/** The first month whose pay has not gone out: the earliest run not paid, else the month after the last paid one, else this month. */
async function firstUnpaidPeriod(ctx: Ctx) {
  const runs = await ctx.db.query("hrPayrollRuns").collect();
  const lastPaid = runs.filter((r) => r.status === "paid").map((r) => r.periodKey).sort().at(-1);
  const unpaid = runs.filter((r) => r.status !== "paid").map((r) => r.periodKey);
  return [lastPaid ? nextPeriod(lastPaid) : indiaDate().slice(0, 7), ...unpaid].sort()[0];
}

/** The payroll home: this month's run, who has no salary yet, and what is waiting for this viewer's decision. */
export const dashboard = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await requirePayroll(ctx);
    const today = indiaDate();
    const periodKey = today.slice(0, 7);
    const run = await runFor(ctx, periodKey);
    const s = paySettings((await readSettings(ctx))?.payroll);

    const noStructure = [];
    for (const e of await payableStaff(ctx)) {
      if (!(await activeStructure(ctx, e._id))) noStructure.push({ employeeId: e._id, name: nameOf(e.user) });
    }
    // Only what this viewer may decide, so a count matches the queue: never their own, and
    // revisions and loans only for a super admin (hrSalaryRevisions.decide, hrLoans.decide).
    const theirs = <R extends { employeeId: Id<"employees"> }>(rows: R[]) => rows.filter((r) => r.employeeId !== viewer._id);
    const superAdmin = viewer.role === "admin";
    const [claims, revisions, loans] = await Promise.all([
      ctx.db.query("hrReimbursements").withIndex("by_status", (q) => q.eq("status", "pending")).collect(),
      superAdmin ? ctx.db.query("hrSalaryRevisions").withIndex("by_status", (q) => q.eq("status", "pending")).collect() : [],
      superAdmin ? ctx.db.query("hrLoans").withIndex("by_status", (q) => q.eq("status", "pending")).collect() : [],
    ]);
    const proofs = await ctx.db
      .query("hrTaxDeclarations")
      .withIndex("by_year_status", (q) => q.eq("financialYear", financialYearOf(periodKey)).eq("status", "submitted"))
      .collect();

    return {
      periodKey,
      upcomingPeriod: await openPeriod(ctx),
      run: run && { _id: run._id, status: run.status, employeeCount: run.employeeCount },
      state: run?.status ?? ("not_started" as const),
      totals: {
        gross: run?.totalGross ?? 0,
        deductions: run?.totalDeductions ?? 0,
        net: run?.totalNet ?? 0,
        employerContributions: run?.totalEmployer ?? 0,
      },
      noStructure: noStructure.sort((a, b) => a.name.localeCompare(b.name)),
      pending: {
        reimbursements: theirs(claims).length,
        proofs: theirs(proofs).length,
        revisions: theirs(revisions).length,
        loans: theirs(loans).length,
      },
      // The pay day of the first month not yet paid. Null until a pay day is set.
      nextPayDay: s.payDay === undefined ? null : payDayOf(await firstUnpaidPeriod(ctx), s.payDay),
    };
  },
});
