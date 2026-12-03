"use client";

import { useQuery } from "convex/react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/hrms/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/hrms/ui/card";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/hrms/ui/tooltip";
import {
  formatDate,
  formatDuration,
  formatTime,
  monthLabel,
} from "@/lib/hrms/format";
import { cn } from "@/lib/hrms/utils";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { CELL_TONES, STATUS_LABEL } from "./attendance-tones";
import { Legend } from "./legend";

/**
 * One person's month as a calendar. Uncontrolled by default (it carries its own
 * month stepper, for the profile page); pass `year`/`month` to drive it from
 * outside and `hideNav` when the page already has a date navigator.
 */
export function AttendanceMonth({
  employeeId,
  year: controlledYear,
  month: controlledMonth,
  hideNav = false,
  bare = false,
}: {
  employeeId?: Id<"employees">;
  year?: number;
  month?: number;
  hideNav?: boolean;
  /** Render without the Card chrome, for embedding in a sheet or panel. */
  bare?: boolean;
}) {
  const now = new Date();
  const [stateYear, setYear] = useState(now.getUTCFullYear());
  const [stateMonth, setMonth] = useState(now.getUTCMonth() + 1);
  const year = controlledYear ?? stateYear;
  const month = controlledMonth ?? stateMonth;

  const data = useQuery(api.hrAttendance.forEmployeeMonth, {
    employeeId,
    year,
    month,
  });

  function shift(delta: number) {
    const next = new Date(Date.UTC(year, month - 1 + delta, 1));
    setYear(next.getUTCFullYear());
    setMonth(next.getUTCMonth() + 1);
  }

  // Pad the grid so the 1st lands under the right weekday (Mon-first).
  const firstDay = data?.days[0]?.date;
  const leadingBlanks = firstDay
    ? (new Date(`${firstDay}T00:00:00.000Z`).getUTCDay() + 6) % 7
    : 0;

  const body =
    data === undefined ? (
      <Skeleton className="h-64 w-full" />
    ) : (
      <>
        <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-5">
          <Metric label="Present" value={data.summary.present} />
          <Metric label="Half days" value={data.summary.halfDays} />
          <Metric label="On leave" value={data.summary.onLeave} />
          <Metric label="Absent" value={data.summary.absent} />
          <Metric label="Hours" value={data.summary.totalHours} />
        </div>

        <div className="grid max-w-md grid-cols-7 gap-1.5">
          {["M", "T", "W", "T", "F", "S", "S"].map((label, i) => (
            <div
              key={i}
              className="pb-1 text-center text-[11px] font-medium text-muted-foreground"
            >
              {label}
            </div>
          ))}
          {Array.from({ length: leadingBlanks }).map((_, i) => (
            <div key={`blank-${i}`} />
          ))}
          <TooltipProvider>
            {data.days.map((day) => (
              <Tooltip key={day.date}>
                <TooltipTrigger
                  render={
                    <div
                      className={cn(
                        "flex aspect-square items-center justify-center rounded-md border text-xs font-medium transition-colors",
                        // A day to come is blank unless it is already
                        // known: a weekend, a holiday or approved leave.
                        day.outsideTenure || !day.status
                          ? "border-dashed text-muted-foreground/60"
                          : CELL_TONES[day.status],
                      )}
                    >
                      {Number(day.date.slice(8, 10))}
                    </div>
                  }
                />
                <TooltipContent>
                  <div className="text-xs">
                    <div className="font-medium">{formatDate(day.date)}</div>
                    <div className="opacity-80">
                      {day.outsideTenure
                        ? "Not employed"
                        : (day.holidayName ??
                          (day.status
                            ? STATUS_LABEL[day.status]
                            : "No record"))}
                    </div>
                    {day.checkInAt && (
                      <div className="opacity-80">
                        {formatTime(day.checkInAt)} –{" "}
                        {formatTime(day.checkOutAt)} ·{" "}
                        {formatDuration(day.workedMinutes)}
                      </div>
                    )}
                    {day.marked && <div className="opacity-80">{day.marked}</div>}
                    {day.note && <div className="opacity-80">{day.note}</div>}
                  </div>
                </TooltipContent>
              </Tooltip>
            ))}
          </TooltipProvider>
        </div>

        <Legend className="mt-5 px-0" />
      </>
    );

  if (bare) return <div>{body}</div>;

  return (
    <Card>
      {!hideNav && (
        <CardHeader>
          <CardTitle className="text-base">{monthLabel(year, month)}</CardTitle>
          <CardAction className="flex gap-1">
            <Button variant="outline" size="icon" onClick={() => shift(-1)}>
              <ChevronLeft className="size-4" aria-hidden />
              <span className="sr-only">Previous month</span>
            </Button>
            <Button variant="outline" size="icon" onClick={() => shift(1)}>
              <ChevronRight className="size-4" aria-hidden />
              <span className="sr-only">Next month</span>
            </Button>
          </CardAction>
        </CardHeader>
      )}
      <CardContent>{body}</CardContent>
    </Card>
  );
}

function Metric({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg border p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-0.5 text-xl font-semibold tabular-nums">{value}</div>
    </div>
  );
}
