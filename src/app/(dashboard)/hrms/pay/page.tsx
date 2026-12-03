"use client";

import { useQuery } from "convex/react";
import { HandCoins, Receipt } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";

import { EmptyState, PageHeader } from "@/components/hrms/page-header";
import { usePayAccess } from "@/components/hrms/payroll/access";
import { LoanDialog } from "@/components/hrms/payroll/loan-dialog";
import { Fact, PayPage, PayPageLoading } from "@/components/hrms/payroll/shared";
import { TaxDeclaration } from "@/components/hrms/payroll/tax-form";
import { StatusBadge } from "@/components/hrms/status-badge";
import { Button } from "@/components/hrms/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/hrms/ui/card";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/hrms/ui/tabs";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { formatDate } from "@/lib/hrms/format";
import { formatMoney, LOAN_KIND, periodLabel } from "@/lib/hrms/payroll";

export default function MyPayPage() {
  return (
    <Suspense fallback={<PayPageLoading />}>
      <MyPay />
    </Suspense>
  );
}

/** My own pay: payslips once a month is paid, my salary, my tax declaration, my loans. */
function MyPay() {
  // Notices link here with ?tab=loans. The link picks the tab when it arrives.
  const urlTab = useSearchParams().get("tab");
  const [tab, setTab] = useState(urlTab ?? "payslips");
  const [seenUrlTab, setSeenUrlTab] = useState(urlTab);
  if (urlTab !== seenUrlTab) {
    setSeenUrlTab(urlTab);
    if (urlTab) setTab(urlTab);
  }
  const access = usePayAccess();
  if (!access) return <PayPageLoading />;

  return (
    <PayPage>
      <PageHeader description="Your payslips, salary, tax declaration and loans. Only you and payroll can see these." />
      <Tabs value={tab} onValueChange={(v) => setTab(String(v))}>
        <TabsList className="flex h-auto flex-wrap">
          <TabsTrigger value="payslips">Payslips</TabsTrigger>
          <TabsTrigger value="salary">Salary</TabsTrigger>
          <TabsTrigger value="tax">Tax declaration</TabsTrigger>
          <TabsTrigger value="loans">Loans</TabsTrigger>
        </TabsList>
        <TabsContent value="payslips" className="mt-6">
          <Payslips />
        </TabsContent>
        <TabsContent value="salary" className="mt-6">
          <Salary employeeId={access.employeeId} />
        </TabsContent>
        <TabsContent value="tax" className="mt-6">
          <TaxDeclaration />
        </TabsContent>
        <TabsContent value="loans" className="mt-6">
          <Loans />
        </TabsContent>
      </Tabs>
    </PayPage>
  );
}

