"use client";

import {
  CalendarCheck,
  CalendarDays,
  CalendarRange,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";

import {
  Toolbox,
  ToolboxBody,
  ToolboxItem,
  ToolboxSeparator,
} from "@/components/hrms/toolbox";
import { Button } from "@/components/hrms/ui/button";
import { Input } from "@/components/hrms/ui/input";
import {
  addDays,
  dayLabel,
  monthRange,
  rangeLabel,
  shiftMonth,
  startOfWeek,
  weekRange,
} from "@/lib/hrms/dates";
import { monthLabel, todayKey } from "@/lib/hrms/format";
import { cn } from "@/lib/hrms/utils";

export type DateUnit = "day" | "week" | "month";

/**
 * Step through days, weeks or months. The label is itself a Toolbox trigger
 * holding a date picker and the two jumps people actually make, so "go to a
 * date" never needs its own control.
 */
export function DateNav({
  date,
  unit,
  onChange,
  className,
}: {
  date: string;
  unit: DateUnit;
  onChange: (date: string) => void;
  className?: string;
}) {
  const today = todayKey();

  const label =
    unit === "day"
      ? dayLabel(date)
      : unit === "week"
        ? rangeLabel(weekRange(date).start, weekRange(date).end)
        : monthLabel(monthRange(date).year, monthRange(date).month);

  const onToday =
    unit === "day"
      ? date === today
      : unit === "week"
        ? startOfWeek(date) === startOfWeek(today)
        : monthRange(date).start === monthRange(today).start;

  function step(direction: -1 | 1) {
    if (unit === "day") onChange(addDays(date, direction));
    else if (unit === "week") onChange(addDays(date, 7 * direction));
    else onChange(shiftMonth(date, direction));
  }

  return (
    <div className={cn("flex items-center gap-1", className)}>
      <Button
        variant="outline"
        size="icon-sm"
        onClick={() => step(-1)}
        aria-label={`Previous ${unit}`}
      >
        <ChevronLeft aria-hidden />
      </Button>

      <Toolbox
        title="Jump to a date"
        width="w-60"
        trigger={
          <Button
            variant="outline"
            size="sm"
            className="min-w-44 justify-between font-medium tabular-nums"
          >
            <span className="flex items-center gap-2">
              <CalendarDays
                className="size-3.5 text-muted-foreground"
                aria-hidden
              />
              {label}
            </span>
            <ChevronDown
              className="size-3.5 text-muted-foreground"
              aria-hidden
            />
          </Button>
        }
      >
        <ToolboxBody>
          <Input
            type="date"
            value={date}
            aria-label="Pick a date"
            onChange={(e) => e.target.value && onChange(e.target.value)}
          />
        </ToolboxBody>
        <ToolboxSeparator />
        <ToolboxItem
          icon={CalendarCheck}
          label="Today"
          active={onToday}
          onSelect={() => onChange(today)}
        />
        <ToolboxItem
          icon={CalendarRange}
          label="Start of this month"
          onSelect={() => onChange(monthRange(today).start)}
        />
      </Toolbox>

      <Button
        variant="outline"
        size="icon-sm"
        onClick={() => step(1)}
        aria-label={`Next ${unit}`}
      >
        <ChevronRight aria-hidden />
      </Button>

      {!onToday && (
        <Button variant="ghost" size="sm" onClick={() => onChange(today)}>
          Today
        </Button>
      )}
    </div>
  );
}
