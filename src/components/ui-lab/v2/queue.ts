// Version 2, "Triage desk": everything that needs this person, merged into one
// list ordered by urgency. Pure functions with no runtime imports, so the
// ordering can be checked on its own.

/** How soon a thing needs you; the queue reads top to bottom in this order. */
export const BANDS = ["now", "late", "today", "waiting", "sort", "later", "week"] as const;
export type Band = (typeof BANDS)[number];

export const BAND_LABEL: Record<Band, string> = {
  now: "On now",
  late: "Late",
  today: "Due today",
  waiting: "Waiting on you",
  sort: "To sort out",
  later: "Coming up",
  week: "Later this week",
};

// Input rows, typed by the fields read here (the hooks' rows have more).
export type OverdueAlert = {
  _id: string;
  title: string;
  deadline: number;
  briefTitle: string;
  briefId: string;
  brandId?: string | null;
  briefType: string | null;
  assigneeName: string;
  deadlineExtended: boolean;
  overdueContacted: boolean;
  alertType: "overdue" | "unassigned";
};
export type MyOverdue = {
  _id: string;
  title: string;
  deadline: number;
  briefTitle: string;
  briefId: string;
  managerName: string;
  overdueContacted: boolean;
  overdueContactDenied: boolean;
  /** Contacted, by the server or in this session. */
  contacted: boolean;
};
export type ActionNeeded = {
  _id: string;
  title: string;
  briefId: string;
  briefTitle: string;
  brandName: string;
  brandId: string | null;
  briefType?: string | null;
  category: string;
};
export type ClientRequest = {
  _id: string;
  title: string;
  brandName: string;
  brandColor: string;
  createdAt: number;
  description?: string;
  assigneeName: string | null;
  viaPortal: boolean;
};
export type OwnTask = {
  _id: string;
  title: string;
  status: string;
  deadline?: number;
  briefName?: string;
  briefStatus?: string;
  brandName?: string | null;
  brandColor?: string | null;
  parentTaskTitle?: string | null;
  deadlineExtended?: boolean;
};
export type Meeting = { id: string; title: string; start: number; end: number; joinUrl: string | null; people: number };
export type Interview = {
  _id: string;
  candidate: string;
  role: string;
  round: string;
  mode: string;
  date: string;
  time: string;
  status: string;
  feedbackDue: string;
  meetLink: string;
  resume: string;
  currentCtc?: string;
  expectedCtc?: string;
  /** Worked out by the caller, as MyInterviews does. */
  start: number | null;
  over: boolean;
  soon: boolean;
  late: boolean;
  canJoin: boolean;
  ask: boolean;
};
export type EchoItem = { _id: string; task: string; dueDate?: string; meetingId: string; meetingTitle: string; brandId?: string };
export type Verdicts = { pendingClient: number; approved: number; changesRequested: number; denied: number };

type Base = {
  key: string;
  band: Band;
  /** Order inside its band: smaller first. */
  rank: number;
  title: string;
  /** Line two: whose it is and where it sits, in the trade's words. */
  who: string;
  /** The right-hand slot: how late, when, or how many. */
  when: string;
  tone: "late" | "soon" | "plain";
  /** A moment on today's line (a deadline or a start), and an end for a call. */
  at?: number;
  end?: number;
  /** Where Enter takes you; null when the item opens in place (a task's own window). */
  href: string | null;
  external?: boolean;
  swatch?: string | null;
};

export type QItem = Base &
  (
    | { kind: "my-overdue"; row: MyOverdue }
    | { kind: "overdue"; row: OverdueAlert }
    | { kind: "unassigned"; row: OverdueAlert }
    | { kind: "own"; row: OwnTask }
    | { kind: "request"; row: ClientRequest }
    | { kind: "review"; count: number }
    | { kind: "approvals"; count: number }
    | { kind: "verdicts"; counts: Verdicts }
    | { kind: "action"; row: ActionNeeded }
    | { kind: "interview"; row: Interview }
    | { kind: "meeting"; row: Meeting }
    | { kind: "echo"; row: EchoItem }
  );
export type Kind = QItem["kind"];

/** The filters over the queue, by kind. */
export const FILTERS = [
  { id: "all", label: "All" },
  { id: "late", label: "Late" },
  { id: "mine", label: "My tasks" },
  { id: "calls", label: "Calls" },
  { id: "clients", label: "Clients" },
  { id: "review", label: "Review" },
  { id: "sort", label: "Unassigned" },
] as const;
export type FilterId = (typeof FILTERS)[number]["id"];

