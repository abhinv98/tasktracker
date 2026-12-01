/**
 * Client-side calendar arithmetic on `YYYY-MM-DD` keys. Mirrors convex/lib/dates
 * so a day means the same thing on both sides, and stays in UTC throughout so
 * the browser's timezone cannot shift a key across midnight.
 */

export function parseKey(key: string): Date {
  return new Date(`${key}T00:00:00.000Z`);
}

export function toKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function addDays(key: string, days: number): string {
  const d = parseKey(key);
  d.setUTCDate(d.getUTCDate() + days);
  return toKey(d);
}

/** Monday of the week containing `key`. */
export function startOfWeek(key: string): string {
  const offset = (parseKey(key).getUTCDay() + 6) % 7;
  return addDays(key, -offset);
}

export function weekRange(key: string) {
  const start = startOfWeek(key);
  return { start, end: addDays(start, 6) };
}

export function monthRange(key: string) {
  const d = parseKey(key);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth();
  const start = toKey(new Date(Date.UTC(year, month, 1)));
  const end = toKey(new Date(Date.UTC(year, month + 1, 0)));
  return { start, end, year, month: month + 1 };
}

/** Same day-of-month `delta` months away, clamped to the 1st to avoid overflow. */
export function shiftMonth(key: string, delta: number): string {
  const d = parseKey(key);
  return toKey(
    new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + delta, 1)),
  );
}

export function isWeekendKey(key: string): boolean {
  const day = parseKey(key).getUTCDay();
  return day === 0 || day === 6;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function weekdayShort(key: string): string {
  return WEEKDAYS[parseKey(key).getUTCDay()];
}

export function dayOfMonth(key: string): number {
  return Number(key.slice(8, 10));
}

/** "Mon, 7 Sep 2026" */
export function dayLabel(key: string): string {
  return parseKey(key).toLocaleDateString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** "1 – 7 Sep 2026", or "28 Sep – 4 Oct 2026" when the range straddles a month. */
export function rangeLabel(start: string, end: string): string {
  const a = parseKey(start);
  const b = parseKey(end);
  const sameMonth =
    a.getUTCFullYear() === b.getUTCFullYear() &&
    a.getUTCMonth() === b.getUTCMonth();
  const endLabel = b.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
  if (sameMonth) return `${a.getUTCDate()} – ${endLabel}`;
  const startLabel = a.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  return `${startLabel} – ${endLabel}`;
}

/** Whole years and months between two keys, e.g. "2y 4m" or "3m" or "12d". */
export function tenureLabel(from: string, to: string): string {
  const a = parseKey(from);
  const b = parseKey(to);
  let months =
    (b.getUTCFullYear() - a.getUTCFullYear()) * 12 +
    (b.getUTCMonth() - a.getUTCMonth());
  if (b.getUTCDate() < a.getUTCDate()) months -= 1;
  if (months <= 0) {
    const days = Math.max(
      0,
      Math.round((b.getTime() - a.getTime()) / 86_400_000),
    );
    return `${days}d`;
  }
  const years = Math.floor(months / 12);
  const rest = months % 12;
  if (years === 0) return `${rest}m`;
  return rest === 0 ? `${years}y` : `${years}y ${rest}m`;
}

/**
 * The instant of `HH:MM` India time on a given day. HRMS times are India's
 * whatever zone the laptop is in, as the server counts days and lateness.
 */
export function timeOnDate(key: string, hhmm: string): number | undefined {
  if (!hhmm) return undefined;
  const ms = Date.parse(`${key}T${hhmm}:00+05:30`);
  return Number.isFinite(ms) ? ms : undefined;
}

/** Inverse of `timeOnDate`: India `HH:MM`, for pre-filling a `<input type="time">`. */
export function toTimeInput(ms: number | null | undefined): string {
  if (!ms) return "";
  return new Date(ms + 19_800_000).toISOString().slice(11, 16);
}
