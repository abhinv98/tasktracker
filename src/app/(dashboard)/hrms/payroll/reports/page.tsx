"use client";

import { useQuery } from "convex/react";
import { Suspense, useState } from "react";

import { AppSelect } from "@/components/hrms/app-select";
import { PageHeader } from "@/components/hrms/page-header";
import { usePayrollPage } from "@/components/hrms/payroll/access";
import { PayPage, PayPageLoading, ReportTable } from "@/components/hrms/payroll/shared";
import { Input } from "@/components/hrms/ui/input";
import { Label } from "@/components/hrms/ui/label";
import { api } from "@/convex/_generated/api";
import { isDateKey, isPeriodKey } from "@/convex/lib/hrDates";
import { monthRange } from "@/lib/hrms/dates";
import { todayKey } from "@/lib/hrms/format";
import { periodLabel, recentFinancialYears, thisPeriod } from "@/lib/hrms/payroll";
import { useUrlState } from "@/lib/hrms/url-state";

const REPORTS = [
  { value: "register", label: "Pay register", needs: "month", about: "Everyone's payslip for the month, line by line." },
  { value: "department", label: "By department", needs: "month", about: "The month's pay added up by department." },
  { value: "statutory", label: "Statutory", needs: "month", about: "PF, ESI, professional tax and TDS per person." },
  { value: "reimbursements", label: "Reimbursements", needs: "range", about: "Approved and paid expense claims, by the date of spend." },
  { value: "loans", label: "Loans outstanding", needs: "none", about: "Loans and advances still being paid back." },
  { value: "ytd", label: "Year to date", needs: "year", about: "What each person was paid this financial year, from paid runs only." },
  { value: "ctc", label: "CTC by person", needs: "none", about: "Everyone's salary now, part by part." },
] as const;

type Report = (typeof REPORTS)[number]["value"];

const runWord = (status: string | null | undefined) =>
  status === undefined ? "" : status === null ? " No pay run for this month yet." : status === "draft" ? " From the draft run, so it can still change." : ` From the ${status} run.`;

export default function PayrollReportsPage() {
  return (
    <Suspense fallback={<PayPageLoading />}>
      <PayrollReports />
    </Suspense>
  );
}

function PayrollReports() {
  const access = usePayrollPage();
  const years = recentFinancialYears();
  const [month] = useState(() => monthRange(todayKey()));
  const [state, setState] = useUrlState({ report: "register", period: thisPeriod(), from: month.start, to: month.end, year: years[0] });
  const report = (REPORTS.some((r) => r.value === state.report) ? state.report : "register") as Report;
  const spec = REPORTS.find((r) => r.value === report)!;
  const on = (r: Report) => !!access && report === r;
  // What the URL says, checked before anything is asked: anything else falls back to the default.
  const period = isPeriodKey(state.period) ? state.period : thisPeriod();
  const year = years.includes(state.year) ? state.year : years[0];
  const from = isDateKey(state.from) ? state.from : month.start;
  const to = isDateKey(state.to) ? state.to : month.end;
  const rangeOk = from <= to;

  const results = {
    register: useQuery(api.hrPayReports.payRegister, on("register") ? { periodKey: period } : "skip"),
    department: useQuery(api.hrPayReports.byDepartment, on("department") ? { periodKey: period } : "skip"),
    statutory: useQuery(api.hrPayReports.statutory, on("statutory") ? { periodKey: period } : "skip"),
    reimbursements: useQuery(api.hrPayReports.reimbursements, on("reimbursements") && rangeOk ? { from, to } : "skip"),
    loans: useQuery(api.hrPayReports.loansOutstanding, on("loans") ? {} : "skip"),
    ytd: useQuery(api.hrPayReports.yearToDate, on("ytd") ? { financialYear: year } : "skip"),
    ctc: useQuery(api.hrPayReports.ctc, on("ctc") ? {} : "skip"),
  };

  if (!access) return <PayPageLoading />;
  const data = results[report];
  const status = data && "runStatus" in data ? data.runStatus : undefined;
  const title =
    spec.needs === "month"
      ? `${spec.label}, ${periodLabel(period)}`
      : spec.needs === "year"
        ? `${spec.label}, ${year}`
        : spec.label;

  return (
    <PayPage>
      <PageHeader description="Pick a report, see it here, and download it as a CSV. Every number is read off the payslips." />

      <div className="mb-5 flex flex-wrap items-end gap-3">
        <div className="w-full space-y-2 sm:w-56">
          <Label htmlFor="report-kind">Report</Label>
          <AppSelect
            id="report-kind"
            value={report}
            onChange={(v) => setState({ report: v })}
            options={REPORTS.map((r) => ({ value: r.value, label: r.label }))}
          />
        </div>
        {spec.needs === "month" && (
          <div className="w-44 space-y-2">
            <Label htmlFor="report-month">Month</Label>
            <Input id="report-month" type="month" value={period} onChange={(e) => e.target.value && setState({ period: e.target.value })} />
          </div>
        )}
        {spec.needs === "range" && (
          <>
            <div className="w-40 space-y-2">
              <Label htmlFor="report-from">From</Label>
              <Input id="report-from" type="date" value={from} max={to} onChange={(e) => setState({ from: e.target.value })} />
            </div>
            <div className="w-40 space-y-2">
              <Label htmlFor="report-to">To</Label>
              <Input id="report-to" type="date" value={to} min={from} onChange={(e) => setState({ to: e.target.value })} />
            </div>
          </>
        )}
        {spec.needs === "year" && (
          <div className="w-40 space-y-2">
            <Label htmlFor="report-year">Financial year</Label>
            <AppSelect id="report-year" value={year} onChange={(v) => setState({ year: v })} options={years.map((y) => ({ value: y, label: y }))} />
          </div>
        )}
      </div>

      {spec.needs === "range" && !rangeOk ? (
        <p role="alert" className="rounded-lg border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">
          Pick a start date on or before the end date.
        </p>
      ) : (
        <ReportTable title={title} description={`${spec.about}${runWord(status)}`} report={data} empty="Nothing for this choice." />
      )}
    </PayPage>
  );
}