function Payslips() {
  const slips = useQuery(api.hrPayroll.myPayslips);
  if (slips === undefined) return <Skeleton className="h-48 w-full" />;
  if (slips.length === 0) {
    return (
      <EmptyState
        icon={<Receipt className="size-5" />}
        title="No payslips yet"
        description="A month's payslip shows here once that month's pay is marked paid."
      />
    );
  }
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {slips.map((slip) => (
        <Card key={slip._id}>
          <CardHeader>
            <CardDescription>{periodLabel(slip.periodKey)}</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{formatMoney(slip.net)}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Gross</span>
              <span className="tabular-nums">{formatMoney(slip.gross)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Deductions</span>
              <span className="tabular-nums">{formatMoney(slip.totalDeductions)}</span>
            </div>
            {slip.lopDays > 0 && (
              <div className="flex justify-between text-warning-ink">
                <span>Unpaid days</span>
                <span className="tabular-nums">{slip.lopDays}</span>
              </div>
            )}
            <Button
              variant="outline"
              size="sm"
              className="mt-1 w-full"
              nativeButton={false}
              render={<Link href={`/hrms/payslips/${slip._id}`} />}
            >
              Open payslip
            </Button>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function Salary({ employeeId }: { employeeId: Id<"employees"> }) {
  const structure = useQuery(api.hrPayroll.structureFor, { employeeId });
  const changes = useQuery(api.hrSalaryRevisions.mine);
  if (structure === undefined) return <Skeleton className="h-48 w-full" />;
  if (structure === null) {
    return <EmptyState illustration="inbox" title="No salary on file yet" description="Payroll adds it. Ask HR if you think it is missing." />;
  }
  const gross = structure.basic + structure.hra + structure.conveyance + structure.specialAllowance;
  return (
    <div className="grid items-start gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Your salary</CardTitle>
          <CardDescription>From {formatDate(structure.effectiveFrom)}. Amounts are a month unless it says a year.</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-2 gap-4">
            <Fact label="Yearly CTC">{formatMoney(structure.ctcAnnual)}</Fact>
            <Fact label="Gross a month">{formatMoney(gross)}</Fact>
            <Fact label="Basic">{formatMoney(structure.basic)}</Fact>
            <Fact label="HRA">{formatMoney(structure.hra)}</Fact>
            <Fact label="Conveyance">{formatMoney(structure.conveyance)}</Fact>
            <Fact label="Special allowance">{formatMoney(structure.specialAllowance)}</Fact>
            <Fact label="PF from you">{formatMoney(structure.pfEmployee)}</Fact>
            <Fact label="PF from the company">{formatMoney(structure.pfEmployer ?? structure.pfEmployee)}</Fact>
            <Fact label="Professional tax">{formatMoney(structure.professionalTax)}</Fact>
            <Fact label="TDS">{formatMoney(structure.incomeTax)}</Fact>
          </dl>
          <p className="mt-4 text-xs text-muted-foreground">
            Each month&apos;s payslip can differ: unpaid days, ESI, loans, claims and a verified tax declaration change it.
          </p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Changes</CardTitle>
          <CardDescription>Salary revisions that were approved.</CardDescription>
        </CardHeader>
        <CardContent>
          {changes === undefined ? (
            <Skeleton className="h-16 w-full" />
          ) : changes.length === 0 ? (
            <p className="text-sm text-muted-foreground">No changes yet.</p>
          ) : (
            <ul className="space-y-2">
              {changes.map((r) => (
                <li key={r._id} className="rounded-lg border p-3 text-sm">
                  <p className="font-medium">
                    {formatMoney(r.ctcAnnual)} a year from {formatDate(r.effectiveFrom)}
                  </p>
                  {r.arrears && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      Arrears of {formatMoney(r.arrears.amount)} paid with {periodLabel(r.arrears.periodKey)}.
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function Loans() {
  const loans = useQuery(api.hrLoans.mine);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          A super admin approves a loan or an advance. Then the monthly amount comes off your pay until it is paid back.
        </p>
        <LoanDialog
          trigger={
            <Button>
              <HandCoins className="size-4" />
              Ask for a loan or advance
            </Button>
          }
        />
      </div>
      {loans === undefined ? (
        <Skeleton className="h-32 w-full" />
      ) : loans.length === 0 ? (
        <EmptyState illustration="inbox" title="No loans or advances" description="What you ask for shows here with its status." />
      ) : (
        <div className="space-y-3">
          {loans.map((loan) => (
            <Card key={loan._id} size="sm">
              <CardContent className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium">
                    {LOAN_KIND[loan.kind]} of {formatMoney(loan.principal)}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {formatMoney(loan.instalment)} a month from {periodLabel(loan.startPeriod)}. {loan.reason}
                  </p>
                  {loan.note && <p className="mt-1 text-xs text-muted-foreground">Note: {loan.note}</p>}
                </div>
                <div className="flex flex-col items-start gap-1 sm:items-end">
                  <StatusBadge status={loan.status} />
                  {(loan.status === "active" || loan.status === "paused") && (
                    <span className="text-xs text-muted-foreground tabular-nums">{formatMoney(loan.outstanding)} still owed</span>
                  )}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
