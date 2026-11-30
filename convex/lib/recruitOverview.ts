import type { Step } from "./hirePipeline";

// The Overview's counting (convex/recruitOverview.ts), kept apart so a check can run it.

/** Two "YYYY-MM-DD" days, India time; "" is open-ended. The same as src/components/recruitment/DateRange.tsx, which Convex cannot import. */
export type Range = { from: string; to: string };
const ist = (ms: number) => new Date(ms + 330 * 60_000).toISOString().slice(0, 10);
export function inRange(when: number | string | null | undefined, { from, to }: Range): boolean {
  if (!from && !to) return true;
  if (when == null || when === "") return false;
  const day = typeof when === "number" ? ist(when) : when.slice(0, 10);
  return (!from || day >= from) && (!to || day <= to);
}

/** When a "YYYY-MM-DD" day starts in India, in ms, so that `when >= dayStart(day)` is exactly inRange's (and
 *  appliedIn's) "on or after day". Null for anything else (a blank, or a day like 30 Feb): read everything then. */
export function dayStart(day: string | undefined): number | null {
  const ms = day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T00:00:00+05:30`) : NaN;
  return Number.isFinite(ms) && ist(ms) === day ? ms : null;
}

type Applied = { createdAt?: number | null; _creationTime: number };
const appliedKey = (r: Applied) => r.createdAt ?? 0;
/** The first n rows that pass, newest applied first, undated last, ties in the order they were added: what
 *  filtering, sorting by createdAt and slicing the whole table gives. `desc` is recruitCandidates.by_created
 *  read newest first; it is read only as far as the nth row that passes and whoever applied at that same moment. */
export async function newest<T extends Applied>(desc: AsyncIterable<T> | Iterable<T>, keep: (r: T) => boolean, n: number): Promise<T[]> {
  const picked: T[] = [];
  for await (const r of desc) {
    if (n >= 1 && picked.length >= n && appliedKey(r) < appliedKey(picked[picked.length - 1])) break;
    if (keep(r)) picked.push(r);
  }
  return picked.sort((a, b) => a._creationTime - b._creationTime).sort((a, b) => appliedKey(b) - appliedKey(a)).slice(0, n);
}

/** One thing to count: the position it is under and its dates. It counts if any date is in the range. */
export type Dated = { at: number | null; when: (number | string | null | undefined)[] };
export const tally = (rows: Dated[], range: Range, job: number | undefined) =>
  rows.filter((r) => (job === undefined || r.at === job) && r.when.some((w) => inRange(w, range))).length;

/** The days someone moved a step on, with this move added when it is one. Only between two steps of one pipeline. */
export function withMove(steps: readonly Step[], before: string, after: string, had: unknown, day: string): string | undefined {
  const at = (name: string) => steps.findIndex((s) => s.name === name);
  if (at(before) < 0 || at(after) <= at(before)) return undefined;
  // ponytail: last 30 moves kept; a person never has that many steps.
  return [...String(had ?? "").split(" ").filter(Boolean), day].slice(-30).join(" ");
}
