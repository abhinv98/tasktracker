import { v } from "convex/values";

/** Shared HRMS validators: the schema and more than one module need them. */
export const workModeValidator = v.union(
  v.literal("office"),
  v.literal("remote"),
  v.literal("hybrid"),
);
/** A phone's position at check-in or check-out. `mocked`: the phone says a mock location app is on. */
export const pointValidator = v.object({
  lat: v.number(),
  lng: v.number(),
  accuracy: v.optional(v.number()),
  mocked: v.optional(v.boolean()),
});
/** off: as before location checks. record: the place is kept, never blocks. required: an office check-in must be inside an office. */
export const locationModeValidator = v.union(v.literal("off"), v.literal("record"), v.literal("required"));
export const halfDayValidator = v.union(
  v.literal("first_half"),
  v.literal("second_half"),
);

export const employmentTypeValidator = v.union(
  v.literal("full_time"),
  v.literal("part_time"),
  v.literal("contract"),
  v.literal("intern"),
  // Founders / business partners: on the org chart, but not on payroll.
  v.literal("partner"),
);

export const employeeStatusValidator = v.union(
  v.literal("active"),
  v.literal("probation"),
  v.literal("notice_period"),
  v.literal("resigned"),
  v.literal("terminated"),
);

export const attendanceStatusValidator = v.union(
  v.literal("present"),
  v.literal("absent"),
  v.literal("half_day"),
  v.literal("on_leave"),
  v.literal("holiday"),
  v.literal("weekend"),
);

export const leaveStatusValidator = v.union(
  v.literal("pending"),
  v.literal("approved"),
  v.literal("rejected"),
  v.literal("cancelled"),
);

export const documentKindValidator = v.union(
  v.literal("id_proof"),
  v.literal("address_proof"),
  v.literal("offer_letter"),
  v.literal("appointment_letter"),
  v.literal("experience_letter"),
  v.literal("contract"),
  v.literal("resume"),
  v.literal("certificate"),
  v.literal("payslip"),
  v.literal("other"),
);

export const checklistKindValidator = v.union(
  v.literal("onboarding"),
  v.literal("offboarding"),
);

export const checklistOwnerValidator = v.union(
  v.literal("hr"),
  v.literal("manager"),
  v.literal("it"),
  v.literal("finance"),
  v.literal("employee"),
);

// Payroll.
export const payLineValidator = v.object({ label: v.string(), amount: v.number() });

/** A salary's parts, shared by structures and revisions. Every amount but the CTC is monthly. */
export const salaryParts = {
  ctcAnnual: v.number(),
  basic: v.number(),
  hra: v.number(),
  conveyance: v.number(),
  specialAllowance: v.number(),
  pfEmployee: v.number(),
  /** Shown on the payslip, never deducted. Missing reads as the employee's amount. */
  pfEmployer: v.optional(v.number()),
  professionalTax: v.number(),
  incomeTax: v.number(),
};

export const payDaysBasisValidator = v.union(
  v.literal("calendar"),
  v.literal("working"),
  v.literal("fixed26"),
  v.literal("fixed30"),
);

/** Payroll settings, kept on the one hrSettings row. Defaults are in lib/hrPay PAY_DEFAULTS. */
export const paySettingsFields = {
  legalName: v.optional(v.string()),
  address: v.optional(v.string()),
  pan: v.optional(v.string()),
  tan: v.optional(v.string()),
  pfNumber: v.optional(v.string()),
  esiNumber: v.optional(v.string()),
  ptNumber: v.optional(v.string()),
  /** Day of the month salaries go out, 1 to 31. A shorter month pays on its last day. */
  payDay: v.optional(v.number()),
  payDaysBasis: v.optional(payDaysBasisValidator),
  pfEnabled: v.optional(v.boolean()),
  pfRate: v.optional(v.number()), // percent of basic
  pfWageCeiling: v.optional(v.number()),
  esiEnabled: v.optional(v.boolean()),
  esiEmployeeRate: v.optional(v.number()), // percent
  esiEmployerRate: v.optional(v.number()), // percent
  esiCeiling: v.optional(v.number()), // monthly gross at or below this pays ESI
  ptEnabled: v.optional(v.boolean()),
  tdsFromDeclarations: v.optional(v.boolean()),
  payslipFooter: v.optional(v.string()),
  // YYYY-MM-DD. A window with neither date is always open.
  declarationOpensOn: v.optional(v.string()),
  declarationClosesOn: v.optional(v.string()),
  proofOpensOn: v.optional(v.string()),
  proofClosesOn: v.optional(v.string()),
};
