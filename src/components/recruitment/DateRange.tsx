"use client";

import { fieldClass } from "@/components/ui/classes";

/** Two dates as "YYYY-MM-DD", India time like the trackers. "" on either side means open-ended. */
export type Range = { from: string; to: string };
export const ALL_TIME: Range = { from: "", to: "" };

const ist = (ms: number) => new Date(ms + 330 * 60_000).toISOString().slice(0, 10);

/** The last `days` days up to today, today included. */
export const lastDays = (days: number): Range => ({ from: ist(Date.now() - (days - 1) * 86_400_000), to: ist(Date.now()) });

/** Is this moment (ms, or a "YYYY-MM-DD" day) inside the range? Nothing dated is only inside "all time". */
export function inRange(when: number | string | null | undefined, { from, to }: Range): boolean {
  if (!from && !to) return true;
  if (when == null || when === "") return false;
  const day = typeof when === "number" ? ist(when) : when.slice(0, 10);
  return (!from || day >= from) && (!to || day <= to);
}

const PRESETS: [string, () => Range][] = [
  ["Today", () => lastDays(1)],
  ["7 days", () => lastDays(7)],
  ["30 days", () => lastDays(30)],
  ["All time", () => ALL_TIME],
];

/** A from-to date filter with quick picks, for the top of a list. */
export function DateRange({ value, onChange }: { value: Range; onChange: (r: Range) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <input
        type="date"
        aria-label="From date"
        className={`${fieldClass} w-[140px]`}
        value={value.from}
        max={value.to || undefined}
        onChange={(e) => onChange({ ...value, from: e.target.value })}
      />
      <span className="text-[12px] text-[var(--text-muted)]">to</span>
      <input
        type="date"
        aria-label="To date"
        className={`${fieldClass} w-[140px]`}
        value={value.to}
        min={value.from || undefined}
        onChange={(e) => onChange({ ...value, to: e.target.value })}
      />
      {PRESETS.map(([label, make]) => {
        const r = make();
        const on = r.from === value.from && r.to === value.to;
        return (
          <button
            key={label}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(r)}
            className={`h-control rounded-control px-2 text-[12px] font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-admin)] ${
              on ? "bg-[var(--bg-hover)] text-[var(--text-primary)]" : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}
