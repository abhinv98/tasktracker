import { getAuthUserId } from "./lib/internalAuth";
import { canViewTask, mayRecruitFor, recruitAccess, recruitmentBriefView } from "./lib/guards";
import { matches } from "./lib/applicantMatch";
import { livePositions } from "./lib/pipelines";
import { positionOfApplicant } from "./recruitment";
import { query } from "./_generated/server";
import { v } from "convex/values";

export const globalSearch = query({
  args: { query: v.string() },
  handler: async (ctx, { query: q }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return { briefs: [], tasks: [], brands: [], teams: [], users: [], people: [] };
    if (!q.trim()) return { briefs: [], tasks: [], brands: [], teams: [], users: [], people: [] };

    const term = q.toLowerCase();
    const user = await ctx.db.get(userId);
    const role = user?.role ?? "employee";

    // Briefs (recruitment ones only for whoever may see them)
    let briefs = await ctx.db.query("briefs").collect();
    const hiring = new Set<string>();
    for (const b of briefs) if (b.briefType === "recruitment") hiring.add(b._id);
    const seen = new Set<string>();
    for (const b of briefs) if (hiring.has(b._id) && user && (await recruitmentBriefView(ctx, user, b))) seen.add(b._id);
    briefs = briefs.filter((b) => !hiring.has(b._id) || seen.has(b._id));
    if (role === "employee") {
      const myTasks = await ctx.db
        .query("tasks")
        .withIndex("by_assignee", (q) => q.eq("assigneeId", userId))
        .collect();
      const briefIds = new Set(myTasks.map((t) => t.briefId));
      briefs = briefs.filter((b) => briefIds.has(b._id));
    }
    const matchedBriefs = briefs
      .filter(
        (b) =>
          b.title.toLowerCase().includes(term) ||
          b.description.toLowerCase().includes(term)
      )
      .slice(0, 5)
      .map((b) => ({ _id: b._id, title: b.title, status: b.status, type: "brief" as const }));

    // Tasks
    let tasks = await ctx.db.query("tasks").collect();
    if (role === "employee") {
      tasks = tasks.filter((t) => t.assigneeId === userId);
    }
    const found = [];
    for (const t of tasks) {
      if (found.length === 5) break;
      if (!t.title.toLowerCase().includes(term)) continue;
      if (hiring.has(t.briefId) && !(user && (await canViewTask(ctx, user, t)))) continue;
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
      for (const a of await ctx.db.query("recruitCandidates").order("desc").collect()) {
        if (people.length === 5) break;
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
