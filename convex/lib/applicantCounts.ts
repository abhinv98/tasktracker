import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc } from "../_generated/dataModel";

// How many applicants each position has, by decision, kept in recruitCounts so the lists of positions
// (recruitment.positionsWithCounts, recruitSetup.overview) read a few small rows instead of every applicant.
// Rereading every applicant on each decision, for each open tab, is what held the backend up.
//
// One row for each position an application is filed under and the role text it carries, which is all
// positionOfApplicant needs to say whose it is. Every write to recruitCandidates that can change a count
// calls counted() or recountJobs() after it. recruitment.recountApplicants rebuilds the whole table: run it
// by hand after the first deploy; it also runs every night, which puts right anything written around these
// (the Convex dashboard, `npx convex import`, a new write that forgot to call them).
// An empty table means not built yet: readers count every applicant as before, and writers leave it alone.

type Applicant = Pick<Doc<"recruitCandidates">, "jobSourceId" | "position" | "stage" | "createdAt">;
export type Tally = { fresh: number; shortlisted: number; onHold: number; rejected: number; lastApplied: number };
type Entry = { jobSourceId: number; position: string; counts: Tally };

/** The role text an application is counted under, compared as positionOfApplicant compares it. */
export const roleText = (position: string | undefined) => (position ?? "").trim().toLowerCase();

/** MUST match positionStatus in src/lib/recruitStages.ts. No stage is New. */
export const bucket = (stage: string | undefined): keyof Omit<Tally, "lastApplied"> => {
  const st = stage ?? "applied";
  return st === "applied" ? "fresh" : st === "on_hold" ? "onHold" : st === "rejected" ? "rejected" : "shortlisted";
};

const keyOf = (jobSourceId: number, position: string) => `${jobSourceId} ${position}`;

/** Applicants counted by where they are filed and the role text they gave: what recruitCounts holds. */
export function tally(applicants: Iterable<Applicant>): Map<string, Entry> {
  const out = new Map<string, Entry>();
  for (const c of applicants) {
    const position = roleText(c.position);
    const key = keyOf(c.jobSourceId, position);
    const e = out.get(key) ?? { jobSourceId: c.jobSourceId, position, counts: { fresh: 0, shortlisted: 0, onHold: 0, rejected: 0, lastApplied: 0 } };
    e.counts[bucket(c.stage)]++;
    e.counts.lastApplied = Math.max(e.counts.lastApplied, c.createdAt ?? 0);
    out.set(key, e);
  }
  return out;
}

const countsOf = ({ fresh, shortlisted, onHold, rejected, lastApplied }: Tally): Tally => ({ fresh, shortlisted, onHold, rejected, lastApplied });

/** The kept counts, or null while they are not built. */
export async function keptCounts(ctx: QueryCtx): Promise<Entry[] | null> {
  const rows = await ctx.db.query("recruitCounts").collect();
  return rows.length ? rows.map((r) => ({ jobSourceId: r.jobSourceId, position: r.position, counts: countsOf(r) })) : null;
}

const built = async (ctx: MutationCtx) => (await ctx.db.query("recruitCounts").first()) !== null;

/** Make the stored rows say `now`: changed ones written, missing ones added, the rest of `had` deleted. Returns how many it had to change. */
export async function store(ctx: MutationCtx, had: Doc<"recruitCounts">[], now: Map<string, Entry>) {
  const old = new Map<string, Doc<"recruitCounts">>();
  let changed = 0;
  for (const r of had) {
    // Two rows for one group (only a hand edit could make them) would count it twice: the second goes.
    if (old.has(keyOf(r.jobSourceId, r.position))) {
      await ctx.db.delete(r._id);
      changed++;
    } else old.set(keyOf(r.jobSourceId, r.position), r);
  }
  for (const [key, e] of now) {
    const row = old.get(key);
    old.delete(key);
    if (!row) await ctx.db.insert("recruitCounts", { jobSourceId: e.jobSourceId, position: e.position, ...e.counts });
    else if (JSON.stringify(countsOf(row)) !== JSON.stringify(e.counts)) await ctx.db.patch(row._id, e.counts);
    else continue;
    changed++;
  }
  for (const row of old.values()) await ctx.db.delete(row._id);
  return changed + old.size;
}

/** The counts of everyone filed under these positions, counted again from their applications. */
export async function recountJobs(ctx: MutationCtx, jobSourceIds: Iterable<number>) {
  if (!(await built(ctx))) return;
  for (const id of new Set(jobSourceIds)) {
    const applicants = await ctx.db.query("recruitCandidates").withIndex("by_job", (q) => q.eq("jobSourceId", id)).collect();
    const had = await ctx.db.query("recruitCounts").withIndex("by_key", (q) => q.eq("jobSourceId", id)).collect();
    await store(ctx, had, tally(applicants));
  }
}

/**
 * One applicant added (`before` null) or given another stage: their row moves by one. Anything else
 * (filed elsewhere, another role, another date, deleted), or a row that is not there to move, counts
 * their positions again.
 */
export async function counted(ctx: MutationCtx, before: Applicant | null, after: Applicant | null) {
  if (!(await built(ctx))) return;
  const sameRow =
    !!before && !!after && before.jobSourceId === after.jobSourceId && roleText(before.position) === roleText(after.position) && (before.createdAt ?? 0) === (after.createdAt ?? 0);
  // Interview to Shortlisted, say: the same count. Nothing is written, so no list is sent again.
  if (sameRow && bucket(before.stage) === bucket(after.stage)) return;
  if (after && (sameRow || !before)) {
    const position = roleText(after.position);
    // first(), not unique(): a stray second row must not refuse someone's application. The nightly count removes it.
    const row = await ctx.db.query("recruitCounts").withIndex("by_key", (q) => q.eq("jobSourceId", after.jobSourceId).eq("position", position)).first();
    if (row || !before) {
      const counts = row ? countsOf(row) : { fresh: 0, shortlisted: 0, onHold: 0, rejected: 0, lastApplied: 0 };
      if (before) counts[bucket(before.stage)]--;
      counts[bucket(after.stage)]++;
      counts.lastApplied = Math.max(counts.lastApplied, after.createdAt ?? 0);
      if (row) await ctx.db.patch(row._id, counts);
      else await ctx.db.insert("recruitCounts", { jobSourceId: after.jobSourceId, position, ...counts });
      return;
    }
  }
  await recountJobs(ctx, [before?.jobSourceId, after?.jobSourceId].filter((id) => id !== undefined));
}
