import { financialYearOf } from "@/convex/lib/hrPay";
import { monthLabel, todayKey } from "@/lib/hrms/format";

/**
 * The server's mayPayroll (convex/lib/hrms): super admins, HR and the
 * accountant, all on the admin role. Only decides what the screen offers;
 * every payroll function checks it again.
 */
export const mayPayroll = (
  user: { role?: string; isSuperAdmin?: boolean; isHR?: boolean; isAccountant?: boolean } | null | undefined,
) => !!user && user.role === "admin" && (user.isSuperAdmin === true || user.isHR === true || user.isAccountant === true);

/** "2026-12" as "December 2026". */
export const periodLabel = (periodKey: string) =>
  monthLabel(Number(periodKey.slice(0, 4)), Number(periodKey.slice(5, 7)));

/** Rupees with Indian digit grouping. Paise only when there are some, so lines add up to the totals shown. */
export function formatMoney(amount: number) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

/** This month in India, "YYYY-MM". */
export const thisPeriod = () => todayKey().slice(0, 7);

/** This financial year and the one before, newest first, e.g. ["2026-27", "2025-26"]. */
export function recentFinancialYears() {
  const current = financialYearOf(thisPeriod());
  const start = Number(current.slice(0, 4)) - 1;
  return [current, `${start}-${String((start + 1) % 100).padStart(2, "0")}`];
}

export const LOAN_KIND = { loan: "Loan", advance: "Salary advance" } as const;

export const CLAIM_CATEGORIES = [
  { value: "travel", label: "Travel" },
  { value: "meals", label: "Meals" },
  { value: "software", label: "Software" },
  { value: "equipment", label: "Equipment" },
  { value: "other", label: "Other" },
];

export const categoryLabel = (value: string) => CLAIM_CATEGORIES.find((c) => c.value === value)?.label ?? value;
