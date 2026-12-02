"use client";

import { useQuery } from "convex/react";
import { FunctionReturnType } from "convex/server";
import { Download } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { AppSelect } from "@/components/hrms/app-select";
import { BarList, ChartCard, Columns, SERIES, StackedBar, StatTile, TrendLine } from "@/components/hrms/charts";
import { PageHeader } from "@/components/hrms/page-header";
import { Button } from "@/components/hrms/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/hrms/ui/card";
import { Input } from "@/components/hrms/ui/input";
import { Label } from "@/components/hrms/ui/label";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/hrms/ui/table";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { atLeast } from "@/convex/lib/hrmsRole";
import { downloadCsv } from "@/lib/hrms/csv";
import { addDays, monthRange } from "@/lib/hrms/dates";
import { formatDate, titleCase, todayKey } from "@/lib/hrms/format";
import { cn } from "@/lib/hrms/utils";

type Cell = string | number | null;

const typeLabel = (key: string) => (key === "not_set" ? "Not set" : titleCase(key));

/** Why the server would refuse this range, or null. The same rules as hrDashboard.report. */
function rangeError(start: string, end: string) {
  if (!start || !end) return "Pick a start and an end date.";
  if (start > end) return "The start date is after the end date.";
  if (addDays(start, 366) < end) return "Pick a range of up to a year.";
  return null;
}

export default function HrmsReportsPage() {
  const me = useQuery(api.hrms.me);
  const router = useRouter();
  const allowed = !!me && atLeast(me.role, "hr");
  useEffect(() => {
    if (me && !allowed) router.replace("/hrms/me");
  }, [me, allowed, router]);

  const [month] = useState(() => monthRange(todayKey()));
  const [start, setStart] = useState(month.start);
  const [end, setEnd] = useState(month.end);
  const [departmentId, setDepartmentId] = useState<Id<"hrDepartments"> | "">("");
  const error = rangeError(start, end);

  const departments = useQuery(api.hrDepartments.list, allowed ? {} : "skip");
  const data = useQuery(
    api.hrDashboard.report,
    allowed && !error ? { start, end, departmentId: departmentId || undefined } : "skip",
  );

  // The server refuses anyone below HR; this only spares them the error.
  if (!allowed) return null;

  const file = (name: string) => `hrms-${name}-${start}-to-${end}`;

  return (
    <div data-hrms="" className="p-4 sm:p-6 lg:p-8">
      <PageHeader description="Headcount, attendance and leave for a date range. Each table downloads as a CSV." />

      <div className="mb-5 flex flex-wrap items-end gap-3">
        <div>
          <Label htmlFor="report-start" className="mb-1 block text-xs text-muted-foreground">
            From
          </Label>
          <Input
            id="report-start"
            type="date"
            value={start}
            max={end || undefined}
            onChange={(e) => setStart(e.target.value)}
            className="w-40"
          />
        </div>
        <div>
          <Label htmlFor="report-end" className="mb-1 block text-xs text-muted-foreground">
            To
          </Label>
          <Input
            id="report-end"
            type="date"
            value={end}
            min={start || undefined}
            onChange={(e) => setEnd(e.target.value)}
            className="w-40"
          />
        </div>
        <div className="w-48">
          <AppSelect
            value={departmentId}
            onChange={(v) => setDepartmentId(v as Id<"hrDepartments"> | "")}
            placeholder="All departments"
            options={[
              { value: "", label: "All departments" },
              ...(departments ?? []).map((d) => ({ value: d._id, label: d.name })),
            ]}
          />
        </div>
        {(start !== month.start || end !== month.end) && (
          <Button
            variant="ghost"
            onClick={() => {
              setStart(month.start);
              setEnd(month.end);
            }}
          >
            This month
          </Button>
        )}
      </div>

      {error ? (
        <p role="alert" className="rounded-lg border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">
          {error}
        </p>
      ) : data === undefined ? (
        <div>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-24 rounded-xl" />
            ))}
          </div>
          <Skeleton className="mt-6 h-96 rounded-xl" />
        </div>
      ) : (
        <Report data={data} file={file} />
      )}
    </div>
  );
}

type ReportData = FunctionReturnType<typeof api.hrDashboard.report>;

