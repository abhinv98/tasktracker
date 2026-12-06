// The search dialog's rules, shared by the server (convex/search.ts find) and the dialog
// (src/components/layout/CommandPalette.tsx): what kinds of thing it finds, how a match is
// ranked, and which part of a result to mark as what was typed.

/** What the dialog can be narrowed to. "pages" is the dialog's own list and asks the server nothing. */
export const SCOPES = [
  { key: "all", label: "All" },
  { key: "pages", label: "Pages" },
  { key: "work", label: "Work" },
  { key: "people", label: "People" },
  { key: "recruitment", label: "Recruitment" },
  { key: "chat", label: "Chats & meetings" },
  { key: "office", label: "Office" },
] as const;
export type Scope = (typeof SCOPES)[number]["key"];

/** Every kind of result, in the order its group is listed when two groups match equally well. */
export const KINDS = {
  candidate: { label: "Candidates", one: "Candidate", scope: "recruitment" },
  interview: { label: "Interviews", one: "Interview", scope: "recruitment" },
  assignment: { label: "Assignments", one: "Assignment", scope: "recruitment" },
  offer: { label: "Offers", one: "Offer", scope: "recruitment" },
  onboarding: { label: "Onboarding", one: "Onboarding", scope: "recruitment" },
  application: { label: "Applications", one: "Application", scope: "recruitment" },
  round: { label: "Hiring rounds", one: "Hiring round", scope: "recruitment" },
  position: { label: "Positions", one: "Position", scope: "recruitment" },
  hrTask: { label: "HR tasks", one: "HR task", scope: "recruitment" },
  campus: { label: "Campus connect", one: "Institute", scope: "recruitment" },
  template: { label: "Email templates", one: "Email template", scope: "recruitment" },
  staff: { label: "Staff", one: "Staff", scope: "people" },
  freelancer: { label: "Freelancers", one: "Freelancer", scope: "people" },
  chat: { label: "Chats", one: "Chat", scope: "people" },
  team: { label: "Teams", one: "Team", scope: "people" },
  brief: { label: "Briefs", one: "Brief", scope: "work" },
  task: { label: "Tasks", one: "Task", scope: "work" },
  calendar: { label: "Content calendar", one: "Calendar post", scope: "work" },
  deliverable: { label: "Deliverables", one: "Deliverable", scope: "work" },
  request: { label: "Client requests", one: "Client request", scope: "work" },
  brand: { label: "Brands", one: "Brand", scope: "work" },
  discussion: { label: "Discussions", one: "Discussion", scope: "chat" },
  message: { label: "Messages", one: "Message", scope: "chat" },
  meeting: { label: "Meetings", one: "Meeting", scope: "chat" },
  mom: { label: "Meeting minutes", one: "Minutes", scope: "chat" },
  hrRequest: { label: "HR requests", one: "HR request", scope: "office" },
  myRequest: { label: "My requests", one: "My request", scope: "office" },
  cash: { label: "Petty cash", one: "Cash handout", scope: "office" },
  invoice: { label: "Invoices", one: "Invoice", scope: "office" },
  quote: { label: "Quotations", one: "Quotation", scope: "office" },
  note: { label: "Notebook", one: "Note", scope: "office" },
} as const;
export type Kind = keyof typeof KINDS;
export const KIND_ORDER = Object.keys(KINDS) as Kind[];

/** One result. `place` is where it lives, as someone would find it by hand; `meta` tells two alike apart.
 *  Enter goes to `href`, or opens the task panel for `task` over the page you are on. Rows with the same
 *  `who` are one person seen in several places. */
export type Hit = {
  kind: Kind;
  id: string;
  title: string;
  code?: string;
  meta: string;
  place: string;
  href?: string;
  task?: string;
  rank: number;
  who?: { key: string; name: string };
};

const norm = (t: string) => t.toLowerCase().replace(/\s+/g, " ").trim();
const escape = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * How well what was typed matches, lower is better: 0 the whole of a name, code or email; 1 the start of
 * one; 2 the start of a word in one; 3 inside one; 4 every word typed somewhere in the names or the rest
 * (a description, a context line). null: not a match.
 */
export function rankOf(q: string, names: (string | null | undefined)[], rest: (string | null | undefined)[] = []): number | null {
  return ranker(q)(names, rest);
}

/** rankOf for one search, its pattern built once: the server ranks thousands of rows against the same text. */
export function ranker(q: string) {
  const s = norm(q);
  const wordStart = new RegExp(`(^|[^a-z0-9])${escape(s)}`);
  const typedWords = s.split(" ");
  return (names: (string | null | undefined)[], rest: (string | null | undefined)[] = []): number | null => {
    if (!s) return null;
    const ns = names.filter((n): n is string => !!n).map(norm);
    let best: number | null = null;
    for (const n of ns) {
      const r = n === s ? 0 : n.startsWith(s) ? 1 : wordStart.test(n) ? 2 : n.includes(s) ? 3 : null;
      if (r !== null && (best === null || r < best)) best = r;
    }
    if (best !== null) return best;
    const all = [...ns, ...rest.filter((n): n is string => !!n).map(norm)].join(" ");
    return typedWords.every((w) => all.includes(w)) ? 4 : null;
  };
}

