import { Doc } from "@/convex/_generated/dataModel";

export type AttendanceStatus = Doc<"hrAttendance">["status"];

/**
 * Cells use the same tinted-surface + ink vocabulary as StatusBadge rather
 * than saturated blocks with white numerals: at 12px, white on a mid-tone
 * fill does not clear 4.5:1, and a grid of solid colour fights the page.
 */
export const CELL_TONES: Record<AttendanceStatus, string> = {
  present: "bg-success-surface text-success-ink border-success/25",
  half_day: "bg-warning-surface text-warning-ink border-warning/25",
  absent: "bg-danger-surface text-danger-ink border-danger/25",
  on_leave: "bg-info-surface text-info-ink border-info/25",
  holiday: "bg-primary-subtle text-primary-ink border-primary/25",
  weekend: "bg-muted text-muted-foreground border-transparent",
};

/** One glyph per state for the week grid, where a word will not fit. */
export const CELL_ABBR: Record<AttendanceStatus, string> = {
  present: "P",
  half_day: "½",
  absent: "A",
  on_leave: "L",
  holiday: "H",
  weekend: "·",
};

/** Legend swatches carry no text, so they use the solid tone to stay legible at 12px. */
export const LEGEND_SWATCH: Record<AttendanceStatus, string> = {
  present: "bg-success",
  half_day: "bg-warning",
  absent: "bg-danger",
  on_leave: "bg-info",
  holiday: "bg-primary",
  weekend: "bg-muted-foreground/40",
};

export const STATUS_LABEL: Record<AttendanceStatus, string> = {
  present: "Present",
  half_day: "Half day",
  absent: "Absent",
  on_leave: "On leave",
  holiday: "Holiday",
  weekend: "Weekend",
};

/** What HR can mark a day as by hand. Weekend is derived, never set. */
export const EDITABLE_STATUSES: AttendanceStatus[] = [
  "present",
  "half_day",
  "absent",
  "on_leave",
  "holiday",
];

export const LEGEND: AttendanceStatus[] = [
  "present",
  "half_day",
  "on_leave",
  "absent",
  "holiday",
  "weekend",
];
