"use client";

import { useState, useEffect, useRef, useMemo } from "react";
import { useConvex, useQuery } from "convex/react";
import { useRouter } from "next/navigation";
import { api } from "@/convex/_generated/api";
import {
  Search,
  FileText,
  CheckSquare,
  Tag,
  Users,
  UserCircle,
  UserSearch,
  UserRound,
  UserCog,
  UserCheck,
  X,
  CornerDownLeft,
  CalendarClock,
  CalendarRange,
  ClipboardCheck,
  FileSignature,
  Inbox,
  Layers,
  Briefcase,
  ListChecks,
  GraduationCap,
  Mail,
  MessageSquare,
  MessageCircle,
  FileCheck,
  AudioLines,
  NotebookText,
  NotebookPen,
  LifeBuoy,
  Send,
  Wallet,
  Receipt,
  FileSpreadsheet,
  History,
  CircleAlert,
  type LucideIcon,
} from "lucide-react";
import { NAV_COMMANDS } from "@/lib/commands";
import { isReviewerRoute } from "@/lib/reviewer";
import { KINDS, SCOPES, groupHits, marks, rankOf, searchable, words, type Hit, type Kind, type Scope } from "@/convex/lib/searchRank";
import { Skeleton } from "@/components/ui/Skeleton";
import { TaskDetailFromLink } from "@/components/ui/TaskDetailModal";
import { navStarting } from "./NavProgress";

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
}

/** A row of the dialog: a page to go to, or a result from the server. */
/** `label`, under a person's name, is what the row is there ("Candidate C-26-494"); `title` stays the thing's own name. */
type Row = Omit<Hit, "kind"> & { kind: Kind | "page"; icon: LucideIcon; label?: string };
type Section = { key: string; title: string; person?: boolean; rows: Row[] };
/** A result remembered after it was opened, to offer again before anything is typed. Only where it is and
 *  what it is called: never its context line. */
type Recent = Omit<Hit, "rank" | "who" | "meta">;

const KIND_ICONS: Record<Kind, LucideIcon> = {
  candidate: UserSearch,
  interview: CalendarClock,
  assignment: ClipboardCheck,
  offer: FileSignature,
  onboarding: UserCheck,
  application: Inbox,
  round: Layers,
  position: Briefcase,
  hrTask: ListChecks,
  campus: GraduationCap,
  template: Mail,
  staff: UserCircle,
  freelancer: UserCog,
  chat: MessageSquare,
  team: Users,
  brief: FileText,
  task: CheckSquare,
  calendar: CalendarRange,
  deliverable: FileCheck,
  request: Inbox,
  brand: Tag,
  discussion: MessageCircle,
  message: MessageSquare,
  meeting: AudioLines,
  mom: NotebookText,
  hrRequest: LifeBuoy,
  myRequest: Send,
  cash: Wallet,
  invoice: Receipt,
  quote: FileSpreadsheet,
  note: NotebookPen,
};

/** Trivial subsequence match, so "cdr" finds "Client Requests". */
function fuzzy(haystack: string, needle: string): boolean {
  const h = haystack.toLowerCase();
  const n = needle.toLowerCase();
  let i = 0;
  for (const ch of h) if (ch === n[i]) i++;
  return i === n.length;
}

/** The text, with what was typed marked in it. */
function Marked({ text, q }: { text: string; q: string }) {
  return (
    <>
      {marks(text, q).map((p, i) =>
        p.hit ? (
          <mark key={i} className="rounded-[2px] bg-[var(--accent-admin-dim)] text-inherit">
            {p.text}
          </mark>
        ) : (
          p.text
        )
      )}
    </>
  );
}

const RECENT = "search-recent:";
const recentKey = (userId: string) => `${RECENT}${userId}`;
/** Kinds whose very title is private (a message's words, money, an HR request): never kept in the browser. */
const UNREMEMBERED = new Set<string>(["message", "cash", "hrRequest", "myRequest"]);
function readRecent(userId: string): Recent[] {
  try {
    const list = JSON.parse(localStorage.getItem(recentKey(userId)) ?? "[]");
    return Array.isArray(list)
      ? list
          .filter((r) => r && r.kind in KINDS && !UNREMEMBERED.has(r.kind) && (r.href || r.task))
          .map(({ kind, id, title, code, place, href, task }) => ({ kind, id, title, code, place, href, task }))
          .slice(0, 5)
      : [];
  } catch {
    return [];
  }
}
function remember(userId: string, row: Row) {
  if (row.kind === "page" || UNREMEMBERED.has(row.kind)) return;
  const { kind, id, title, code, place, href, task } = row;
  const next = [{ kind, id, title, code, place, href, task }, ...readRecent(userId).filter((r) => !(r.kind === kind && r.id === id))];
  try {
    localStorage.setItem(recentKey(userId), JSON.stringify(next.slice(0, 5)));
  } catch {
    // A full or blocked store only loses the list of recent items.
  }
}

