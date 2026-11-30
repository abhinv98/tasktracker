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
