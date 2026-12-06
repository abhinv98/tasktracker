"use client";

import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Calendar as CalendarIcon, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { useTopLayerTray } from "./Tray";

// A day travels as "YYYY-MM-DD" and is built and compared from its parts, never through new Date("YYYY-MM-DD"),
// which reads it as midnight in London and gives the day before anywhere west of it.
// Check: npx tsx scripts/pickers.check.ts

const pad = (n: number) => String(n).padStart(2, "0");

/** The day y/m/d names (m from 1), rolled over into the next month or year as a calendar would. */
function ymd(y: number, m: number, d: number) {
  const t = new Date(y, m - 1, d);
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
}
const parts = (day: string) => day.split("-").map(Number);

export function addDays(day: string, n: number) {
  const [y, m, d] = parts(day);
  return ymd(y, m, d + n);
}

/** n months on, or back: the 31st becomes a shorter month's last day rather than spilling into the next. */
export function addMonths(day: string, n: number) {
  const [y, m, d] = parts(day);
  return ymd(y, m + n, Math.min(d, new Date(y, m + n, 0).getDate()));
}

/** The six weeks shown for month m of year y, Monday first, as the Calendar and the Planner start the week. */
export function monthDays(y: number, m: number) {
  const lead = (new Date(y, m - 1, 1).getDay() + 6) % 7;
  return Array.from({ length: 42 }, (_, i) => ymd(y, m, 1 - lead + i));
}

function todayYmd() {
  const t = new Date();
  return ymd(t.getFullYear(), t.getMonth() + 1, t.getDate());
}

/** The day a value names, "" for none: a timestamp's day where the browser is, or the "YYYY-MM-DD" given
 *  ("YYYY-MM" names its 1st). */
export function dayOf(value: string | number | undefined) {
  if (typeof value === "number") {
    const t = new Date(value);
    return ymd(t.getFullYear(), t.getMonth() + 1, t.getDate());
  }
  const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?/.exec(value ?? "");
  return m ? `${m[1]}-${m[2]}-${m[3] ?? "01"}` : "";
}

function say(day: string, how: Intl.DateTimeFormatOptions) {
  const [y, m, d] = parts(day);
  return new Date(y, m - 1, d).toLocaleDateString("en-US", how);
}

const WEEK = [
  ["Mo", "Monday"],
  ["Tu", "Tuesday"],
  ["We", "Wednesday"],
  ["Th", "Thursday"],
  ["Fr", "Friday"],
  ["Sa", "Saturday"],
  ["Su", "Sunday"],
];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// The panel is Tray's: 14px corners with its contents 8px in, so what sits in its corners takes 6px (rounded-sm).
const ARROW =
  "inline-flex h-control w-control shrink-0 items-center justify-center rounded-sm text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]";
const CELL =
  "relative flex items-center justify-center rounded-sm text-[13px] tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent-admin)]";
const FOOT =
  "h-7 rounded-sm px-2 text-[12px] font-medium transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-50";

type DatePickerProps<V extends string | number | undefined> = {
  /** "YYYY-MM-DD", "" for none, as <input type="date"> gives; "YYYY-MM" with `month`. The older callers pass a
   *  timestamp, undefined for none: a picked day then comes back as its last millisecond, 23:59:59.999. */
  value: V;
  onChange: (value: V) => void;
  /** Pick a month, not a day, as <input type="month"> does. */
  month?: boolean;
  /** The first and the last day (or month) that can be picked, written as the value is. */
  min?: string;
  max?: string;
  placeholder?: string;
  /** No Clear, and an empty field stops its form being sent. */
  required?: boolean;
  disabled?: boolean;
  /** Layout only (width, margin, flex): the field fills the box this makes. */
  className?: string;
  /** 25px high with 12px text, for a row of small chips. */
  size?: "sm";
  id?: string;
  title?: string;
  "aria-label"?: string;
};