/** Forget every signed-in person's recent results in this browser: on signing out. */
export function forgetRecentSearches() {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith(RECENT)) localStorage.removeItem(key);
  } catch {
    // Nothing to forget where storage is blocked.
  }
}

/** The server has no `find` yet (its backend is older than this page): globalSearch is asked instead for the
 *  rest of this visit. Any other failure is shown as one. */
let oldServer = false;

type OldAnswer = typeof api.search.globalSearch._returnType;
/** What search.globalSearch (the server's search before `find`) answers, as results: used until `find` is deployed. */
function fromGlobalSearch(r: OldAnswer, q: string, scope: Scope): Hit[] {
  const wants = (k: Kind) => scope === "all" || KINDS[k].scope === scope;
  const rank = (t: string) => rankOf(q, [t]) ?? 4;
  return [
    ...(wants("brief") ? r.briefs.map((b) => ({ kind: "brief" as const, id: b._id, title: b.title, meta: words(b.status), place: "Briefs", href: `/brief/${b._id}`, rank: rank(b.title) })) : []),
    ...(wants("task") ? r.tasks.map((t) => ({ kind: "task" as const, id: t._id, title: t.title, meta: words(t.status), place: "Briefs", task: t._id, rank: rank(t.title) })) : []),
    ...(wants("brand") ? r.brands.map((b) => ({ kind: "brand" as const, id: b._id, title: b.name, meta: "", place: "Brands", href: `/brands/${b._id}`, rank: rank(b.name) })) : []),
    ...(wants("team") ? r.teams.map((t) => ({ kind: "team" as const, id: t._id, title: t.name, meta: "", place: "Users & Teams › Teams", href: "/users?tab=teams", rank: rank(t.name) })) : []),
    ...(wants("staff") ? r.users.map((u) => ({ kind: "staff" as const, id: u._id, title: u.name, meta: words(u.role), place: "Users & Teams", href: "/users", rank: rank(u.name) })) : []),
    ...(wants("candidate")
      ? r.people.map((p) => {
          const candidate = p.href.startsWith("/recruitment/t/pipeline");
          return { kind: candidate ? ("candidate" as const) : ("application" as const), id: p._id, title: p.name, meta: p.sub, place: candidate ? "Recruitment › Candidates" : `Recruitment › Positions › ${p.sub}`, href: p.href, rank: rank(p.name) };
        })
      : []),
  ];
}

/**
 * The search dialog (⌘K, or the search field at the top): pages, and everything the server finds that the
 * signed-in person may open (convex/search.ts find), each saying where it lives. Enter takes you there; a task
 * opens its panel over the page you are on.
 */
export function CommandPalette({ isOpen, onClose }: CommandPaletteProps) {
  const [openTaskId, setOpenTaskId] = useState<string | null>(null);
  return (
    <>
      {/* Mounted only while open, so every opening starts empty. */}
      {isOpen && <SearchDialog onClose={onClose} onOpenTask={setOpenTaskId} />}
      {/* A task from a result or from the remembered list: opened only once the server confirms it. */}
      {openTaskId && <TaskDetailFromLink taskId={openTaskId} onClose={() => setOpenTaskId(null)} />}
    </>
  );
}

