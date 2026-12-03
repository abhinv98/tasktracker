"use client";

import { useQuery } from "convex/react";
import { FunctionReturnType } from "convex/server";
import Link from "next/link";

import { Avatar, AvatarFallback } from "@/components/hrms/ui/avatar";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/hrms/ui/table";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/hrms/ui/tooltip";
import { dayOfMonth, weekdayShort } from "@/lib/hrms/dates";
import { formatDuration, formatTime, initials } from "@/lib/hrms/format";
import { cn } from "@/lib/hrms/utils";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { AttendanceEditToolbox } from "./attendance-edit-toolbox";
import { CELL_ABBR, CELL_TONES, STATUS_LABEL } from "./attendance-tones";
import { Legend } from "./legend";

type Matrix = FunctionReturnType<typeof api.hrAttendance.rangeMatrix>;
type Row = Matrix["rows"][number];
type Cell = Row["cells"][number];
type Day = Matrix["days"][number];

/** Everyone × seven days. One glyph per cell; the tray or tooltip holds the rest. */
export function WeekMatrix({
  start,
  end,
  departmentId,
  canEdit,
  ownId,
}: {
  start: string;
  end: string;
  departmentId: Id<"hrDepartments"> | "";
  canEdit: boolean;
  /** The viewer's own row, which they may not edit; null when they may. */
  ownId: Id<"employees"> | null;
}) {
  const data = useQuery(api.hrAttendance.rangeMatrix, {
    start,
    end,
    departmentId: departmentId || undefined,
  });

  if (data === undefined) {
    return <Skeleton className="h-80 w-full rounded-xl" />;
  }

  return (
    <div className="space-y-3">
      <div className="overflow-hidden rounded-xl bg-card ring-1 ring-border">
        {data.rows.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">
            Nobody to show for this week.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="pl-3">Employee</TableHead>
                {data.days.map((day) => (
                  <TableHead key={day.date} className="w-12 px-1 text-center">
                    <div className="text-[11px] font-normal text-muted-foreground">
                      {weekdayShort(day.date)}
                    </div>
                    <div
                      className={cn(
                        "tabular-nums",
                        day.isToday && "text-primary-ink",
                        (day.isWeekend || day.holidayName) &&
                          !day.isToday &&
                          "text-muted-foreground",
                      )}
                    >
                      {dayOfMonth(day.date)}
                    </div>
                  </TableHead>
                ))}
                <TableHead className="pr-3 text-right">Hours</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.rows.map((row) => (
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
                          {row.departmentName ?? row.designation}
                        </div>
                      </div>
                    </Link>
                  </TableCell>
                  {row.cells.map((cell, i) => (
                    <TableCell
                      key={cell.date}
                      className="px-1 py-1 text-center"
                    >
                      <MatrixCell
                        cell={cell}
                        day={data.days[i]}
                        row={row}
                        canEdit={canEdit && row.employeeId !== ownId}
                      />
                    </TableCell>
                  ))}
                  <TableCell className="pr-3 text-right text-sm tabular-nums">
                    {row.summary.totalHours > 0 ? (
                      `${row.summary.totalHours}h`
                    ) : (
                      <span className="text-muted-foreground">-</span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
            <TableFooter>
              <TableRow className="hover:bg-transparent">
                <TableCell className="pl-3 text-xs text-muted-foreground">
                  In
                </TableCell>
                {data.totals.map((t, i) => {
                  const day = data.days[i];
                  const quiet =
                    day.isWeekend || day.holidayName || day.isFuture;
                  return (
                    <TableCell
                      key={t.date}
                      className={cn(
                        "px-1 text-center text-xs tabular-nums",
                        quiet && "text-muted-foreground/60",
                      )}
                    >
                      {quiet
                        ? "–"
                        : `${t.present + t.halfDay}/${data.rows.length}`}
                    </TableCell>
                  );
                })}
                <TableCell />
              </TableRow>
            </TableFooter>
          </Table>
        )}
      </div>
      <Legend />
    </div>
  );
}

export function MatrixCell({
  cell,
  day,
  row,
  canEdit,
  size = "md",
}: {
  cell: Cell;
  day: Day;
  row: Pick<Row, "employeeId" | "name">;
  canEdit: boolean;
  size?: "md" | "sm";
}) {
  const box = cn(
    "inline-flex items-center justify-center rounded-md border text-xs font-medium transition-colors",
    size === "md" ? "size-8" : "size-6 text-[11px]",
  );

  if (cell.outsideTenure) {
    return (
      <span
        className={cn(box, "border-dashed text-muted-foreground/40")}
        aria-label="Not employed"
      >
        –
      </span>
    );
  }
  if (!cell.status) {
    return (
      <span
        className={cn(box, "border-dashed text-muted-foreground/40")}
        aria-label="Upcoming"
      />
    );
  }

  const glyph = (
    <span
      className={cn(
        box,
        CELL_TONES[cell.status],
        day.isToday &&
          "ring-2 ring-ring/40 ring-offset-1 ring-offset-background",
      )}
      aria-label={`${STATUS_LABEL[cell.status]}${cell.checkInAt ? `, ${formatTime(cell.checkInAt)} to ${formatTime(cell.checkOutAt)}` : ""}`}
    >
      {CELL_ABBR[cell.status]}
    </span>
  );

  const editable = canEdit && !day.isFuture && cell.status !== "weekend";

  if (editable) {
    return (
      <AttendanceEditToolbox
        employeeId={row.employeeId}
        employeeName={row.name}
        date={cell.date}
        cell={cell}
        trigger={
          <button
            type="button"
            className="rounded-md outline-none hover:brightness-95"
          >
            {glyph}
          </button>
        }
      />
    );
  }

  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex">{glyph}</span>} />
      <TooltipContent>
        <div>
          <div className="font-medium">
            {day.holidayName ?? STATUS_LABEL[cell.status]}
          </div>
          {cell.checkInAt && (
            <div className="opacity-80">
              {formatTime(cell.checkInAt)} – {formatTime(cell.checkOutAt)} ·{" "}
              {formatDuration(cell.workedMinutes)}
            </div>
          )}
          {cell.marked && <div className="opacity-80">{cell.marked}</div>}
          {cell.note && <div className="opacity-80">{cell.note}</div>}
        </div>
      </TooltipContent>
    </Tooltip>
  );
}