export function inFilter(item: QItem, f: FilterId) {
  switch (f) {
    case "all":
      return true;
    case "late":
      return item.band === "late";
    case "mine":
      return item.kind === "my-overdue" || item.kind === "own" || item.kind === "echo";
    case "calls":
      return item.kind === "meeting" || item.kind === "interview";
    case "clients":
      return item.kind === "request" || item.kind === "verdicts";
    case "review":
      return item.kind === "review" || item.kind === "approvals";
    case "sort":
      return item.kind === "action" || item.kind === "unassigned";
  }
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** "40 min late", "22 h late", "3 d late". */
export function lateBy(deadline: number, now: number) {
  const ms = Math.max(0, now - deadline);
  if (ms < HOUR) return `${Math.max(1, Math.round(ms / 60_000))} min late`;
  if (ms < 48 * HOUR) return `${Math.round(ms / HOUR)} h late`;
  return `${Math.floor(ms / DAY)} d late`;
}

/** "in 6 min", "in 2 h". */
export function startsIn(start: number, now: number) {
  const ms = start - now;
  if (ms < HOUR) return `in ${Math.max(1, Math.round(ms / 60_000))} min`;
  return `in ${Math.round(ms / HOUR)} h`;
}

const hhmm = (ms: number) => new Date(ms).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false });
const dayWord = (ms: number) => new Date(ms).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
const shortDate = (ms: number) => new Date(ms).toLocaleDateString("en-IN", { day: "numeric", month: "short" });

function dayBounds(now: number) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return { start: d.getTime(), end: d.getTime() + DAY };
}

/** Where an alert opens: its content calendar, or its brief (data.ts workHref). */
function workHref(w: { briefType?: string | null; brandId?: string | null; briefId: string }) {
  return w.briefType === "content_calendar" && w.brandId ? `/content-calendar?brand=${w.brandId}` : `/brief/${w.briefId}`;
}

/** Overdue in the app's sense (lib/status isTaskOverdue): past its deadline and not done or in review. */
function isLate(t: { deadline?: number | null; status: string }, now: number) {
  return !!t.deadline && t.deadline < now && t.status !== "done" && t.status !== "review";
}

export type QueueInput = {
  now: number;
  myOverdue?: MyOverdue[];
  overdueAlerts?: OverdueAlert[];
  actionNeeded?: ActionNeeded[];
  requests?: ClientRequest[];
  needsReview?: number;
  approvalsPending?: number;
  verdicts?: Verdicts;
  ownTasks?: OwnTask[];
  meetings?: Meeting[];
  interviews?: Interview[];
  echo?: EchoItem[];
  /** Brand colours by id, for an alert's swatch. */
  brandColor?: Map<string, string | null | undefined>;
};

