import { getAuthUserId } from "./lib/internalAuth";
import { canViewBrief, canViewTask, mayRecruitFor, recruitAccess, recruitmentBriefView } from "./lib/guards";
import { matches } from "./lib/applicantMatch";
import { livePositions } from "./lib/pipelines";
import { KINDS, metaOf, ranker, searchable, shortDay, snippet, sortHits, words, type Hit, type Kind } from "./lib/searchRank";
import { TRACKERS, TRACKER_KEYS } from "./lib/hrTrackers";
import { positionOfApplicant } from "./recruitment";
import { myInvolvedBrandIds } from "./brands";
import { canViewBrandCalendar } from "./contentCalendar";
import { canSeeMeeting } from "./echo";
import { freelanceTaskInScope } from "./freelancers";
import { visibleBrandIdsForRequests } from "./jsr";
import { hasAccess as hasPettyCash } from "./pettyCash";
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
      if (!(recruiting || t.assigneeId === userId ? await canViewTask(ctx, user, t) : await seeBrief(t.briefId))) continue;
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

/**
 * The search dialog: everything the signed-in person may open that matches what they typed, each with
 * where it lives and where Enter takes them (convex/lib/searchRank.ts Hit). Each kind is checked by the
 * rule its own page uses, and nothing is sent for a page the person cannot open (the route rules in
 * src/app/(dashboard)/layout.tsx and recruitment/layout.tsx). `scope` narrows it to one group of kinds.
 * globalSearch above stays as it was, for a page that has not been updated yet.
 */
