// Pay arithmetic. No ctx and no server imports: every number on a payslip is
// worked out here, so it can be checked on its own (tests/hrPay.test.ts).
// Rounding is the HRMS app's: two decimals on money, whole rupees on tax.
import { eachDay, monthRange, parseDateKey, toPeriodKey } from "./hrDates";

export const round = (n: number) => Math.round(n * 100) / 100;

export const inr = (n: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(n);

export type Line = { label: string; amount: number };

/** The payslip lines the reports look for by name. */
export const LABEL = {
  pf: "Provident fund",
  esi: "ESI",
  pt: "Professional tax",
  tds: "TDS",
  loan: "Loan repayment",
  advance: "Salary advance",
  arrears: "Arrears",
  claims: "Reimbursements",
  pfEmployer: "Provident fund (employer)",
  esiEmployer: "ESI (employer)",
} as const;

/** Sum of the lines with this label. */
export const pick = (lines: Line[] | undefined, label: string) =>
  round((lines ?? []).filter((l) => l.label === label).reduce((s, l) => s + l.amount, 0));

// ------------------------------------------------------------------ settings

export type PayDaysBasis = "calendar" | "working" | "fixed26" | "fixed30";

/** What applies until the accountant changes it in settings. Rates are percentages. */
export const PAY_DEFAULTS = {
  payDaysBasis: "calendar" as PayDaysBasis,
  pfEnabled: true,
  pfRate: 12,
  pfWageCeiling: 15_000,
  esiEnabled: true,
  esiEmployeeRate: 0.75,
  esiEmployerRate: 3.25,
  esiCeiling: 21_000,
  ptEnabled: true,
  tdsFromDeclarations: true,
};

export type StatutorySettings = typeof PAY_DEFAULTS;

/** Stored settings over the defaults. Whatever else is stored (organisation, pay day, windows) rides along. */
export const paySettings = <T extends Partial<StatutorySettings>>(stored: T | undefined) =>
  ({ ...PAY_DEFAULTS, ...stored }) as Omit<T, keyof StatutorySettings> & StatutorySettings;

// ------------------------------------------------------------------- periods

export function nextPeriod(periodKey: string) {
  const [y, m] = periodKey.split("-").map(Number);
  return m === 12 ? toPeriodKey(y + 1, 1) : toPeriodKey(y, m + 1);
}

/** The Indian financial year (April to March) a period falls in, e.g. "2026-27". */
export function financialYearOf(periodKey: string) {
  const [y, m] = periodKey.split("-").map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

/** The twelve periods of a financial year, April first. */
export function periodsOfFinancialYear(financialYear: string) {
  const start = Number(financialYear.slice(0, 4));
  return Array.from({ length: 12 }, (_, i) => (i < 9 ? toPeriodKey(start, i + 4) : toPeriodKey(start + 1, i - 8)));
}

/** Months left in the financial year, this one included: April 12, March 1. */
export const monthsLeftInFinancialYear = (month: number) => (month >= 4 ? 16 - month : 4 - month);

/** The next date salaries go out, on or after `today`. A shorter month pays on its last day. */
export function nextPayDay(today: string, payDay: number) {
  const on = (periodKey: string) => {
    const [y, m] = periodKey.split("-").map(Number);
    return `${periodKey}-${String(Math.min(payDay, monthRange(y, m).days)).padStart(2, "0")}`;
  };
  const thisMonth = on(today.slice(0, 7));
  return thisMonth >= today ? thisMonth : on(nextPeriod(today.slice(0, 7)));
}

// ------------------------------------------------------------------ pay days

/**
 * The month's pay-day base and how many of those days are paid.
 *
 * The base: "calendar" the month's days, "working" the person's working days
 * (their shift, less holidays), "fixed26" and "fixed30" what they say.
 * Unpaid: an absent day (1) or a short day (0.5) on one of their working
 * days, unpaid leave, and every day before they joined or after their last
 * working day. Those last ones are counted in the base's own unit: calendar
 * days, working days, or every day but Sunday for 26. A day is never unpaid
 * twice, and paid days stay between 0 and the base.
 */
export function payDays(input: {
  basis: PayDaysBasis;
  year: number;
  month: number;
  /** The person's shift: 0 = Sunday … 6 = Saturday. */
  workingWeekdays: number[];
  /** Mandatory holidays, and the optional ones this person elected. */
  holidays: string[];
  joiningDate: string;
  exitDate?: string;
  /** Attendance rows marked absent. */
  absent: string[];
  /** Attendance rows marked half day for short hours, not for leave. */
  halfDay: string[];
  /** Approved leave on an unpaid type. */
  unpaidLeave: { start: string; end: string; half: boolean }[];
}) {
  const { start, end, days } = monthRange(input.year, input.month);
  const holidays = new Set(input.holidays);
  const absent = new Set(input.absent);
  const halfDay = new Set(input.halfDay);
  const weekday = (d: string) => parseDateKey(d).getUTCDay();
  const working = (d: string) => input.workingWeekdays.includes(weekday(d)) && !holidays.has(d);
  const inBase = (d: string) =>
    input.basis === "working" ? working(d) : input.basis === "fixed26" ? weekday(d) !== 0 : true;
  const all = eachDay(start, end);
  const base =
    input.basis === "calendar" ? days : input.basis === "fixed26" ? 26 : input.basis === "fixed30" ? 30 : all.filter(working).length;

  let unpaid = 0;
  for (const d of all) {
    if (d < input.joiningDate || (input.exitDate !== undefined && d > input.exitDate)) {
      if (inBase(d)) unpaid += 1;
      continue;
    }
    if (!working(d)) continue;
    let day = absent.has(d) ? 1 : halfDay.has(d) ? 0.5 : 0;
    for (const leave of input.unpaidLeave) {
      if (leave.start <= d && d <= leave.end) day += leave.half ? 0.5 : 1;
    }
    unpaid += Math.min(1, day);
  }
  const paidDays = Math.min(base, Math.max(0, base - unpaid));
  return {
    workingDays: base,
    paidDays,
    lopDays: base - paidDays,
    // A shift with no working days in the month: nothing to prorate against.
    proration: base === 0 ? 1 : paidDays / base,
  };
}

// ------------------------------------------------------------ salary parts

export type SalaryParts = {
  basic: number;
  hra: number;
  conveyance: number;
  specialAllowance: number;
  pfEmployee: number;
  pfEmployer?: number;
  professionalTax: number;
  incomeTax: number;
};

export const monthlyGross = (s: Pick<SalaryParts, "basic" | "hra" | "conveyance" | "specialAllowance">) =>
  s.basic + s.hra + s.conveyance + s.specialAllowance;

/** Monthly PF on a basic: the rate on basic up to the wage ceiling. Employer pays the same. */
export const pfOn = (basic: number, s: Pick<StatutorySettings, "pfEnabled" | "pfRate" | "pfWageCeiling">) =>
  s.pfEnabled ? round((Math.min(basic, s.pfWageCeiling) * s.pfRate) / 100) : 0;

/**
 * ESI for the month. Whether someone is covered goes by their full monthly
 * gross (at or below the ceiling); the amounts are on what they earned, each
 * rounded up to the next whole rupee (the 1e-9 keeps float noise from adding one).
 */
export function esiOn(
  fullGross: number,
  earned: number,
  s: Pick<StatutorySettings, "esiEnabled" | "esiEmployeeRate" | "esiEmployerRate" | "esiCeiling">,
) {
  if (!s.esiEnabled || fullGross > s.esiCeiling) return { employee: 0, employer: 0 };
  const up = (n: number) => Math.max(0, Math.ceil(n - 1e-9));
  return {
    employee: up((earned * s.esiEmployeeRate) / 100),
    employer: up((earned * s.esiEmployerRate) / 100),
  };
}

export type Split = { basicPercent: number; hraPercent: number; conveyanceCap: number };

/** The HRMS app's split, used when no template is picked. */
export const BUILT_IN_SPLIT: Split = { basicPercent: 40, hraPercent: 50, conveyanceCap: 1600 };

/** Splits an annual CTC into monthly parts. Conveyance is 5% of the month, up to the cap. */
export function breakdown(
  ctcAnnual: number,
  split: Split,
  s: Pick<StatutorySettings, "pfEnabled" | "pfRate" | "pfWageCeiling" | "ptEnabled">,
) {
  const monthly = ctcAnnual / 12;
  const basic = round((monthly * split.basicPercent) / 100);
  const hra = round((basic * split.hraPercent) / 100);
  const conveyance = round(Math.min(split.conveyanceCap, monthly * 0.05));
  const pf = pfOn(basic, s);
  return {
    basic,
    hra,
    conveyance,
    specialAllowance: Math.max(0, round(monthly - basic - hra - conveyance)),
    pfEmployee: pf,
    pfEmployer: pf,
    // A starting figure only: the amount is per person, set on their structure.
    professionalTax: s.ptEnabled ? 200 : 0,
    incomeTax: round(Math.max(0, (ctcAnnual - 700_000) * 0.1) / 12),
  };
}

/**
 * The structure a period is paid on: the current one when it has started by
 * the period's end, else the newest older one that had. So a change approved
 * ahead of its date does not stop this month's pay. `structures` oldest first.
 */
export function structureForPeriod<T extends { effectiveFrom: string; active: boolean }>(
  structures: T[],
  periodEnd: string,
): T | null {
  const started = structures.filter((s) => s.effectiveFrom <= periodEnd);
  return started.find((s) => s.active) ?? started.at(-1) ?? null;
}

/** Back pay owed when a raise is dated into months that are already locked. Never negative. */
export const arrears = (oldMonthlyGross: number, newMonthlyGross: number, months: number) =>
  round(Math.max(0, newMonthlyGross - oldMonthlyGross) * months);

// ----------------------------------------------------------------------- tax

/**
 * The sections an employee can declare against. `limit` is the statutory cap
 * applied when estimating TDS; null means no fixed cap (the declared figure is
 * taken as it is and payroll verifies the proof).
 */
export const SECTIONS: { code: string; label: string; limit: number | null; hint: string }[] = [
  { code: "80C", label: "80C: PF, PPF, ELSS, LIC, tuition", limit: 150_000, hint: "Up to ₹1.5L. Your employee PF contribution counts automatically." },
  { code: "80D", label: "80D: Health insurance premium", limit: 25_000, hint: "Up to ₹25,000 (₹50,000 for senior-citizen parents)." },
  { code: "80CCD(1B)", label: "80CCD(1B): NPS (additional)", limit: 50_000, hint: "Up to ₹50,000 over and above 80C." },
  { code: "HRA", label: "HRA: Rent paid", limit: null, hint: "Annual rent. Exemption is worked out from your HRA and basic." },
  { code: "LTA", label: "LTA: Leave travel", limit: null, hint: "Actual travel fare for two journeys in a block of four years." },
  { code: "24(b)", label: "24(b): Home loan interest", limit: 200_000, hint: "Up to ₹2L on a self-occupied home." },
  { code: "80E", label: "80E: Education loan interest", limit: null, hint: "Full interest, no cap." },
  { code: "80G", label: "80G: Donations", limit: null, hint: "50% or 100% of the donation depending on the fund." },
  { code: "other", label: "Other exemptions", limit: null, hint: "Anything else with a proof payroll can verify." },
];

const OLD_STANDARD_DEDUCTION = 50_000;
const NEW_STANDARD_DEDUCTION = 75_000;
const CESS = 0.04;

type Slab = { upTo: number; rate: number };
const NEW_SLABS: Slab[] = [
  { upTo: 400_000, rate: 0 },
  { upTo: 800_000, rate: 0.05 },
  { upTo: 1_200_000, rate: 0.1 },
  { upTo: 1_600_000, rate: 0.15 },
  { upTo: 2_000_000, rate: 0.2 },
  { upTo: 2_400_000, rate: 0.25 },
  { upTo: Infinity, rate: 0.3 },
];
const OLD_SLABS: Slab[] = [
  { upTo: 250_000, rate: 0 },
  { upTo: 500_000, rate: 0.05 },
  { upTo: 1_000_000, rate: 0.2 },
  { upTo: Infinity, rate: 0.3 },
];

function slabTax(taxable: number, slabs: Slab[]) {
  let tax = 0;
  let lower = 0;
  for (const slab of slabs) {
    if (taxable <= lower) break;
    tax += (Math.min(taxable, slab.upTo) - lower) * slab.rate;
    lower = slab.upTo;
  }
  return tax;
}

/**
 * A rough annual tax figure from a salary structure and a declaration, on FY
 * 2026-27 slabs. An estimate: no surcharge, no marginal relief, HRA on the
 * metro rule. The HRMS app's estimateTds, unchanged.
 */
export function estimateTax(
  structure: SalaryParts,
  declared: { code: string; declared: number }[],
  regime: "old" | "new",
) {
  const annualGross = monthlyGross(structure) * 12;
  const amounts = new Map(declared.map((s) => [s.code, s.declared]));
  const lines: Line[] = [];

  let taxable: number;
  if (regime === "new") {
    lines.push({ label: "Standard deduction", amount: NEW_STANDARD_DEDUCTION });
    taxable = Math.max(0, annualGross - NEW_STANDARD_DEDUCTION);
  } else {
    lines.push({ label: "Standard deduction", amount: OLD_STANDARD_DEDUCTION });
    lines.push({ label: "Professional tax", amount: structure.professionalTax * 12 });
    for (const section of SECTIONS) {
      let amount = amounts.get(section.code) ?? 0;
      if (section.code === "80C") amount += structure.pfEmployee * 12;
      if (section.code === "HRA") {
        // Least of: HRA received, rent less 10% of basic, 50% of basic (metro).
        const basicAnnual = structure.basic * 12;
        amount = Math.max(0, Math.min(structure.hra * 12, amount - basicAnnual * 0.1, basicAnnual * 0.5));
      }
      if (section.limit !== null) amount = Math.min(amount, section.limit);
      if (amount > 0) lines.push({ label: section.code, amount: Math.round(amount) });
    }
    taxable = Math.max(0, annualGross - lines.reduce((s, l) => s + l.amount, 0));
  }

  let tax = slabTax(taxable, regime === "new" ? NEW_SLABS : OLD_SLABS);
  // Rebate u/s 87A wipes the tax out below the threshold.
  const rebateApplied = taxable <= (regime === "new" ? 1_200_000 : 500_000) && tax > 0;
  if (rebateApplied) tax = 0;
  const cess = tax * CESS;
  const total = Math.round(tax + cess);
  return {
    regime,
    annualGross: Math.round(annualGross),
    deductions: lines,
    taxable: Math.round(taxable),
    tax: Math.round(tax),
    cess: Math.round(cess),
    rebateApplied,
    annualTds: total,
    monthlyTds: Math.round(total / 12),
  };
}

/**
 * This month's TDS from the year's estimate: what is still to come in, spread
 * evenly over the months left in the financial year (this one included).
 */
export const spreadTds = (annualTds: number, alreadyDeducted: number, month: number) =>
  Math.max(0, Math.round((annualTds - alreadyDeducted) / monthsLeftInFinancialYear(month)));

// ------------------------------------------------------------------- payslip

/**
 * One person's payslip for a month from everything that feeds it.
 *
 * Earnings are the structure times the proration, then one-off adjustments and
 * approved claims. PF, the employee's and the employer's, is prorated like
 * basic, so a part month pays PF on the basic earned. Professional tax and the
 * structure's TDS are taken in full; ESI is on what was earned. With no paid
 * day there is nothing to take them from, so none apply.
 * Loans come last: the instalment, or the whole balance in someone's last
 * month, and never more than the pay that is left.
 */
export function buildPayslip<L extends string>(input: {
  structure: SalaryParts;
  proration: number;
  paidDays: number;
  settings: StatutorySettings;
  /** The month's TDS from a verified declaration; null uses the structure's. */
  tds: number | null;
  adjustments: { kind: "earning" | "deduction"; label: string; amount: number }[];
  claimTotal: number;
  loans: { loanId: L; kind: "loan" | "advance"; instalment: number; outstanding: number }[];
  /** Their last working day falls in this month. */
  leaving: boolean;
}) {
  const { structure, proration, settings } = input;
  const earnings: Line[] = [
    { label: "Basic", amount: round(structure.basic * proration) },
    { label: "HRA", amount: round(structure.hra * proration) },
    { label: "Conveyance", amount: round(structure.conveyance * proration) },
    { label: "Special allowance", amount: round(structure.specialAllowance * proration) },
  ].filter((l) => l.amount > 0);
  const earned = round(earnings.reduce((s, l) => s + l.amount, 0));

  const deductions: Line[] = [];
  const employerContributions: Line[] = [];
  if (input.paidDays > 0) {
    const esi = esiOn(monthlyGross(structure), earned, settings);
    deductions.push(
      { label: LABEL.pf, amount: settings.pfEnabled ? round(structure.pfEmployee * proration) : 0 },
      { label: LABEL.esi, amount: esi.employee },
      { label: LABEL.pt, amount: settings.ptEnabled ? round(structure.professionalTax) : 0 },
      { label: LABEL.tds, amount: round(input.tds ?? structure.incomeTax) },
    );
    employerContributions.push(
      { label: LABEL.pfEmployer, amount: settings.pfEnabled ? round((structure.pfEmployer ?? structure.pfEmployee) * proration) : 0 },
      { label: LABEL.esiEmployer, amount: esi.employer },
    );
  }

  for (const adj of input.adjustments) {
    const line = { label: adj.label, amount: round(adj.amount) };
    if (line.amount > 0) (adj.kind === "earning" ? earnings : deductions).push(line);
  }
  if (input.claimTotal > 0) earnings.push({ label: LABEL.claims, amount: round(input.claimTotal) });

  const sum = (lines: Line[]) => round(lines.reduce((s, l) => s + l.amount, 0));
  const gross = sum(earnings);
  const notes: string[] = [];
  const loans: { loanId: L; amount: number }[] = [];
  let room = Math.max(0, round(gross - sum(deductions)));
  for (const loan of input.loans) {
    const due = round(input.leaving ? loan.outstanding : Math.min(loan.instalment, loan.outstanding));
    const amount = Math.max(0, Math.min(due, room));
    if (amount < due) {
      notes.push(
        input.leaving
          ? `Loan recovery stopped at net pay: ${inr(amount)} of the ${inr(due)} still owed was recovered.`
          : `Loan instalment cut to net pay: ${inr(amount)} of ${inr(due)}.`,
      );
    }
    if (amount <= 0) continue;
    room = round(room - amount);
    deductions.push({ label: loan.kind === "advance" ? LABEL.advance : LABEL.loan, amount });
    loans.push({ loanId: loan.loanId, amount });
  }

  const kept = deductions.filter((l) => l.amount > 0);
  const totalDeductions = sum(kept);
  const net = round(gross - totalDeductions);
  if (net < 0) notes.push("Deductions are more than earnings this month. Check before approving.");
  return {
    earnings,
    deductions: kept,
    employerContributions: employerContributions.filter((l) => l.amount > 0),
    gross,
    totalDeductions,
    net,
    loans,
    notes,
  };
}
