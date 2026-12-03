"use client";

import { useMutation, useQuery } from "convex/react";
import { FunctionReturnType } from "convex/server";
import { CheckCircle2 } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";

import { AppSelect } from "@/components/hrms/app-select";
import { EmptyState, PageHeader } from "@/components/hrms/page-header";
import { PayAccess, usePayrollPage } from "@/components/hrms/payroll/access";
import { ClaimQueue } from "@/components/hrms/payroll/claim-queue";
import { NoteDialog, PayPage, PayPageLoading } from "@/components/hrms/payroll/shared";
import { StatusBadge } from "@/components/hrms/status-badge";
import { Button } from "@/components/hrms/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/hrms/ui/card";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/hrms/ui/tabs";
import { ActionButton, perform } from "@/components/hrms/workflows/shared";
import { api } from "@/convex/_generated/api";
import { formatDate } from "@/lib/hrms/format";
import { formatMoney, recentFinancialYears } from "@/lib/hrms/payroll";

const TABS = ["reimbursements", "proofs", "revisions"] as const;
type Tab = (typeof TABS)[number];

export default function PayrollApprovalsPage() {
  return (
    <Suspense fallback={<PayPageLoading />}>
      <PayrollApprovals />
    </Suspense>
  );
}

/** What payroll decides: expense claims, investment proofs and salary revisions. Notices link to ?tab=. */
function PayrollApprovals() {
  const access = usePayrollPage();
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const asked = params.get("tab");
  const tab: Tab = (TABS as readonly string[]).includes(asked ?? "") ? (asked as Tab) : "reimbursements";
  const dashboard = useQuery(api.hrPayroll.dashboard, access ? {} : "skip");

  if (!access) return <PayPageLoading />;
  const count = (n: number | undefined) => (n ? ` (${n})` : "");

  return (
    <PayPage>
      <PageHeader description="Expense claims, investment proofs and salary changes waiting for a decision. Nobody decides their own." />
      <Tabs value={tab} onValueChange={(v) => router.replace(`${pathname}?tab=${v}`, { scroll: false })}>
        <TabsList className="flex h-auto flex-wrap">
          <TabsTrigger value="reimbursements">Expense claims{count(dashboard?.pending.reimbursements)}</TabsTrigger>
          <TabsTrigger value="proofs">Investment proofs{count(dashboard?.pending.proofs)}</TabsTrigger>
          <TabsTrigger value="revisions">Salary revisions{count(dashboard?.pending.revisions)}</TabsTrigger>
        </TabsList>
        <TabsContent value="reimbursements" className="mt-6">
          <ClaimQueue />
        </TabsContent>
        <TabsContent value="proofs" className="mt-6">
          <Proofs access={access} />
        </TabsContent>
        <TabsContent value="revisions" className="mt-6">
          <Revisions access={access} />
        </TabsContent>
      </Tabs>
    </PayPage>
  );
}

type Declaration = FunctionReturnType<typeof api.hrTaxDeclarations.listForYear>[number];

function Proofs({ access }: { access: PayAccess }) {
  const years = recentFinancialYears();
  const [year, setYear] = useState(years[0]);
  const rows = useQuery(api.hrTaxDeclarations.listForYear, { financialYear: year });
  // Waiting first, then the rest.
  const order = { submitted: 0, draft: 1, verified: 2 } as const;
  const sorted = rows ? [...rows].sort((a, b) => order[a.status] - order[b.status]) : undefined;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <AppSelect
          className="w-40"
          value={year}
          onChange={setYear}
          options={years.map((y) => ({ value: y, label: `Year ${y}` }))}
        />
        <p className="text-sm text-muted-foreground">
          Check each proof and verify its section. When every section is verified, the person&apos;s TDS follows their
          declaration.
        </p>
      </div>
      {sorted === undefined ? (
        <Skeleton className="h-48 w-full" />
      ) : sorted.length === 0 ? (
        <EmptyState illustration="inbox" title="No declarations" description={`Nobody has declared for ${year} yet.`} />
      ) : (
        sorted.map((d) => <DeclarationCard key={d._id} declaration={d} own={d.employeeId === access.employeeId} />)
      )}
    </div>
  );
}

