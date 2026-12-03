/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import schema from "../convex/schema";
import { api, internal } from "../convex/_generated/api";
import type { Doc, Id } from "../convex/_generated/dataModel";
import type { MutationCtx } from "../convex/_generated/server";
import { LABEL, pick } from "../convex/lib/hrPay";

// Payroll: the HRMS app's payroll, salary and claim cases that still apply,
// then the rules added here. The helpers are copied from tests/hrms.test.ts
// so the files stay independent; `setup` also makes two super admins, an
// accountant and a freelancer. The sums on their own are in tests/hrPay.test.ts.
const modules = import.meta.glob("../convex/**/*.{ts,js}");

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-15T10:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

type Account = Pick<
  Doc<"users">,
  "role" | "isSuperAdmin" | "isHR" | "isAccountant" | "isFreelancer" | "isReviewer" | "isDeactivated"
>;

async function person(
  ctx: MutationCtx,
  name: string,
  account: Account = {},
  hrRecord: Partial<Doc<"employees">> = {},
) {
  const user = await ctx.db.insert("users", {
    name,
    email: `${name}@example.test`,
    role: "employee",
    ...account,
  });
  const employee = await ctx.db.insert("employees", { userId: user, joiningDate: "2026-01-01", ...hrRecord });
  return { user, employee };
}

async function setup() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const dept = await ctx.db.insert("hrDepartments", { name: "Design", code: "DES" });
    const hr = await person(ctx, "hr", { role: "admin", isHR: true }, { departmentId: dept });
    const manager = await person(ctx, "manager", {}, { departmentId: dept });
    const employee = await person(ctx, "employee", {}, { departmentId: dept, managerId: manager.employee });
    const other = await person(ctx, "other", {}, { departmentId: dept });
    const peer = await person(ctx, "peer", {}, { departmentId: dept, managerId: other.employee });
    const admin = await person(ctx, "admin", { role: "admin", isSuperAdmin: true }, { departmentId: dept });
    const admin2 = await person(ctx, "admin2", { role: "admin", isSuperAdmin: true }, { departmentId: dept });
    const accountant = await person(ctx, "accountant", { role: "admin", isAccountant: true }, { departmentId: dept });
    const freelancer = await person(ctx, "freelancer", { isFreelancer: true }, { departmentId: dept });
    const leaveType = await ctx.db.insert("hrLeaveTypes", {
      name: "Casual",
      code: "CL",
      annualQuota: 12,
      paid: true,
      active: true,
      allowHalfDay: true,
    });
    await ctx.db.insert("hrSettings", { leaveApprovalSteps: 2 });
    return { dept, hr, manager, employee, other, peer, admin, admin2, accountant, freelancer, leaveType };
  });
  const as = (p: { user: Id<"users"> }) => t.withIdentity({ subject: `${p.user}|session`, email: "test@example.test" });
  return {
    t,
    ids,
    as,
    /** Someone else on the HR records, in the one department. */
    add: (name: string, account: Account = {}, hrRecord: Partial<Doc<"employees">> = {}) =>
      t.run((ctx) => person(ctx, name, account, { departmentId: ids.dept, ...hrRecord })),
    hr: as(ids.hr),
    manager: as(ids.manager),
    employee: as(ids.employee),
    other: as(ids.other),
    peer: as(ids.peer),
    admin: as(ids.admin),
    admin2: as(ids.admin2),
    accountant: as(ids.accountant),
    freelancer: as(ids.freelancer),
  };
}

type Setup = Awaited<ReturnType<typeof setup>>;
type Who = { user: Id<"users">; employee: Id<"employees"> };

// ₹6L a year on the built-in split: 50,000 a month, 48,000 after PF and PT.
const FULL = {
  ctcAnnual: 600_000,
  basic: 20_000,
  hra: 10_000,
  conveyance: 1_600,
  specialAllowance: 18_400,
  pfEmployee: 1_800,
  pfEmployer: 1_800,
  professionalTax: 200,
  incomeTax: 0,
};
// 1,50,000 a month with 5,000 TDS on the structure.
const HIGH = { ...FULL, ctcAnnual: 1_800_000, basic: 60_000, hra: 30_000, specialAllowance: 58_400, incomeTax: 5_000 };
// 21,000 a month: exactly at the ESI ceiling.
const LOW = {
  ...FULL,
  ctcAnnual: 252_000,
  basic: 10_500,
  hra: 5_250,
  conveyance: 1_050,
  specialAllowance: 4_200,
  pfEmployee: 1_260,
  pfEmployer: 1_260,
};

const salary = (p: Who, parts = FULL, effectiveFrom = "2026-01-01") => ({
  employeeId: p.employee,
  effectiveFrom,
  currency: "INR",
  ...parts,
});

/** A super admin sets the salary (anyone may change one; HR only gives the first). */
const setSalary = (s: Setup, p: Who, parts = FULL, effectiveFrom = "2026-01-01") =>
  s.admin.mutation(api.hrPayroll.setStructure, salary(p, parts, effectiveFrom));

const generate = (s: Setup, month: number, year = 2026) =>
  s.accountant.mutation(api.hrPayroll.generateRun, { year, month });

/** The accountant generates; HR approves (not the one who generated it); a super admin pays. */
const approve = (s: Setup, runId: Id<"hrPayrollRuns">) => s.hr.mutation(api.hrPayroll.setRunStatus, { runId, status: "approved" });
const markPaid = (s: Setup, runId: Id<"hrPayrollRuns">) => s.admin.mutation(api.hrPayroll.setRunStatus, { runId, status: "paid" });

async function lock(s: Setup, runId: Id<"hrPayrollRuns">, paid = true) {
  await approve(s, runId);
  if (paid) await markPaid(s, runId);
}

const slipsOf = (s: Setup, runId: Id<"hrPayrollRuns">) =>
  s.t.run((ctx) =>
    ctx.db
      .query("hrPayslips")
      .withIndex("by_run", (q) => q.eq("runId", runId))
      .collect(),
  );

async function slipOf(s: Setup, runId: Id<"hrPayrollRuns">, p: Who) {
  const slip = (await slipsOf(s, runId)).find((x) => x.employeeId === p.employee);
  if (!slip) throw new Error("no payslip");
  return slip;
}

const insertRow = <T extends "hrAttendance" | "hrHolidays" | "hrHolidayElections" | "hrLeaveRequests" | "hrSalaryStructures">(
  s: Setup,
  table: T,
  row: Omit<Doc<T>, "_id" | "_creationTime">,
) => s.t.run((ctx) => ctx.db.insert(table, row as never));

const absent = (s: Setup, p: Who, date: string, status: "absent" | "half_day" = "absent") =>
  insertRow(s, "hrAttendance", { employeeId: p.employee, date, status, source: "manual" });

const loanArgs = (principal: number, instalment: number, startPeriod = "2026-09") => ({
  kind: "loan" as const,
  principal,
  instalment,
  startPeriod,
  reason: "Medical bills",
});

async function approvedLoan(s: Setup, p: Who, args: Omit<ReturnType<typeof loanArgs>, "kind"> & { kind: "loan" | "advance" }) {
  const id = await s.accountant.mutation(api.hrLoans.create, { employeeId: p.employee, ...args });
  await s.admin.mutation(api.hrLoans.decide, { id, approve: true });
  return id;
}

const outstanding = async (s: Setup, id: Id<"hrLoans">) =>
  (await s.accountant.query(api.hrLoans.all, {})).find((l) => l._id === id)!;

const claim = { category: "travel", amount: 1_200, spentOn: "2026-09-10", description: "Client visit cab" };

