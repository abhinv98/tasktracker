"use client";

import { useQuery } from "convex/react";
import { Search } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";

import { EmptyState, PageHeader } from "@/components/hrms/page-header";
import { PayAccess, usePayrollPage } from "@/components/hrms/payroll/access";
import { SalaryDialog } from "@/components/hrms/payroll/salary-dialog";
import { Fact, PayPage, PayPageLoading } from "@/components/hrms/payroll/shared";
import { Segmented } from "@/components/hrms/segmented";
import { StatusBadge } from "@/components/hrms/status-badge";
import { Button } from "@/components/hrms/ui/button";
import { Card } from "@/components/hrms/ui/card";
import { Input } from "@/components/hrms/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/hrms/ui/sheet";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/hrms/ui/table";
import { api } from "@/convex/_generated/api";
import { Doc, Id } from "@/convex/_generated/dataModel";
import { financialYearOf } from "@/convex/lib/hrPay";
import { formatDate } from "@/lib/hrms/format";
import { formatMoney, LOAN_KIND, periodLabel, thisPeriod } from "@/lib/hrms/payroll";

type Filter = "all" | "with" | "without";

const grossOf = (s: Pick<Doc<"hrSalaryStructures">, "basic" | "hra" | "conveyance" | "specialAllowance">) =>
  s.basic + s.hra + s.conveyance + s.specialAllowance;

export default function PayrollEmployeesPage() {
  return (
    <Suspense fallback={<PayPageLoading />}>
      <PayrollEmployees />
    </Suspense>
  );
}

