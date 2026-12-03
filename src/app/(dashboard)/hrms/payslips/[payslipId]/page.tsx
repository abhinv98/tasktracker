"use client";

import { useQuery } from "convex/react";
import { FunctionReturnType } from "convex/server";
import { ArrowLeft, Printer } from "lucide-react";
import { useRouter } from "next/navigation";
import { use } from "react";

import { usePayAccess } from "@/components/hrms/payroll/access";
import { PayPage } from "@/components/hrms/payroll/shared";
import { StatusBadge } from "@/components/hrms/status-badge";
import { Button } from "@/components/hrms/ui/button";
import { Card, CardContent } from "@/components/hrms/ui/card";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { formatDate } from "@/lib/hrms/format";
import { formatMoney, periodLabel } from "@/lib/hrms/payroll";

type Slip = NonNullable<FunctionReturnType<typeof api.hrPayroll.payslip>>;

/**
 * Printing shows the payslip alone, on A4. Rendered only while this page is
 * open, so nothing else in the app prints differently.
 */
const PRINT_CSS = `
@media print {
  @page { size: A4; margin: 12mm; }
  body * { visibility: hidden !important; }
  [data-payslip], [data-payslip] * { visibility: visible !important; }
  [data-payslip] { position: absolute; left: 0; top: 0; width: 100%; margin: 0; box-shadow: none !important; }
}
`;

/**
 * One payslip, brought across from the HRMS app. The person sees their own
 * once the month is paid; payroll people see any. "Print or save as PDF" uses
 * the browser's own print dialog: no PDF library.
 */
export default function PayslipPage({ params }: { params: Promise<{ payslipId: string }> }) {
  const { payslipId } = use(params);
  const router = useRouter();
  // The server throws on a payslip the viewer may not see, which would take
  // the whole page down. Anyone but payroll asks only for one of their own paid ones.
  const access = usePayAccess();
  const mine = useQuery(api.hrPayroll.myPayslips, access && !access.payroll ? {} : "skip");
  const allowed = !!access?.payroll || !!mine?.some((s) => s._id === payslipId);
  const refused = access !== null && !access.payroll && mine !== undefined && !allowed;
  const queried = useQuery(api.hrPayroll.payslip, allowed ? { payslipId: payslipId as Id<"hrPayslips"> } : "skip");
  const slip = refused ? null : queried;

  return (
    <PayPage>
      <div className="mx-auto max-w-3xl">
        <div className="mb-4 flex items-center justify-between gap-2 print:hidden">
          <Button variant="ghost" size="sm" className="-ml-2" onClick={() => router.back()}>
            <ArrowLeft className="size-4" aria-hidden />
            Back
          </Button>
          {slip && (
            <Button variant="outline" size="sm" onClick={() => window.print()}>
              <Printer className="size-4" aria-hidden />
              Print or save as PDF
            </Button>
          )}
        </div>
        {slip === undefined ? (
          <Skeleton className="h-[600px] w-full rounded-xl" />
        ) : slip === null ? (
          <p className="py-16 text-center text-sm text-muted-foreground">
            {refused
              ? "You cannot view this payslip. Your own shows here once that month's pay is marked paid."
              : "This payslip no longer exists."}
          </p>
        ) : (
          <>
            <style>{PRINT_CSS}</style>
            <Payslip slip={slip} />
          </>
        )}
      </div>
    </PayPage>
  );
}

