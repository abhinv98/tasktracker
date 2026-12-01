"use client";

import { useQuery } from "convex/react";
import { FunctionReturnType } from "convex/server";
import { ArrowDownUp } from "lucide-react";
import { useMemo, useState } from "react";

import { Avatar, AvatarFallback } from "@/components/hrms/ui/avatar";
import { Button } from "@/components/hrms/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/hrms/ui/sheet";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/hrms/ui/table";
import { initials, monthLabel } from "@/lib/hrms/format";
import { cn } from "@/lib/hrms/utils";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { AttendanceMonth } from "./attendance-month";

type Row = FunctionReturnType<
  typeof api.hrAttendance.rangeMatrix
>["rows"][number];

/**
 * Attendance rate counts the working days that have already happened within
 * the person's tenure, and leaves approved leave out of the denominator, so
 * someone on holiday is not marked down for it.
 */
function rateFor(row: Row) {
  const expected = row.cells.filter(
    (c) =>
      !c.outsideTenure &&
      c.status !== null &&
      c.status !== "weekend" &&
      c.status !== "holiday" &&
      c.status !== "on_leave",
  ).length;
  if (expected === 0) return null;
  const attended = row.summary.present + row.summary.halfDays * 0.5;
  return Math.round((attended / expected) * 100);
}

export function MonthTeam({
  start,
  end,
  year,
  month,
  departmentId,
}: {
  start: string;
  end: string;
  year: number;
  month: number;
  departmentId: Id<"hrDepartments"> | "";
}) {
  const data = useQuery(api.hrAttendance.rangeMatrix, {
    start,
    end,
    departmentId: departmentId || undefined,
  });
  const [sortByRate, setSortByRate] = useState(false);
  const [open, setOpen] = useState<Row | null>(null);

  const rows = useMemo(() => {
    if (!data) return [];
    const withRate = data.rows.map((row) => ({ row, rate: rateFor(row) }));
    if (sortByRate) {
      withRate.sort(
        (a, b) =>
          (a.rate ?? 101) - (b.rate ?? 101) ||
          a.row.name.localeCompare(b.row.name),
      );
    }
    return withRate;
  }, [data, sortByRate]);

  if (data === undefined) {
    return <Skeleton className="h-80 w-full rounded-xl" />;
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {data.workingDays} working days · {data.rows.length}{" "}
          {data.rows.length === 1 ? "person" : "people"}
        </p>
        <Button
          variant="ghost"
          size="sm"
          aria-pressed={sortByRate}
          onClick={() => setSortByRate((v) => !v)}
        >
          <ArrowDownUp aria-hidden />
          {sortByRate ? "Lowest attendance first" : "Sort by attendance"}
        </Button>
      </div>

      <div className="overflow-hidden rounded-xl bg-card ring-1 ring-border">
        {rows.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">
            Nobody to show for this month.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="pl-3">Employee</TableHead>
                <TableHead className="text-right">Present</TableHead>
                <TableHead className="text-right">Half</TableHead>
                <TableHead className="text-right">Leave</TableHead>
                <TableHead className="text-right">Absent</TableHead>
                <TableHead className="text-right">Hours</TableHead>
                <TableHead className="pr-3">Attendance</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(({ row, rate }) => (
                <TableRow
                  key={row.employeeId}
                  className="cursor-pointer"
                  onClick={() => setOpen(row)}
                >
                  <TableCell className="pl-3">
                    <div className="flex items-center gap-3">
                      <Avatar className="size-7">
                        <AvatarFallback className="text-[10px]">
                          {initials(row.name)}
                        </AvatarFallback>
                      </Avatar>
                      <div className="min-w-0">
                        <div className="text-sm font-medium">{row.name}</div>
                        <div className="truncate text-xs text-muted-foreground">
                          {row.departmentName ?? row.designation}
                        </div>
                      </div>
                    </div>
                  </TableCell>
                  <Num value={row.summary.present} />
                  <Num value={row.summary.halfDays} />
                  <Num value={row.summary.onLeave} />
                  <Num
                    value={row.summary.absent}
                    tone={row.summary.absent > 0 ? "danger" : undefined}
                  />
                  <Num value={row.summary.totalHours} />
                  <TableCell className="pr-3">
                    {rate === null ? (
                      <span className="text-xs text-muted-foreground">-</span>
                    ) : (
                      <div className="flex items-center gap-2">
                        <div className="h-1.5 w-24 overflow-hidden rounded-full bg-muted">
                          <div
                            className={cn(
                              "h-full rounded-full",
                              rate >= 90
                                ? "bg-success"
                                : rate >= 75
                                  ? "bg-warning"
                                  : "bg-danger",
                            )}
                            style={{ width: `${rate}%` }}
                          />
                        </div>
                        <span className="w-9 text-right text-sm tabular-nums">
                          {rate}%
                        </span>
                      </div>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>

      <Sheet
        open={open !== null}
        onOpenChange={(next) => !next && setOpen(null)}
      >
        <SheetContent side="right" className="sm:max-w-lg">
          <SheetHeader>
            <SheetTitle>{open?.name}</SheetTitle>
            <SheetDescription>
              {[open?.designation, monthLabel(year, month)]
                .filter(Boolean)
                .join(" · ")}
            </SheetDescription>
          </SheetHeader>
          <div className="overflow-y-auto px-4 pb-4">
            {open && (
              <AttendanceMonth
                employeeId={open.employeeId}
                year={year}
                month={month}
                bare
              />
            )}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

function Num({ value, tone }: { value: number; tone?: "danger" }) {
  return (
    <TableCell
      className={cn(
        "text-right text-sm tabular-nums",
        value === 0 && "text-muted-foreground/60",
        tone === "danger" && "text-danger-ink",
      )}
    >
      {value}
    </TableCell>
  );
}
