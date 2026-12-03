"use client";

import { useQuery } from "convex/react";
import { CalendarOff, Pencil, Sparkles } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { StatusBadge } from "@/components/hrms/status-badge";
import { Avatar, AvatarFallback } from "@/components/hrms/ui/avatar";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/hrms/ui/table";
import { formatDuration, formatTime, initials } from "@/lib/hrms/format";
import { cn } from "@/lib/hrms/utils";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { AttendanceEditToolbox } from "./attendance-edit-toolbox";
import {
  AttendanceStatus,
  LEGEND_SWATCH,
  STATUS_LABEL,
} from "./attendance-tones";

const CHIPS: AttendanceStatus[] = ["present", "half_day", "on_leave", "absent"];

/** The team on one day: who is in, who is not, and a way to fix either. */
export function DayRoster({
  date,
  departmentId,
  canEdit,
  ownId,
}: {
  date: string;
  departmentId: Id<"hrDepartments"> | "";
  canEdit: boolean;
  /** The viewer's own row, which they may not edit; null when they may. */
  ownId: Id<"employees"> | null;
}) {
  const data = useQuery(api.hrAttendance.rosterForDay, {
    date,
    departmentId: departmentId || undefined,
  });
  const [filter, setFilter] = useState<AttendanceStatus | null>(null);

  if (data === undefined) {
    return <Skeleton className="h-80 w-full rounded-xl" />;
  }

  const count = (s: AttendanceStatus) =>
    data.rows.filter((r) => r.status === s).length;
  const rows = filter
    ? data.rows.filter((r) => r.status === filter)
    : data.rows;
  const nonWorking = data.isWeekend || data.holidayName;

  return (
    <div className="space-y-3">
      {nonWorking && (
        <div className="flex items-center gap-2 rounded-lg border border-dashed px-3 py-2 text-sm text-muted-foreground">
          {data.holidayName ? (
            <Sparkles className="size-4 text-primary-ink" aria-hidden />
          ) : (
            <CalendarOff className="size-4" aria-hidden />
          )}
          {data.holidayName
            ? `Holiday · ${data.holidayName}`
            : "Weekend · non-working day"}
        </div>
      )}

      <div
        className="flex flex-wrap gap-2"
        role="group"
        aria-label="Filter by status"
      >
        {CHIPS.map((status) => {
          const pressed = filter === status;
          const n = count(status);
          return (
            <button
              key={status}
              type="button"
              aria-pressed={pressed}
              onClick={() => setFilter(pressed ? null : status)}
              className={cn(
                "flex items-center gap-2 rounded-lg border bg-card px-3 py-1.5 text-sm transition-colors duration-150 hover:bg-accent",
                pressed &&
                  "border-primary/40 bg-primary-subtle hover:bg-primary-subtle",
              )}
            >
              <span
                className={cn("size-2 rounded-full", LEGEND_SWATCH[status])}
                aria-hidden
              />
              <span className="text-muted-foreground">
                {STATUS_LABEL[status]}
              </span>
              <span
                className={cn(
                  "font-semibold tabular-nums",
                  pressed && "text-primary-ink",
                )}
              >
                {n}
              </span>
            </button>
          );
        })}
        <span className="self-center text-xs text-muted-foreground">
          of {data.rows.length}
        </span>
      </div>

      <div className="overflow-hidden rounded-xl bg-card ring-1 ring-border">
        {rows.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">
            {filter
              ? `Nobody is ${STATUS_LABEL[filter].toLowerCase()}.`
              : "Nobody to show for this day."}
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="pl-3">Employee</TableHead>
                <TableHead>Department</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>In</TableHead>
                <TableHead>Out</TableHead>
                <TableHead className="text-right">Hours</TableHead>
                <TableHead className="pr-3">Note</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => {
                const badge = (
                  <span className="inline-flex items-center gap-1">
                    <StatusBadge status={row.status ?? undefined} />
                    {row.source === "manual" && (
                      <Pencil
                        className="size-3 text-muted-foreground"
                        aria-label={row.marked ?? "Edited by HR"}
                      />
                    )}
                  </span>
                );
                return (
                  <TableRow key={row.employeeId}>
                    <TableCell className="pl-3">
                      <Link
                        href={`/hrms/people/${row.employeeId}`}
                        className="flex items-center gap-3"
                      >
                        <Avatar className="size-7">
                          <AvatarFallback className="text-[10px]">
                            {initials(row.name)}
                          </AvatarFallback>
                        </Avatar>
                        <div className="min-w-0">
                          <div className="text-sm font-medium">{row.name}</div>
                          <div className="truncate text-xs text-muted-foreground">
                            {row.designation}
                          </div>
                        </div>
                      </Link>
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {row.departmentName ?? "-"}
                    </TableCell>
                    <TableCell>
                      {canEdit && !data.isFuture && row.employeeId !== ownId ? (
                        <AttendanceEditToolbox
                          employeeId={row.employeeId}
                          employeeName={row.name}
                          date={date}
                          cell={row}
                          trigger={
                            <button
                              type="button"
                              className="rounded-full outline-none"
                              title="Edit attendance"
                            >
                              {badge}
                            </button>
                          }
                        />
                      ) : (
                        badge
                      )}
                    </TableCell>
                    <TableCell className="text-sm tabular-nums">
                      {formatTime(row.checkInAt)}
                    </TableCell>
                    <TableCell className="text-sm tabular-nums">
                      {formatTime(row.checkOutAt)}
                    </TableCell>
                    <TableCell className="text-right text-sm tabular-nums">
                      {row.checkInAt && !row.checkOutAt ? (
                        <span className="text-muted-foreground">
                          in progress
                        </span>
                      ) : (
                        formatDuration(row.workedMinutes)
                      )}
                    </TableCell>
                    <TableCell className="max-w-56 truncate pr-3 text-sm text-muted-foreground">
                      {row.marked && <div className="truncate">{row.marked}</div>}
                      {row.note ?? ""}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </div>
    </div>
  );
}