function Payslip({ slip }: { slip: Slip }) {
  const org = slip.organisation;
  const orgIds = [
    org.pan && `PAN ${org.pan}`,
    org.tan && `TAN ${org.tan}`,
    org.pfNumber && `PF ${org.pfNumber}`,
    org.esiNumber && `ESI ${org.esiNumber}`,
    org.ptNumber && `PT ${org.ptNumber}`,
  ].filter(Boolean);
  const employer = slip.employerContributions ?? [];

  return (
    <Card data-payslip="" className="py-0">
      <CardContent className="p-5 sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b pb-5">
          <div className="min-w-0">
            <p className="text-base font-semibold">{org.legalName ?? "The Ecultify"}</p>
            {org.address && <p className="mt-1 max-w-sm text-xs whitespace-pre-line text-muted-foreground">{org.address}</p>}
            {orgIds.length > 0 && <p className="mt-1 text-xs text-muted-foreground">{orgIds.join(" · ")}</p>}
          </div>
          <div className="sm:text-right print:text-right">
            <p className="text-sm font-medium">Payslip for {periodLabel(slip.periodKey)}</p>
            <p className="text-xs text-muted-foreground">
              {slip.paidDays} of {slip.workingDays} days paid
            </p>
            {slip.runStatus !== "paid" && (
              <div className="mt-1 flex sm:justify-end">
                <StatusBadge status={slip.runStatus ?? "draft"} />
              </div>
            )}
          </div>
        </div>

        <dl className="grid grid-cols-2 gap-x-8 gap-y-3 py-5 sm:grid-cols-3">
          <Row label="Name" value={slip.employeeName} />
          <Row label="Employee code" value={slip.employeeCode || "-"} />
          <Row label="Designation" value={slip.designation || "-"} />
          <Row label="Department" value={slip.departmentName ?? "-"} />
          <Row label="Joined" value={slip.joiningDate ? formatDate(slip.joiningDate) : "-"} />
          <Row label="PAN" value={slip.panNumber ?? "-"} />
          <Row label="Bank" value={slip.bankName ?? "-"} />
          <Row label="Account" value={slip.bankAccountNumber ? `•••• ${slip.bankAccountNumber.slice(-4)}` : "-"} />
          <Row label="Unpaid days" value={String(slip.lopDays)} />
        </dl>

        <div className="grid gap-6 border-t py-5 sm:grid-cols-2">
          <Lines title="Earnings" lines={slip.earnings} total={{ label: "Gross earnings", amount: slip.gross }} />
          <Lines title="Deductions" lines={slip.deductions} total={{ label: "Total deductions", amount: slip.totalDeductions }} />
        </div>

        <div className="flex items-center justify-between rounded-lg bg-muted/60 px-5 py-4">
          <div>
            <p className="text-sm text-muted-foreground">Net pay</p>
            {slip.lopDays > 0 && (
              <p className="text-xs text-warning-ink">
                {slip.lopDays} unpaid {slip.lopDays === 1 ? "day" : "days"} taken off
              </p>
            )}
          </div>
          <p className="text-2xl font-semibold tabular-nums">{formatMoney(slip.net)}</p>
        </div>

        {employer.length > 0 && (
          <div className="mt-5">
            <Lines title="Paid by the company, not taken from your pay" lines={employer} />
          </div>
        )}

        {(slip.notes ?? []).length > 0 && (
          <ul className="mt-5 space-y-1 text-xs text-muted-foreground">
            {(slip.notes ?? []).map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        )}

        <p className="mt-6 text-center text-xs text-muted-foreground">
          {slip.footer ?? "This is a computer generated payslip and needs no signature."}
        </p>
      </CardContent>
    </Card>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 truncate text-sm font-medium">{value}</dd>
    </div>
  );
}

function Lines({
  title,
  lines,
  total,
}: {
  title: string;
  lines: { label: string; amount: number }[];
  total?: { label: string; amount: number };
}) {
  return (
    <div>
      <h3 className="mb-2 text-sm font-semibold">{title}</h3>
      <div className="space-y-1.5 text-sm">
        {lines.length === 0 && <p className="text-muted-foreground">None</p>}
        {lines.map((line, i) => (
          <div key={`${line.label}-${i}`} className="flex justify-between gap-3">
            <span className="text-muted-foreground">{line.label}</span>
            <span className="tabular-nums">{formatMoney(line.amount)}</span>
          </div>
        ))}
        {total && (
          <div className="flex justify-between gap-3 border-t pt-1.5 font-medium">
            <span>{total.label}</span>
            <span className="tabular-nums">{formatMoney(total.amount)}</span>
          </div>
        )}
      </div>
    </div>
  );
}
