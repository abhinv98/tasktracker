"use client";

import { useQuery } from "convex/react";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

import { api } from "@/convex/_generated/api";
import { mayPayroll } from "@/lib/hrms/payroll";

/**
 * Who the viewer is for pay, from their account and their HRMS role, the same
 * way the server decides. Null until both have loaded.
 * - payroll: super admins, HR and the accountant run pay.
 * - superAdmin: approves revisions and loans, marks a run paid.
 * - settings: saves payroll settings (super admins and HR).
 * - manager: has reports, so decides their expense claims.
 */
export function usePayAccess() {
  const user = useQuery(api.users.getCurrentUser);
  const me = useQuery(api.hrms.me);
  if (!user || !me?.employeeId) return null;
  return {
    employeeId: me.employeeId,
    payroll: mayPayroll(user),
    superAdmin: me.role === "admin",
    settings: me.role === "admin" || me.role === "hr",
    manager: me.reports.length > 0,
  };
}

export type PayAccess = NonNullable<ReturnType<typeof usePayAccess>>;

/** For /hrms/payroll/* pages: anyone who does not do payroll is sent to My HR. Null until allowed. */
export function usePayrollPage(away = "/hrms/me") {
  const access = usePayAccess();
  const router = useRouter();
  const refused = access !== null && !access.payroll;
  useEffect(() => {
    if (refused) router.replace(away);
  }, [refused, router, away]);
  return access?.payroll ? access : null;
}