/** A string-or-undefined value would be taken for a timestamp, so it is refused where the field is written. */
type OneKind<V> = [V] extends [string] ? unknown : [V] extends [number | undefined] ? unknown : { "value mixes a string with undefined: pass value ?? \"\"": never };

/** A date field and its calendar, in the app's look. Arrow keys move by day and week, Page Up and Down by month
 *  (with Shift, by year), Home and End to the week's ends, Enter picks, Escape closes. */
export function DatePicker<V extends string | number | undefined>({
  value,
  onChange,
  month = false,
  min,
  max,
  placeholder = month ? "Set month" : "Set date",
  required,
  disabled,
  className = "",
  size,
  id,
  title,
  "aria-label": ariaLabel,
}: DatePickerProps<V> & OneKind<V>) {
  const [open, setOpen] = useState(false);
  const [months, setMonths] = useState(month); // the calendar shows a year's months, not a month's days
  const [cursor, setCursor] = useState(""); // the day the keyboard is on; its month is the one shown
  const [today, setToday] = useState("");
  const wrap = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const focusCursor = useRef(false);
  const panelId = useId();
  useTopLayerTray(open, setOpen, wrap, panel);

  // The keyboard goes to the cursor's day when the calendar opens and when the arrow keys move it; not when a
  // header button is pressed, or a second Enter there would pick a day.
  useLayoutEffect(() => {
    if (!open || !focusCursor.current) return;
    focusCursor.current = false;
    panel.current?.querySelector<HTMLElement>("[data-cursor]")?.focus();
  });

  const selected = dayOf(value);
  const key = (day: string) => (month ? day.slice(0, 7) : day);
  const outside = (day: string) => (!!min && key(day) < min) || (!!max && key(day) > max);
  const monthOut = (first: string) => (!!min && key(addDays(addMonths(first, 1), -1)) < min) || (!!max && key(first) > max);
  const [y, m] = open ? parts(cursor) : [0, 0];
  const days = open ? monthDays(y, m) : [];

  function show() {
    const now = todayYmd();
    const start = selected || now;
    setToday(now);
    setCursor(min && key(start) < min ? dayOf(min) : max && key(start) > max ? dayOf(max) : start);
    setMonths(month);
    focusCursor.current = true;
    setOpen(true);
  }

  function hide() {
    setOpen(false);
    field.current?.focus();
  }

  function emit(day: string) {
    if (typeof value === "string") return onChange((month ? day.slice(0, 7) : day) as V);
    const [yy, mm, dd] = parts(day);
    onChange((day ? new Date(yy, mm - 1, dd, 23, 59, 59, 999).getTime() : undefined) as V);
  }

  function choose(day: string) {
    if (outside(day)) return;
    emit(day);
    hide();
  }

  function pickMonth(day: string) {
    const [yy, mm] = parts(day);
    if (monthOut(ymd(yy, mm, 1))) return;
    if (month) return choose(day);
    setCursor(day);
    setMonths(false);
    focusCursor.current = true;
  }

  function onKeys(e: KeyboardEvent) {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      return months ? pickMonth(cursor) : choose(cursor);
    }
    const moves: Record<string, number> = months
      ? { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -3, ArrowDown: 3, PageUp: -12, PageDown: 12 }
      : { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    let next = "";
    if (Object.hasOwn(moves, e.key)) next = months ? addMonths(cursor, moves[e.key]) : addDays(cursor, moves[e.key]);
    else if (e.key === "PageUp" || e.key === "PageDown") next = addMonths(cursor, (e.key === "PageUp" ? -1 : 1) * (e.shiftKey ? 12 : 1));
    else if (!months && (e.key === "Home" || e.key === "End")) {
      const [yy, mm, dd] = parts(cursor);
      const weekday = (new Date(yy, mm - 1, dd).getDay() + 6) % 7;
      next = addDays(cursor, e.key === "Home" ? -weekday : 6 - weekday);
    }
    if (!next) return;
    e.preventDefault();
    focusCursor.current = true;
    setCursor(next);
  }

  const sm = size === "sm";
  const shown = selected ? say(selected, month ? { month: "long", year: "numeric" } : { month: "short", day: "numeric", year: "numeric" }) : "";
  const dot = (on: boolean) => (
    <span aria-hidden className={`absolute bottom-1 h-1 w-1 rounded-full ${on ? "bg-white" : "bg-[var(--accent-admin)]"}`} />
  );
  // Chosen: filled, in the accent's -strong form that carries white text. Today: a dot. Out of range: faded.
  const look = (chosen: boolean, off: boolean, muted: boolean) =>
    chosen
      ? "cursor-pointer bg-[var(--accent-admin-strong)] font-semibold text-white"
      : off
        ? "cursor-not-allowed text-[var(--text-disabled)]"
        : `cursor-pointer hover:bg-[var(--bg-primary)] ${muted ? "text-[var(--text-muted)]" : ""}`;

  return (
    <div
      ref={wrap}
      className={`relative ${className}`}
      onBlur={(e) => {
        // Tabbing away closes it.
        if (open && e.relatedTarget && !wrap.current?.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={field}
        type="button"
        id={id}
        title={title}
        role="combobox"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={ariaLabel}
        aria-required={required || undefined}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={(e) => {
          if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            show();
          }
        }}
        className={`flex w-full items-center whitespace-nowrap rounded-control border bg-[var(--bg-input)] text-left transition-colors focus:outline-none focus:ring-2 focus:ring-[var(--accent-admin)] focus:ring-offset-1 focus:ring-offset-white focus:border-transparent disabled:cursor-not-allowed disabled:opacity-50 ${
          open ? "border-transparent ring-2 ring-[var(--accent-admin)] ring-offset-1 ring-offset-white" : "border-[var(--border)] hover:border-[var(--border-strong)]"
        } ${sm ? "h-7 gap-1.5 px-2 text-[12px]" : "h-control min-w-[140px] gap-2 px-2.5 text-[13px]"}`}
      >
        <CalendarIcon className={`${sm ? "h-3.5 w-3.5" : "h-4 w-4"} shrink-0 text-[var(--text-muted)]`} aria-hidden />
        <span className={`truncate ${shown ? "text-[var(--text-primary)]" : "text-[var(--text-disabled)]"}`}>{shown || placeholder}</span>
      </button>

      {required && !selected && (
        // An empty required field stops its form being sent, as a native one does.
        <input tabIndex={-1} aria-hidden required value="" onChange={() => {}} className="sr-only" />
      )}

      {open && (
        <div
          ref={panel}
          id={panelId}
          role="dialog"
          aria-label={month ? "Choose a month" : "Choose a date"}
          popover="manual"
          tabIndex={-1}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.preventDefault(); // a modal round it stays open
            e.stopPropagation();
            hide();
          }}
          // Inside a <label>, a click on the calendar's blank parts would count as a click on the field and close it.
          onClick={(e) => e.preventDefault()}
          className="animate-scaleIn fixed inset-auto z-50 m-0 rounded-xl border border-[var(--border)] bg-white p-2 text-[var(--text-primary)] shadow-lg focus:outline-none"
        >
          <div className="mb-1 flex items-center gap-0.5">
            {month ? (
              <span className="flex h-control flex-1 items-center px-2 text-[13px] font-semibold">{y}</span>
            ) : (
              <button
                type="button"
                onClick={() => setMonths(!months)}
                aria-label={months ? `${y}, back to the days` : `${say(cursor, { month: "long", year: "numeric" })}, pick another month`}
                className="flex h-control flex-1 items-center gap-1 rounded-sm px-2 text-[13px] font-semibold transition-colors hover:bg-[var(--bg-hover)]"
              >
                {months ? y : say(cursor, { month: "long", year: "numeric" })}
                <ChevronDown className={`h-3.5 w-3.5 text-[var(--text-muted)] transition-transform ${months ? "rotate-180" : ""}`} aria-hidden />
              </button>
            )}
            <button type="button" aria-label={months ? "Previous year" : "Previous month"} onClick={() => setCursor(addMonths(cursor, months ? -12 : -1))} className={ARROW}>
              <ChevronLeft className="h-4 w-4" aria-hidden />
            </button>
            <button type="button" aria-label={months ? "Next year" : "Next month"} onClick={() => setCursor(addMonths(cursor, months ? 12 : 1))} className={ARROW}>
              <ChevronRight className="h-4 w-4" aria-hidden />
            </button>
          </div>

          <div className="relative" onKeyDown={onKeys}>
            {/* The days stay laid out under the months, so the panel keeps one size and does not jump. */}
            <div role="grid" aria-label={say(cursor, { month: "long", year: "numeric" })} className={`flex flex-col gap-0.5 ${months ? "invisible" : ""}`}>
              <div role="row" className="flex gap-0.5">
                {WEEK.map(([short, long]) => (
                  <span key={long} role="columnheader" aria-label={long} className="flex h-7 w-control items-center justify-center text-[11px] font-medium text-[var(--text-muted)]">
                    {short}
                  </span>
                ))}
              </div>
              {[0, 7, 14, 21, 28, 35].map((w) => (
                <div key={w} role="row" className="flex gap-0.5">
                  {days.slice(w, w + 7).map((day) => {
                    const chosen = day === selected;
                    const here = !months && day === cursor;
                    return (
                      <div
                        key={day}
                        role="gridcell"
                        tabIndex={here ? 0 : -1}
                        data-cursor={here ? "" : undefined}
                        aria-selected={chosen}
                        aria-disabled={outside(day) || undefined}
                        aria-current={day === today ? "date" : undefined}
                        aria-label={say(day, { weekday: "long", month: "long", day: "numeric", year: "numeric" })}
                        onClick={() => choose(day)}
                        className={`${CELL} h-control w-control ${look(chosen, outside(day), day.slice(0, 7) !== cursor.slice(0, 7))}`}
                      >
                        {Number(day.slice(8))}
                        {day === today && dot(chosen)}
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>

            {months && (
              <div role="grid" aria-label={String(y)} className="absolute inset-0 grid grid-rows-4 gap-0.5 bg-white">
                {[0, 3, 6, 9].map((r) => (
                  <div key={r} role="row" className="grid grid-cols-3 gap-0.5">
                    {[r, r + 1, r + 2].map((i) => {
                      const first = ymd(y, i + 1, 1);
                      const chosen = selected.slice(0, 7) === first.slice(0, 7);
                      const here = i + 1 === m;
                      return (
                        <div
                          key={i}
                          role="gridcell"
                          tabIndex={here ? 0 : -1}
                          data-cursor={here ? "" : undefined}
                          aria-selected={chosen}
                          aria-disabled={monthOut(first) || undefined}
                          aria-current={today.slice(0, 7) === first.slice(0, 7) ? "date" : undefined}
                          aria-label={say(first, { month: "long", year: "numeric" })}
                          onClick={() => pickMonth(addMonths(cursor, i + 1 - m))}
                          className={`${CELL} ${look(chosen, monthOut(first), false)}`}
                        >
                          {MONTHS[i]}
                          {today.slice(0, 7) === first.slice(0, 7) && dot(chosen)}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="mt-1 flex items-center justify-between border-t border-[var(--border-subtle)] pt-1">
            {required ? (
              <span />
            ) : (
              <button
                type="button"
                onClick={() => {
                  emit("");
                  hide();
                }}
                className={`${FOOT} text-[var(--text-secondary)]`}
              >
                Clear
              </button>
            )}
            <button type="button" disabled={outside(today)} onClick={() => choose(today)} className={`${FOOT} text-[var(--accent-admin-text)]`}>
              {month ? "This month" : "Today"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
