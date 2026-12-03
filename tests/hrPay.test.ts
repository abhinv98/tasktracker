import { describe, it, expect } from "vitest";
import {
  BUILT_IN_SPLIT,
  LABEL,
  PAY_DEFAULTS,
  arrears,
  breakdown,
  buildPayslip,
  esiOn,
  estimateTax,
  financialYearOf,
  monthsLeftInFinancialYear,
  nextPeriod,
  payDayOf,
  payDays,
  paySettings,
  periodsOfFinancialYear,
  pick,
  spreadTds,
  structureForPeriod,
} from "../convex/lib/hrPay";

// The pay arithmetic on its own, no database. September 2026 has 30 days, 22
// weekdays and 4 Sundays (6, 13, 20, 27); the 1st is a Tuesday.
const MON_FRI = [1, 2, 3, 4, 5];
const september = {
  year: 2026,
  month: 9,
  workingWeekdays: MON_FRI,
  holidays: [] as string[],
  joiningDate: "2026-01-01",
  absent: [] as string[],
  halfDay: [] as string[],
  unpaidLeave: [] as { start: string; end: string; half: boolean }[],
};
const bases = ["calendar", "working", "fixed26", "fixed30"] as const;

// ₹6L a year on the built-in split.
const structure = {
  basic: 20_000,
  hra: 10_000,
  conveyance: 1_600,
  specialAllowance: 18_400,
  pfEmployee: 1_800,
  pfEmployer: 1_800,
  professionalTax: 200,
  incomeTax: 0,
};
const slipFor = (over: Partial<Parameters<typeof buildPayslip<string>>[0]> = {}) =>
  buildPayslip<string>({
    structure,
    proration: 1,
    paidDays: 30,
    settings: PAY_DEFAULTS,
    tds: null,
    adjustments: [],
    claimTotal: 0,
    loans: [],
    leaving: false,
    ...over,
  });

describe("pay days", () => {
  it("measures a full month against each basis", () => {
    const base = Object.fromEntries(bases.map((basis) => [basis, payDays({ ...september, basis })]));
    expect(base.calendar).toEqual({ workingDays: 30, paidDays: 30, lopDays: 0, proration: 1 });
    expect(base.working).toMatchObject({ workingDays: 22, paidDays: 22 });
    expect(base.fixed26).toMatchObject({ workingDays: 26, paidDays: 26 });
    expect(base.fixed30).toMatchObject({ workingDays: 30, paidDays: 30 });
    // A holiday shortens only the working-days base.
    const holiday = { ...september, holidays: ["2026-09-16"] };
    expect(payDays({ ...holiday, basis: "working" }).workingDays).toBe(21);
    expect(payDays({ ...holiday, basis: "calendar" }).workingDays).toBe(30);
    // A six-day shift.
    expect(payDays({ ...september, basis: "working", workingWeekdays: [1, 2, 3, 4, 5, 6] }).workingDays).toBe(26);
  });

  it("pays a mid-month joiner half on every basis", () => {
    const joined = { ...september, joiningDate: "2026-09-16" };
    expect(payDays({ ...joined, basis: "calendar" })).toMatchObject({ workingDays: 30, paidDays: 15, lopDays: 15, proration: 0.5 });
    // Working days before the 16th: 11 of 22. Days but Sundays: 13 of 26.
    expect(payDays({ ...joined, basis: "working" })).toMatchObject({ workingDays: 22, paidDays: 11, proration: 0.5 });
    expect(payDays({ ...joined, basis: "fixed26" })).toMatchObject({ workingDays: 26, paidDays: 13, proration: 0.5 });
    expect(payDays({ ...joined, basis: "fixed30" })).toMatchObject({ workingDays: 30, paidDays: 15, proration: 0.5 });
  });

  it("stops a leaver's pay after the last working day", () => {
    const left = { ...september, exitDate: "2026-09-10" };
    expect(payDays({ ...left, basis: "calendar" })).toMatchObject({ paidDays: 10, lopDays: 20 });
    // Working days to the 10th: 1-4 and 7-10.
    expect(payDays({ ...left, basis: "working" })).toMatchObject({ workingDays: 22, paidDays: 8 });
    // Joined and left inside the month.
    expect(payDays({ ...left, joiningDate: "2026-09-03", basis: "calendar" }).paidDays).toBe(8);
  });

  it("takes off absent days, half days and unpaid leave, each day once", () => {
    const days = payDays({
      ...september,
      basis: "calendar",
      // Monday absent; a Saturday row is not a working day and counts for nothing.
      absent: ["2026-09-14", "2026-09-12"],
      halfDay: ["2026-09-15"],
      // Thursday to Sunday: two working days. Then a half day on the 22nd.
      unpaidLeave: [
        { start: "2026-09-17", end: "2026-09-20", half: false },
        { start: "2026-09-22", end: "2026-09-22", half: true },
      ],
    });
    expect(days).toMatchObject({ workingDays: 30, lopDays: 4, paidDays: 26 });
    // Absent on a day of unpaid leave is still one day.
    const both = payDays({
      ...september,
      basis: "calendar",
      absent: ["2026-09-17"],
      unpaidLeave: [{ start: "2026-09-17", end: "2026-09-17", half: false }],
    });
    expect(both.lopDays).toBe(1);
    // A holiday is not a working day: an absent row on it costs nothing.
    expect(payDays({ ...september, basis: "calendar", holidays: ["2026-09-14"], absent: ["2026-09-14"] }).lopDays).toBe(0);
  });

  it("keeps paid days between zero and the base", () => {
    // October has 31 days: someone not yet joined loses 31 against a base of 30.
    const notYet = payDays({ ...september, month: 10, joiningDate: "2026-11-01", basis: "fixed30" });
    expect(notYet).toEqual({ workingDays: 30, paidDays: 0, lopDays: 30, proration: 0 });
    const full = payDays({ ...september, month: 10, basis: "fixed30" });
    expect(full).toMatchObject({ paidDays: 30, proration: 1 });
    // Absent all 22 weekdays on a 26 base still leaves the four the base assumes.
    const weekdays = Array.from({ length: 30 }, (_, i) => `2026-09-${String(i + 1).padStart(2, "0")}`);
    expect(payDays({ ...september, basis: "fixed26", absent: weekdays }).paidDays).toBe(4);
  });
});