function Report({ data, file }: { data: ReportData; file: (name: string) => string }) {
  const { attendance, headcount, leave, movement, pending } = data;
  const range = `${formatDate(data.start)} to ${formatDate(data.end)}`;
  // Attendance and leave stop at today when the range runs past it.
  const counted = data.end > data.today ? `${range}, up to today` : range;
  const hours = (v: number | null) => (v === null ? "-" : `${v}h`);
  const totals = attendance.totals;
  const attendanceColumns = ["Present", "Half day", "Absent", "On leave", "Average hours", "Late days", "Late minutes"];
  const attendanceCells = (a: typeof totals): Cell[] => [
    a.present,
    a.halfDay,
    a.absent,
    a.onLeave,
    a.averageHours,
    a.lateCount,
    a.lateMinutes,
  ];
  const pendingRows: Cell[][] = [
    ["Leave, with the reporting manager", pending.leaveWithManager],
    ["Leave, with HR", pending.leaveWithHr],
    ["Attendance corrections", pending.corrections],
    ["Comp-off claims", pending.compOff],
    ["Profile changes", pending.profileChanges],
  ];
  const person = (employeeId: string) => `/hrms/people/${employeeId}`;

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Headcount"
          value={String(headcount.total)}
          hint="today"
          spark={movement.map((m) => m.headcount)}
        />
        <StatTile
          label="Joined"
          value={String(data.joiners.length)}
          hint={`${data.leavers.length} left, ${range}`}
        />
        <StatTile
          label="Average hours a day"
          value={hours(totals.averageHours)}
          hint="on days with a check-out"
        />
        <StatTile
          label="Late arrivals"
          value={String(totals.lateCount)}
          hint={`${totals.lateMinutes} minutes in all`}
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <ChartCard
          title="Headcount"
          description="End of each month, last 12 months"
          csv={file("headcount-by-month")}
          table={{ columns: ["Month", "Headcount"], rows: movement.map((m) => [m.key, m.headcount]) }}
        >
          <TrendLine points={movement.map((m) => ({ label: m.label, value: m.headcount }))} />
        </ChartCard>

        <ChartCard
          title="Joiners and leavers"
          description="Each month, last 12 months"
          csv={file("joiners-and-leavers-by-month")}
          table={{
            columns: ["Month", "Joined", "Left"],
            rows: movement.map((m) => [m.key, m.joiners, m.leavers]),
          }}
        >
          <Columns
            categories={movement.map((m) => m.label)}
            diverging
            series={[
              { name: "Joined", values: movement.map((m) => m.joiners), color: SERIES[2] },
              { name: "Left", values: movement.map((m) => m.leavers), color: SERIES[0] },
            ]}
          />
        </ChartCard>

        <ChartCard
          title="Headcount by department"
          description={`${headcount.total} people today`}
          csv={file("headcount-by-department")}
          table={{ columns: ["Department", "People"], rows: headcount.byDepartment.map((d) => [d.key, d.count]) }}
        >
          <BarList items={headcount.byDepartment.map((d) => ({ label: d.key, value: d.count }))} />
        </ChartCard>

        <ChartCard
          title="Employment type"
          description={`${headcount.total} people today`}
          csv={file("headcount-by-employment-type")}
          table={{ columns: ["Type", "People"], rows: headcount.byType.map((t) => [typeLabel(t.key), t.count]) }}
        >
          <StackedBar
            segments={headcount.byType.map((t, i) => ({
              label: typeLabel(t.key),
              value: t.count,
              color: SERIES[Math.min(i, SERIES.length - 1)],
            }))}
          />
        </ChartCard>

        <ChartCard
          title="Attendance"
          description={`Recorded days, ${counted}`}
          csv={file("attendance")}
          table={{ columns: attendanceColumns, rows: [attendanceCells(totals)] }}
        >
          <StackedBar
            segments={[
              { label: "Present", value: totals.present, color: "var(--accent-employee)" },
              { label: "Half day", value: totals.halfDay, color: "var(--warning)" },
              { label: "Absent", value: totals.absent, color: "var(--danger)" },
              { label: "On leave", value: totals.onLeave, color: "var(--accent-manager)" },
            ]}
          />
        </ChartCard>

        <ChartCard
          title="Leave taken by type"
          description={`Days, ${counted}`}
          csv={file("leave-by-type")}
          table={{
            columns: ["Leave type", "Days", "Requests"],
            rows: leave.byType.map((t) => [t.name, t.days, t.requests]),
          }}
        >
          <BarList items={leave.byType.map((t) => ({ label: t.name, value: t.days }))} color={SERIES[1]} />
        </ChartCard>
      </div>

      <DataTable
        title="Joiners"
        description={`Joined ${range}`}
        csv={file("joiners")}
        empty="Nobody joined in this range."
        columns={["Name", "Designation", "Department", "Type", "Joined"]}
        rows={data.joiners.map((p) => [
          p.name,
          p.designation,
          p.departmentName,
          p.employmentType ? titleCase(p.employmentType) : null,
          p.joiningDate,
        ])}
        hrefs={data.joiners.map((p) => person(p.employeeId))}
        dateColumns={[4]}
      />

      <DataTable
        title="Leavers"
        description={`Last working day ${range}`}
        csv={file("leavers")}
        empty="Nobody left in this range."
        columns={["Name", "Designation", "Department", "Status", "Last working day", "Reason"]}
        rows={data.leavers.map((p) => [
          p.name,
          p.designation,
          p.departmentName,
          titleCase(p.status),
          p.exitDate,
          p.exitReason,
        ])}
        dateColumns={[4]}
      />

      <DataTable
        title="Attendance by department"
        description={`Recorded days, ${counted}`}
        csv={file("attendance-by-department")}
        empty="No attendance is recorded in this range."
        columns={["Department", ...attendanceColumns]}
        rows={attendance.byDepartment.map((d) => [d.name, ...attendanceCells(d)])}
      />

      <DataTable
        title="Attendance by person"
        description={`Recorded days, ${counted}`}
        csv={file("attendance-by-person")}
        empty="Nobody was on staff in this range."
        columns={["Name", "Department", ...attendanceColumns]}
        rows={attendance.byPerson.map((p) => [p.name, p.departmentName, ...attendanceCells(p)])}
        hrefs={attendance.byPerson.map((p) => person(p.employeeId))}
      />

      <DataTable
        title="Leave balances"
        description={`Days taken ${counted}, and what is left for ${leave.balanceYear}`}
        csv={file("leave-balances")}
        empty="Nobody is on staff."
        columns={[
          "Name",
          "Department",
          "Taken in range",
          ...leave.types.flatMap((t) => [`${t.name} left`, `${t.name} allowed`]),
        ]}
        rows={leave.byPerson.map((p) => [
          p.name,
          p.departmentName,
          p.taken,
          ...p.balances.flatMap((b) => [b.remaining, b.allocated]),
        ])}
        hrefs={leave.byPerson.map((p) => person(p.employeeId))}
      />

      <DataTable
        title="Pending approvals"
        description="Open right now, whatever the date range"
        csv={file("pending-approvals")}
        empty=""
        columns={["Kind", "Open"]}
        rows={pendingRows}
        hrefs={[
          "/hrms/leave?tab=approvals",
          "/hrms/leave?tab=approvals",
          "/hrms/attendance?view=requests",
          "/hrms/leave?tab=compoff",
          "/hrms/people?view=requests",
        ]}
      />
    </div>
  );
}

