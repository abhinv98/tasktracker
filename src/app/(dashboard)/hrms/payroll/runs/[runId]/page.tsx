"use client";

import { useConvex, useMutation, useQuery } from "convex/react";
import { FunctionReturnType } from "convex/server";
import { AlertTriangle, ArrowLeft, Banknote, Download, Landmark, Users, Wallet } from "lucide-react";
import Link from "next/link";
import { use, useState } from "react";
import { toast } from "sonner";

import { Adjustments } from "@/components/hrms/payroll/adjustments";
import { PayAccess, usePayrollPage } from "@/components/hrms/payroll/access";
import { PayPage, PayPageLoading } from "@/components/hrms/payroll/shared";
import { StatCard } from "@/components/hrms/stat-card";
import { StatusBadge } from "@/components/hrms/status-badge";
import { Button } from "@/components/hrms/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/hrms/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/hrms/ui/table";
import { ActionButton } from "@/components/hrms/workflows/shared";
import { api } from "@/convex/_generated/api";
import { Doc, Id } from "@/convex/_generated/dataModel";
import { downloadCsv } from "@/lib/hrms/csv";
import { formatDateTime } from "@/lib/hrms/format";
import { formatMoney, mayPayroll, periodLabel } from "@/lib/hrms/payroll";
import { errorText } from "@/lib/hrms/utils";

export default function PayRunPage({ params }: { params: Promise<{ runId: string }> }) {
  const { runId } = use(params);
  const access = usePayrollPage();
  // The server reads an id that is not a run's as not found, so a bad link never takes the page down.
  const data = useQuery(api.hrPayroll.getRun, access ? { runId } : "skip");

  if (!access || data === undefined) return <PayPageLoading />;
  if (data === null) {
    return (
      <PayPage>
        <BackLink />
        <p className="py-16 text-center text-sm text-muted-foreground">Pay run not found.</p>
      </PayPage>
    );
  }
  return <Run access={access} run={data.run} payslips={data.payslips} />;
}

function BackLink() {
  return (
    <Button variant="ghost" size="sm" className="mb-4 -ml-2" nativeButton={false} render={<Link href="/hrms/payroll/runs" />}>
      <ArrowLeft className="size-4" aria-hidden />
      Pay runs
    </Button>
  );
}

type Slip = NonNullable<FunctionReturnType<typeof api.hrPayroll.getRun>>["payslips"][number];