function SearchDialog({ onClose, onOpenTask }: { onClose: () => void; onOpenTask: (taskId: string) => void }) {
  const router = useRouter();
  const convex = useConvex();
  const user = useQuery(api.users.getCurrentUser);
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<Scope>("all");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [retry, setRetry] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  // Enter pressed before the answer for what was typed came: it opens the first result once it does.
  const enterQueued = useRef(false);

  // The server is asked once typing pauses, not on every key; the box itself stays instant.
  const [asked, setAsked] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setAsked(query.trim()), 250);
    return () => clearTimeout(t);
  }, [query]);

  const typed = query.trim();
  const askServer = searchable(asked) && scope !== "pages";
  const key = `${scope}\n${asked}\n${retry}`;
  const [answer, setAnswer] = useState<{ key: string; hits: Hit[]; error: boolean } | null>(null);
  useEffect(() => {
    if (!askServer) return;
    let live = true;
    const ask = async (): Promise<Hit[]> => {
      if (!oldServer) {
        try {
          return await convex.query(api.search.find, { query: asked, scope: scope as Exclude<Scope, "pages"> });
        } catch (e) {
          // Only a backend without `find` falls back; anything else is this search failing.
          if (!/could not find public function/i.test(String(e))) throw e;
          oldServer = true;
        }
      }
      return fromGlobalSearch(await convex.query(api.search.globalSearch, { query: asked }), asked, scope);
    };
    ask().then(
      (hits) => live && setAnswer({ key, hits, error: false }),
      () => live && setAnswer({ key, hits: [], error: true })
    );
    return () => {
      live = false;
    };
    // `key` is asked, scope and retry together.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, askServer, convex]);

  // The answer for exactly what is typed is in. Until then the last list stays, so nothing jumps.
  const fresh = answer?.key === key && typed === asked;
  const searching = scope !== "pages" && searchable(typed) && !fresh;
  const hits = scope !== "pages" && searchable(typed) ? (answer?.hits ?? null) : null;

  // Pages the current user is actually allowed to reach: an empty list is better than one that offers a page
  // and then bounces you off it.
  const commands = useMemo(() => {
    if (!user) return [];
    if (user.isReviewer === true) return NAV_COMMANDS.filter((c) => isReviewerRoute(c.href));
    return NAV_COMMANDS.filter((c) => c.visible(user));
  }, [user]);
  const canRecruit = !!user && (user.isHR === true || user.isSuperAdmin === true || !!user.recruitJobs?.length);
  const scopes = SCOPES.filter((s) => (user?.isReviewer === true ? s.key === "all" || s.key === "pages" : s.key !== "recruitment" || canRecruit));
  const recent = useMemo(() => (user ? readRecent(user._id) : []), [user]);

  const sections: Section[] = useMemo(() => {
    // Pages are matched against what the server was asked, so they change together with the results, not on every key.
    const q = (searchable(typed) && scope !== "pages" && searchable(asked) ? asked : typed).toLowerCase();
    const pages: Row[] = commands
      .map((c) => ({ c, rank: q ? (rankOf(q, [c.label], [...c.keywords, c.hint]) ?? (q.length <= 5 && !q.includes(" ") && fuzzy(c.label, q) ? 5 : null)) : 0 }))
      .filter((x): x is { c: (typeof commands)[number]; rank: number } => x.rank !== null)
      .sort((a, b) => a.rank - b.rank)
      .map(({ c, rank }) => ({ kind: "page", id: c.href, title: c.label, meta: c.hint ?? "", place: "Page", href: c.href, icon: c.icon, rank }));
    if (!typed) {
      return [
        ...(recent.length && scope !== "pages" ? [{ key: "recent", title: "Recent", rows: recent.map((r) => ({ ...r, meta: "", rank: 0, icon: KIND_ICONS[r.kind] ?? History })) }] : []),
        { key: "pages", title: "Go to", rows: pages.slice(0, scope === "pages" ? 40 : 12) },
      ];
    }
    const out: Section[] = [];
    if ((scope === "all" || scope === "pages") && pages.length) out.push({ key: "pages", title: "Pages", rows: pages.slice(0, scope === "pages" ? 40 : 4) });
    for (const g of groupHits(hits ?? [])) {
      out.push({
        key: g.key,
        title: g.title,
        person: g.person,
        rows: g.hits.map((h) => {
          const row: Row = { ...h, icon: KIND_ICONS[h.kind] };
          // Under a person's name each row says what it is there: their candidate panel, an interview, staff.
          if (!g.person) return row;
          const what = `${KINDS[h.kind].one}${h.code ? ` ${h.code}` : ""}`;
          return { ...row, label: what, meta: [h.title !== g.title ? h.title : "", h.meta].filter(Boolean).join(" · ") };
        }),
      });
    }
    return out;
  }, [typed, asked, commands, recent, scope, hits]);
  const rows = sections.flatMap((s) => s.rows);
  const selected = Math.min(selectedIndex, Math.max(rows.length - 1, 0));

  // Keep the highlighted row in view when arrowing past the fold.
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${selected}"]`)?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  function run(row: Row) {
    if (user) remember(user._id, row);
    onClose();
    if (row.task) onOpenTask(row.task);
    else if (row.href) {
      navStarting(row.href);
      router.push(row.href);
    }
  }

  // An Enter that was waiting for the answer.
  useEffect(() => {
    if (!enterQueued.current || searching) return;
    enterQueued.current = false;
    if (rows[selected]) run(rows[selected]);
  });

  function moveScope(by: number) {
    const at = scopes.findIndex((s) => s.key === scope);
    setScope(scopes[(at + by + scopes.length) % scopes.length].key);
    setSelectedIndex(0);
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIndex((selected + 1) % Math.max(rows.length, 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex((selected - 1 + rows.length) % Math.max(rows.length, 1));
    } else if (e.key === "Tab") {
      e.preventDefault();
      moveScope(e.shiftKey ? -1 : 1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (searching) enterQueued.current = true;
      else if (rows[selected]) run(rows[selected]);
    } else if (e.key === "Escape") {
      onClose();
    }
  }

  const scopeLabel = scopes.find((s) => s.key === scope)?.label ?? "All";
  const failed = fresh && answer?.error === true;
  const nothing = searchable(typed) && rows.length === 0 && !searching && !failed && (fresh || scope === "pages");
  let index = -1;

  return (
    <>
      <div className="fixed inset-0 bg-black/30 z-50" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Search"
        className="animate-scaleIn fixed top-[12%] left-1/2 -translate-x-1/2 z-50 w-[92vw] max-w-[640px] bg-white rounded-xl shadow-2xl border border-[var(--border)] overflow-hidden"
      >
        <div className="flex items-center gap-3 pl-4 pr-1 h-11 border-b border-[var(--border-subtle)]">
          <Search className="h-4 w-4 text-[var(--text-muted)] shrink-0" />
          <input
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={handleKeyDown}
            placeholder="Search a name, title, email or code, or go to a page…"
            aria-label="Search"
            // The dialog itself shows where you are typing; the app-wide focus outline is not drawn on this field.
            style={{ outline: "none" }}
            className="flex-1 bg-transparent text-[15px] text-[var(--text-primary)] placeholder:text-[var(--text-disabled)] focus:outline-none"
          />
          <button
            onClick={onClose}
            aria-label="Close search"
            className="shrink-0 inline-flex items-center justify-center h-control w-control rounded-control text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* What to search in. Tab moves to the next. */}
        <div className="flex items-center gap-1.5 overflow-x-auto px-3 py-2 border-b border-[var(--border-subtle)] [scrollbar-width:none]">
          {scopes.map((s) => (
            <button
              key={s.key}
              tabIndex={-1}
              aria-pressed={scope === s.key}
              onClick={() => {
                setScope(s.key);
                setSelectedIndex(0);
              }}
              className={`shrink-0 h-6 rounded-full px-2.5 text-[12px] font-medium transition-colors ${
                scope === s.key
                  ? "bg-[var(--text-primary)] text-white"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              {s.label}
            </button>
          ))}
          <span role="status" aria-live="polite" className={`ml-auto shrink-0 pl-2 text-[11px] text-[var(--text-muted)] ${searching && hits ? "" : "sr-only"}`}>
            {searching ? "Searching…" : ""}
          </span>
        </div>

        <div ref={listRef} className="max-h-[420px] overflow-y-auto" role="listbox" aria-label="Results">
          {failed ? (
            <div className="px-4 py-8 text-center">
              <CircleAlert className="mx-auto h-5 w-5 text-[var(--text-muted)]" />
              <p className="mt-2 text-[13px] text-[var(--text-secondary)]">The search could not be finished.</p>
              <button onClick={() => setRetry((n) => n + 1)} className="mt-2 text-[12px] font-medium text-[var(--accent-admin-text)] hover:underline underline-offset-2">
                Try again
              </button>
            </div>
          ) : nothing ? (
            <div className="px-4 py-8 text-center">
              <p className="text-[13px] text-[var(--text-secondary)]">
                No results for “{typed}”{scope !== "all" ? ` in ${scopeLabel}` : ""}
              </p>
              <p className="text-[12px] text-[var(--text-muted)] mt-1">
                Try a name, a title, an email, or a code such as C-26-494 or I-26-017.
              </p>
              {scope !== "all" && (
                <button onClick={() => setScope("all")} className="mt-2 text-[12px] font-medium text-[var(--accent-admin-text)] hover:underline underline-offset-2">
                  Search everything
                </button>
              )}
            </div>
          ) : (
            <div className={`py-1 transition-opacity ${searching && hits ? "opacity-70" : ""}`}>
              {sections.map((s) => (
                <div key={s.key}>
                  <div className="flex items-center gap-1.5 px-4 pt-2.5 pb-1 text-[12px] font-medium text-[var(--text-muted)]">
                    {s.person && <UserRound className="h-3.5 w-3.5" aria-hidden />}
                    <span className={s.person ? "text-[var(--text-primary)]" : ""}>{s.person ? <Marked text={s.title} q={typed} /> : s.title}</span>
                    {s.person && <span>· in {s.rows.length} places</span>}
                  </div>
                  {s.rows.map((row) => {
                    const i = ++index;
                    const Icon = row.icon;
                    const active = i === selected;
                    return (
                      <button
                        key={`${row.kind}-${row.id}`}
                        data-index={i}
                        role="option"
                        aria-selected={active}
                        onMouseMove={() => i !== selected && setSelectedIndex(i)}
                        onClick={() => run(row)}
                        className={`flex items-center gap-3 w-full px-4 py-2 text-left transition-colors ${active ? "bg-[var(--bg-hover)]" : ""}`}
                      >
                        <Icon className={`h-4 w-4 shrink-0 ${active ? "text-[var(--text-primary)]" : "text-[var(--text-muted)]"}`} />
                        <div className="flex-1 min-w-0">
                          <p className="flex items-baseline gap-2 text-[13px] font-medium text-[var(--text-primary)]">
                            <span className="truncate">
                              <Marked text={row.label ?? row.title} q={typed} />
                            </span>
                            {row.code && !row.label && (
                              <span className="shrink-0 font-mono text-[11px] font-normal text-[var(--text-muted)]">
                                <Marked text={row.code} q={typed} />
                              </span>
                            )}
                          </p>
                          {row.meta && (
                            <p className="truncate text-[12px] text-[var(--text-muted)]">
                              <Marked text={row.meta} q={typed} />
                            </p>
                          )}
                        </div>
                        {/* Where it lives. */}
                        <span className="shrink-0 max-w-[40%] truncate text-[11px] text-[var(--text-muted)]" title={row.place}>
                          {row.place}
                        </span>
                        <CornerDownLeft className={`h-3 w-3 shrink-0 text-[var(--text-muted)] ${active ? "" : "invisible"}`} />
                      </button>
                    );
                  })}
                </div>
              ))}
              {/* Asked, nothing back yet: rows shaped like the results that are coming. */}
              {searching && !hits && (
                <div aria-hidden>
                  <div className="px-4 pt-2.5 pb-1">
                    <Skeleton className="h-[11px] w-[70px]" />
                  </div>
                  {[62, 48, 55, 40].map((w) => (
                    <div key={w} className="flex items-center gap-3 px-4 py-2">
                      <Skeleton className="h-4 w-4 rounded" />
                      <div className="flex-1 min-w-0">
                        <Skeleton className="h-[13px]" style={{ width: `${w}%` }} />
                        <Skeleton className="mt-1.5 h-[11px]" style={{ width: `${w + 20}%` }} />
                      </div>
                      <Skeleton className="h-[11px] w-[90px]" />
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center gap-3 px-4 py-2 border-t border-[var(--border-subtle)] bg-[var(--bg-primary)] text-[11px] text-[var(--text-muted)]">
          <span>
            <kbd className="px-1 py-0.5 rounded bg-white border border-[var(--border)]">↑↓</kbd> Navigate
          </span>
          <span>
            <kbd className="px-1 py-0.5 rounded bg-white border border-[var(--border)]">↵</kbd> Open
          </span>
          <span>
            <kbd className="px-1 py-0.5 rounded bg-white border border-[var(--border)]">Tab</kbd> Narrow to {scopes[(scopes.findIndex((s) => s.key === scope) + 1) % scopes.length]?.label}
          </span>
          <span className="ml-auto">
            <kbd className="px-1 py-0.5 rounded bg-white border border-[var(--border)]">esc</kbd> Close
          </span>
        </div>
      </div>
    </>
  );
}
