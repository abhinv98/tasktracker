"use client";

import { useQuery } from "convex/react";
import { Info } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";

import { AppSelect } from "@/components/hrms/app-select";
import { usePayrollPage } from "@/components/hrms/payroll/access";
import { Fact, PayPage, PayPageLoading, PersonSelect, ReportTable } from "@/components/hrms/payroll/shared";
import { Input } from "@/components/hrms/ui/input";
import { Label } from "@/components/hrms/ui/label";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { financialYearOf } from "@/convex/lib/hrPay";
import { periodLabel, recentFinancialYears, thisPeriod } from "@/lib/hrms/payroll";

export default function TaxesPage() {
  return (
    <Suspense fallback={<PayPageLoading />}>
      <Taxes />
    </Suspense>
  );
}

const runWord = (status: string | null) =>
  status === null ? "No pay run for this month yet." : status === "draft" ? "From the draft run, so it can still change." : `From the ${status} run.`;

/** Statutory summary, a person's TDS working and their Form 12BB statement, each as a CSV. */
function Taxes() {
  const access = usePayrollPage();
  const years = recentFinancialYears();
  const [period, setPeriod] = useState(thisPeriod());
  // The Employees page links here with ?person= to open someone's working.
  const linked = useSearchParams().get("person") as Id<"employees"> | null;
  const [picked, setPersonId] = useState<Id<"employees"> | "">(linked ?? "");
  const [year, setYear] = useState(years[0]);
  const [regime, setRegime] = useState<"" | "old" | "new">("");
  // The picker's own list: a bad or stale ?person= is no choice, and nothing is asked about it.
  const people = useQuery(api.hrEmployees.options, access ? {} : "skip");
  const personId = people?.some((p) => p._id === picked) ? picked : "";

  const statutory = useQuery(api.hrPayReports.statutory, access ? { periodKey: period } : "skip");
  const tds = useQuery(
    api.hrTaxDeclarations.estimateTds,
    access && personId ? { employeeId: personId, financialYear: year, regime: regime || undefined } : "skip",
  );
  const form = useQuery(api.hrPayReports.form12bb, access && personId ? { employeeId: personId, financialYear: year } : "skip");

  if (!access) return <PayPageLoading />;

  const tdsReport = tds
    ? {
        filename: `tds-working-${form?.employee.employeeCode || "person"}-${tds.financialYear}-${tds.regime}.csv`,
        header: ["Item", "Amount"],
        rows: [
          ["Yearly gross", tds.annualGross],
          ...tds.deductions.map((l) => [l.label, l.amount]),
          ["Taxable income", tds.taxable],
          ["Tax on slabs", tds.tax],
          ["Rebate under 87A", tds.rebateApplied ? "Applied" : "Not applied"],
          ["Cess", tds.cess],
          ["Tax for the year", tds.annualTds],
          ["Tax for the year divided by 12", tds.monthlyTds],
          ["TDS set on the salary", tds.currentMonthlyTds],
          // What the pay run will take, worked out its way (hrPayroll.declaredTds).
          ...(tds.next && financialYearOf(tds.next.periodKey) === tds.financialYear
            ? [[`TDS on the ${periodLabel(tds.next.periodKey)} payslip`, tds.next.tds]]
            : []),
        ] as (string | number)[][],
      }
    : undefined;

  return (
    <PayPage>
      <div className="mb-5 flex gap-2 rounded-xl bg-info-surface px-4 py-3 text-sm text-info-ink ring-1 ring-border">
        <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
        <p>
          These are workings and reports to help with tax and statutory payments. Returns, challans and Form 16 are filed
          outside this app.
        </p>
      </div>

      <div className="space-y-6">
        <section className="space-y-3">
          <div className="max-w-48 space-y-2">
            <Label htmlFor="statutory-month">Month</Label>
            <Input id="statutory-month" type="month" value={period} onChange={(e) => e.target.value && setPeriod(e.target.value)} />
          </div>
          <ReportTable
            title={`Statutory summary, ${periodLabel(period)}`}
            description={`PF, ESI, professional tax and TDS per person, as on the payslips. ${statutory ? runWord(statutory.runStatus) : ""}`}
            report={statutory}
            empty="No payslips for this month."
          />
        </section>

        <section className="space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-full space-y-2 sm:w-72">
              <Label htmlFor="tax-person">Person</Label>
              <PersonSelect id="tax-person" value={personId} onChange={setPersonId} />
            </div>
            <div className="w-40 space-y-2">
              <Label htmlFor="tax-year">Financial year</Label>
              <AppSelect id="tax-year" value={year} onChange={setYear} options={years.map((y) => ({ value: y, label: y }))} />
            </div>
            <div className="w-44 space-y-2">
              <Label htmlFor="tax-regime">Regime</Label>
              <AppSelect
                id="tax-regime"
                placeholder="As declared"
                value={regime}
                onChange={(v) => setRegime(v as typeof regime)}
                options={[
                  { value: "", label: "As declared" },
                  { value: "new", label: "New regime" },
                  { value: "old", label: "Old regime" },
                ]}
              />
            </div>
          </div>

          {!personId ? (
            <p className="rounded-lg border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">
              Pick a person to see their TDS working and Form 12BB.
            </p>
          ) : (
            <>
              {tds === null ? (
                <p className="rounded-lg border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">
                  This person has no salary, so there is no TDS working.
                </p>
              ) : (
                <ReportTable
                  title="TDS working"
                  description={
                    tds
                      ? `${tds.regime === "old" ? "Old" : "New"} regime, ${tds.financialYear}. An estimate from the salary now and the declaration: no surcharge or marginal relief.`
                      : undefined
                  }
                  report={tdsReport}
                  empty="Nothing to show."
                />
              )}

              {form && (
                <dl className="grid gap-3 rounded-xl bg-card p-4 ring-1 ring-border sm:grid-cols-4">
                  <Fact label="Employee">{form.employee.name}</Fact>
                  <Fact label="Code">{form.employee.employeeCode || "-"}</Fact>
                  <Fact label="PAN">{form.employee.panNumber ?? "Not on file"}</Fact>
                  <Fact label="Declaration">
                    {form.status ? `${form.status}, ${form.regime === "old" ? "old" : "new"} regime` : "None"}
                  </Fact>
                </dl>
              )}
              <ReportTable
                title={`Form 12BB statement, ${year}`}
                description="Each section, what was declared, and what payroll verified."
                report={form}
                empty="No declaration for this year."
              />
            </>
          )}
        </section>
      </div>
    </PayPage>
  );
}
