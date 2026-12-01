import { v } from "convex/values";

/** Shared HRMS validators: the schema and more than one module need them. */
export const workModeValidator = v.union(
  v.literal("office"),
  v.literal("remote"),
  v.literal("hybrid"),
);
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