describe("who sees and runs pay", () => {
  it("lets payroll people run pay and shows nobody else any pay but their own", async () => {
    const s = await setup();
    const { t, ids, hr, admin, accountant, manager, employee, peer, freelancer } = s;

    // HR gives a first salary; changing it is a revision. Nobody sets their own.
    await hr.mutation(api.hrPayroll.setStructure, salary(ids.employee));
    await expect(hr.mutation(api.hrPayroll.setStructure, salary(ids.employee, HIGH))).rejects.toThrow(/super admin's approval/);
    await expect(hr.mutation(api.hrPayroll.setStructure, salary(ids.hr))).rejects.toThrow(/cannot set your own salary/);
    await expect(admin.mutation(api.hrPayroll.setStructure, salary(ids.admin))).rejects.toThrow(/cannot set your own salary/);
    await expect(manager.mutation(api.hrPayroll.setStructure, salary(ids.peer))).rejects.toThrow(/Not authorized/);

    // From the HRMS app's tests: nobody reads another person's salary. Here a manager neither.
    expect(await employee.query(api.hrPayroll.structureFor, { employeeId: ids.employee.employee })).toMatchObject({ basic: 20_000 });
    for (const who of [peer, manager]) {
      await expect(who.query(api.hrPayroll.structureFor, { employeeId: ids.employee.employee })).rejects.toThrow(/Only payroll people/);
    }
    expect(await accountant.query(api.hrPayroll.listStructures, {})).toHaveLength(1);

    // A freelancer is not on the payroll even with a salary row.
    await insertRow(s, "hrSalaryStructures", { ...salary(ids.freelancer), active: true });
    const runId = await s.accountant.mutation(api.hrPayroll.generateRun, { year: 2026, month: 9 });
    expect((await slipsOf(s, runId)).map((x) => x.employeeId)).toEqual([ids.employee.employee]);
    const slipId = (await slipOf(s, runId, ids.employee))._id;

    // The payslip is the employee's to see once the run is paid: not as a draft, not approved.
    for (const status of ["approved", "paid"] as const) {
      expect(await employee.query(api.hrPayroll.myPayslips, {})).toEqual([]);
      await expect(employee.query(api.hrPayroll.payslip, { payslipId: slipId })).rejects.toThrow(/cannot view this payslip/);
      await (status === "paid" ? markPaid : approve)(s, runId);
    }
    expect(await employee.query(api.hrPayroll.myPayslips, {})).toMatchObject([{ net: 48_000, runStatus: "paid" }]);
    expect(await employee.query(api.hrPayroll.payslip, { payslipId: slipId })).toMatchObject({ net: 48_000 });
    for (const who of [manager, peer]) {
      await expect(who.query(api.hrPayroll.payslip, { payslipId: slipId })).rejects.toThrow(/cannot view this payslip/);
      expect(await who.query(api.hrPayroll.myPayslips, {})).toEqual([]);
    }
    expect(await hr.query(api.hrPayroll.payslip, { payslipId: slipId })).toMatchObject({ employeeName: "employee" });

    // A reporting manager gets no pay of anyone anywhere.
    const target = { employeeId: ids.employee.employee };
    const refused = [
      () => manager.query(api.hrPayroll.listRuns, {}),
      () => manager.query(api.hrPayroll.getRun, { runId }),
      () => manager.query(api.hrPayroll.dashboard, {}),
      () => manager.query(api.hrPayroll.bankSheet, { runId }),
      () => manager.query(api.hrPayroll.exportRows, { runId, kind: "register" }),
      () => manager.query(api.hrPayroll.settings, {}),
      () => manager.query(api.hrPayroll.adjustmentsForPeriod, { periodKey: "2026-09" }),
      () => manager.query(api.hrPayReports.payRegister, { periodKey: "2026-09" }),
      () => manager.query(api.hrPayReports.statutory, { periodKey: "2026-09" }),
      () => manager.query(api.hrPayReports.ctc, {}),
      () => manager.query(api.hrPayReports.yearToDate, { financialYear: "2026-27" }),
      () => manager.query(api.hrPayReports.form12bb, { ...target, financialYear: "2026-27" }),
      () => manager.query(api.hrLoans.all, {}),
      () => manager.query(api.hrLoans.forEmployee, target),
      () => manager.query(api.hrSalaryRevisions.pending, {}),
      () => manager.query(api.hrSalaryRevisions.history, target),
      () => manager.query(api.hrTaxDeclarations.estimateTds, target),
      () => manager.query(api.hrTaxDeclarations.listForYear, { financialYear: "2026-27" }),
    ];
    for (const call of refused) await expect(call()).rejects.toThrow();
    // An employee, the same; their own is theirs.
    for (const call of [
      () => employee.query(api.hrPayroll.listRuns, {}),
      () => employee.query(api.hrLoans.forEmployee, { employeeId: ids.peer.employee }),
      () => employee.query(api.hrPayReports.payRegister, { periodKey: "2026-09" }),
    ]) {
      await expect(call()).rejects.toThrow();
    }
    expect(await employee.query(api.hrLoans.forEmployee, target)).toEqual([]);
    expect(await employee.query(api.hrTaxDeclarations.estimateTds, target)).toMatchObject({ annualTds: 0 });

    // Freelancers and the signed out get nothing at all.
    for (const who of [freelancer, t]) {
      await expect(who.query(api.hrPayroll.myPayslips, {})).rejects.toThrow(/Not authorized/);
      await expect(who.mutation(api.hrLoans.request, loanArgs(1_000, 500))).rejects.toThrow(/Not authorized/);
      await expect(who.mutation(api.hrReimbursements.create, claim)).rejects.toThrow(/Not authorized/);
      await expect(who.mutation(api.hrPayroll.generateRun, { year: 2026, month: 10 })).rejects.toThrow(/Not authorized/);
    }

    // Settings: payroll people read them; super admins and HR change them, not the accountant.
    expect(await accountant.query(api.hrPayroll.settings, {})).toMatchObject({ payDaysBasis: "calendar", esiCeiling: 21_000 });
    await expect(employee.query(api.hrPayroll.settings, {})).rejects.toThrow(/Not authorized/);
    await expect(accountant.mutation(api.hrPayroll.saveSettings, { payDay: 7 })).rejects.toThrow(/Not authorized/);
    await hr.mutation(api.hrPayroll.saveSettings, { payDay: 7, legalName: "  Ecultify Pvt Ltd ", payslipFooter: "Computer generated." });
    expect(await hr.query(api.hrPayroll.payslip, { payslipId: slipId })).toMatchObject({
      organisation: { legalName: "Ecultify Pvt Ltd" },
      footer: "Computer generated.",
    });
    await expect(hr.mutation(api.hrPayroll.saveSettings, { esiEmployeeRate: 120 })).rejects.toThrow(/between 0 and 100/);
  });

  it("has someone other than whoever generated a run approve it, and a super admin mark it paid", async () => {
    const s = await setup();
    const { t, ids, hr, admin, accountant } = s;
    await setSalary(s, ids.employee);
    const runId = await generate(s, 9); // the accountant
    await expect(accountant.mutation(api.hrPayroll.setRunStatus, { runId, status: "approved" })).rejects.toThrow(/You generated this run/);
    // Whoever generated it last is the one who may not approve it.
    await hr.mutation(api.hrPayroll.generateRun, { year: 2026, month: 9 });
    await expect(approve(s, runId)).rejects.toThrow(/You generated this run/);
    await accountant.mutation(api.hrPayroll.setRunStatus, { runId, status: "approved" });
    for (const who of [hr, accountant]) {
      await expect(who.mutation(api.hrPayroll.setRunStatus, { runId, status: "paid" })).rejects.toThrow(/Only a super admin/);
    }
    await markPaid(s, runId);

    // The only payroll person left approves their own run.
    await t.run(async (ctx) => {
      await ctx.db.patch(ids.hr.user, { isHR: false });
      await ctx.db.patch(ids.admin2.user, { isSuperAdmin: false });
      await ctx.db.patch(ids.accountant.user, { isAccountant: false });
    });
    const oct = await admin.mutation(api.hrPayroll.generateRun, { year: 2026, month: 10 });
    await admin.mutation(api.hrPayroll.setRunStatus, { runId: oct, status: "approved" });
    await admin.mutation(api.hrPayroll.setRunStatus, { runId: oct, status: "paid" });
  });

  it("never lets anyone decide their own pay, and leaves revisions and loans to a super admin", async () => {
    const s = await setup();
    const { t, ids, hr, admin, admin2, accountant, manager, employee, peer, other } = s;
    const revision = (p: Who) => ({ employeeId: p.employee, ...HIGH, effectiveFrom: "2026-10-01", reason: "Annual review" });

    // Revisions: payroll proposes for someone else; only a super admin decides, never on their own.
    await expect(hr.mutation(api.hrSalaryRevisions.propose, revision(ids.hr))).rejects.toThrow(/cannot revise your own salary/);
    await expect(manager.mutation(api.hrSalaryRevisions.propose, revision(ids.employee))).rejects.toThrow(/Not authorized/);
    const forEmployee = await hr.mutation(api.hrSalaryRevisions.propose, revision(ids.employee));
    await expect(accountant.mutation(api.hrSalaryRevisions.propose, revision(ids.employee))).rejects.toThrow(/already waiting/);
    for (const who of [hr, accountant, manager]) {
      await expect(who.mutation(api.hrSalaryRevisions.decide, { id: forEmployee, approve: true })).rejects.toThrow(/Only a super admin/);
    }
    const forAdmin = await accountant.mutation(api.hrSalaryRevisions.propose, revision(ids.admin));
    await expect(admin.mutation(api.hrSalaryRevisions.decide, { id: forAdmin, approve: true })).rejects.toThrow(
      /cannot approve your own salary revision/,
    );
    await admin2.mutation(api.hrSalaryRevisions.decide, { id: forAdmin, approve: true });
    await expect(admin.mutation(api.hrSalaryRevisions.decide, { id: forEmployee, approve: false })).rejects.toThrow(/short note/);
    expect(await admin.mutation(api.hrSalaryRevisions.decide, { id: forEmployee, approve: false, note: "Next cycle" })).toBe("rejected");
    // A rejected proposal stays with payroll; the employee sees only what was approved.
    expect(await employee.query(api.hrSalaryRevisions.mine, {})).toEqual([]);
    expect(await hr.query(api.hrSalaryRevisions.history, { employeeId: ids.employee.employee })).toHaveLength(1);

    // Loans: ask for your own, or payroll sets one up for someone else; a super admin decides.
    const asked = await employee.mutation(api.hrLoans.request, loanArgs(10_000, 2_000, "2026-10"));
    await expect(hr.mutation(api.hrLoans.create, { employeeId: ids.hr.employee, ...loanArgs(10_000, 2_000) })).rejects.toThrow(
      /cannot set up your own loan/,
    );
    await expect(manager.mutation(api.hrLoans.create, { employeeId: ids.employee.employee, ...loanArgs(10_000, 2_000) })).rejects.toThrow(
      /Not authorized/,
    );
    for (const who of [hr, accountant, manager]) {
      await expect(who.mutation(api.hrLoans.decide, { id: asked, approve: true })).rejects.toThrow(/Only a super admin/);
    }
    const adminLoan = await admin.mutation(api.hrLoans.request, loanArgs(10_000, 2_000));
    await expect(admin.mutation(api.hrLoans.decide, { id: adminLoan, approve: true })).rejects.toThrow(/cannot approve your own loan/);
    await admin2.mutation(api.hrLoans.decide, { id: adminLoan, approve: true });
    await expect(admin.mutation(api.hrLoans.pause, { id: adminLoan })).rejects.toThrow(/cannot pause your own loan/);
    await expect(employee.mutation(api.hrLoans.pause, { id: asked })).rejects.toThrow(/Not authorized/);
    expect(await admin.mutation(api.hrLoans.decide, { id: asked, approve: true })).toBe("active");

    // Claims: the reporting manager or payroll decides in one step; never the claimant, not even a super admin.
    const adminClaim = await admin.mutation(api.hrReimbursements.create, claim);
    await expect(admin.mutation(api.hrReimbursements.decide, { id: adminClaim, approve: true })).rejects.toThrow(/your own claim/);
    expect(await hr.mutation(api.hrReimbursements.decide, { id: adminClaim, approve: true })).toBe("approved");
    const employeeClaim = await employee.mutation(api.hrReimbursements.create, claim);
    await expect(employee.mutation(api.hrReimbursements.decide, { id: employeeClaim, approve: true })).rejects.toThrow(/your own claim/);
    await expect(other.mutation(api.hrReimbursements.decide, { id: employeeClaim, approve: true })).rejects.toThrow(
      /reporting manager or a payroll person/,
    );
    expect((await manager.query(api.hrReimbursements.pending, {})).map((c) => c._id)).toEqual([employeeClaim]);
    expect(await peer.query(api.hrReimbursements.pending, {})).toEqual([]);
    await expect(employee.query(api.hrReimbursements.list, {})).rejects.toThrow(/Only reporting managers and payroll people/);
    expect(await manager.mutation(api.hrReimbursements.decide, { id: employeeClaim, approve: true })).toBe("approved");

    // Declarations: payroll verifies, never their own.
    await hr.mutation(api.hrTaxDeclarations.save, { financialYear: "2026-27", regime: "old", sections: [{ code: "80C", declared: 50_000 }] });
    await hr.mutation(api.hrTaxDeclarations.submit, { financialYear: "2026-27" });
    const [declaration] = await accountant.query(api.hrTaxDeclarations.listForYear, { financialYear: "2026-27" });
    await expect(hr.mutation(api.hrTaxDeclarations.verify, { id: declaration._id, codes: ["80C"], verified: true })).rejects.toThrow(
      /verify your own declaration/,
    );
    await expect(manager.mutation(api.hrTaxDeclarations.verify, { id: declaration._id, codes: ["80C"], verified: true })).rejects.toThrow(
      /Not authorized/,
    );
    await accountant.mutation(api.hrTaxDeclarations.verify, { id: declaration._id, codes: ["80C"], verified: true });
    expect((await hr.query(api.hrTaxDeclarations.mine, {})).declaration?.status).toBe("verified");

    // Adjustments: never to your own pay.
    const bonus = { periodKey: "2026-09", kind: "earning" as const, label: "Bonus", amount: 5_000 };
    await expect(hr.mutation(api.hrPayroll.addAdjustment, { employeeId: ids.hr.employee, ...bonus })).rejects.toThrow(/adjust your own pay/);
    await hr.mutation(api.hrPayroll.addAdjustment, { employeeId: ids.employee.employee, ...bonus });

    // Every one of those money changes left a line in the audit log.
    const actions = new Set((await t.run((ctx) => ctx.db.query("hrAuditLog").collect())).map((a) => a.action));
    for (const action of [
      "salary.revision.proposed",
      "salary.revision.approved",
      "salary.revision.rejected",
      "salary.updated",
      "loan.requested",
      "loan.approved",
      "expense.requested",
      "expense.approved",
      "tax.saved",
      "tax.submitted",
      "tax.section.verified",
      "payroll.adjustment.added",
    ]) {
      expect(actions).toContain(action);
    }
  });
});

describe("pay days", () => {
  it("measures the month on each basis, with holidays only on working days and elected ones per person", async () => {
    const s = await setup();
    const { ids } = s;
    await setSalary(s, ids.employee);
    await setSalary(s, ids.peer);
    await insertRow(s, "hrHolidays", { name: "Founders day", date: "2026-09-16", year: 2026, optional: false });
    const picked = await insertRow(s, "hrHolidays", { name: "Onam", date: "2026-09-17", year: 2026, optional: true });
    await insertRow(s, "hrHolidays", { name: "Other", date: "2026-09-18", year: 2026, optional: true });
    await insertRow(s, "hrHolidayElections", { employeeId: ids.employee.employee, holidayId: picked, year: 2026 });
    // Absent on a Monday costs a day; on the holiday or a Saturday, nothing.
    for (const date of ["2026-09-14", "2026-09-16", "2026-09-19"]) await absent(s, ids.employee, date);

    const expected = {
      calendar: { employee: [30, 29, 19_333.33], peer: [30, 30] },
      working: { employee: [20, 19, 19_000], peer: [21, 21] },
      fixed26: { employee: [26, 25, 19_230.77], peer: [26, 26] },
      fixed30: { employee: [30, 29, 19_333.33], peer: [30, 30] },
    };
    for (const [basis, want] of Object.entries(expected)) {
      await s.hr.mutation(api.hrPayroll.saveSettings, { payDaysBasis: basis as keyof typeof expected });
      const runId = await generate(s, 9);
      const mine = await slipOf(s, runId, ids.employee);
      const peers = await slipOf(s, runId, ids.peer);
      expect([mine.workingDays, mine.paidDays, pick(mine.earnings, "Basic")], basis).toEqual(want.employee);
      expect([peers.workingDays, peers.paidDays], basis).toEqual(want.peer);
      expect(mine.lopDays).toBe(1);
    }
  });

  it("prorates a joiner and a leaver, and pays nobody who is not on the payroll that month", async () => {
    const s = await setup();
    const joiner = await s.add("joiner", {}, { joiningDate: "2026-09-16" });
    // Their last day has passed, so the login is off and they are off the staff list: still owed the month.
    const leaver = await s.add("leaver", { isDeactivated: true }, { status: "resigned", exitDate: "2026-09-10" });
    const gone = await s.add("gone", { isDeactivated: true }, { status: "resigned", exitDate: "2026-08-20" });
    const partner = await s.add("partner", {}, { employmentType: "partner" });
    const future = await s.add("future", {}, { joiningDate: "2026-10-05" });
    const later = await s.add("later");
    await setSalary(s, joiner, FULL, "2026-09-16");
    await setSalary(s, future, FULL, "2026-10-05");
    await setSalary(s, later, FULL, "2026-10-01");
    // Nobody can give a partner a salary now; one left on file from before is still never paid.
    for (const p of [leaver, gone, partner]) await insertRow(s, "hrSalaryStructures", { ...salary(p), active: true });

    const runId = await generate(s, 9);
    const slips = await slipsOf(s, runId);
    expect(slips.map((x) => x.employeeId).sort()).toEqual([joiner.employee, leaver.employee].sort());
    const joined = await slipOf(s, runId, joiner);
    expect(joined).toMatchObject({ workingDays: 30, paidDays: 15, lopDays: 15, gross: 25_000, net: 23_900 });
    // PF on the basic earned, both shares; professional tax in full.
    expect([pick(joined.deductions, LABEL.pf), pick(joined.employerContributions, LABEL.pfEmployer), pick(joined.deductions, LABEL.pt)]).toEqual([
      900, 900, 200,
    ]);
    expect(await slipOf(s, runId, leaver)).toMatchObject({ paidDays: 10, lopDays: 20, gross: 16_666.66, net: 15_866.66 });

    // The month after, the leaver is gone and the later salary has started.
    const october = await slipsOf(s, await generate(s, 10));
    expect(october.map((x) => x.employeeId).sort()).toEqual([joiner.employee, future.employee, later.employee].sort());
    // Joined on the 5th of a 31-day month: 27 days paid.
    expect(october.find((x) => x.employeeId === future.employee)).toMatchObject({ workingDays: 31, paidDays: 27 });
  });

  it("takes off absent days, short days and unpaid leave, and nothing for paid leave", async () => {
    const s = await setup();
    const { ids } = s;
    await setSalary(s, ids.employee);
    const unpaid = await s.t.run((ctx) =>
      ctx.db.insert("hrLeaveTypes", { name: "Leave without pay", code: "LWP", annualQuota: 0, paid: false, active: true }),
    );
    const leave = (leaveTypeId: Id<"hrLeaveTypes">, startDate: string, endDate: string, status: Doc<"hrLeaveRequests">["status"], halfDay?: "first_half") =>
      insertRow(s, "hrLeaveRequests", {
        employeeId: ids.employee.employee,
        leaveTypeId,
        startDate,
        endDate,
        days: 1,
        reason: "Away",
        status,
        halfDay,
        appliedAt: Date.now(),
      });
    await absent(s, ids.employee, "2026-09-14");
    await absent(s, ids.employee, "2026-09-15", "half_day"); // short hours
    await leave(unpaid, "2026-09-17", "2026-09-21", "approved"); // Thu to Mon: 3 working days
    const halfLeave = await leave(unpaid, "2026-09-22", "2026-09-22", "approved", "first_half");
    // The half-day leave's own attendance row is the leave's to count, not a second short day.
    await insertRow(s, "hrAttendance", {
      employeeId: ids.employee.employee,
      date: "2026-09-22",
      status: "half_day",
      source: "manual",
      leaveRequestId: halfLeave,
    });
    await leave(ids.leaveType, "2026-09-23", "2026-09-23", "approved"); // paid
    await leave(unpaid, "2026-09-24", "2026-09-24", "pending");
    await leave(unpaid, "2026-09-25", "2026-09-25", "rejected");

    const slip = await slipOf(s, await generate(s, 9), ids.employee);
    // 1 + 0.5 + 3 + 0.5 = 5 of 30.
    expect(slip).toMatchObject({ workingDays: 30, lopDays: 5, paidDays: 25, gross: 41_666.66, net: 39_966.66 });
    expect(slip.earnings.map((l) => l.amount)).toEqual([16_666.67, 8_333.33, 1_333.33, 15_333.33]);
  });
});

describe("statutory lines and tax", () => {
  it("charges ESI at the ceiling and not a rupee above, shows the employer's share without deducting it", async () => {
    const s = await setup();
    const low = await s.add("low");
    const edge = await s.add("edge");
    await setSalary(s, low, LOW);
    await setSalary(s, edge, { ...LOW, specialAllowance: 4_201 });

    let runId = await generate(s, 9);
    expect(await slipOf(s, runId, low)).toMatchObject({
      deductions: [
        { label: LABEL.pf, amount: 1_260 },
        { label: LABEL.esi, amount: 158 },
        { label: LABEL.pt, amount: 200 },
      ],
      employerContributions: [
        { label: LABEL.pfEmployer, amount: 1_260 },
        { label: LABEL.esiEmployer, amount: 683 },
      ],
      gross: 21_000,
      net: 19_382,
    });
    expect(await slipOf(s, runId, edge)).toMatchObject({
      employerContributions: [{ label: LABEL.pfEmployer, amount: 1_260 }],
      gross: 21_001,
      net: 19_541,
    });
    const run = await s.accountant.query(api.hrPayroll.getRun, { runId });
    expect(run?.run).toMatchObject({ totalEmployer: 3_203, totalNet: 38_923 });

    // Each line switches off in settings.
    await s.hr.mutation(api.hrPayroll.saveSettings, { esiEnabled: false, pfEnabled: false, ptEnabled: false });
    runId = await generate(s, 9);
    expect(await slipOf(s, runId, low)).toMatchObject({ deductions: [], employerContributions: [], net: 21_000 });
  });

  it("takes TDS from a verified declaration over the months left, else from the structure", async () => {
    const s = await setup();
    const { ids, employee, accountant, hr } = s;
    await setSalary(s, ids.employee, HIGH);
    const tds = async (month: number) => pick((await slipOf(s, await generate(s, month), ids.employee)).deductions, LABEL.tds);

    // August, before any declaration: the structure's 5,000. Paid.
    expect(await tds(8)).toBe(5_000);
    await lock(s, (await s.t.run((ctx) => ctx.db.query("hrPayrollRuns").first()))!._id);

    await employee.mutation(api.hrTaxDeclarations.save, {
      financialYear: "2026-27",
      regime: "new",
      sections: [{ code: "80C", declared: 100_000 }],
    });
    await employee.mutation(api.hrTaxDeclarations.submit, { financialYear: "2026-27" });
    // Submitted is not verified.
    expect(await tds(9)).toBe(5_000);
    const [declaration] = await accountant.query(api.hrTaxDeclarations.listForYear, { financialYear: "2026-27" });
    await accountant.mutation(api.hrTaxDeclarations.verify, { id: declaration._id, codes: ["80C"], verified: true });
    // New regime on 18L: 1,50,800 for the year, less August's 5,000, over the 7 months September to March.
    expect(await employee.query(api.hrTaxDeclarations.estimateTds, { employeeId: ids.employee.employee })).toMatchObject({ annualTds: 150_800 });
    expect(await tds(9)).toBe(20_829);
    await hr.mutation(api.hrPayroll.saveSettings, { tdsFromDeclarations: false });
    expect(await tds(9)).toBe(5_000);
  });

  it("verifies a declaration with nothing claimed, so its regime sets the TDS", async () => {
    const s = await setup();
    const { ids, employee, accountant } = s;
    await setSalary(s, ids.employee, HIGH);
    const tds = async (month: number) => pick((await slipOf(s, await generate(s, month), ids.employee)).deductions, LABEL.tds);
    await employee.mutation(api.hrTaxDeclarations.save, { financialYear: "2026-27", regime: "new", sections: [] });
    await employee.mutation(api.hrTaxDeclarations.submit, { financialYear: "2026-27" });
    const [declaration] = await accountant.query(api.hrTaxDeclarations.listForYear, { financialYear: "2026-27" });
    expect(declaration.sections).toEqual([]);
    await accountant.mutation(api.hrTaxDeclarations.verify, { id: declaration._id, codes: [], verified: true });
    expect((await employee.query(api.hrTaxDeclarations.mine, {})).declaration?.status).toBe("verified");
    // New regime on 18L: 1,50,800 for the year over the 7 months September to March.
    expect(await tds(9)).toBe(21_543);
  });
});

describe("loans and advances", () => {
  it("recovers across runs to closure, skips a paused month, and never counts a draft twice", async () => {
    const s = await setup();
    const { ids, hr, accountant, employee } = s;
    await setSalary(s, ids.employee);
    await setSalary(s, ids.peer);
    const loan = await approvedLoan(s, ids.employee, loanArgs(2_500, 1_000));
    const advance = await approvedLoan(s, ids.peer, { ...loanArgs(1_500, 1_000), kind: "advance" });
    const line = async (runId: Id<"hrPayrollRuns">, p: Who, label: string = LABEL.loan) =>
      pick((await slipOf(s, runId, p)).deductions, label);
    const repayments = () => s.t.run((ctx) => ctx.db.query("hrLoanRepayments").collect());

    // September, generated twice: one instalment each, nothing recorded until paid.
    await generate(s, 9);
    const sep = await generate(s, 9);
    expect(await line(sep, ids.employee)).toBe(1_000);
    expect(await line(sep, ids.peer, LABEL.advance)).toBe(1_000);
    expect((await slipsOf(s, sep)).length).toBe(2);
    expect((await accountant.query(api.hrPayroll.getRun, { runId: sep }))?.run).toMatchObject({ totalDeductions: 6_000, totalNet: 94_000 });
    expect(await repayments()).toEqual([]);

    // October drawn up while September is approved but not paid: it takes only what September leaves.
    await lock(s, sep, false);
    let oct = await generate(s, 10);
    expect(await line(oct, ids.employee)).toBe(1_000);
    expect(await line(oct, ids.peer, LABEL.advance)).toBe(500);
    await expect(hr.mutation(api.hrLoans.close, { id: loan, settlementAmount: 0 })).rejects.toThrow(/approved pay run/);

    await markPaid(s, sep);
    expect(await outstanding(s, loan)).toMatchObject({ repaid: 1_000, outstanding: 1_500, status: "active" });

    // Paused after October was drawn up: October cannot be approved until it is generated again.
    await hr.mutation(api.hrLoans.pause, { id: loan });
    await expect(approve(s, oct)).rejects.toThrow(/A loan changed/);
    oct = await generate(s, 10);
    expect(await line(oct, ids.employee)).toBe(0);
    expect(await line(oct, ids.peer, LABEL.advance)).toBe(500);
    await lock(s, oct);
    expect(await outstanding(s, advance)).toMatchObject({ status: "closed", repaid: 1_500, outstanding: 0 });
    expect(await outstanding(s, loan)).toMatchObject({ status: "paused", outstanding: 1_500 });

    await accountant.mutation(api.hrLoans.resume, { id: loan });
    const nov = await generate(s, 11);
    expect(await line(nov, ids.employee)).toBe(1_000);
    await lock(s, nov);
    const dec = await generate(s, 12);
    // The last instalment is only what is left.
    expect(await line(dec, ids.employee)).toBe(500);
    await lock(s, dec);
    expect(await outstanding(s, loan)).toMatchObject({ status: "closed", repaid: 2_500, outstanding: 0 });
    expect(await line(await generate(s, 1, 2027), ids.employee)).toBe(0);
    expect(await employee.query(api.hrLoans.mine, {})).toMatchObject([{ status: "closed", outstanding: 0 }]);
    expect((await repayments()).filter((r) => r.loanId === loan).map((r) => [r.periodKey, r.amount])).toEqual([
      ["2026-09", 1_000],
      ["2026-11", 1_000],
      ["2026-12", 500],
    ]);
  });

  it("recovers everything still owed in someone's last month, paused or not, stopping at net pay", async () => {
    const s = await setup();
    const { ids, hr } = s;
    await s.t.run((ctx) => ctx.db.patch(ids.employee.employee, { status: "notice_period", exitDate: "2026-09-30" }));
    await setSalary(s, ids.employee);
    const first = await approvedLoan(s, ids.employee, loanArgs(30_000, 5_000));
    const second = await approvedLoan(s, ids.employee, loanArgs(25_000, 5_000, "2026-12"));
    await hr.mutation(api.hrLoans.pause, { id: second });

    const runId = await generate(s, 9);
    const slip = await slipOf(s, runId, ids.employee);
    expect(slip.loans).toEqual([
      { loanId: first, amount: 30_000 },
      { loanId: second, amount: 18_000 },
    ]);
    expect(slip.net).toBe(0);
    expect(slip.notes).toEqual([expect.stringMatching(/stopped at net pay: ₹18,000 of the ₹25,000/)]);
    await lock(s, runId);
    expect(await outstanding(s, first)).toMatchObject({ status: "closed", outstanding: 0 });
    expect(await outstanding(s, second)).toMatchObject({ status: "paused", outstanding: 7_000 });
  });
});

describe("revisions, locks and claims", () => {
  it("approves a revision into months already paid and owes the difference as arrears next month", async () => {
    const s = await setup();
    const { ids, hr, admin, employee, manager } = s;
    await setSalary(s, ids.employee);
    await lock(s, await generate(s, 8));
    await lock(s, await generate(s, 9));
    const oct = await generate(s, 10);

    const raise = { ...FULL, ctcAnnual: 720_000, basic: 24_000, hra: 12_000, specialAllowance: 22_400 }; // 60,000 a month
    const id = await hr.mutation(api.hrSalaryRevisions.propose, {
      employeeId: ids.employee.employee,
      ...raise,
      effectiveFrom: "2026-08-01",
      reason: "Annual review",
    });
    expect(await employee.query(api.hrSalaryRevisions.mine, {})).toEqual([]);
    await admin.mutation(api.hrSalaryRevisions.decide, { id, approve: true, note: "Well earned" });

    const decided = (await hr.query(api.hrSalaryRevisions.history, { employeeId: ids.employee.employee }))[0];
    expect(decided).toMatchObject({ status: "approved", arrears: { periodKey: "2026-10", months: 2, amount: 20_000 } });
    expect(await employee.query(api.hrPayroll.structureFor, { employeeId: ids.employee.employee })).toMatchObject({ basic: 24_000 });
    expect(await employee.query(api.hrSalaryRevisions.mine, {})).toMatchObject([{ status: "approved" }]);
    await expect(manager.query(api.hrSalaryRevisions.history, { employeeId: ids.employee.employee })).rejects.toThrow();

    // October was drawn up on the old salary: it has to be generated again before it is approved.
    await expect(approve(s, oct)).rejects.toThrow(/Generate it again/);
    const slip = await slipOf(s, await generate(s, 10), ids.employee);
    expect(pick(slip.earnings, "Basic")).toBe(24_000);
    expect(pick(slip.earnings, LABEL.arrears)).toBe(20_000);
    expect(slip).toMatchObject({ gross: 80_000, net: 78_000 });
    await lock(s, oct);
  });

  it("locks an approved or paid run: no regenerate, no adjustment changes, no going back", async () => {
    const s = await setup();
    const { ids, hr } = s;
    await setSalary(s, ids.employee);
    const sep = await generate(s, 9);
    const bonus = { employeeId: ids.employee.employee, periodKey: "2026-09", kind: "earning" as const, label: "Bonus", amount: 5_000 };
    const early = await hr.mutation(api.hrPayroll.addAdjustment, bonus);
    // A change to a draft's adjustments means generating it again first.
    await expect(approve(s, sep)).rejects.toThrow(/Generate it again/);
    await expect(hr.mutation(api.hrPayroll.addAdjustment, { ...bonus, label: LABEL.claims })).rejects.toThrow(/payroll adds itself/);
    await generate(s, 9);
    expect(pick((await slipOf(s, sep, ids.employee)).earnings, "Bonus")).toBe(5_000);
    await approve(s, sep);

    await expect(generate(s, 9)).rejects.toThrow(/already approved/);
    await expect(hr.mutation(api.hrPayroll.addAdjustment, bonus)).rejects.toThrow(/add it to the next month/);
    await expect(hr.mutation(api.hrPayroll.removeAdjustment, { id: early })).rejects.toThrow(/locked/);
    await expect(approve(s, sep)).rejects.toThrow(/already approved/);
    const oct = await generate(s, 10);
    await expect(markPaid(s, oct)).rejects.toThrow(/Approve the run/);
    await markPaid(s, sep);
    await expect(markPaid(s, sep)).rejects.toThrow(/already paid/);
    await expect(generate(s, 9)).rejects.toThrow(/already paid/);
    expect(await hr.query(api.hrPayroll.adjustmentsForPeriod, { periodKey: "2026-09" })).toMatchObject({ locked: true, runStatus: "paid" });
  });

  it("pays approved claims with salary and marks them paid with the run", async () => {
    const s = await setup();
    const { t, ids, manager, employee } = s;
    await setSalary(s, ids.employee);
    const cab = await employee.mutation(api.hrReimbursements.create, claim);
    const lunch = await employee.mutation(api.hrReimbursements.create, { ...claim, category: "meals", amount: 800 });
    for (const id of [cab, lunch]) await manager.mutation(api.hrReimbursements.decide, { id, approve: true });

    await generate(s, 9);
    const sep = await generate(s, 9);
    expect(pick((await slipOf(s, sep, ids.employee)).earnings, LABEL.claims)).toBe(2_000);
    // Taken back while September is a draft: approving it is refused until it is generated again.
    await manager.mutation(api.hrReimbursements.undoDecision, { id: lunch });
    await expect(approve(s, sep)).rejects.toThrow(/expense claim changed/);
    await generate(s, 9);
    expect(await slipOf(s, sep, ids.employee)).toMatchObject({ gross: 51_200, net: 49_200 });
    await approve(s, sep);
    await expect(manager.mutation(api.hrReimbursements.undoDecision, { id: cab })).rejects.toThrow(/approved payroll for 2026-09/);

    // Approved after September was drawn up: it waits for October.
    const parking = await employee.mutation(api.hrReimbursements.create, { ...claim, amount: 500 });
    await manager.mutation(api.hrReimbursements.decide, { id: parking, approve: true });
    await markPaid(s, sep);
    const status = async (id: Id<"hrReimbursements">) => (await t.run((ctx) => ctx.db.get(id)))!;
    expect(await status(cab)).toMatchObject({ status: "paid", paidInRunId: sep });
    expect(await status(parking)).toMatchObject({ status: "approved" });
    expect((await status(parking)).paidInRunId).toBeUndefined();
    const told = await t.run((ctx) => ctx.db.query("notifications").collect());
    expect(told.filter((n) => n.kind === "expense.paid" && n.recipientId === ids.employee.user)).toHaveLength(1);

    await manager.mutation(api.hrReimbursements.decide, { id: lunch, approve: true });
    expect(pick((await slipOf(s, await generate(s, 10), ids.employee)).earnings, LABEL.claims)).toBe(1_300);
  });
});

describe("bank sheet and reports", () => {
  it("gives the bank sheet only for a locked run and flags who has no bank details", async () => {
    const s = await setup();
    const { t, ids, accountant, manager } = s;
    await t.run((ctx) => ctx.db.patch(ids.employee.employee, { bankName: "HDFC", bankAccountNumber: "1234", ifscCode: "HDFC0000001" }));
    await t.run((ctx) => ctx.db.patch(ids.peer.employee, { bankAccountNumber: "5678" }));
    await setSalary(s, ids.employee);
    await setSalary(s, ids.peer);
    const runId = await generate(s, 9);
    await expect(accountant.query(api.hrPayroll.bankSheet, { runId })).rejects.toThrow(/Approve the run/);
    await lock(s, runId, false);
    const sheet = await accountant.query(api.hrPayroll.bankSheet, { runId });
    expect(sheet).toMatchObject({ periodKey: "2026-09", totalNet: 96_000, missingBankDetails: ["peer"] });
    expect(sheet.rows.find((r) => r.name === "employee")).toMatchObject({
      bankName: "HDFC",
      accountNumber: "1234",
      ifsc: "HDFC0000001",
      net: 48_000,
      missingBankDetails: false,
    });
    expect((await accountant.query(api.hrPayroll.exportRows, { runId, kind: "bank" })).missingBankDetails).toEqual(["peer"]);
    await expect(manager.query(api.hrPayroll.bankSheet, { runId })).rejects.toThrow(/Not authorized/);
  });

  it("adds every report up to the payslips to the rupee", async () => {
    const s = await setup();
    const { ids, hr, accountant, employee, manager, peer } = s;
    const low = await s.add("low");
    await setSalary(s, ids.employee);
    await setSalary(s, ids.peer, HIGH);
    await setSalary(s, low, LOW);
    await absent(s, ids.employee, "2026-09-14");
    await approvedLoan(s, ids.employee, loanArgs(2_500, 1_000));
    const cab = await employee.mutation(api.hrReimbursements.create, claim);
    await manager.mutation(api.hrReimbursements.decide, { id: cab, approve: true });
    await employee.mutation(api.hrTaxDeclarations.save, {
      financialYear: "2026-27",
      regime: "old",
      sections: [
        { code: "80C", declared: 50_000 },
        { code: "80D", declared: 20_000 },
      ],
    });
    await employee.mutation(api.hrTaxDeclarations.submit, { financialYear: "2026-27" });
    const [declaration] = await accountant.query(api.hrTaxDeclarations.listForYear, { financialYear: "2026-27" });
    await accountant.mutation(api.hrTaxDeclarations.verify, { id: declaration._id, codes: ["80C"], verified: true });
    // One of each thing still waiting, for the dashboard.
    await peer.mutation(api.hrReimbursements.create, { ...claim, amount: 300 });
    await peer.mutation(api.hrLoans.request, loanArgs(5_000, 1_000));
    await hr.mutation(api.hrSalaryRevisions.propose, { employeeId: low.employee, ...LOW, ctcAnnual: 300_000, effectiveFrom: "2026-10-01", reason: "Promotion" });
    await hr.mutation(api.hrPayroll.saveSettings, { payDay: 7 });

    const runId = await generate(s, 9);
    await lock(s, runId);
    const run = (await accountant.query(api.hrPayroll.getRun, { runId }))!.run;
    const slips = await slipsOf(s, runId);
    const sum = (f: (x: (typeof slips)[number]) => number) => Math.round(slips.reduce((n, x) => n + f(x), 0) * 100) / 100;
    expect(run).toMatchObject({
      employeeCount: 3,
      totalGross: sum((x) => x.gross),
      totalDeductions: sum((x) => x.totalDeductions),
      totalNet: sum((x) => x.net),
      totalEmployer: sum((x) => pick(x.employerContributions, LABEL.pfEmployer) + pick(x.employerContributions, LABEL.esiEmployer)),
    });
    type Report = { header: string[]; rows: (string | number)[][]; totals: (string | number)[] };
    const total = (r: Report, column: string) => r.totals[r.header.indexOf(column)];
    const cell = (r: Report, name: string, column: string) => r.rows.find((row) => row[1] === name)![r.header.indexOf(column)];

    const register = await accountant.query(api.hrPayReports.payRegister, { periodKey: "2026-09" });
    expect([total(register, "Gross"), total(register, "Total deductions"), total(register, "Net"), total(register, "Employer contributions")]).toEqual([
      run.totalGross,
      run.totalDeductions,
      run.totalNet,
      run.totalEmployer,
    ]);
    expect(cell(register, "employee", "Net")).toBe((await slipOf(s, runId, ids.employee)).net);
    expect(cell(register, "employee", "LOP days")).toBe(1);

    const statutory = await accountant.query(api.hrPayReports.statutory, { periodKey: "2026-09" });
    expect(statutory.header.slice(3).map((c) => total(statutory, c))).toEqual([
      sum((x) => pick(x.deductions, LABEL.pf)),
      sum((x) => pick(x.employerContributions, LABEL.pfEmployer)),
      158,
      683,
      600,
      5_000,
    ]);
    expect(Number(total(statutory, "PF employer")) + Number(total(statutory, "ESI employer"))).toBe(run.totalEmployer);

    const byDepartment = await accountant.query(api.hrPayReports.byDepartment, { periodKey: "2026-09" });
    expect(byDepartment.rows).toEqual([["Design", 3, run.totalGross, run.totalDeductions, run.totalNet, run.totalEmployer]]);

    const ytd = await accountant.query(api.hrPayReports.yearToDate, { financialYear: "2026-27" });
    expect([total(ytd, "Gross"), total(ytd, "Net"), total(ytd, "TDS"), total(ytd, "Months paid")]).toEqual([run.totalGross, run.totalNet, 5_000, 3]);

    const claims = await accountant.query(api.hrPayReports.reimbursements, { from: "2026-09-01", to: "2026-09-30" });
    expect(claims.rows).toEqual([["", "employee", "2026-09-10", "travel", "Client visit cab", "paid", "2026-09", 1_200]]);
    expect(total(claims, "Amount")).toBe(sum((x) => pick(x.earnings, LABEL.claims)));

    const loans = await accountant.query(api.hrPayReports.loansOutstanding, {});
    expect([cell(loans, "employee", "Repaid"), cell(loans, "employee", "Outstanding")]).toEqual([
      sum((x) => pick(x.deductions, LABEL.loan)),
      1_500,
    ]);

    const ctc = await accountant.query(api.hrPayReports.ctc, {});
    expect(total(ctc, "Annual CTC")).toBe(600_000 + 1_800_000 + 252_000);

    const form = await accountant.query(api.hrPayReports.form12bb, { employeeId: ids.employee.employee, financialYear: "2026-27" });
    expect(form).toMatchObject({ regime: "old", status: "submitted" });
    expect(form.rows.map((r) => [r[2], r[3]])).toEqual([
      [50_000, 50_000],
      [20_000, 0],
    ]);
    expect([total(form, "Declared"), total(form, "Verified")]).toEqual([70_000, 50_000]);

    const journal = await accountant.query(api.hrPayroll.exportRows, { runId, kind: "journal" });
    expect(journal.rows.at(-1)!.at(-1)).toBe(run.totalNet);

    const home = await accountant.query(api.hrPayroll.dashboard, {});
    expect(home).toMatchObject({
      periodKey: "2026-09",
      state: "paid",
      totals: { gross: run.totalGross, deductions: run.totalDeductions, net: run.totalNet, employerContributions: run.totalEmployer },
      // Revisions and loans are a super admin's to decide, so the accountant has none waiting.
      pending: { reimbursements: 1, proofs: 1, revisions: 0, loans: 0 },
      nextPayDay: "2026-10-07",
    });
    expect((await s.admin.query(api.hrPayroll.dashboard, {})).pending).toEqual({ reimbursements: 1, proofs: 1, revisions: 1, loans: 1 });
    expect(home.noStructure.map((p) => p.name)).toEqual(["accountant", "admin", "admin2", "hr", "manager", "other"]);
  });

  it("splits a CTC by a template or the built-in split", async () => {
    const s = await setup();
    const { accountant, employee, hr, admin } = s;
    const lean = { name: "Lean", basicPercent: 50, hraPercent: 40, conveyanceCap: 0 };
    await expect(employee.mutation(api.hrPayroll.createTemplate, lean)).rejects.toThrow(/Not authorized/);
    // Templates are settings: super admins and HR change them, the accountant uses them, as the screen says.
    await expect(accountant.mutation(api.hrPayroll.createTemplate, lean)).rejects.toThrow(/Not authorized/);
    await expect(hr.mutation(api.hrPayroll.createTemplate, { ...lean, basicPercent: 150 })).rejects.toThrow(/between 0 and 100/);
    const templateId = await hr.mutation(api.hrPayroll.createTemplate, lean);
    expect(await accountant.query(api.hrPayroll.suggestBreakdown, { ctcAnnual: 600_000, templateId })).toMatchObject({
      basic: 25_000,
      hra: 10_000,
      conveyance: 0,
      specialAllowance: 15_000,
    });
    expect(await accountant.query(api.hrPayroll.suggestBreakdown, { ctcAnnual: 600_000 })).toMatchObject({ basic: 20_000, conveyance: 1_600 });
    await expect(accountant.mutation(api.hrPayroll.updateTemplate, { id: templateId, ...lean, name: "Mine" })).rejects.toThrow(/Not authorized/);
    await admin.mutation(api.hrPayroll.updateTemplate, { id: templateId, ...lean, name: "Leaner" });
    expect((await accountant.query(api.hrPayroll.listTemplates, {})).map((x) => x.name)).toEqual(["Leaner"]);
    await expect(accountant.mutation(api.hrPayroll.archiveTemplate, { id: templateId })).rejects.toThrow(/Not authorized/);
    await hr.mutation(api.hrPayroll.archiveTemplate, { id: templateId });
    expect(await accountant.query(api.hrPayroll.listTemplates, {})).toEqual([]);
  });

  it("keeps declarations to their windows", async () => {
    const s = await setup();
    const { hr, employee } = s;
    const save = (declared: number) =>
      employee.mutation(api.hrTaxDeclarations.save, { financialYear: "2026-27", regime: "old", sections: [{ code: "80C", declared }] });
    await save(10_000);
    await hr.mutation(api.hrPayroll.saveSettings, { declarationClosesOn: "2026-09-01" });
    await expect(save(20_000)).rejects.toThrow(/declaration window is closed/);
    expect((await employee.query(api.hrTaxDeclarations.mine, {})).windows).toMatchObject({ declarationOpen: false, proofOpen: true });
    await expect(hr.mutation(api.hrPayroll.saveSettings, { proofOpensOn: "2026-10-01", proofClosesOn: "2026-09-01" })).rejects.toThrow(
      /close before it opens/,
    );
  });
});

describe("a draft run out of date", () => {
  const stale = async (s: Setup, runId: Id<"hrPayrollRuns">) => (await s.t.run((ctx) => ctx.db.get(runId)))!.stale === true;

  /**
   * Generates September, makes the change, and says whether that left the
   * draft out of date; if it did, approving it is refused. Then generates it
   * again, which clears it.
   */
  async function marks(s: Setup, change: () => Promise<unknown>) {
    const runId = await generate(s, 9);
    await change();
    const out = await stale(s, runId);
    if (out) await expect(approve(s, runId)).rejects.toThrow(/Generate it again/);
    await generate(s, 9);
    expect(await stale(s, runId)).toBe(false);
    return out;
  }

  it("after a tax declaration for its year is verified or reopened", async () => {
    const s = await setup();
    const { ids, employee, accountant } = s;
    await setSalary(s, ids.employee, HIGH);
    for (const financialYear of ["2026-27", "2025-26"]) {
      await employee.mutation(api.hrTaxDeclarations.save, { financialYear, regime: "new", sections: [{ code: "80C", declared: 10_000 }] });
      await employee.mutation(api.hrTaxDeclarations.submit, { financialYear });
    }
    const id = async (financialYear: string) => (await accountant.query(api.hrTaxDeclarations.listForYear, { financialYear }))[0]._id;
    const verify = async (financialYear: string) =>
      accountant.mutation(api.hrTaxDeclarations.verify, { id: await id(financialYear), codes: ["80C"], verified: true });
    // Last year's declaration has nothing to do with September 2026.
    expect(await marks(s, () => verify("2025-26"))).toBe(false);
    expect(await marks(s, () => verify("2026-27"))).toBe(true);
    expect(pick((await slipOf(s, (await generate(s, 9)), ids.employee)).deductions, LABEL.tds)).not.toBe(5_000);
    expect(await marks(s, async () => accountant.mutation(api.hrTaxDeclarations.reopen, { id: await id("2026-27") }))).toBe(true);
    expect(pick((await slipOf(s, await generate(s, 9), ids.employee)).deductions, LABEL.tds)).toBe(5_000);
  });

  it("after HR fixes a day, a fix is approved or undone, the night marks absence or a check-out is short; never a locked run", async () => {
    const s = await setup();
    const { t, ids, hr, employee, manager } = s;
    await setSalary(s, ids.employee);
    const august = await generate(s, 8);
    await approve(s, august);
    const fix = (date: string) =>
      hr.mutation(api.hrAttendance.upsertManual, { employeeId: ids.employee.employee, date, status: "absent" });

    // August is locked, and a day in August is not September's.
    expect(await marks(s, () => fix("2026-08-14"))).toBe(false);
    expect(await stale(s, august)).toBe(false);
    expect(await marks(s, () => fix("2026-09-14"))).toBe(true);
    // Absent again costs the same: nothing to redo.
    expect(await marks(s, () => fix("2026-09-14"))).toBe(false);

    const requestId = await employee.mutation(api.hrRegularizations.request, {
      date: "2026-09-14",
      requestedCheckInAt: Date.parse("2026-09-14T04:00:00Z"),
      requestedCheckOutAt: Date.parse("2026-09-14T13:00:00Z"),
      reason: "Was in all day",
    });
    expect(await marks(s, () => manager.mutation(api.hrRegularizations.decide, { requestId, approve: true }))).toBe(true);
    expect(await marks(s, () => manager.mutation(api.hrRegularizations.undoDecision, { requestId }))).toBe(true);

    await hr.mutation(api.hrAttendance.setStartDate, { startsOn: "2026-09-01" });
    expect(await marks(s, () => t.mutation(internal.hrJobs.autoMarkAbsent, { date: "2026-09-11" }))).toBe(true);

    // A check-in on a day with no row costs nothing; checking out an hour later is a half day.
    expect(await marks(s, () => employee.mutation(api.hrAttendance.checkIn, {}))).toBe(false);
    expect(
      await marks(s, async () => {
        vi.advanceTimersByTime(60 * 60 * 1000);
        await employee.mutation(api.hrAttendance.checkOut, {});
      }),
    ).toBe(true);
    await approve(s, (await s.t.run((ctx) => ctx.db.query("hrPayrollRuns").collect())).find((r) => r.periodKey === "2026-09")!._id);
  });

  it("after leave over its months is approved, undone or cancelled", async () => {
    const s = await setup();
    const { ids, hr, employee } = s;
    await setSalary(s, ids.employee);
    await hr.mutation(api.hrLeaves.setAllocation, { employeeId: ids.employee.employee, leaveTypeId: ids.leaveType, year: 2026, allocated: 5 });
    const apply = (date: string) =>
      employee.mutation(api.hrLeaves.apply, { leaveTypeId: ids.leaveType, startDate: date, endDate: date, reason: "Personal" });
    const requestId = await apply("2026-09-17");
    expect(await marks(s, () => hr.mutation(api.hrLeaves.decide, { requestId, approve: true }))).toBe(true);
    expect(await marks(s, () => hr.mutation(api.hrLeaves.undoDecision, { requestId }))).toBe(true);
    await hr.mutation(api.hrLeaves.decide, { requestId, approve: true });
    expect(await marks(s, () => employee.mutation(api.hrLeaves.cancel, { requestId }))).toBe(true);
    const october = await apply("2026-10-06");
    expect(await marks(s, () => hr.mutation(api.hrLeaves.decide, { requestId: october, approve: true }))).toBe(false);
  });

  it("after a loan it takes from is approved, paused, resumed or closed", async () => {
    const s = await setup();
    const { ids, hr, admin, accountant } = s;
    await setSalary(s, ids.employee);
    const setUp = (startPeriod: string) =>
      accountant.mutation(api.hrLoans.create, { employeeId: ids.employee.employee, ...loanArgs(5_000, 1_000, startPeriod) });
    // A loan from October leaves September alone.
    const later = await setUp("2026-10");
    expect(await marks(s, () => admin.mutation(api.hrLoans.decide, { id: later, approve: true }))).toBe(false);
    const loan = await setUp("2026-09");
    expect(await marks(s, () => admin.mutation(api.hrLoans.decide, { id: loan, approve: true }))).toBe(true);
    expect(await marks(s, () => hr.mutation(api.hrLoans.pause, { id: loan }))).toBe(true);
    expect(await marks(s, () => hr.mutation(api.hrLoans.resume, { id: loan }))).toBe(true);
    expect(await marks(s, () => hr.mutation(api.hrLoans.close, { id: loan, settlementAmount: 5_000 }))).toBe(true);
  });

  it("after a payroll settings change that alters pay, not after one that does not", async () => {
    const s = await setup();
    const { ids, hr } = s;
    await setSalary(s, ids.employee);
    expect(await marks(s, () => hr.mutation(api.hrPayroll.saveSettings, { legalName: "Ecultify", payDay: 7 }))).toBe(false);
    expect(await marks(s, () => hr.mutation(api.hrPayroll.saveSettings, { legalName: "Ecultify", payDay: 7, pfEnabled: false }))).toBe(true);
    expect(await marks(s, () => hr.mutation(api.hrPayroll.saveSettings, { legalName: "Ecultify", payDay: 7, pfEnabled: false, payDaysBasis: "fixed30" }))).toBe(true);
  });
});

describe("review fixes", () => {
  it("verifies only a submitted declaration, and one with nothing claimed only when told to", async () => {
    const s = await setup();
    const { employee, accountant } = s;
    await employee.mutation(api.hrTaxDeclarations.save, { financialYear: "2026-27", regime: "new", sections: [] });
    const [draft] = await accountant.query(api.hrTaxDeclarations.listForYear, { financialYear: "2026-27" });
    await expect(accountant.mutation(api.hrTaxDeclarations.verify, { id: draft._id, codes: [], verified: true })).rejects.toThrow(
      /not submitted yet/,
    );
    await employee.mutation(api.hrTaxDeclarations.submit, { financialYear: "2026-27" });
    const status = async () => (await employee.query(api.hrTaxDeclarations.mine, {})).declaration?.status;
    await accountant.mutation(api.hrTaxDeclarations.verify, { id: draft._id, codes: [], verified: false });
    expect(await status()).toBe("submitted");
    await accountant.mutation(api.hrTaxDeclarations.verify, { id: draft._id, codes: [], verified: true });
    expect(await status()).toBe("verified");
    // And back: unverifying it leaves it submitted, and reopened it is a draft no one can verify.
    await accountant.mutation(api.hrTaxDeclarations.verify, { id: draft._id, codes: [], verified: false });
    expect(await status()).toBe("submitted");
    await accountant.mutation(api.hrTaxDeclarations.reopen, { id: draft._id });
    await expect(accountant.mutation(api.hrTaxDeclarations.verify, { id: draft._id, codes: [], verified: true })).rejects.toThrow(
      /not submitted yet/,
    );
  });

  it("lets any payroll person close a loan paid back in full, and only a super admin write the rest off", async () => {
    const s = await setup();
    const { ids, hr, admin, admin2, accountant } = s;
    const full = await approvedLoan(s, ids.employee, loanArgs(5_000, 1_000));
    const part = await approvedLoan(s, ids.peer, loanArgs(5_000, 1_000));
    for (const who of [hr, accountant]) {
      await expect(who.mutation(api.hrLoans.close, { id: part, settlementAmount: 2_000 })).rejects.toThrow(
        /Only a super admin can close it for less than the ₹5,000 still owed/,
      );
    }
    await accountant.mutation(api.hrLoans.close, { id: full, settlementAmount: 5_000 });
    expect(await outstanding(s, full)).toMatchObject({ status: "closed", settledAmount: 5_000 });
    await admin.mutation(api.hrLoans.close, { id: part, settlementAmount: 2_000 });
    expect(await outstanding(s, part)).toMatchObject({ status: "closed", settledAmount: 2_000 });
    // Nobody closes their own, a super admin neither.
    const own = await admin.mutation(api.hrLoans.request, loanArgs(5_000, 1_000));
    await admin2.mutation(api.hrLoans.decide, { id: own, approve: true });
    await expect(admin.mutation(api.hrLoans.close, { id: own, settlementAmount: 0 })).rejects.toThrow(/cannot close your own loan/);
  });

  it("shows a person their approved salary changes without payroll's reason, note or who proposed it", async () => {
    const s = await setup();
    const { ids, hr, admin, employee } = s;
    await setSalary(s, ids.employee);
    const id = await hr.mutation(api.hrSalaryRevisions.propose, {
      employeeId: ids.employee.employee,
      ...HIGH,
      effectiveFrom: "2026-10-01",
      reason: "Retention risk",
    });
    await admin.mutation(api.hrSalaryRevisions.decide, { id, approve: true, note: "Board signed off" });
    const mine = await employee.query(api.hrSalaryRevisions.mine, {});
    expect(mine).toMatchObject([{ status: "approved", ctcAnnual: HIGH.ctcAnnual, effectiveFrom: "2026-10-01" }]);
    for (const field of ["reason", "decisionNote", "proposedBy", "proposedByName"] as const) expect(mine[0][field]).toBeUndefined();
    for (const said of ["Retention risk", "Board signed off", ids.hr.employee]) expect(JSON.stringify(mine)).not.toContain(said);
    // Their own history reads the same; payroll still sees it all.
    expect(await employee.query(api.hrSalaryRevisions.history, { employeeId: ids.employee.employee })).toEqual(mine);
    expect((await hr.query(api.hrSalaryRevisions.history, { employeeId: ids.employee.employee }))[0]).toMatchObject({
      reason: "Retention risk",
      decisionNote: "Board signed off",
      proposedByName: "hr",
    });
  });

  it("shows when a run was last generated, keeping when it was first made", async () => {
    const s = await setup();
    await setSalary(s, s.ids.employee);
    const runId = await generate(s, 9);
    const read = () => s.t.run((ctx) => ctx.db.get(runId));
    const first = (await read())!;
    vi.advanceTimersByTime(60 * 60 * 1000);
    await generate(s, 9);
    const again = (await read())!;
    expect(again.createdAt).toBe(Date.now());
    expect(again.createdAt).toBeGreaterThan(first.createdAt);
    expect(again._creationTime).toBe(first._creationTime);
  });

  it("gives the pay day of the first month not yet paid", async () => {
    const s = await setup();
    await setSalary(s, s.ids.employee);
    await s.hr.mutation(api.hrPayroll.saveSettings, { payDay: 30 });
    const next = async () => (await s.accountant.query(api.hrPayroll.dashboard, {})).nextPayDay;
    expect(await next()).toBe("2026-09-30");
    await lock(s, await generate(s, 9));
    expect(await next()).toBe("2026-10-30");
    vi.setSystemTime(new Date("2026-12-03T10:00:00Z"));
    for (const month of [10, 11, 12]) await lock(s, await generate(s, month));
    // December is paid on the 3rd: next is January's, not 30 December.
    expect(await next()).toBe("2027-01-30");
    // A month approved but not yet paid is still the next one, even once its day has passed.
    vi.setSystemTime(new Date("2027-02-05T10:00:00Z"));
    await lock(s, await generate(s, 1, 2027), false);
    expect(await next()).toBe("2027-01-30");
  });

  it("reads a run or payslip id that is not one as not found", async () => {
    const s = await setup();
    const { ids, accountant, employee } = s;
    await setSalary(s, ids.employee);
    const runId = await generate(s, 9);
    const slipId = (await slipOf(s, runId, ids.employee))._id;
    for (const bad of ["nonsense", "", slipId]) expect(await accountant.query(api.hrPayroll.getRun, { runId: bad })).toBeNull();
    for (const bad of ["nonsense", runId]) {
      expect(await accountant.query(api.hrPayroll.payslip, { payslipId: bad })).toBeNull();
      expect(await employee.query(api.hrPayroll.payslip, { payslipId: bad })).toBeNull();
    }
    expect((await accountant.query(api.hrPayroll.getRun, { runId }))?.run._id).toBe(runId);
    expect((await accountant.query(api.hrPayroll.payslip, { payslipId: slipId }))?._id).toBe(slipId);
  });

  it("counts on the Approvals tabs only what the viewer may decide", async () => {
    const s = await setup();
    const { ids, hr, admin, admin2, accountant, employee } = s;
    const pending = async (who: typeof hr) => (await who.query(api.hrPayroll.dashboard, {})).pending;
    // HR's own claim and declaration are someone else's to decide.
    await hr.mutation(api.hrReimbursements.create, claim);
    await hr.mutation(api.hrTaxDeclarations.save, { financialYear: "2026-27", regime: "new", sections: [] });
    await hr.mutation(api.hrTaxDeclarations.submit, { financialYear: "2026-27" });
    expect(await pending(hr)).toEqual({ reimbursements: 0, proofs: 0, revisions: 0, loans: 0 });
    expect(await hr.query(api.hrReimbursements.pending, {})).toEqual([]);
    expect(await pending(accountant)).toEqual({ reimbursements: 1, proofs: 1, revisions: 0, loans: 0 });
    // Revisions and loans wait for a super admin, and never on their own.
    await setSalary(s, ids.employee);
    await hr.mutation(api.hrSalaryRevisions.propose, { employeeId: ids.employee.employee, ...HIGH, effectiveFrom: "2026-10-01", reason: "Review" });
    await employee.mutation(api.hrLoans.request, loanArgs(5_000, 1_000));
    await admin.mutation(api.hrLoans.request, loanArgs(5_000, 1_000));
    expect(await pending(hr)).toEqual({ reimbursements: 0, proofs: 0, revisions: 0, loans: 0 });
    expect(await pending(admin)).toEqual({ reimbursements: 1, proofs: 1, revisions: 1, loans: 1 });
    expect(await pending(admin2)).toEqual({ reimbursements: 1, proofs: 1, revisions: 1, loans: 2 });
  });

  it("says what the next payslip will take in TDS, the way the run works it out", async () => {
    const s = await setup();
    const { ids, employee, accountant } = s;
    await setSalary(s, ids.employee, HIGH);
    const next = async () => (await employee.query(api.hrTaxDeclarations.estimateTds, { employeeId: ids.employee.employee }))!.next;
    const taken = async (month: number) => pick((await slipOf(s, await generate(s, month), ids.employee)).deductions, LABEL.tds);
    // No verified declaration: the structure's figure.
    expect(await next()).toEqual({ periodKey: "2026-09", tds: 5_000 });
    await employee.mutation(api.hrTaxDeclarations.save, { financialYear: "2026-27", regime: "new", sections: [] });
    await employee.mutation(api.hrTaxDeclarations.submit, { financialYear: "2026-27" });
    const [declaration] = await accountant.query(api.hrTaxDeclarations.listForYear, { financialYear: "2026-27" });
    await accountant.mutation(api.hrTaxDeclarations.verify, { id: declaration._id, codes: [], verified: true });
    // Verified: the year's tax over the months left, not the year's tax over 12.
    const estimate = (await employee.query(api.hrTaxDeclarations.estimateTds, { employeeId: ids.employee.employee }))!;
    expect(estimate.next).toEqual({ periodKey: "2026-09", tds: 21_543 });
    expect(estimate.monthlyTds).not.toBe(21_543);
    expect(await taken(9)).toBe(21_543);
    await lock(s, (await s.t.run((ctx) => ctx.db.query("hrPayrollRuns").first()))!._id);
    // Once September is paid, October's counts what September took.
    const october = await next();
    expect(october?.periodKey).toBe("2026-10");
    expect(await taken(10)).toBe(october?.tds);
  });

  it("leaves partners off the payroll's people and gives them no salary", async () => {
    const s = await setup();
    const { ids, admin, hr, accountant, employee } = s;
    const partner = await s.add("partner", {}, { employmentType: "partner" });
    const names = (await accountant.query(api.hrPayroll.listPayable, {})).map((p) => p.name);
    expect(names).toContain("employee");
    expect(names).not.toContain("partner");
    expect(names).not.toContain("freelancer");
    await expect(employee.query(api.hrPayroll.listPayable, {})).rejects.toThrow(/Not authorized/);
    for (const who of [admin, hr]) {
      await expect(who.mutation(api.hrPayroll.setStructure, salary(partner))).rejects.toThrow(/partner is not on the payroll/);
    }
    await expect(
      hr.mutation(api.hrSalaryRevisions.propose, { employeeId: partner.employee, ...FULL, effectiveFrom: "2026-10-01", reason: "Review" }),
    ).rejects.toThrow(/partner is not on the payroll/);
    // The page's list and the dashboard's "no salary yet" are the same people.
    await setSalary(s, ids.employee);
    const noSalary = (await accountant.query(api.hrPayroll.dashboard, {})).noStructure.map((p) => p.name);
    expect(noSalary).toEqual(names.filter((n) => n !== "employee"));
  });
});
