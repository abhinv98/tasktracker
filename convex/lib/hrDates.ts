/**
 * All calendar values are stored as `YYYY-MM-DD` strings so that a day means
 * the same thing on the server and in every browser, regardless of timezone.
 */

export function toDateKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** The India (IST) calendar date at `ms`, default now. "Today" for HRMS. */
export function indiaDate(ms = Date.now()): string {
  return toDateKey(ms + 19_800_000);
}

export function toPeriodKey(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, "0")}`;
}

export function parseDateKey(key: string): Date {
  return new Date(`${key}T00:00:00.000Z`);
}

/** "28 Nov 2026", as the screens write a date (src/lib/hrms/format formatDate). */
export const dateLabel = (key: string) =>
  parseDateKey(key).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** A real calendar date written YYYY-MM-DD. */
export const isDateKey = (key: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return false;
  const ms = parseDateKey(key).getTime();
  return !Number.isNaN(ms) && toDateKey(ms) === key;
};

/** A month written YYYY-MM. */
export const isPeriodKey = (key: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(key);

export function addDays(key: string, days: number): string {
  const d = parseDateKey(key);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function isWeekend(key: string): boolean {
  const day = parseDateKey(key).getUTCDay();
  return day === 0 || day === 6;
}

/** Inclusive list of date keys between two keys. */
export function eachDay(startKey: string, endKey: string): string[] {
  const out: string[] = [];
  let cursor = startKey;
  // Guard against a runaway range from bad input.
  for (let i = 0; i < 400 && cursor <= endKey; i++) {
    out.push(cursor);
    cursor = addDays(cursor, 1);
  }
  return out;
}

/** Working days = everything except Saturday and Sunday. */
export function countWorkingDays(startKey: string, endKey: string): number {
  return eachDay(startKey, endKey).filter((d) => !isWeekend(d)).length;
}

export function monthRange(year: number, month: number) {
  const start = `${year}-${String(month).padStart(2, "0")}-01`;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const end = `${year}-${String(month).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
  return { start, end, days: lastDay };
}
