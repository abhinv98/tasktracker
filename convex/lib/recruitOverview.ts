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

type Tracked = { fields: Record<string, unknown>; createdAt?: number };
const field = (r: Tracked, key: string) => String(r.fields[key] ?? "");
/**
 * The Overview numbers counted from the trackers: whose rows, and on which dates (none: not counted). The number
 * (convex/recruitOverview.ts) and the list it opens (TrackerView, ?counted=) both go by this, so they agree.
 */
export const COUNTED = {
  shortlisted: { tracker: "pipeline", label: "Shortlisted", when: (r: Tracked) => [field(r, "firstContact")] },
  // Stamped by hrOps.save on every step forward from 30 Nov 2026 on.
  moved: { tracker: "pipeline", label: "Moved to next round", when: (r: Tracked) => field(r, "movedOn").split(" ").filter(Boolean) },
  interviewsDone: { tracker: "interviews", label: "Interviews done", when: (r: Tracked) => (r.fields.status === "Completed" ? [field(r, "date")] : []) },
  assignmentsGiven: { tracker: "assignments", label: "Assignments given", when: (r: Tracked) => (r.fields.sentDate ? [field(r, "sentDate")] : []) },
  assignmentsReceived: { tracker: "assignments", label: "Assignments received", when: (r: Tracked) => (r.fields.receivedDate ? [field(r, "receivedDate")] : []) },
  // Sent, else the day the offer row was added.
  offers: { tracker: "offers", label: "Offers", when: (r: Tracked): Dated["when"] => [field(r, "offerSent") || r.createdAt] },
} as const;
export type Counted = keyof typeof COUNTED;
export const tally = (rows: Dated[], range: Range, job: number | undefined) =>
  rows.filter((r) => (job === undefined || r.at === job) && r.when.some((w) => inRange(w, range))).length;

/**
 * How the things counted are spread over the range, for a tile's sparkline: the range cut into at most 12
 * equal stretches of whole days, oldest first, each with how many of the dates fall in it. A range with no
 * start is drawn over the 12 weeks up to its end (`to`, else `today`). Undated things, and dates outside
 * the stretch drawn, are left out. Each thing counts once, at its latest date drawn, as the tile counts it
 * once: someone moved on twice in the range is one, in the stretch of their later move.
 */
export function spread(rows: Dated[], { from, to }: Range, job: number | undefined, today: string): number[] {
  const DAY = 86_400_000;
  const end = dayStart(to || today);
  if (end === null) return [];
  const start = dayStart(from) ?? end - 83 * DAY;
  if (start > end) return [];
  const days = Math.round((end - start) / DAY) + 1;
  const size = Math.ceil(days / 12);
  const out: number[] = Array(Math.ceil(days / size)).fill(0);
  for (const r of rows) {
    if (job !== undefined && r.at !== job) continue;
    let latest: number | null = null;
    for (const w of r.when) {
      if (w == null || w === "") continue;
      const at = dayStart(typeof w === "number" ? ist(w) : w.slice(0, 10));
      if (at === null || at < start || at > end) continue;
      latest = Math.max(latest ?? at, at);
    }
    if (latest !== null) out[Math.floor(Math.round((latest - start) / DAY) / size)]++;
  }
  return out;
}

/** The days someone moved a step on, with this move added when it is one. Only between two steps of one pipeline. */
export function withMove(steps: readonly Step[], before: string, after: string, had: unknown, day: string): string | undefined {
  const at = (name: string) => steps.findIndex((s) => s.name === name);
  if (at(before) < 0 || at(after) <= at(before)) return undefined;
  // ponytail: last 30 moves kept; a person never has that many steps.
  return [...String(had ?? "").split(" ").filter(Boolean), day].slice(-30).join(" ");
}