describe("statutory lines", () => {
  it("charges ESI at the ceiling and not a rupee above it, rounded up to the next rupee", () => {
    // 157.50 and 682.50 go up.
    expect(esiOn(21_000, 21_000, PAY_DEFAULTS)).toEqual({ employee: 158, employer: 683 });
    expect(esiOn(21_000.01, 21_000.01, PAY_DEFAULTS)).toEqual({ employee: 0, employer: 0 });
    // Covered by the full gross, charged on what was earned: 78.75 and 341.25.
    expect(esiOn(21_000, 10_500, PAY_DEFAULTS)).toEqual({ employee: 79, employer: 342 });
    // A whole rupee stays as it is, float noise or not; a sliver over goes up.
    expect(esiOn(20_000, 20_000, { ...PAY_DEFAULTS, esiEmployeeRate: 0.7 })).toMatchObject({ employee: 140 });
    expect(esiOn(20_000, 20_000.01, PAY_DEFAULTS)).toMatchObject({ employee: 151 });
    expect(esiOn(18_000, 18_000, { ...PAY_DEFAULTS, esiEnabled: false })).toEqual({ employee: 0, employer: 0 });
    // The accountant's own rates and ceiling.
    expect(esiOn(25_000, 25_000, { ...PAY_DEFAULTS, esiCeiling: 25_000, esiEmployeeRate: 1 }).employee).toBe(250);
  });

  it("splits a CTC by the built-in split, a template, and the PF settings", () => {
    expect(breakdown(600_000, BUILT_IN_SPLIT, PAY_DEFAULTS)).toEqual(structure);
    // Basic above the ceiling still pays PF on 15,000.
    expect(breakdown(1_800_000, BUILT_IN_SPLIT, PAY_DEFAULTS)).toMatchObject({ basic: 60_000, pfEmployee: 1_800, incomeTax: 9_166.67 });
    expect(breakdown(600_000, { basicPercent: 50, hraPercent: 40, conveyanceCap: 0 }, PAY_DEFAULTS)).toMatchObject({
      basic: 25_000,
      hra: 10_000,
      conveyance: 0,
      specialAllowance: 15_000,
    });
    const off = breakdown(600_000, BUILT_IN_SPLIT, { ...PAY_DEFAULTS, pfEnabled: false, ptEnabled: false });
    expect(off).toMatchObject({ pfEmployee: 0, pfEmployer: 0, professionalTax: 0 });
    expect(breakdown(120_000, BUILT_IN_SPLIT, { ...PAY_DEFAULTS, pfRate: 10 }).pfEmployee).toBe(400);
  });

  it("fills settings from the defaults", () => {
    expect(paySettings(undefined)).toEqual(PAY_DEFAULTS);
    expect(paySettings({ payDaysBasis: "fixed26" as const, legalName: "Acme" })).toMatchObject({
      payDaysBasis: "fixed26",
      legalName: "Acme",
      pfRate: 12,
      esiCeiling: 21_000,
    });
  });
});

