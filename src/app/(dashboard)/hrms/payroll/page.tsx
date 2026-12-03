"use client";

import { useQuery } from "convex/react";
import { Banknote, CalendarClock, Landmark, Wallet } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ReactNode, Suspense, useEffect } from "react";

import { PageHeader } from "@/components/hrms/page-header";
import { usePayAccess } from "@/components/hrms/payroll/access";
import { PayPage, PayPageLoading } from "@/components/hrms/payroll/shared";
import { StatCard } from "@/components/hrms/stat-card";
import { Button } from "@/components/hrms/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/hrms/ui/card";
import { api } from "@/convex/_generated/api";
import { formatDate } from "@/lib/hrms/format";
import { formatMoney, periodLabel } from "@/lib/hrms/payroll";

const linkClass = "text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline";

/**
 * Notices link to /hrms/payroll?tab=revisions and ?tab=loans. For payroll
 * people those are the Approvals tab and the Loans page. Anyone else who
 * lands here is told about their own pay (a loan decided, a declaration
 * verified, a salary revised), so they go to My pay.
 */
function whereTo(payroll: boolean, tab: string | null) {
  if (!payroll) return tab === "loans" ? "/hrms/pay?tab=loans" : "/hrms/pay";
  if (tab === "loans") return "/hrms/payroll/loans";
  if (tab === "revisions" || tab === "reimbursements" || tab === "proofs") return `/hrms/payroll/approvals?tab=${tab}`;
  return null;
}

export default function PayrollDashboardPage() {
  return (
    <Suspense fallback={<PayPageLoading />}>
      <PayrollDashboard />
    </Suspense>
  );
}

function PayrollDashboard() {
  const access = usePayAccess();
  const tab = useSearchParams().get("tab");
  const router = useRouter();
  const away = access ? whereTo(access.payroll, tab) : null;
  useEffect(() => {
    if (away) router.replace(away);
  }, [away, router]);

  const data = useQuery(api.hrPayroll.dashboard, access?.payroll && !away ? {} : "skip");
  if (!access?.payroll || away || data === undefined) return <PayPageLoading />;

  const run = data.run;
  const runLabel = periodLabel(data.periodKey);
  const waiting = data.pending;

  return (
    <PayPage>
      <PageHeader
        description={
          data.upcomingPeriod === data.periodKey
            ? `Pay for ${runLabel}, what is waiting for a decision, and who has no salary yet.`
            : `${runLabel} is done. The next month to run is ${periodLabel(data.upcomingPeriod)}.`
        }
        actions={
          <Button nativeButton={false} render={<Link href={run ? `/hrms/payroll/runs/${run._id}` : "/hrms/payroll/runs"} />}>
            {run ? `Open ${runLabel}` : "Go to pay runs"}
          </Button>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label={`${runLabel} run`}
          value={data.state === "not_started" ? "Not started" : data.state === "draft" ? "Draft" : data.state === "approved" ? "Approved" : "Paid"}
          hint={run ? `${run.employeeCount} ${run.employeeCount === 1 ? "payslip" : "payslips"}` : "Generate it from Pay runs"}
          icon={Banknote}
          tone={data.state === "paid" ? "positive" : data.state === "not_started" ? "default" : "accent"}
        />
        <StatCard label="Net pay" value={formatMoney(data.totals.net)} hint={`Gross ${formatMoney(data.totals.gross)}`} icon={Wallet} />
        <StatCard
          label="Employer PF and ESI"
          value={formatMoney(data.totals.employerContributions)}
          hint="Paid by the company"
          icon={Landmark}
        />
        <StatCard
          label="Next pay day"
          value={data.nextPayDay ? formatDate(data.nextPayDay) : "Not set"}
          hint={data.nextPayDay ? undefined : "Set it in payroll settings"}
          icon={CalendarClock}
        />
      </div>

      <div className="mt-6 grid items-start gap-6 lg:grid-cols-2">
        <Panel title="Waiting for a decision" description="Open each to decide.">
          <CountRow label="Expense claims" count={waiting.reimbursements} href="/hrms/payroll/approvals?tab=reimbursements" />
          <CountRow label="Investment proofs to verify" count={waiting.proofs} href="/hrms/payroll/approvals?tab=proofs" />
          <CountRow label="Salary revisions" count={waiting.revisions} href="/hrms/payroll/approvals?tab=revisions" />
          <CountRow label="Loans and advances" count={waiting.loans} href="/hrms/payroll/loans" />
        </Panel>

        <Panel
          title="No salary yet"
          description="They are left out of the pay run until they have one."
          action={
            <Link href="/hrms/payroll/employees" className={linkClass}>
              All employees
            </Link>
          }
        >
          {data.noStructure.length === 0 ? (
            <p className="text-sm text-muted-foreground">Everyone on the payroll has a salary.</p>
          ) : (
            <ul className="space-y-1">
              {data.noStructure.slice(0, 10).map((p) => (
                <li key={p.employeeId}>
                  <Link
                    href={`/hrms/payroll/employees?person=${p.employeeId}`}
                    className="-mx-2 block rounded-md px-2 py-1 text-sm transition-colors duration-150 hover:bg-muted"
                  >
                    {p.name}
                  </Link>
                </li>
              ))}
              {data.noStructure.length > 10 && (
                <li>
                  <Link href="/hrms/payroll/employees" className={linkClass}>
                    and {data.noStructure.length - 10} more
                  </Link>
                </li>
              )}
            </ul>
          )}
        </Panel>

      </div>
    </PayPage>
  );
}

function Panel({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
        {action && <CardAction>{action}</CardAction>}
      </CardHeader>
      <CardContent className="space-y-3">{children}</CardContent>
    </Card>
  );
}

function CountRow({ label, count, href }: { label: string; count: number; href: string }) {
  return (
    <Link
      href={href}
      className="-mx-2 flex items-center justify-between gap-3 rounded-md px-2 py-1 text-sm transition-colors duration-150 hover:bg-muted"
    >
      <span className={count === 0 ? "text-muted-foreground" : undefined}>{label}</span>
      <span
        className={
          count === 0
            ? "text-muted-foreground tabular-nums"
            : "rounded-full bg-warning-surface px-2 py-0.5 text-xs font-medium text-warning-ink tabular-nums"
        }
      >
        {count}
      </span>
    </Link>
  );
}
