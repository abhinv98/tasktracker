"use client";

import { useQuery } from "convex/react";
import { Pencil, Sparkles } from "lucide-react";

import { StatusBadge } from "@/components/hrms/status-badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/hrms/ui/card";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/hrms/ui/table";
import { dayLabel, dayOfMonth, weekRange, weekdayShort } from "@/lib/hrms/dates";
import { formatDuration, formatTime } from "@/lib/hrms/format";
import { cn } from "@/lib/hrms/utils";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { CELL_TONES, LEGEND_SWATCH, STATUS_LABEL } from "./attendance-tones";
import { Legend } from "./legend";

/**
 * The signed-in person's own week. `day` zooms into one date with the week as
 * context underneath; `week` lists all seven with times and notes.
 */
export function MyRange({
  employeeId,
  date,
  view,
  onDateChange,
}: {
  employeeId: Id<"employees">;
  date: string;
  view: "day" | "week";
  onDateChange: (date: string) => void;
}) {
  const { start, end } = weekRange(date);
  const data = useQuery(api.hrAttendance.rangeMatrix, { start, end, employeeId });

  if (data === undefined) {
    return <Skeleton className="h-64 w-full rounded-xl" />;
  }
  const row = data.rows[0];
  if (!row) {
    return (
      <p className="rounded-lg border border-dashed px-6 py-12 text-center text-sm text-muted-foreground">
        No attendance to show for this week.
      </p>
    );
  }

  if (view === "day") {
    const index = data.days.findIndex((d) => d.date === date);
    const cell = row.cells[index];
    const day = data.days[index];
    return (
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{dayLabel(date)}</CardTitle>
          </CardHeader>
          <CardContent>
            {cell.outsideTenure ? (
              <p className="text-sm text-muted-foreground">
                Not employed on this day.
              </p>
            ) : !cell.status ? (
              <p className="text-sm text-muted-foreground">Upcoming.</p>
            ) : (
              <div className="space-y-4">
                <div className="flex items-center gap-2">
                  <StatusBadge
                    status={cell.status}
                    className="h-6 px-2.5 text-sm"
                  />
                  {day.holidayName && (
                    <span className="flex items-center gap-1 text-sm text-muted-foreground">
                      <Sparkles
                        className="size-3.5 text-primary-ink"
                        aria-hidden
                      />
                      {day.holidayName}
                    </span>
                  )}
                  {cell.source === "manual" && (
                    <span className="flex items-center gap-1 text-xs text-muted-foreground">
                      <Pencil className="size-3" aria-hidden />
                      {cell.marked ?? "edited by HR"}
                    </span>
                  )}
                </div>
                <dl className="grid grid-cols-3 gap-3">
                  <Stat label="In" value={formatTime(cell.checkInAt)} />
                  <Stat label="Out" value={formatTime(cell.checkOutAt)} />
                  <Stat
                    label="Worked"
                    value={
                      cell.checkInAt && !cell.checkOutAt
                        ? "in progress"
                        : formatDuration(cell.workedMinutes)
                    }
                  />
                </dl>
                {cell.note && (
                  <p className="rounded-md bg-muted px-3 py-2 text-sm">
                    {cell.note}
                  </p>
                )}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">This week</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div
              className="grid grid-cols-7 gap-1"
              role="group"
              aria-label="Pick a day"
            >
              {row.cells.map((c, i) => {
                const d = data.days[i];
                const selected = c.date === date;
                return (
                  <button
                    key={c.date}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => onDateChange(c.date)}
                    className={cn(
                      "flex flex-col items-center gap-1 rounded-md p-1 outline-none transition-colors hover:bg-accent",
                      selected && "bg-accent",
                    )}
                  >
                    <span className="text-[11px] text-muted-foreground">
                      {weekdayShort(c.date)}
                    </span>
                    <span
                      className={cn(
                        "inline-flex size-8 items-center justify-center rounded-md border text-xs font-medium",
                        c.outsideTenure || !c.status
                          ? "border-dashed text-muted-foreground/60"
                          : CELL_TONES[c.status],
                        d.isToday &&
                          "ring-2 ring-ring/40 ring-offset-1 ring-offset-background",
                      )}
                    >
                      {dayOfMonth(c.date)}
                    </span>
                  </button>
                );
              })}
            </div>
            <WeekSummary summary={row.summary} />
            <Legend className="px-0" />
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <WeekSummary summary={row.summary} chips />
      <div className="overflow-hidden rounded-xl bg-card ring-1 ring-border">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="pl-3">Day</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>In</TableHead>
              <TableHead>Out</TableHead>
              <TableHead className="text-right">Hours</TableHead>
              <TableHead className="pr-3">Note</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {row.cells.map((c, i) => {
              const d = data.days[i];
              return (
                <TableRow
                  key={c.date}
                  className={cn(
                    d.isToday &&
                      "bg-muted/40 shadow-[inset_2px_0_0_var(--accent-admin)]",
                  )}
                >
                  <TableCell className="pl-3">
                    <button
                      type="button"
                      onClick={() => onDateChange(c.date)}
                      className="text-left text-sm font-medium underline-offset-4 hover:underline"
                    >
                      {weekdayShort(c.date)} {dayOfMonth(c.date)}
                    </button>
                    {d.holidayName && (
                      <div className="text-xs text-muted-foreground">
                        {d.holidayName}
                      </div>
                    )}
                  </TableCell>
                  <TableCell>
                    {c.outsideTenure ? (
                      <span className="text-xs text-muted-foreground">
                        Not employed
                      </span>
                    ) : c.status ? (
                      <StatusBadge status={c.status} />
                    ) : (
                      <span className="text-xs text-muted-foreground">
                        Upcoming
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="text-sm tabular-nums">
                    {formatTime(c.checkInAt)}
                  </TableCell>
                  <TableCell className="text-sm tabular-nums">
                    {formatTime(c.checkOutAt)}
                  </TableCell>
                  <TableCell className="text-right text-sm tabular-nums">
                    {formatDuration(c.workedMinutes)}
                  </TableCell>
                  <TableCell className="max-w-56 truncate pr-3 text-sm text-muted-foreground">
                    {c.marked && <div className="truncate">{c.marked}</div>}
                    {c.note ?? ""}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      <Legend />
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border p-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-base font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

function WeekSummary({
  summary,
  chips = false,
}: {
  summary: {
    present: number;
    halfDays: number;
    onLeave: number;
    absent: number;
    totalHours: number;
  };
  chips?: boolean;
}) {
  const items = [
    ["present", summary.present],
    ["half_day", summary.halfDays],
    ["on_leave", summary.onLeave],
    ["absent", summary.absent],
  ] as const;
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-2",
        !chips && "text-xs text-muted-foreground",
      )}
    >
      {items.map(([key, value]) => (
        <span
          key={key}
          className={cn(
            "inline-flex items-center gap-1.5",
            chips && "rounded-lg border bg-card px-3 py-1.5 text-sm",
          )}
        >
          <span
            className={cn("size-2 rounded-full", LEGEND_SWATCH[key])}
            aria-hidden
          />
          <span className={chips ? "text-muted-foreground" : undefined}>
            {STATUS_LABEL[key]}
          </span>
          <span
            className={cn(
              "tabular-nums",
              chips ? "font-semibold" : "font-medium text-foreground",
            )}
          >
            {value}
          </span>
        </span>
      ))}
      <span
        className={cn(
          "inline-flex items-center gap-1.5",
          chips && "rounded-lg border bg-card px-3 py-1.5 text-sm",
        )}
      >
        <span className={chips ? "text-muted-foreground" : undefined}>
          Hours
        </span>
        <span
          className={cn(
            "tabular-nums",
            chips ? "font-semibold" : "font-medium text-foreground",
          )}
        >
          {summary.totalHours}
        </span>
      </span>
    </div>
  );
}