function Run({ access, run, payslips }: { access: PayAccess; run: Doc<"hrPayrollRuns">; payslips: Slip[] }) {
  const generate = useMutation(api.hrPayroll.generateRun);
  const setStatus = useMutation(api.hrPayroll.setRunStatus);
  // Who else does payroll decides whether the person who generated it may approve.
  // HR and super admins can see that; the accountant cannot, so it is taken as yes.
  const people = useQuery(api.hrms.people, access.settings ? {} : "skip");
  const othersDoPayroll = people ? people.some((p) => p.employeeId !== access.employeeId && mayPayroll(p.account)) : true;

  const label = periodLabel(run.periodKey);
  const mine = run.createdBy === access.employeeId;
  const approveBlock = run.stale
    ? "Generate it again first: something changed after it was made."
    : mine && othersDoPayroll
      ? "You generated this run, so another payroll person approves it."
      : null;
  const notes = payslips.filter((s) => (s.notes ?? []).length > 0);

  return (
    <PayPage>
      <BackLink />

      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-lg font-semibold tracking-tight">{label}</h2>
            <StatusBadge status={run.status} />
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            {run.employeeCount} {run.employeeCount === 1 ? "payslip" : "payslips"}. Generated {formatDateTime(run.createdAt)}
            {mine ? " by you" : ""}.
            {run.approvedAt ? ` Approved ${formatDateTime(run.approvedAt)}.` : ""}
            {run.paidAt ? ` Paid ${formatDateTime(run.paidAt)}.` : ""}
          </p>
        </div>
        <div className="flex flex-col items-end gap-1.5">
          <div className="flex flex-wrap gap-2">
            {run.status === "draft" && (
              <>
                <ActionButton action={() => generate({ year: run.year, month: run.month })} message={`${label} generated again.`}>
                  Generate again
                </ActionButton>
                <ActionButton
                  variant="default"
                  disabled={!!approveBlock}
                  action={() => setStatus({ runId: run._id, status: "approved" })}
                  message={`${label} approved and locked.`}
                >
                  Approve
                </ActionButton>
              </>
            )}
            {run.status === "approved" && (
              <ActionButton
                variant="default"
                disabled={!access.superAdmin}
                action={() => setStatus({ runId: run._id, status: "paid" })}
                message={`${label} marked paid. Payslips are now with each person.`}
              >
                Mark paid
              </ActionButton>
            )}
          </div>
          {run.status === "draft" && approveBlock && <p className="text-xs text-muted-foreground">{approveBlock}</p>}
          {run.status === "draft" && !approveBlock && (
            <p className="text-xs text-muted-foreground">Approving locks the run. It cannot be changed after.</p>
          )}
          {run.status === "approved" && !access.superAdmin && (
            <p className="text-xs text-muted-foreground">A super admin marks it paid.</p>
          )}
        </div>
      </div>

      {run.stale && run.status === "draft" && (
        <Banner>
          Something this run is worked out from changed after it was generated: a salary, an adjustment, attendance, leave,
          a loan, a tax declaration or the payroll settings. Generate it again before it can be approved.
        </Banner>
      )}
      {notes.length > 0 && (
        <Banner>
          {notes.map((s) => (
            <span key={s._id} className="block">
              {s.employeeName}: {(s.notes ?? []).join(" ")}
            </span>
          ))}
        </Banner>
      )}

      <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Gross" value={formatMoney(run.totalGross)} icon={Banknote} />
        <StatCard label="Deductions" value={formatMoney(run.totalDeductions)} icon={Wallet} tone="warning" />
        <StatCard label="Net pay" value={formatMoney(run.totalNet)} icon={Users} tone="positive" />
        <StatCard
          label="Employer PF and ESI"
          value={formatMoney(run.totalEmployer ?? 0)}
          hint="Paid by the company"
          icon={Landmark}
        />
      </div>

      <Card className="mb-6">
        <CardHeader>
          <CardTitle>Downloads</CardTitle>
          <CardDescription>
            For the bank and the accountant.{run.status === "draft" ? " The bank file is ready once the run is approved." : ""}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          <ExportButton runId={run._id} kind="bank" disabled={run.status === "draft"}>
            Bank transfer
          </ExportButton>
          <ExportButton runId={run._id} kind="journal">
            Journal
          </ExportButton>
          <ExportButton runId={run._id} kind="register">
            Payslip register
          </ExportButton>
        </CardContent>
      </Card>

      {run.status !== "draft" && <BankSheet runId={run._id} />}

      <Card className="mb-6 overflow-hidden py-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Person</TableHead>
              <TableHead className="text-right">Paid days</TableHead>
              <TableHead className="text-right">Unpaid days</TableHead>
              <TableHead className="text-right">Gross</TableHead>
              <TableHead className="text-right">Deductions</TableHead>
              <TableHead className="text-right">Net pay</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {payslips.map((slip) => (
              <TableRow key={slip._id}>
                <TableCell>
                  <div className="font-medium">{slip.employeeName}</div>
                  <div className="text-xs text-muted-foreground">
                    {[slip.employeeCode, slip.designation].filter(Boolean).join(", ")}
                  </div>
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {slip.paidDays} of {slip.workingDays}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {slip.lopDays > 0 ? <span className="text-warning-ink">{slip.lopDays}</span> : "-"}
                </TableCell>
                <TableCell className="text-right tabular-nums">{formatMoney(slip.gross)}</TableCell>
                <TableCell className="text-right tabular-nums text-muted-foreground">{formatMoney(slip.totalDeductions)}</TableCell>
                <TableCell className="text-right font-medium tabular-nums">{formatMoney(slip.net)}</TableCell>
                <TableCell className="text-right">
                  <Button variant="ghost" size="sm" nativeButton={false} render={<Link href={`/hrms/payslips/${slip._id}`} />}>
                    Payslip
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>

      {run.status === "draft" && <Adjustments periodKey={run.periodKey} me={access.employeeId} />}
    </PayPage>
  );
}

function Banner({ children }: { children: React.ReactNode }) {
  return (
    <div className="mb-5 flex gap-2 rounded-xl bg-warning-surface px-4 py-3 text-sm text-warning-ink ring-1 ring-border">
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div>{children}</div>
    </div>
  );
}

/** Downloads one of the three CSVs the server makes for a run. Fetched on click, not kept open. */
function ExportButton({
  runId,
  kind,
  disabled,
  children,
}: {
  runId: Id<"hrPayrollRuns">;
  kind: "bank" | "journal" | "register";
  disabled?: boolean;
  children: React.ReactNode;
}) {
  const convex = useConvex();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={disabled || busy}
      onClick={async () => {
        setBusy(true);
        try {
          const data = await convex.query(api.hrPayroll.exportRows, { runId, kind });
          downloadCsv(data.filename, data.header, data.rows);
          if (data.missingBankDetails.length > 0) {
            toast.warning(`No bank details for ${data.missingBankDetails.join(", ")}. Pay them another way or add the details.`);
          }
        } catch (error) {
          toast.error(errorText(error, "Could not download."));
        } finally {
          setBusy(false);
        }
      }}
    >
      <Download aria-hidden />
      {children}
    </Button>
  );
}

/** Who gets what, to which account. Approved or paid runs only. */
function BankSheet({ runId }: { runId: Id<"hrPayrollRuns"> }) {
  const sheet = useQuery(api.hrPayroll.bankSheet, { runId });
  if (!sheet) return null;
  return (
    <Card className="mb-6">
      <CardHeader>
        <CardTitle>Bank sheet</CardTitle>
        <CardDescription>
          {sheet.rows.length} transfers, {formatMoney(sheet.totalNet)} in all.
        </CardDescription>
        <CardAction>
          <ExportButton runId={runId} kind="bank">
            Download
          </ExportButton>
        </CardAction>
      </CardHeader>
      <CardContent>
        {sheet.missingBankDetails.length > 0 && (
          <p className="mb-3 rounded-lg bg-danger-surface px-3 py-2 text-sm text-danger-ink">
            No account number or IFSC for {sheet.missingBankDetails.join(", ")}. Add them on the person&apos;s profile, or pay
            them another way.
          </p>
        )}
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Person</TableHead>
              <TableHead>Bank</TableHead>
              <TableHead>Account</TableHead>
              <TableHead>IFSC</TableHead>
              <TableHead className="text-right">Net pay</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sheet.rows.map((r) => (
              <TableRow key={r.employeeId}>
                <TableCell className="font-medium">{r.name}</TableCell>
                <TableCell>{r.bankName || "-"}</TableCell>
                <TableCell className="font-mono text-xs">
                  {r.accountNumber ? `•••• ${r.accountNumber.slice(-4)}` : <span className="text-danger-ink">Missing</span>}
                </TableCell>
                <TableCell className="font-mono text-xs">{r.ifsc || <span className="text-danger-ink">Missing</span>}</TableCell>
                <TableCell className="text-right tabular-nums">{formatMoney(r.net)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
