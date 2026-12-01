// Shared values used by the browser and backend; no registered Convex functions.
// The self-service part of the HRMS app's lib/catalogs.
export const SELF_SERVICE_FIELDS = [
  "phone",
  "address",
  "emergencyContactName",
  "emergencyContactPhone",
  "bankName",
  "bankAccountNumber",
  "ifscCode",
  "panNumber",
] as const;

export type SelfServiceField = (typeof SELF_SERVICE_FIELDS)[number];

export const FIELD_LABEL: Record<SelfServiceField, string> = {
  phone: "Phone",
  address: "Address",
  emergencyContactName: "Emergency contact",
  emergencyContactPhone: "Emergency phone",
  bankName: "Bank",
  bankAccountNumber: "Account number",
  ifscCode: "IFSC",
  panNumber: "PAN",
};

export type ChangePatch = Partial<Record<SelfServiceField, string>>;