/** Everyone the pay run pays (never a partner) with their salary, or the lack of one. A first salary is set here; a change is proposed for a super admin. */
function PayrollEmployees() {
  const access = usePayrollPage();
  const allowed = !!access;
  const people = useQuery(api.hrPayroll.listPayable, allowed ? {} : "skip");
  const structures = useQuery(api.hrPayroll.listStructures, allowed ? {} : "skip");
  const pending = useQuery(api.hrSalaryRevisions.pending, allowed ? {} : "skip");
  const declarations = useQuery(
    api.hrTaxDeclarations.listForYear,
    allowed ? { financialYear: financialYearOf(thisPeriod()) } : "skip",
  );
  const [filter, setFilter] = useState<Filter>("all");
  const [q, setQ] = useState("");
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const asked = params.get("person");

  // All four, so nobody flashes as "Not declared" or offers a change that is already waiting.
  if (!access || people === undefined || structures === undefined || pending === undefined || declarations === undefined) {
    return <PayPageLoading />;
  }

  const salaryOf = new Map(structures.map((s) => [s.employeeId, s]));
  const waiting = new Set(pending.map((r) => r.employeeId));
  const regimeOf = new Map(declarations.map((d) => [d.employeeId, d]));
  const rows = people
    .filter((p) => (filter === "all" ? true : filter === "with" ? salaryOf.has(p._id) : !salaryOf.has(p._id)))
    .filter((p) => !q.trim() || `${p.name} ${p.designation}`.toLowerCase().includes(q.trim().toLowerCase()));
  const open = (id: Id<"employees"> | null) => router.replace(id ? `${pathname}?person=${id}` : pathname, { scroll: false });
  // Only someone on this list opens: a bad or stale ?person= opens nothing rather than asking the server about it.
  const selected = people.find((p) => p._id === asked);
  const personId = selected?._id ?? null;
  const withSalary = people.filter((p) => salaryOf.has(p._id)).length;

  return (
    <PayPage>
      <PageHeader
        description={`${withSalary} of ${people.length} people have a salary. Only people with a salary are in a pay run. A first salary applies at once; a change goes to a super admin.`}
      />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Segmented
          aria-label="Show"
          value={filter}
          onChange={setFilter}
          options={[
            { value: "all", label: "Everyone" },
            { value: "with", label: "With salary" },
            { value: "without", label: "No salary" },
          ]}
        />
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name" className="pl-8" aria-label="Search by name" />
        </div>
      </div>

      {rows.length === 0 ? (
        <EmptyState illustration="people" title="Nobody here" description="Try another filter or search." />
      ) : (
        <Card className="overflow-hidden py-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Person</TableHead>
                <TableHead>Salary from</TableHead>
                <TableHead className="text-right">Yearly CTC</TableHead>
                <TableHead className="text-right">Gross a month</TableHead>
                <TableHead>Tax regime</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((p) => {
                const s = salaryOf.get(p._id);
                const declaration = regimeOf.get(p._id);
                return (
                  <TableRow key={p._id}>
                    <TableCell>
                      <button type="button" className="text-left font-medium underline-offset-4 hover:underline" onClick={() => open(p._id)}>
                        {p.name}
                      </button>
                      {p.designation && <div className="text-xs text-muted-foreground">{p.designation}</div>}
                    </TableCell>
                    <TableCell className="text-sm">{s ? formatDate(s.effectiveFrom) : <span className="text-muted-foreground">No salary</span>}</TableCell>
                    <TableCell className="text-right tabular-nums">{s ? formatMoney(s.ctcAnnual) : "-"}</TableCell>
                    <TableCell className="text-right tabular-nums">{s ? formatMoney(grossOf(s)) : "-"}</TableCell>
                    <TableCell className="text-sm">
                      {declaration ? `${declaration.regime === "old" ? "Old" : "New"}, ${declaration.status}` : <span className="text-muted-foreground">Not declared</span>}
                    </TableCell>
                    <TableCell className="text-right">
                      <RowAction access={access} person={p} structure={s ?? null} waiting={waiting.has(p._id)} />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Card>
      )}

      <Sheet open={!!personId} onOpenChange={(next) => !next && open(null)}>
        <SheetContent side="right" className="overflow-y-auto sm:max-w-lg">
          {personId && (
            <PersonPay
              access={access}
              employeeId={personId}
              name={selected?.name ?? "This person"}
              waiting={waiting.has(personId)}
            />
          )}
        </SheetContent>
      </Sheet>
    </PayPage>
  );
}

function RowAction({
  access,
  person,
  structure,
  waiting,
}: {
  access: PayAccess;
  person: { _id: Id<"employees">; name: string };
  structure: Doc<"hrSalaryStructures"> | null;
  waiting: boolean;
}) {
  if (person._id === access.employeeId) {
    return <span className="text-xs text-muted-foreground">Your pay is set by someone else</span>;
  }
  if (!structure) {
    return (
      <SalaryDialog
        mode="first"
        employeeId={person._id}
        employeeName={person.name}
        trigger={<Button size="sm">Give salary</Button>}
      />
    );
  }
  if (waiting) return <span className="text-xs text-muted-foreground">Change waiting for approval</span>;
  return (
    <SalaryDialog
      mode="revise"
      employeeId={person._id}
      employeeName={person.name}
      current={structure}
      trigger={
        <Button size="sm" variant="outline">
          Propose change
        </Button>
      }
    />
  );
}

/** One person's pay: salary, its history, payslips, loans and tax regime. */
function PersonPay({
  access,
  employeeId,
  name,
  waiting,
}: {
  access: PayAccess;
  employeeId: Id<"employees">;
  name: string;
  waiting: boolean;
}) {
  const structure = useQuery(api.hrPayroll.structureFor, { employeeId });
  const history = useQuery(api.hrSalaryRevisions.history, { employeeId });
  const loans = useQuery(api.hrLoans.forEmployee, { employeeId });
  const tax = useQuery(api.hrTaxDeclarations.estimateTds, { employeeId });
  const runs = useQuery(api.hrPayroll.listRuns);

  return (
    <>
      <SheetHeader>
        <SheetTitle>{name}</SheetTitle>
        <SheetDescription>
          <Link href={`/hrms/people/${employeeId}`} className="underline-offset-4 hover:underline">
            Open profile
          </Link>
        </SheetDescription>
      </SheetHeader>
      <div className="space-y-6 px-4 pb-6">
        <section>
          <h3 className="mb-2 text-sm font-medium">Salary</h3>
          {structure === undefined ? (
            <Skeleton className="h-24 w-full" />
          ) : structure === null ? (
            <p className="text-sm text-muted-foreground">No salary yet, so {name} is not in a pay run.</p>
          ) : (
            <dl className="grid grid-cols-2 gap-3 rounded-lg border p-3">
              <Fact label="Yearly CTC">{formatMoney(structure.ctcAnnual)}</Fact>
              <Fact label="From">{formatDate(structure.effectiveFrom)}</Fact>
              <Fact label="Basic">{formatMoney(structure.basic)}</Fact>
              <Fact label="HRA">{formatMoney(structure.hra)}</Fact>
              <Fact label="Conveyance">{formatMoney(structure.conveyance)}</Fact>
              <Fact label="Special allowance">{formatMoney(structure.specialAllowance)}</Fact>
              <Fact label="PF (employee)">{formatMoney(structure.pfEmployee)}</Fact>
              <Fact label="PF (employer)">{formatMoney(structure.pfEmployer ?? structure.pfEmployee)}</Fact>
              <Fact label="Professional tax">{formatMoney(structure.professionalTax)}</Fact>
              <Fact label="TDS set on the salary">{formatMoney(structure.incomeTax)}</Fact>
            </dl>
          )}
          {structure !== undefined && employeeId !== access.employeeId && (
            <div className="mt-3">
              {structure === null ? (
                <SalaryDialog mode="first" employeeId={employeeId} employeeName={name} trigger={<Button size="sm">Give salary</Button>} />
              ) : waiting ? (
                <p className="text-xs text-muted-foreground">A change is waiting for a super admin.</p>
              ) : (
                <SalaryDialog
                  mode="revise"
                  employeeId={employeeId}
                  employeeName={name}
                  current={structure}
                  trigger={
                    <Button size="sm" variant="outline">
                      Propose change
                    </Button>
                  }
                />
              )}
            </div>
          )}
        </section>

        <section>
          <h3 className="mb-2 text-sm font-medium">Salary changes</h3>
          {history === undefined ? (
            <Skeleton className="h-16 w-full" />
          ) : history.length === 0 ? (
            <p className="text-sm text-muted-foreground">No changes proposed.</p>
          ) : (
            <ul className="space-y-2">
              {history.map((r) => (
                <li key={r._id} className="rounded-lg border p-3 text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">
                      {formatMoney(r.ctcAnnual)} a year from {formatDate(r.effectiveFrom)}
                    </span>
                    <StatusBadge status={r.status} />
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {/* On your own sheet the server sends no reason or proposer (hrSalaryRevisions.revisionsOf). */}
                    {r.reason ? `${r.reason}. Proposed by ${r.proposedByName}` : "Approved"}
                    {r.decidedByName ? `, decided by ${r.decidedByName}` : ""}.
                    {r.arrears ? ` Arrears of ${formatMoney(r.arrears.amount)} in ${periodLabel(r.arrears.periodKey)}.` : ""}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section>
          <h3 className="mb-2 text-sm font-medium">Payslips</h3>
          {runs === undefined ? (
            <Skeleton className="h-16 w-full" />
          ) : runs.length === 0 ? (
            <p className="text-sm text-muted-foreground">No pay runs yet.</p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {/* ponytail: one getRun per run, newest twelve. A payslipsFor(employeeId) query would make this one read. */}
              {runs.slice(0, 12).map((run) => (
                <RunSlip key={run._id} runId={run._id} employeeId={employeeId} />
              ))}
            </ul>
          )}
        </section>

        <section>
          <h3 className="mb-2 text-sm font-medium">Loans and advances</h3>
          {loans === undefined ? (
            <Skeleton className="h-16 w-full" />
          ) : loans.length === 0 ? (
            <p className="text-sm text-muted-foreground">None.</p>
          ) : (
            <ul className="space-y-2">
              {loans.map((l) => (
                <li key={l._id} className="flex items-center justify-between gap-2 rounded-lg border p-3 text-sm">
                  <span>
                    {LOAN_KIND[l.kind]} of {formatMoney(l.principal)}
                    <span className="block text-xs text-muted-foreground">
                      {formatMoney(l.outstanding)} still owed, {formatMoney(l.instalment)} a month
                    </span>
                  </span>
                  <StatusBadge status={l.status} />
                </li>
              ))}
            </ul>
          )}
          <Link href="/hrms/payroll/loans" className="mt-2 inline-block text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
            Manage loans
          </Link>
        </section>

        <section>
          <h3 className="mb-2 text-sm font-medium">Tax</h3>
          {tax === undefined ? (
            <Skeleton className="h-12 w-full" />
          ) : tax === null ? (
            <p className="text-sm text-muted-foreground">No salary, so no tax estimate.</p>
          ) : (
            <dl className="grid grid-cols-2 gap-3 rounded-lg border p-3">
              <Fact label="Regime">{tax.regime === "old" ? "Old" : "New"}</Fact>
              <Fact label={`Estimated tax, ${tax.financialYear}`}>{formatMoney(tax.annualTds)}</Fact>
              {tax.next && (
                <Fact label={`TDS on the ${periodLabel(tax.next.periodKey)} payslip`}>{formatMoney(tax.next.tds)}</Fact>
              )}
            </dl>
          )}
          <Link
            href={`/hrms/payroll/taxes?person=${employeeId}`}
            className="mt-2 inline-block text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
          >
            See the TDS working
          </Link>
        </section>
      </div>
    </>
  );
}

function RunSlip({ runId, employeeId }: { runId: Id<"hrPayrollRuns">; employeeId: Id<"employees"> }) {
  const data = useQuery(api.hrPayroll.getRun, { runId });
  const slip = data?.payslips.find((s) => s.employeeId === employeeId);
  if (!data || !slip) return null;
  return (
    <li className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
      <Link href={`/hrms/payslips/${slip._id}`} className="font-medium underline-offset-4 hover:underline">
        {periodLabel(slip.periodKey)}
      </Link>
      <span className="flex items-center gap-2">
        <span className="tabular-nums">{formatMoney(slip.net)}</span>
        <StatusBadge status={data.run.status} />
      </span>
    </li>
  );
}