/** Everything waiting on this person, most urgent first. */
export function buildQueue(input: QueueInput): QItem[] {
  const { now } = input;
  const today = dayBounds(now);
  const items: QItem[] = [];
  const colour = (id?: string | null) => (id ? (input.brandColor?.get(id) ?? null) : null);

  // Your own overdue work: it needs you, not someone you manage, so it leads the late band.
  const haltIds = new Set<string>();
  for (const r of input.myOverdue ?? []) {
    haltIds.add(r._id);
    items.push({
      key: `mine-${r._id}`,
      kind: "my-overdue",
      row: r,
      band: "late",
      rank: r.deadline - 10 * 365 * DAY,
      title: r.title,
      who: `Your task · ${r.briefTitle}${r.contacted ? ` · waiting on ${r.managerName}` : ""}`,
      when: lateBy(r.deadline, now),
      tone: "late",
      at: r.deadline,
      href: `/brief/${r.briefId}`,
    });
  }

  for (const r of input.overdueAlerts ?? []) {
    const unassigned = r.alertType === "unassigned";
    items.push({
      key: `overdue-${r._id}`,
      ...(unassigned ? { kind: "unassigned" as const, row: r } : { kind: "overdue" as const, row: r }),
      band: "late",
      rank: r.deadline,
      title: r.title,
      who: unassigned ? `No one assigned · brief` : `${r.assigneeName} · ${r.briefTitle}`,
      when: lateBy(r.deadline, now),
      tone: "late",
      at: r.deadline,
      href: workHref(r),
      swatch: colour(r.brandId),
    });
  }

  // Your own open tasks: late (when not already above), due today, or due this week (TodayList's window).
  const weekAhead = now + 7 * DAY;
  for (const t of input.ownTasks ?? []) {
    if (t.status === "done" || t.briefStatus === "archived" || !t.deadline || t.deadline > weekAhead) continue;
    if (haltIds.has(t._id)) continue;
    const late = isLate(t, now);
    const band: Band = late ? "late" : t.deadline < today.end ? "today" : "week";
    items.push({
      key: `own-${t._id}`,
      kind: "own",
      row: t,
      band,
      rank: t.deadline,
      title: t.title,
      who: `Your task${t.briefName ? ` · ${t.briefName}` : ""}`,
      when: late
        ? lateBy(t.deadline, now)
        : t.deadline < now
          ? `was due ${shortDate(t.deadline)}`
          : band === "today"
            ? `due ${hhmm(t.deadline)}`
            : dayWord(t.deadline),
      tone: late ? "late" : band === "today" ? "soon" : "plain",
      at: t.deadline,
      href: null,
      swatch: t.brandColor,
    });
  }

  for (const it of input.interviews ?? []) {
    const onToday = it.start !== null && it.start >= today.start && it.start < today.end;
    const band: Band = it.ask || it.over ? (it.late ? "late" : "today") : it.soon ? "now" : "later";
    items.push({
      key: `interview-${it._id}`,
      kind: "interview",
      row: it,
      band,
      rank: it.start ?? Number.MAX_SAFE_INTEGER,
      title: it.candidate,
      who: ["Interview", it.role, it.round].filter(Boolean).join(" · "),
      when: it.ask || it.over
        ? it.late
          ? "feedback overdue"
          : "feedback due"
        : it.soon && it.start !== null
          ? it.start <= now
            ? "on now"
            : startsIn(it.start, now)
          : [it.date && it.start !== null && !onToday ? dayWord(it.start) : "", it.time].filter(Boolean).join(" ") || "date to fix",
      tone: it.late ? "late" : it.soon || it.ask || it.over ? "soon" : "plain",
      at: onToday && it.start !== null ? it.start : undefined,
      end: onToday && it.start !== null ? it.start + 45 * 60_000 : undefined,
      href: `/interview/${it._id}`,
    });
  }

  for (const m of input.meetings ?? []) {
    if (m.end <= now) continue; // over: nothing left to do; it stays on the day line
    const live = m.start <= now;
    const soon = !live && m.start - now <= 10 * 60_000;
    items.push({
      key: `meeting-${m.id}`,
      kind: "meeting",
      row: m,
      band: live || soon ? "now" : "later",
      rank: m.start,
      title: m.title,
      who: `Meeting${m.people > 1 ? ` · ${m.people} people` : ""}`,
      when: live ? "on now" : soon ? startsIn(m.start, now) : hhmm(m.start),
      tone: live || soon ? "soon" : "plain",
      at: m.start,
      end: m.end,
      href: m.joinUrl,
      external: true,
    });
  }

  // Waiting on you: the client queue first (oldest first), then reviews and approvals.
  for (const r of input.requests ?? []) {
    const days = Math.floor((now - r.createdAt) / DAY);
    items.push({
      key: `request-${r._id}`,
      kind: "request",
      row: r,
      band: "waiting",
      rank: r.createdAt,
      title: r.title,
      who: `${r.brandName} · client request`,
      when: days < 1 ? "new today" : `waiting ${days} d`,
      tone: days >= 2 ? "soon" : "plain",
      href: "/client-requests",
      swatch: r.brandColor,
    });
  }
  const after = Number.MAX_SAFE_INTEGER - 10;
  if ((input.needsReview ?? 0) > 0) {
    const n = input.needsReview!;
    items.push({
      key: "review-queue",
      kind: "review",
      count: n,
      band: "waiting",
      rank: after,
      title: `${n} deliverable${n !== 1 ? "s" : ""} waiting on your review`,
      who: "Approve or send back so work keeps moving",
      when: String(n),
      tone: "plain",
      href: "/deliverables",
    });
  }
  if ((input.approvalsPending ?? 0) > 0) {
    const n = input.approvalsPending!;
    items.push({
      key: "team-approvals",
      kind: "approvals",
      count: n,
      band: "waiting",
      rank: after + 1,
      title: `${n} team approval${n !== 1 ? "s" : ""} pending`,
      who: "From the teams you lead",
      when: String(n),
      tone: "plain",
      href: "/deliverables",
    });
  }
  const v = input.verdicts;
  if (v && v.changesRequested + v.denied > 0) {
    const n = v.changesRequested + v.denied;
    items.push({
      key: "client-verdicts",
      kind: "verdicts",
      counts: v,
      band: "waiting",
      rank: after + 2,
      title: `Clients sent back ${n} deliverable${n !== 1 ? "s" : ""}`,
      who: [v.changesRequested && `${v.changesRequested} changes requested`, v.denied && `${v.denied} denied`].filter(Boolean).join(" · "),
      when: String(n),
      tone: "plain",
      href: "/deliverables",
    });
  }
  for (const e of input.echo ?? []) {
    items.push({
      key: `echo-${e._id}`,
      kind: "echo",
      row: e,
      band: "waiting",
      rank: after + 3,
      title: e.task,
      who: `From ${e.meetingTitle}`,
      when: e.dueDate ? `due ${e.dueDate}` : "accept or pass on",
      tone: "plain",
      href: `/meetings?id=${e.meetingId}`,
    });
  }

  (input.actionNeeded ?? []).forEach((t, i) => {
    items.push({
      key: `action-${t._id}`,
      kind: "action",
      row: t,
      band: "sort",
      rank: i,
      title: t.title,
      who: `${t.brandName} · ${t.briefTitle}`,
      when: t.category === "neither" ? "no one, no date" : t.category === "no_assignee" ? "no assignee" : "no deadline",
      tone: "plain",
      href: workHref(t),
    });
  });

  const order = (b: Band) => BANDS.indexOf(b);
  return items.sort((a, b) => order(a.band) - order(b.band) || a.rank - b.rank);
}