/** A titled table with "Download CSV". Text reads left, numbers right; `hrefs` makes each row's first cell a link. */
function DataTable({
  title,
  description,
  csv,
  empty,
  columns,
  rows,
  hrefs,
  dateColumns = [],
}: {
  title: string;
  description: string;
  csv: string;
  empty: string;
  columns: string[];
  rows: Cell[][];
  hrefs?: string[];
  /** Columns holding YYYY-MM-DD: shown as a date, kept as typed in the CSV. */
  dateColumns?: number[];
}) {
  const numeric = columns.map((_, i) => rows.some((row) => typeof row[i] === "number"));
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
        <CardAction>
          <Button
            variant="outline"
            size="sm"
            disabled={rows.length === 0}
            onClick={() => downloadCsv(`${csv}.csv`, columns, rows)}
          >
            <Download aria-hidden />
            Download CSV
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{empty}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                {columns.map((column, i) => (
                  <TableHead key={column} className={cn(numeric[i] && "text-right")}>
                    {column}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row, r) => (
                <TableRow key={r}>
                  {row.map((cell, i) => (
                    <TableCell key={i} className={cn(numeric[i] && "text-right tabular-nums")}>
                      {i === 0 && hrefs ? (
                        <Link href={hrefs[r]} className="font-medium underline-offset-4 hover:underline">
                          {cell}
                        </Link>
                      ) : cell === null || cell === "" ? (
                        "-"
                      ) : dateColumns.includes(i) ? (
                        formatDate(String(cell))
                      ) : (
                        cell
                      )}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