export const find = query({
  args: {
    query: v.string(),
    scope: v.optional(v.union(v.literal("all"), v.literal("work"), v.literal("people"), v.literal("recruitment"), v.literal("chat"), v.literal("office"))),
  },
  handler: async (ctx, { query: typed, scope = "all" }): Promise<Hit[]> => {
    const q = typed.trim().slice(0, 100);
    const userId = await getAuthUserId(ctx);
    const user = userId && searchable(q) ? await ctx.db.get(userId) : null;
    if (!userId || !user) return [];
    const match = ranker(q);
    const role = user.role ?? "employee";
    const admin = role === "admin";
    const hr = user.isHR === true;
    const term = q.toLowerCase();
    const wants = (...kinds: Kind[]) => kinds.some((k) => scope === "all" || KINDS[k].scope === scope);
    const found: Hit[] = [];
    const add = (rank: number | null, hit: Omit<Hit, "rank">) => {
      // A Convex value has no undefined fields.
      if (rank !== null) found.push(Object.fromEntries(Object.entries({ ...hit, rank }).filter(([, value]) => value !== undefined)) as Hit);
    };

    // Read once, by whichever kinds need them: staff and brands are tens of rows.
    let staffList: Promise<Doc<"users">[]> | null = null;
    const staff = () => (staffList ??= ctx.db.query("users").collect());
    const nameOf = async (id: string | undefined) => {
      const u = id ? (await staff()).find((p) => p._id === id) : undefined;
      return u ? (u.name ?? u.email ?? "") : "";
    };
    let brandList: Promise<Doc<"brands">[]> | null = null;
    const brandName = async (id: string | undefined) => (id ? ((await (brandList ??= ctx.db.query("brands").collect())).find((b) => b._id === id)?.name ?? "") : "");
    // canViewBrief reads every team, so it is asked once per brief, by briefs and tasks alike.
    const briefOk = new Map<string, Promise<boolean>>();
    const seeBrief = (id: Id<"briefs">) => {
      let ok = briefOk.get(id);
      if (!ok) briefOk.set(id, (ok = canViewBrief(ctx, user, id)));
      return ok;
    };

    const parts: Promise<void>[] = [];

    // Briefs, their discussions, tasks, content calendar posts and deliverables: the same reads and rules as
    // globalSearch (canViewBrief, canViewTask; an employee's own only).
    if (wants("brief", "discussion")) {
      parts.push(
        (async () => {
          const sources: (AsyncIterable<Doc<"briefs">> | Doc<"briefs">[])[] =
            role === "employee"
              ? [
                  (
                    await Promise.all(
                      [...new Set((await ctx.db.query("tasks").withIndex("by_assignee", (r) => r.eq("assigneeId", userId)).collect()).map((t) => t.briefId))].map((id) => ctx.db.get(id))
                    )
                  ).filter((b) => b !== null),
                ]
              : [
                  ctx.db.query("briefs").withSearchIndex("search_title", (s) => s.search("title", q)),
                  ctx.db.query("briefs").withSearchIndex("search_description", (s) => s.search("description", q)),
                ];
          const checked = new Set<string>();
          let shown = 0;
          // ponytail: at most 200 matching briefs checked, 6 shown, as globalSearch.
          scan: for (const source of sources)
            for await (const b of source) {
              if (shown === 6 || checked.size === 200) break scan;
              const rank = match([b.title], [b.description]);
              if (checked.has(b._id) || rank === null) continue;
              checked.add(b._id);
              const view = b.briefType === "recruitment" ? await recruitmentBriefView(ctx, user, b) : "all";
              if (!view || !(await seeBrief(b._id))) continue;
              shown++;
              const brand = await brandName(b.brandId);
              if (wants("brief")) add(rank, { kind: "brief", id: b._id, title: b.title, meta: metaOf(brand, words(b.status)), place: "Briefs", href: `/brief/${b._id}` });
              // Discussions lists the briefs listBriefs gives them, not archived, that they may run (discussions/page.tsx),
              // and never for HR (layout.tsx HR_HIDDEN_ROUTES). Only one with a conversation is offered.
              if (wants("discussion") && !hr && b.status !== "archived" && view === "all") {
                const talked = await ctx.db.query("comments").withIndex("by_parent", (r) => r.eq("parentType", "brief").eq("parentId", b._id)).order("desc").first();
                if (talked) add(rank + 0.5, { kind: "discussion", id: b._id, title: b.title, meta: metaOf(brand, `last ${shortDay(talked.createdAt)}`), place: "Discussions", href: `/discussions?open=${b._id}` });
              }
            }
        })()
      );
    }

    if (wants("task", "calendar", "deliverable")) {
      parts.push(
        (async () => {
          let checked = 0;
          const tasks: { t: Doc<"tasks">; brief: Doc<"briefs">; rank: number }[] = [];
          // ponytail: at most 200 matching tasks checked, 8 kept, as globalSearch.
          for await (const t of ctx.db
            .query("tasks")
            .withSearchIndex("search_title", (s) => (role === "employee" ? s.search("title", q).eq("assigneeId", userId) : s.search("title", q)))) {
            if (tasks.length === 8 || checked === 200) break;
            const rank = match([t.title], [t.description]);
            if (rank === null) continue;
            checked++;
            const brief = await ctx.db.get(t.briefId);
            if (!brief) continue;
            if (await (brief.briefType === "recruitment" || t.assigneeId === userId ? canViewTask(ctx, user, t) : seeBrief(t.briefId))) tasks.push({ t, brief, rank });
          }
          for (const { t, brief, rank } of tasks) {
            const who = await nameOf(t.assigneeId);
            const due = t.deadline ? `due ${shortDay(t.deadline)}` : "";
            // A post on a brand's content calendar opens there, on its month, for whoever may open that calendar.
            if (brief.briefType === "content_calendar" && brief.brandId && t.postDate && !hr && (await canViewBrandCalendar(ctx, userId, brief.brandId))) {
              if (wants("calendar")) {
                add(rank, {
                  kind: "calendar",
                  id: t._id,
                  title: t.title,
                  meta: metaOf(shortDay(t.postDate), t.platform, words(t.status), who),
                  place: `Content Calendar › ${await brandName(brief.brandId)}`,
                  href: `/content-calendar?brand=${brief.brandId}&month=${t.postDate.slice(0, 7)}&open=${t._id}`,
                });
              }
            } else if (wants("task")) {
              add(rank, { kind: "task", id: t._id, title: t.title, meta: metaOf(words(t.status), who, due), place: `Briefs › ${brief.title}`, task: t._id });
            }
            // A task's deliverables: the task panel shows them to whoever may open the task (approvals.listDeliverables by task).
            if (!wants("deliverable")) continue;
            for (const d of await ctx.db.query("deliverables").withIndex("by_task", (r) => r.eq("taskId", t._id)).order("desc").take(3)) {
              const state = d.status === "approved" ? "Approved" : d.status === "rejected" ? "Changes requested" : "Waiting for review";
              add(rank + 0.5, {
                kind: "deliverable",
                id: d._id,
                title: t.title,
                meta: metaOf(state, `sent by ${(await nameOf(d.submittedBy)) || "someone"}`, shortDay(d.submittedAt)),
                place: `Deliverables › ${brief.title}`,
                href: `/deliverables?open=${d._id}&task=${t._id}`,
              });
            }
          }
        })()
      );
    }

    // Brands: any admin opens a brand's page (brands.getBrand); anyone else the brands they work on (my-brands).
    if (wants("brand")) {
      parts.push(
        (async () => {
          const mine = admin ? null : new Set<string>(await myInvolvedBrandIds(ctx, userId));
          for (const b of await (brandList ??= ctx.db.query("brands").collect())) {
            if (mine && !mine.has(b._id)) continue;
            // My Brands shows a brand's name only: its description is matched and shown to admins alone.
            add(match([b.name], admin ? [b.description] : []), {
              kind: "brand",
              id: b._id,
              title: b.name,
              meta: admin ? metaOf(b.onHold && "On hold", b.description && snippet(b.description, q, 60)) : "",
              place: "Brands",
              href: admin ? `/brands/${b._id}` : `/my-brands?open=${b._id}`,
            });
          }
        })()
      );
    }

    // People on staff. Users & Teams and Freelancers are admins' (layout.tsx ADMIN_ONLY_ROUTES; users.listAllUsers,
    // freelancers.getFreelancersOverview); anyone but HR can message any of them (dm.getContacts).
    if (wants("staff", "freelancer", "chat", "team")) {
      parts.push(
        (async () => {
          const everyone = (await staff()).filter((u) => u.role !== "client");
          let managed: Set<Id<"brands">> | null | undefined;
          for (const u of everyone) {
            const name = u.name ?? u.email ?? "Unnamed";
            const rank = match([u.name, u.email], [u.designation]);
            if (rank === null) continue;
            const who = { key: `u:${u._id}`, name };
            const meta = metaOf(u.designation, roleLabel(u), u.email);
            if (admin && wants("staff")) add(rank, { kind: "staff", id: u._id, title: name, meta, place: "Users & Teams", href: `/users?open=${u._id}`, who });
            if (admin && u.isFreelancer === true && u.role === "employee" && wants("freelancer")) {
              if (managed === undefined) {
                managed = user.isSuperAdmin === true ? null : new Set((await ctx.db.query("brandManagers").withIndex("by_manager", (r) => r.eq("managerId", userId)).collect()).map((m) => m.brandId));
              }
              const theirs = managed === null ? [] : await ctx.db.query("tasks").withIndex("by_assignee", (r) => r.eq("assigneeId", u._id)).collect();
              let visible = managed === null;
              for (const t of theirs) if (!visible && freelanceTaskInScope(await ctx.db.get(t.briefId), managed)) visible = true;
              if (visible) add(rank, { kind: "freelancer", id: u._id, title: name, meta, place: "Freelancers", href: `/freelancers?open=${u._id}`, who });
            }
            // Messages lists a name, an email and a role, so only those are matched and shown there.
            if (!hr && u._id !== userId && u.isReviewer !== true && wants("chat")) {
              const byContact = match([u.name, u.email]);
              if (byContact !== null) add(byContact + 0.25, { kind: "chat", id: u._id, title: name, meta: metaOf(u.email, "send a message"), place: "Messages", href: `/messages?to=${u._id}`, who });
            }
          }
          // Teams: on Users & Teams, for admins.
          if (admin && wants("team")) {
            for (const t of await ctx.db.query("teams").collect()) {
              const lead = await nameOf(t.leadId);
              add(match([t.name], [t.description]), { kind: "team", id: t._id, title: t.name, meta: metaOf(lead && `lead ${lead}`, t.description), place: "Users & Teams › Teams", href: `/users?tab=teams&open=${t._id}` });
            }
          }
        })()
      );
    }

    // Direct messages: only conversations they are in (dm.getConversation), never HR's (layout.tsx HR_HIDDEN_ROUTES).
    if (wants("message") && !hr) {
      parts.push(
        (async () => {
          // ponytail: the newest 300 received and 300 sent (sent in the order of the index, which has no time
          // of its own for a sender) are read; older ones are not found. Add a by_sender [senderId, createdAt] index if missed.
          const [got, sent] = await Promise.all([
            ctx.db.query("directMessages").withIndex("by_recipient", (r) => r.eq("recipientId", userId)).order("desc").take(300),
            ctx.db.query("directMessages").withIndex("by_sender_recipient", (r) => r.eq("senderId", userId)).order("desc").take(300),
          ]);
          // A message to yourself is in both lists: once each.
          const hits = [...new Map([...got, ...sent].map((m) => [m._id, m])).values()]
            .filter((m) => match([], [m.content]) !== null)
            .sort((a, b) => b.createdAt - a.createdAt)
            .slice(0, 5);
          for (const m of hits) {
            const other = m.senderId === userId ? m.recipientId : m.senderId;
            const name = (await nameOf(other)) || "Someone";
            add(4, { kind: "message", id: m._id, title: snippet(m.content, q), meta: metaOf(m.senderId === userId ? `you to ${name}` : `from ${name}`, shortDay(m.createdAt)), place: `Messages › ${name}`, href: `/messages?to=${other}&open=${m._id}` });
          }
        })()
      );
    }

    // Meetings Echo took notes in: ones they recorded, were in, or that are filed under a position they hire for
    // (echo.canSeeMeeting, the rule of /meetings?id=).
    if (wants("meeting")) {
      parts.push(
        (async () => {
          const access = await recruitAccess(ctx);
          const jobs = access ? (await ctx.db.query("recruitJobs").collect()).filter((j) => mayRecruitFor(access, j.sourceId)) : [];
          // ponytail: the newest 60 recorded, 60 shared and 10 per position are searched (meeting rows are large:
          // old ones still carry their transcript). A title search index on echoMeetings would lift this.
          const [mine, shared, filed] = await Promise.all([
            ctx.db.query("echoMeetings").withIndex("by_owner_time", (r) => r.eq("ownerId", userId)).order("desc").take(60),
            ctx.db.query("echoMeetingViewers").withIndex("by_user", (r) => r.eq("userId", userId)).order("desc").take(60),
            Promise.all(jobs.map((j) => ctx.db.query("echoMeetings").withIndex("by_recruit_job", (r) => r.eq("recruitJobSourceId", j.sourceId)).order("desc").take(10))),
          ]);
          const sharedRows = (await Promise.all(shared.map((s) => ctx.db.get(s.meetingId)))).filter((m) => m !== null);
          const byId = new Map([...mine, ...sharedRows, ...filed.flat()].map((m) => [m._id, m]));
          const matched = [...byId.values()]
            .map((m) => ({ m, rank: match([m.title], [...m.attendees.map((a) => a.name), ...m.seenNames]) }))
            .filter((x) => x.rank !== null)
            .sort((a, b) => a.rank! - b.rank! || b.m.startedAt - a.m.startedAt)
            .slice(0, 5);
          for (const { m, rank } of matched) {
            if (!(await canSeeMeeting(ctx, m, userId))) continue;
            add(rank, { kind: "meeting", id: m._id, title: m.title, meta: metaOf(shortDay(m.startedAt), await brandName(m.brandId), `${m.attendees.length} people`), place: "Meetings", href: `/meetings?open=${m._id}` });
          }
        })()
      );
    }

    // Meeting minutes: any admin, on the brand's page (meetingMinutes.listByBrand).
    if (wants("mom") && admin) {
      parts.push(
        (async () => {
          // ponytail: the newest 200 minutes are searched.
          for (const m of await ctx.db.query("meetingMinutes").order("desc").take(200)) {
            const brand = await brandName(m.brandId);
            add(match([m.title], m.attendees ?? []), { kind: "mom", id: m._id, title: m.title, meta: metaOf(shortDay(m.meetingDate), m.attendees?.length ? `${m.attendees.length} attendees` : ""), place: `Brands › ${brand} › Minutes`, href: `/brands/${m.brandId}?tab=mom&open=${m._id}` });
          }
        })()
      );
    }

    // Client requests: super admins every brand's, other admins their brands' (jsr.visibleBrandIdsForRequests); not HR's page.
    if (wants("request") && admin && !hr) {
      parts.push(
        (async () => {
          const visible = await visibleBrandIdsForRequests(ctx, userId);
          if (visible !== null && visible.size === 0) return;
          // ponytail: the newest 500 requests are searched.
          for (const r of await ctx.db.query("jsrClientTasks").order("desc").take(500)) {
            if (r.status === "declined" || (visible !== null && !visible.has(r.brandId))) continue;
            const rank = match([r.title], [r.description, r.clientName]);
            if (rank === null) continue;
            // Done ones leave the page unless their task was opened again (jsr.listPendingClientRequests).
            if (r.status === "completed" && (!r.linkedTaskId || (await ctx.db.get(r.linkedTaskId))?.status === "done")) continue;
            add(rank, { kind: "request", id: r._id, title: r.title, meta: metaOf(await brandName(r.brandId), words(r.status), shortDay(r.createdAt)), place: r.status === "on_hold" ? "Client Requests › Held" : "Client Requests", href: `/client-requests?open=${r._id}` });
          }
        })()
      );
    }

    // HR requests: every one for HR (hr.listAll); their own for everyone else (hr.listMine, My Requests).
    if (wants("hrRequest", "myRequest")) {
      parts.push(
        (async () => {
          // ponytail: the newest 500 requests are searched.
          const rows = hr
            ? await ctx.db.query("hrRequests").order("desc").take(500)
            : await ctx.db.query("hrRequests").withIndex("by_user", (r) => r.eq("userId", userId)).collect();
          for (const r of rows) {
            const from = hr ? await nameOf(r.userId) : "";
            const rank = match([r.subject], [r.details, words(r.category), from]);
            if (hr && wants("hrRequest")) add(rank, { kind: "hrRequest", id: r._id, title: r.subject, meta: metaOf(from, words(r.category), words(r.status), shortDay(r.createdAt)), place: "Requests", href: `/hr-requests?open=${r._id}` });
            if (!hr && wants("myRequest")) add(rank, { kind: "myRequest", id: r._id, title: r.subject, meta: metaOf(words(r.category), words(r.status), shortDay(r.createdAt)), place: "My Requests", href: `/my-requests?open=${r._id}` });
          }
        })()
      );
    }

    // Petty cash: super admins and HR (pettyCash.hasAccess).
    if (wants("cash") && hasPettyCash(user)) {
      parts.push(
        (async () => {
          // ponytail: the newest 500 handouts are searched.
          for (const h of await ctx.db.query("disbursements").order("desc").take(500)) {
            add(match([h.recipient, h.purpose], [h.spentOn]), {
              kind: "cash",
              id: h._id,
              title: h.purpose,
              meta: metaOf(h.recipient, rupees(h.amountGiven), shortDay(h.givenDate), h.settled ? "Settled" : "Out"),
              place: "Petty Cash",
              href: `/petty-cash?open=${h._id}`,
            });
          }
        })()
      );
    }

    // Invoices and quotations: super admins (requireSuperAdmin in invoices.listInvoices and quotations.listQuotations).
    if (wants("invoice", "quote") && admin && user.isSuperAdmin === true) {
      parts.push(
        (async () => {
          // ponytail: the newest 500 of each are searched.
          const [invoices, quotes] = await Promise.all([ctx.db.query("invoices").order("desc").take(500), ctx.db.query("quotations").order("desc").take(500)]);
          for (const i of wants("invoice") ? invoices : []) {
            const brand = await brandName(i.brandId);
            add(match([i.invoiceNumber], [brand, i.notes]), { kind: "invoice", id: i._id, title: i.invoiceNumber, meta: metaOf(brand, words(i.status), rupees(i.total), shortDay(i.issueDate)), place: "Invoices", href: `/invoices?open=${i._id}` });
          }
          for (const x of wants("quote") ? quotes : []) {
            const brand = await brandName(x.brandId);
            add(match([x.quoteNumber, x.projectName], [brand]), { kind: "quote", id: x._id, title: `${x.quoteNumber} ${x.projectName}`, meta: metaOf(brand, words(x.status), rupees(x.total)), place: "Invoices › Quotations", href: `/invoices?open=${x._id}` });
          }
        })()
      );
    }

    // Notebook: an admin's own notes (personalNotes.listMine), not the archived ones.
    if (wants("note") && admin) {
      parts.push(
        (async () => {
          // ponytail: the newest 500 of their notes are searched.
          for (const n of await ctx.db.query("personalNotes").withIndex("by_user", (r) => r.eq("userId", userId)).order("desc").take(500)) {
            if (n.archived) continue;
            add(match([n.title], [n.content, ...(n.tags ?? [])]), { kind: "note", id: n._id, title: n.title || snippet(n.content, q, 60), meta: metaOf(shortDay(n.date), await brandName(n.brandId), snippet(n.content, q, 60)), place: "My Notebook", href: `/notebook?open=${n._id}` });
          }
        })()
      );
    }

    // Recruitment, for whoever may work in it (guards.recruitAccess). Someone given a few positions opens only those
    // positions and their applicants (recruitment/layout.tsx forEveryone); everything else there is HR's and super admins'.
    if (wants("candidate", "application", "position", "template")) {
      parts.push(
        (async () => {
          const access = await recruitAccess(ctx);
          if (!access) return;
          const jobs = livePositions(await ctx.db.query("recruitJobs").collect());
          const jobName = (id: number | string | null | undefined) => jobs.find((j) => String(j.sourceId) === String(id))?.name ?? "";

          // Positions they may see (recruitment.listJobs).
          if (wants("position")) {
            for (const j of jobs) {
              if (!mayRecruitFor(access, j.sourceId)) continue;
              const parent = j.parentSourceId != null ? jobName(j.parentSourceId) : "";
              add(match([j.name, String(j.sourceId)], [parent]), { kind: "position", id: String(j.sourceId), title: j.name, meta: metaOf(parent && `under ${parent}`, j.status === "closed" ? "Closed" : "Open"), place: "Recruitment › Positions", href: `/recruitment/${j.sourceId}` });
            }
          }

          // The HR trackers (hrOps.all gives HR and super admins every row): candidates, interviews, assignments,
          // offers, onboarding, hiring rounds, HR tasks, campus connect. A code typed (C-26-494, I-26) is read as a
          // range of the by_tracker index in its own tracker only; anything else reads the trackers.
          // ponytail: a name reads the newest 3,000 rows of each tracker; a row points at its candidate inside
          // `fields`, which no index covers. A flat, indexed candidate column would let a name read only its rows.
          const code = /^[a-z]{1,3}-\d{2}(-\d{0,4})?$/i.test(q) ? q.toUpperCase() : null;
          const codeTracker = code ? TRACKER_KEYS.find((t) => code.startsWith(`${TRACKERS[t].prefix}-`)) : undefined;
          const rowsOf = async (tracker: string): Promise<Doc<"hrRecords">[]> => {
            if (!access.full || (code && tracker !== codeTracker)) return [];
            return await ctx.db
              .query("hrRecords")
              .withIndex("by_tracker", (r) => (code ? r.eq("tracker", tracker).gte("code", code).lt("code", `${code}\uffff`) : r.eq("tracker", tracker)))
              .order("desc")
              .take(3000);
          };
          const [pipeline, rounds] = await Promise.all([rowsOf("pipeline"), rowsOf("rounds")]);
          const field = (r: Doc<"hrRecords">, key: string) => String(r.fields[key] ?? "");
          const candidates = new Map(pipeline.map((r) => [r._id as string, r]));
          const roundRows = new Map(rounds.map((r) => [r._id as string, r]));
          // A row the trackers read did not bring (a code search reads one tracker): read by its id.
          const rowById = async (rows: Map<string, Doc<"hrRecords">>, id: string) => {
            if (!id || rows.has(id)) return rows.get(id);
            const asked = ctx.db.normalizeId("hrRecords", id);
            const row = asked ? await ctx.db.get(asked) : null;
            if (row) rows.set(id, row);
            return row ?? undefined;
          };
          const candidate = (id: string) => rowById(candidates, id);
          const round = (id: string) => rowById(roundRows, id);
          const byApplication = new Map(pipeline.filter((r) => field(r, "applicantId")).map((r) => [field(r, "applicantId"), r]));
          const whoOf = (c: Doc<"hrRecords"> | undefined) => (c ? { key: `c:${c._id}`, name: field(c, "name") } : undefined);
          if (access.full && wants("candidate")) {
            for (const c of pipeline) {
              const rnd = await round(field(c, "reqId"));
              add(match([field(c, "name"), c.code, field(c, "contact")], [field(c, "roleOriginal"), rnd && field(rnd, "role"), jobName(field(c, "job"))]), {
                kind: "candidate",
                id: c._id,
                title: field(c, "name"),
                code: c.code,
                meta: metaOf(rnd ? field(rnd, "role") : jobName(field(c, "job")), field(c, "stage"), field(c, "status")),
                place: "Recruitment › Candidates",
                href: `/recruitment/t/pipeline?open=${c._id}`,
                who: whoOf(c),
              });
            }
            for (const r of rounds) {
              add(match([field(r, "role"), r.code], [jobName(field(r, "job"))]), { kind: "round", id: r._id, title: field(r, "role"), code: r.code, meta: metaOf(field(r, "hiringStatus"), field(r, "openings") && `${field(r, "openings")} openings`), place: "Recruitment › Candidates › Hiring rounds", href: `/recruitment/t/pipeline?open=${r._id}` });
            }
            // A row that is about a candidate is found by the candidate's name or its own code.
            const about = [
              { tracker: "interviews", kind: "interview", place: "Recruitment › Interviews", extra: (r: Doc<"hrRecords">) => [field(r, "round")], meta: async (r: Doc<"hrRecords">) => metaOf(field(r, "round"), shortDay(field(r, "date")), field(r, "time"), field(r, "status"), await nameOf(field(r, "interviewer"))) },
              { tracker: "assignments", kind: "assignment", place: "Recruitment › Assignments", extra: (r: Doc<"hrRecords">) => [field(r, "task")], meta: async (r: Doc<"hrRecords">) => metaOf(field(r, "task"), field(r, "submissionDue") && `due ${shortDay(field(r, "submissionDue"))}`, field(r, "decision")) },
              { tracker: "offers", kind: "offer", place: "Recruitment › Offers", extra: (r: Doc<"hrRecords">) => [field(r, "designation")], meta: async (r: Doc<"hrRecords">) => metaOf(field(r, "stage"), field(r, "plannedJoin") && `joins ${shortDay(field(r, "plannedJoin"))}`) },
              { tracker: "onboarding", kind: "onboarding", place: "Recruitment › Onboarding", extra: () => [], meta: async (r: Doc<"hrRecords">) => metaOf(field(r, "plannedJoining") && `joins ${shortDay(field(r, "plannedJoining"))}`, field(r, "nextAction")) },
            ] as const;
            for (const a of about) {
              for (const r of await rowsOf(a.tracker)) {
                const c = await candidate(field(r, "candidateId"));
                const name = c ? field(c, "name") : "";
                const rank = match([name, r.code], a.extra(r));
                if (rank === null) continue;
                add(rank, { kind: a.kind, id: r._id, title: a.kind === "assignment" ? field(r, "task") : name, code: r.code, meta: await a.meta(r), place: a.place, href: `/recruitment/t/${a.tracker}?open=${r._id}`, who: whoOf(c) });
              }
            }
            for (const r of await rowsOf("projects")) {
              add(match([field(r, "name"), r.code], [field(r, "nextAction")]), { kind: "hrTask", id: r._id, title: field(r, "name"), code: r.code, meta: metaOf(field(r, "stage"), field(r, "nextDue") && `due ${shortDay(field(r, "nextDue"))}`, await nameOf(field(r, "owner"))), place: "Recruitment › HR Office › HR tasks", href: `/recruitment/t/projects?open=${r._id}` });
            }
            for (const r of await rowsOf("campus")) {
              add(match([field(r, "institute"), r.code], [field(r, "city")]), { kind: "campus", id: r._id, title: field(r, "institute"), code: r.code, meta: metaOf(field(r, "city"), field(r, "stage")), place: "Recruitment › HR Office › Campus connect", href: `/recruitment/t/campus?open=${r._id}` });
            }
          }

          // Applications: only in the positions they may see, by the same reads and test as globalSearch.
          if (wants("application")) {
            const at = positionOfApplicant(jobs);
            const pools: (AsyncIterable<Doc<"recruitCandidates">> | Doc<"recruitCandidates">[])[] = [ctx.db.query("recruitCandidates").order("desc")];
            if (!/^\d{3,}$/.test(q.replace(/[\s+()-]/g, ""))) {
              const byEmail = q.includes("@")
                ? (await Promise.all([...new Set([q, term])].map((e) => ctx.db.query("recruitCandidates").withIndex("by_email", (r) => r.eq("email", e)).collect()))).flat()
                : [];
              const byName = await Promise.all(
                (access.full ? [null] : [...access.jobs]).map((job) =>
                  ctx.db
                    .query("recruitCandidates")
                    .withSearchIndex("search_name", (f) => (job === null ? f.search("name", q) : f.search("name", q).eq("jobSourceId", job)))
                    .take(50)
                )
              );
              pools.unshift([...byEmail, ...byName.flat()]);
            }
            const tried = new Set<string>();
            let shown = 0;
            // ponytail: 50 best per name search, then newest first until 6 are found or 400 are tried.
            scan: for (const pool of pools)
              for await (const a of pool) {
                if (shown === 6 || tried.size === 400) break scan;
                if (tried.has(a._id)) continue;
                tried.add(a._id);
                const job = jobs.find((j) => j.sourceId === a.jobSourceId);
                if (!job || !mayRecruitFor(access, a.jobSourceId) || !matches(a, q)) continue;
                shown++;
                const placed = at(a);
                const linked = access.full ? byApplication.get(a._id) : undefined;
                add(match([a.name, a.email], [a.position, job.name]) ?? 4, {
                  kind: "application",
                  id: a._id,
                  title: a.name,
                  meta: metaOf(a.position && a.position !== jobName(placed) ? a.position : "", words(a.stage ?? "applied"), a.createdAt ? `applied ${shortDay(a.createdAt)}` : ""),
                  place: `Recruitment › Positions › ${jobName(placed) || job.name}`,
                  href: `/recruitment/${placed}?highlight=${a._id}`,
                  who: linked ? whoOf(linked) : { key: `e:${a.email.toLowerCase()}`, name: a.name },
                });
              }
          }

          // Email templates: Outreach is HR's and super admins' (recruitNav fullOnly; recruitment.listTemplates).
          if (access.full && wants("template")) {
            for (const t of await ctx.db.query("recruitTemplates").collect()) {
              add(match([t.name], [t.subject]), { kind: "template", id: t._id, title: t.name, meta: metaOf(jobName(t.jobSourceId), t.subject), place: "Recruitment › Outreach › Templates", href: `/recruitment/templates?open=${t._id}` });
            }
          }
        })()
      );
    }

    await Promise.all(parts);
    // At most 8 of a kind, the best first; 60 in all.
    const perKind = new Map<string, number>();
    return sortHits(found)
      .filter((h) => {
        const n = (perKind.get(h.kind) ?? 0) + 1;
        perKind.set(h.kind, n);
        return n <= 8;
      })
      .slice(0, 60);
  },
});

/** Who someone is, as src/lib/roles.ts getDisplayRole says it. */
const roleLabel = (u: Doc<"users">) =>
  u.isSuperAdmin ? "Super Admin" : u.isHR ? "HR" : u.isAccountant ? "Accountant" : u.role === "admin" ? "Brand Manager" : u.isFreelancer ? "Freelancer" : "Employee";

/** Rupees with Indian digit groups, no paise: ₹12,34,567. */
const rupees = (n: number) => `₹${String(Math.round(n)).replace(/(\d)(?=(\d\d)+\d$)/g, "$1,")}`;