/** Worth asking the server: at least one word of two letters or more. A lone letter matches nearly every row. */
export const searchable = (q: string) => q.split(/\s+/).some((w) => w.length >= 2);

/** A text cut into pieces, the pieces that are what was typed marked: the whole phrase wherever it
 *  appears, or failing that each word typed. */
export function marks(text: string, q: string): { text: string; hit: boolean }[] {
  const lower = text.toLowerCase();
  const find = (needle: string) => {
    const out: [number, number][] = [];
    if (!needle) return out;
    for (let i = lower.indexOf(needle); i !== -1; i = lower.indexOf(needle, i + needle.length)) out.push([i, i + needle.length]);
    return out;
  };
  const s = norm(q);
  let spans = find(s);
  if (spans.length === 0) spans = s.split(" ").flatMap(find);
  if (spans.length === 0) return [{ text, hit: false }];
  spans.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [a, b] of spans) {
    const last = merged[merged.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  const pieces: { text: string; hit: boolean }[] = [];
  let at = 0;
  for (const [a, b] of merged) {
    if (a > at) pieces.push({ text: text.slice(at, a), hit: false });
    pieces.push({ text: text.slice(a, b), hit: true });
    at = b;
  }
  if (at < text.length) pieces.push({ text: text.slice(at), hit: false });
  return pieces;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "3 Dec" for a moment (India time) or a "YYYY-MM-DD" day; "" for nothing. */
export function shortDay(when: number | string | null | undefined): string {
  if (when == null || when === "") return "";
  const day = typeof when === "number" ? new Date(when + 330 * 60_000).toISOString().slice(0, 10) : when;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(day);
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]}` : "";
}

/** A context line from its parts, leaving out the empty ones and any said twice. */
export const metaOf = (...parts: (string | null | undefined | false)[]) => [...new Set(parts.filter(Boolean))].join(" · ");

/** A stored value such as "in-progress" or "pending_review" as words: "In progress". */
export const words = (value: string | null | undefined) => {
  const t = (value ?? "").replace(/[-_]+/g, " ").trim();
  return t ? t[0].toUpperCase() + t.slice(1) : "";
};

/** The part of a long text (a message, a note) around the first word typed, on one line. */
export function snippet(text: string, q: string, width = 90): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= width) return flat;
  const at = flat.toLowerCase().indexOf(norm(q).split(" ")[0]);
  const start = Math.max(0, Math.min(at - 25, flat.length - width));
  return `${start > 0 ? "…" : ""}${flat.slice(start, start + width).trim()}${start + width < flat.length ? "…" : ""}`;
}

/** The order results are listed in: best match first, then by kind, then as the server sent them. */
export function sortHits<T extends Pick<Hit, "rank" | "kind">>(hits: T[]): T[] {
  return hits
    .map((h, i) => ({ h, i }))
    .sort((a, b) => a.h.rank - b.h.rank || KIND_ORDER.indexOf(a.h.kind) - KIND_ORDER.indexOf(b.h.kind) || a.i - b.i)
    .map(({ h }) => h);
}

export type Group<T> = { key: string; title: string; person: boolean; hits: T[] };

/**
 * Results in groups: one person found in two or more places is one group under their name, with a row for
 * each place, most useful first (their candidate panel before their raw application, their staff entry
 * first); everything else is grouped by kind. Groups come in the order of their best row.
 */
export function groupHits<T extends Pick<Hit, "rank" | "kind" | "who">>(hits: T[]): Group<T>[] {
  const sorted = sortHits(hits);
  const people = new Map<string, T[]>();
  for (const h of sorted) if (h.who) people.set(h.who.key, [...(people.get(h.who.key) ?? []), h]);
  const groups = new Map<string, Group<T>>();
  for (const h of sorted) {
    const mine = h.who ? people.get(h.who.key)! : null;
    const key = mine && mine.length > 1 ? `who:${h.who!.key}` : `kind:${h.kind}`;
    if (!groups.has(key)) {
      groups.set(
        key,
        mine && mine.length > 1
          ? { key, title: h.who!.name, person: true, hits: [...mine].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)) }
          : { key, title: KINDS[h.kind].label, person: false, hits: [] }
      );
    }
    const g = groups.get(key)!;
    if (!g.person) g.hits.push(h);
  }
  return [...groups.values()];
}