describe("tax", () => {
  const high = { ...structure, basic: 60_000, hra: 30_000, specialAllowance: 58_400 }; // ₹1.5L a month

  it("estimates the year's tax under each regime", () => {
    // ₹12L a year: under the new regime's rebate.
    expect(estimateTax({ ...structure, specialAllowance: 68_400 }, [], "new")).toMatchObject({ taxable: 1_125_000, annualTds: 0, rebateApplied: true });
    expect(estimateTax(high, [], "new")).toMatchObject({ annualGross: 1_800_000, taxable: 1_725_000, tax: 145_000, cess: 5_800, annualTds: 150_800, monthlyTds: 12_567 });
    // Old regime: standard deduction, professional tax, and 80C with the PF added.
    const old = estimateTax(high, [{ code: "80C", declared: 100_000 }], "old");
    expect(old.deductions).toEqual([
      { label: "Standard deduction", amount: 50_000 },
      { label: "Professional tax", amount: 2_400 },
      { label: "80C", amount: 121_600 },
    ]);
    expect(old).toMatchObject({ taxable: 1_626_000, tax: 300_300, annualTds: 312_312 });
  });

  it("spreads what is still due over the months left in the financial year", () => {
    expect([4, 9, 12, 1, 3].map(monthsLeftInFinancialYear)).toEqual([12, 7, 4, 3, 1]);
    expect(spreadTds(120_000, 0, 4)).toBe(10_000);
    expect(spreadTds(120_000, 30_000, 9)).toBe(12_857);
    expect(spreadTds(120_000, 110_000, 3)).toBe(10_000);
    // Already taken more than the year's tax: nothing more.
    expect(spreadTds(120_000, 130_000, 12)).toBe(0);
  });

  it("knows the financial year and its months", () => {
    expect(financialYearOf("2026-09")).toBe("2026-27");
    expect(financialYearOf("2026-03")).toBe("2025-26");
    expect(financialYearOf("1999-12")).toBe("1999-00");
    const periods = periodsOfFinancialYear("2026-27");
    expect(periods).toHaveLength(12);
    expect([periods[0], periods[8], periods[9], periods[11]]).toEqual(["2026-04", "2026-12", "2027-01", "2027-03"]);
    expect(nextPeriod("2026-12")).toBe("2027-01");
    // A month's pay day; the dashboard picks the month (the first one not yet paid).
    expect(payDayOf("2026-10", 7)).toBe("2026-10-07");
    expect(payDayOf("2026-09", 30)).toBe("2026-09-30");
    expect(payDayOf("2026-02", 31)).toBe("2026-02-28");
    expect(payDayOf("2028-02", 31)).toBe("2028-02-29");
  });
});

