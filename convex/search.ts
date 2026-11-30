import { getAuthUserId } from "./lib/internalAuth";
import { canViewBrief, canViewTask, mayRecruitFor, recruitAccess, recruitmentBriefView } from "./lib/guards";
import { matches } from "./lib/applicantMatch";
import { livePositions } from "./lib/pipelines";
import { positionOfApplicant } from "./recruitment";
import { query } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { v } from "convex/values";

export const globalSearch = query({
  args: { query: v.string() },
  handler: async (ctx, { query: q }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return { briefs: [], tasks: [], brands: [], teams: [], users: [], people: [] };
    if (!q.trim()) return { briefs: [], tasks: [], brands: [], teams: [], users: [], people: [] };

    const term = q.toLowerCase();
    const user = await ctx.db.get(userId);
    if (!user) return { briefs: [], tasks: [], brands: [], teams: [], users: [], people: [] };
    const role = user.role ?? "employee";

    // Only what canViewBrief lets them open (HR's briefs to HR alone). It reads every team, so once per brief.
    const briefOk = new Map<string, Promise<boolean>>();
    const seeBrief = (id: Id<"briefs">) => {
      let ok = briefOk.get(id);
      if (!ok) briefOk.set(id, (ok = canViewBrief(ctx, user, id)));
      return ok;
    };

    // Briefs: an employee's are the ones they have a task in; anyone else's, a word of the title or the
    // description starting with what was typed. Then the same text test and the same rules as before
    // (recruitment ones only for whoever may see them). A hidden one is passed over, not counted.
    // ponytail: at most 200 matching briefs checked; a visible one further down is not offered.
    const briefSources: (AsyncIterable<Doc<"briefs">> | Doc<"briefs">[])[] =
      role === "employee"
        ? [
            (
              await Promise.all(
                [...new Set((await ctx.db.query("tasks").withIndex("by_assignee", (r) => r.eq("assigneeId", userId)).collect()).map((t) => t.briefId))]
                  .map((id) => ctx.db.get(id))
              )
            ).filter((b) => b !== null),
          ]
        : [
            ctx.db.query("briefs").withSearchIndex("search_title", (s) => s.search("title", q)),
            ctx.db.query("briefs").withSearchIndex("search_description", (s) => s.search("description", q)),
          ];
    const checked = new Set<string>();
    const matchedBriefs = [];
    briefSearch: for (const source of briefSources)
      for await (const b of source) {
        if (matchedBriefs.length === 5 || checked.size === 200) break briefSearch;
        if (checked.has(b._id) || (!b.title.toLowerCase().includes(term) && !b.description.toLowerCase().includes(term))) continue;
        checked.add(b._id);
        if (b.briefType === "recruitment" && !(await recruitmentBriefView(ctx, user, b))) continue;
        if (!(await seeBrief(b._id))) continue;
        matchedBriefs.push({ _id: b._id, title: b.title, status: b.status, type: "brief" as const });
      }

    // Tasks: the same, by title; an employee's own only; only what canViewTask lets them open, which outside
    // recruitment is canViewBrief. ponytail: at most 200 matching tasks checked.
    const found = [];
    let tasksChecked = 0;
    for await (const t of ctx.db
      .query("tasks")
      .withSearchIndex("search_title", (s) => (role === "employee" ? s.search("title", q).eq("assigneeId", userId) : s.search("title", q)))) {
      if (found.length === 5 || tasksChecked === 200) break;
      if (!t.title.toLowerCase().includes(term)) continue;
      tasksChecked++;
      const recruiting = (await ctx.db.get(t.briefId))?.briefType === "recruitment";
      if (!(recruiting ? await canViewTask(ctx, user, t) : await seeBrief(t.briefId))) continue;
      found.push(t);
    }
    const matchedTasks = found
      .map((t) => ({ _id: t._id, title: t.title, status: t.status, briefId: t.briefId, type: "task" as const }));

    // Brands
    const brands = role !== "employee"
      ? (await ctx.db.query("brands").collect())
          .filter((b) => b.name.toLowerCase().includes(term))
          .slice(0, 3)
          .map((b) => ({ _id: b._id, name: b.name, type: "brand" as const }))
      : [];

    // Teams
    const teams = role !== "employee"
      ? (await ctx.db.query("teams").collect())
          .filter((t) => t.name.toLowerCase().includes(term))
          .slice(0, 3)
          .map((t) => ({ _id: t._id, name: t.name, type: "team" as const }))
      : [];

    // Users (admin only)
    const users =
      role === "admin"
        ? (await ctx.db.query("users").collect())
            .filter(
              (u) =>
                u.name?.toLowerCase().includes(term) ||
                u.email?.toLowerCase().includes(term)
            )
            .slice(0, 3)
            .map((u) => ({
              _id: u._id,
              name: u.name ?? u.email ?? "Unknown",
              role: u.role,
              type: "user" as const,
            }))
        : [];

    // Applicants and candidates: only for someone with recruitment access, only in the positions they may see.
    const people: { _id: string; name: string; sub: string; href: string; type: "person" }[] = [];
    const access = q.trim().length >= 2 ? await recruitAccess(ctx) : null;
    if (access) {
      const jobs = livePositions(await ctx.db.query("recruitJobs").collect());
      const at = positionOfApplicant(jobs);
      // A phone number (digits) is looked for as before, newest first. Anything else first by a word of the
      // name starting with it (in each of their positions, for someone with a few) and an email as typed;
      // short of five, newest first as before, which finds a position or part of an email too. Each by the
      // same test as before. ponytail: 50 best per name search.
      const s = q.trim();
      const pools: (AsyncIterable<Doc<"recruitCandidates">> | Doc<"recruitCandidates">[])[] = [ctx.db.query("recruitCandidates").order("desc")];
      if (!/^\d{3,}$/.test(s.replace(/[\s+()-]/g, ""))) {
        const byEmail = s.includes("@")
          ? (await Promise.all([...new Set([s, s.toLowerCase()])].map((e) => ctx.db.query("recruitCandidates").withIndex("by_email", (r) => r.eq("email", e)).collect()))).flat()
          : [];
        const byName = await Promise.all(
          (access.full ? [null] : [...access.jobs]).map((job) =>
            ctx.db
              .query("recruitCandidates")
              .withSearchIndex("search_name", (f) => (job === null ? f.search("name", s) : f.search("name", s).eq("jobSourceId", job)))
              .take(50)
          )
        );
        pools.unshift([...byEmail, ...byName.flat()]);
      }
      const tried = new Set<string>();
      applicantSearch: for (const pool of pools)
        for await (const a of pool) {
          if (people.length === 5) break applicantSearch;
          if (tried.has(a._id)) continue;
          tried.add(a._id);
          const job = jobs.find((j) => j.sourceId === a.jobSourceId);
          if (!job || !mayRecruitFor(access, a.jobSourceId) || !matches(a, q.trim())) continue;
          people.push({ _id: a._id, name: a.name, sub: a.position || job.name, href: `/recruitment/${at(a)}?highlight=${a._id}`, type: "person" });
        }
      // Candidates added by hand have no application to be found by. Candidates is HR's.
      const byHand = access.full ? await ctx.db.query("hrRecords").withIndex("by_tracker", (r) => r.eq("tracker", "pipeline")).collect() : [];
      for (const r of byHand) {
        if (people.length === 8) break;
        const name = String(r.fields.name ?? "");
        if (r.fields.applicantId || !`${name} ${String(r.fields.contact ?? "")}`.toLowerCase().includes(term)) continue;
        people.push({ _id: r._id, name, sub: "Candidate", href: `/recruitment/t/pipeline?open=${r._id}`, type: "person" });
      }
    }

    return { briefs: matchedBriefs, tasks: matchedTasks, brands, teams, users, people };
  },
});