function DeclarationCard({ declaration: d, own }: { declaration: Declaration; own: boolean }) {
  const verify = useMutation(api.hrTaxDeclarations.verify);
  const reopen = useMutation(api.hrTaxDeclarations.reopen);
  const unverified = d.sections.filter((s) => !s.verified).map((s) => s.code);
  // Reopened and sent back unchanged, every section is still verified, and a new-regime one may have none:
  // verifying them all (or none) finishes it.
  const toVerify = unverified.length > 0 ? unverified : d.sections.map((s) => s.code);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{d.employeeName}</CardTitle>
        <CardDescription>
          {d.regime === "old" ? "Old" : "New"} regime. {formatMoney(d.totalDeclared)} declared, {d.verifiedCount} of{" "}
          {d.sections.length} sections verified.
          {d.status === "draft" ? " Not submitted yet." : ""}
        </CardDescription>
        <CardAction>
          <StatusBadge status={d.status} />
        </CardAction>
      </CardHeader>
      <CardContent>
        <ul className="divide-y rounded-lg border">
          {d.sections.map((s) => (
            <li key={s.code} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
              <span className="min-w-0">
                <span className="font-medium">{s.label}</span>
                <span className="ml-2 tabular-nums text-muted-foreground">{formatMoney(s.declared)}</span>
              </span>
              <span className="flex items-center gap-2">
                {s.proofUrl ? (
                  <a className="text-xs underline underline-offset-2" href={s.proofUrl} target="_blank" rel="noreferrer">
                    View proof
                  </a>
                ) : (
                  <span className="text-xs text-muted-foreground">No proof</span>
                )}
                {s.verified && (
                  <span className="inline-flex items-center gap-1 text-xs text-success-ink">
                    <CheckCircle2 className="size-3.5" aria-hidden />
                    Verified
                  </span>
                )}
                {!own && d.status !== "draft" && (
                  <ActionButton
                    variant={s.verified ? "ghost" : "outline"}
                    action={() => verify({ id: d._id, codes: [s.code], verified: !s.verified })}
                    message={s.verified ? "Marked not verified." : "Verified."}
                  >
                    {s.verified ? "Undo" : "Verify"}
                  </ActionButton>
                )}
              </span>
            </li>
          ))}
        </ul>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {own ? (
            <p className="text-xs text-muted-foreground">Your own declaration. Another payroll person checks it.</p>
          ) : (
            <>
              {d.status === "submitted" && unverified.length !== 1 && (
                <ActionButton action={() => verify({ id: d._id, codes: toVerify, verified: true })} message="All sections verified.">
                  Verify all
                </ActionButton>
              )}
              {d.status === "verified" && (
                <ActionButton action={() => reopen({ id: d._id })} message="Reopened. The person can change it again.">
                  Reopen
                </ActionButton>
              )}
              {d.status === "draft" && (
                <p className="text-xs text-muted-foreground">It can be verified once the person submits it.</p>
              )}
            </>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

type Revision = FunctionReturnType<typeof api.hrSalaryRevisions.pending>[number];

function Revisions({ access }: { access: PayAccess }) {
  const rows = useQuery(api.hrSalaryRevisions.pending);
  const decide = useMutation(api.hrSalaryRevisions.decide);
  const cancel = useMutation(api.hrSalaryRevisions.cancel);
  const [rejecting, setRejecting] = useState<Revision | null>(null);

  if (rows === undefined) return <Skeleton className="h-48 w-full" />;
  if (rows.length === 0) {
    return <EmptyState illustration="inbox" title="No salary changes waiting" description="Proposed changes show up here for a super admin." />;
  }
  return (
    <div className="space-y-3">
      {!access.superAdmin && (
        <p className="text-sm text-muted-foreground">A super admin approves or rejects these. You can see them and take back a proposal.</p>
      )}
      {rows.map((r) => {
        const own = r.employeeId === access.employeeId;
        return (
          <Card key={r._id}>
            <CardHeader>
              <CardTitle>{r.employeeName}</CardTitle>
              <CardDescription>
                {r.designation ? `${r.designation}. ` : ""}Proposed by {r.proposedByName}, from {formatDate(r.effectiveFrom)}.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <dl className="grid gap-3 rounded-lg border p-3 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-xs text-muted-foreground">Now</dt>
                  <dd className="mt-0.5 tabular-nums">
                    {r.current
                      ? `${formatMoney(r.current.ctcAnnual)} a year, ${formatMoney(r.current.monthlyGross)} gross a month`
                      : "No salary"}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Proposed</dt>
                  <dd className="mt-0.5 font-medium tabular-nums">
                    {formatMoney(r.ctcAnnual)} a year, {formatMoney(r.monthlyGross)} gross a month
                  </dd>
                </div>
              </dl>
              <p className="text-sm">{r.reason}</p>
              <div className="flex flex-wrap items-center gap-2">
                {own ? (
                  <p className="text-xs text-muted-foreground">This is about your own salary. Someone else decides it.</p>
                ) : (
                  <>
                    {access.superAdmin && (
                      <>
                        <Button
                          size="sm"
                          onClick={() =>
                            void perform(
                              () => decide({ id: r._id, approve: true }),
                              "Approved. It applies from its date. Arrears for months already paid go on the next run.",
                            )
                          }
                        >
                          Approve
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => setRejecting(r)}>
                          Reject
                        </Button>
                      </>
                    )}
                    <ActionButton variant="ghost" action={() => cancel({ id: r._id })} message="Proposal taken back.">
                      Take back
                    </ActionButton>
                  </>
                )}
              </div>
            </CardContent>
          </Card>
        );
      })}
      <NoteDialog
        open={rejecting !== null}
        onOpenChange={(open) => !open && setRejecting(null)}
        title="Reject this salary change"
        description={rejecting ? `${rejecting.employeeName}. Payroll will see your note.` : ""}
        confirmLabel="Reject"
        onConfirm={async (note) => {
          if (!rejecting) return false;
          const id = rejecting._id;
          return await perform(() => decide({ id, approve: false, note }), "Rejected.");
        }}
      />
    </div>
  );
}