describe("the payslip", () => {
  it("adds up a full month, with the employer's share shown and not deducted", () => {
    const slip = slipFor();
    expect(slip.earnings.map((l) => l.amount)).toEqual([20_000, 10_000, 1_600, 18_400]);
    expect(slip.deductions).toEqual([
      { label: LABEL.pf, amount: 1_800 },
      { label: LABEL.pt, amount: 200 },
    ]);
    expect(slip.employerContributions).toEqual([{ label: LABEL.pfEmployer, amount: 1_800 }]);
    expect(slip).toMatchObject({ gross: 50_000, totalDeductions: 2_000, net: 48_000, notes: [] });
  });

  it("prorates earnings and keeps the HRMS app's rounding", () => {
    const third = slipFor({ structure: { ...structure, incomeTax: 5_000 }, proration: 10 / 30, paidDays: 10 });
    expect(third.earnings.map((l) => l.amount)).toEqual([6_666.67, 3_333.33, 533.33, 6_133.33]);
    expect(third.gross).toBe(16_666.66);
    // PF, both shares, on the basic earned; professional tax and the structure's TDS in full.
    expect(third.deductions).toEqual([
      { label: LABEL.pf, amount: 600 },
      { label: LABEL.pt, amount: 200 },
      { label: LABEL.tds, amount: 5_000 },
    ]);
    expect(third.employerContributions).toEqual([{ label: LABEL.pfEmployer, amount: 600 }]);
    // Nothing earned: no statutory lines, so no negative pay.
    expect(slipFor({ proration: 0, paidDays: 0 })).toMatchObject({ gross: 0, deductions: [], employerContributions: [], net: 0 });
  });

  it("switches each statutory line off, and takes TDS from the declaration when given", () => {
    const off = slipFor({ settings: { ...PAY_DEFAULTS, pfEnabled: false, ptEnabled: false, esiEnabled: false } });
    expect(off).toMatchObject({ deductions: [], employerContributions: [], net: 50_000 });
    const taxed = { ...structure, incomeTax: 5_000 };
    expect(pick(slipFor({ structure: taxed }).deductions, LABEL.tds)).toBe(5_000);
    expect(pick(slipFor({ structure: taxed, tds: 1_234 }).deductions, LABEL.tds)).toBe(1_234);
    // ESI for someone on the ceiling, half a month earned.
    const low = { ...structure, basic: 10_000, hra: 5_000, conveyance: 1_000, specialAllowance: 5_000, pfEmployee: 1_200, pfEmployer: undefined };
    const half = slipFor({ structure: low, proration: 0.5, paidDays: 15 });
    expect(pick(half.deductions, LABEL.esi)).toBe(79);
    expect(pick(half.deductions, LABEL.pf)).toBe(600);
    expect(half.employerContributions).toEqual([
      { label: LABEL.pfEmployer, amount: 600 },
      { label: LABEL.esiEmployer, amount: 342 },
    ]);
  });

  it("adds adjustments, arrears and claims", () => {
    const slip = slipFor({
      adjustments: [
        { kind: "earning", label: LABEL.arrears, amount: 20_000 },
        { kind: "deduction", label: "Laptop damage", amount: 500 },
        { kind: "earning", label: "Nothing", amount: 0 },
      ],
      claimTotal: 1_200,
    });
    expect(slip).toMatchObject({ gross: 71_200, totalDeductions: 2_500, net: 68_700 });
    expect(pick(slip.earnings, LABEL.claims)).toBe(1_200);
    expect(arrears(50_000, 60_000, 2)).toBe(20_000);
    expect(arrears(60_000, 50_000, 2)).toBe(0);
    expect(arrears(50_000, 60_000, 0)).toBe(0);
  });

  it("takes a loan instalment, never more than what is owed", () => {
    const loan = { loanId: "a", kind: "loan" as const, instalment: 1_000, outstanding: 2_500 };
    expect(slipFor({ loans: [loan] })).toMatchObject({ loans: [{ loanId: "a", amount: 1_000 }], net: 47_000, notes: [] });
    const last = slipFor({ loans: [{ ...loan, outstanding: 500 }] });
    expect(last.loans).toEqual([{ loanId: "a", amount: 500 }]);
    expect(pick(last.deductions, LABEL.loan)).toBe(500);
    const advance = slipFor({ loans: [{ ...loan, kind: "advance" }] });
    expect(pick(advance.deductions, LABEL.advance)).toBe(1_000);
  });

  it("recovers the whole balance from a leaver, stopping at net pay and saying so", () => {
    const loan = { loanId: "a", kind: "loan" as const, instalment: 1_000, outstanding: 5_000 };
    expect(slipFor({ loans: [loan], leaving: true })).toMatchObject({ loans: [{ loanId: "a", amount: 5_000 }], net: 43_000, notes: [] });
    const big = slipFor({ loans: [{ ...loan, outstanding: 80_000 }, { ...loan, loanId: "b" }], leaving: true });
    expect(big.loans).toEqual([{ loanId: "a", amount: 48_000 }]);
    expect(big.net).toBe(0);
    expect(big.notes).toHaveLength(2);
    expect(big.notes[0]).toMatch(/stopped at net pay/);
  });
});

describe("which salary a month is paid on", () => {
  it("uses the current one once it has started, else the one before", () => {
    const old = { effectiveFrom: "2026-01-01", active: false, ctc: 1 };
    const next = { effectiveFrom: "2026-11-01", active: true, ctc: 2 };
    expect(structureForPeriod([old, next], "2026-09-30")).toBe(old);
    expect(structureForPeriod([old, next], "2026-11-30")).toBe(next);
    expect(structureForPeriod([next], "2026-09-30")).toBeNull();
    // A correction dated earlier than the one it replaces wins from its own date.
    const fixed = { effectiveFrom: "2026-04-01", active: true, ctc: 3 };
    expect(structureForPeriod([{ ...old, effectiveFrom: "2026-06-01" }, fixed], "2026-09-30")).toBe(fixed);
  });
});
