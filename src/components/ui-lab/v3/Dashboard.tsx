"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useQuery } from "convex/react";
import { ArrowRight, ChevronDown, ChevronRight, ClipboardCheck, Phone, Play, Plus } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { NewSelfTaskModal } from "@/components/NewSelfTaskModal";
import { EchoActionItems } from "@/components/EchoActionItems";
import { Badge, Button, TaskDetailModal, useCelebrate } from "@/components/ui";
import { TodayList } from "@/components/dashboard/TodayList";
import { TodayMeetings } from "@/components/dashboard/TodayMeetings";
import { MyInterviews } from "@/components/dashboard/MyInterviews";
import { EchoNudge } from "@/components/dashboard/EchoNudge";
import { getGreeting, useAdminDashboard, useEmployeeDashboard, workHref, type AdminDashboardData } from "@/components/dashboard/data";
import { isTaskOverdue, TASK_STATUS_META, taskStatusMeta } from "@/lib/status";
import {
  Block,
  BrandBoard,
  DAY,
  DayStrip,
  Empty,
  HORIZON_DAYS,
  IN_HAND,
  OwnerLoad,
  Readout,
  STAGES,
  TileLegend,
  briefTile,
  startOfDay,
  tileKind,
  type BoardBrief,
  type BoardRow,
  type OwnerRow,
  type TileItem,
  type TileKind,
} from "./parts";
import { Decisions } from "./Decisions";

// Version 3, "Control room". One screen answers "where does the work stand,
// and where is it stuck?": the agency's own structure (brands, stages, days,
// owners) is the layout, every open brief is a tile, and what waits on a
// decision sits beside the board with its actions.
//
// Grid (1440 wide, the 56px rail closed): main 1384 - 2 x 24 padding = 1336
// = 936 board column + 16 gap + 384 side column. One gap, 16, everywhere.

const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

/** A slot in the grid. Below 1180px the two columns melt into one list and
 *  the slots fall into the order of urgency; a slot whose widget renders
 *  nothing collapses (v3.css). */
function Slot({ order, children }: { order: number; children: React.ReactNode }) {
  return (
    <div className="v3-slot" style={{ "--order": order } as React.CSSProperties}>
      {children}
    </div>
  );
}

// ═══════════════════════════════════════════
// ADMIN: the agency board (super admins every brand, brand managers theirs)
// ═══════════════════════════════════════════
export function AdminDashboard() {
  const router = useRouter();
  const d = useAdminDashboard();
  // The briefs, brand names and managed brands behind the hook's own counts:
  // the same queries with the same arguments, so Convex keeps one
  // subscription each. The hook rolls them up; the board needs each brief.
  const briefs = useQuery(api.briefs.listBriefs, {});
  const brands = useQuery(api.brands.listBrandNames);
  const myBrandIds = useQuery(api.brands.getMyManagedBrandIds);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);

  const now = d.now;
  const today = startOfDay(now);
  const horizon = today + HORIZON_DAYS * DAY;
  const loading = briefs === undefined || d.user === undefined || (!d.isSuperAdmin && myBrandIds === undefined);

  // The same scope as the hook: super admins every brief, others the briefs of their brands.
  const mine = new Set<string>(myBrandIds ?? []);
  const scoped: BoardBrief[] = (briefs ?? [])
    .filter((b) => d.isSuperAdmin || (b.brandId && mine.has(b.brandId)))
    .filter((b) => !["archived", "completed"].includes(b.status));
  const brandById = new Map((brands ?? []).map((b) => [b._id as string, b]));

  const kindOf = (b: BoardBrief) => tileKind(b.deadline, IN_HAND.has(b.status), now, horizon);
  const late = scoped.filter((b) => kindOf(b) === "late").length;
  const waiting = scoped.filter((b) => kindOf(b) === "waiting").length;
  const past = late + waiting;
  const dueToday = scoped.filter((b) => b.deadline && b.deadline >= now && b.deadline < today + DAY).length;

  // Brands down the side: the ones with something late first, then the most open tasks.
  const rowMap = new Map<string, BoardRow>();
  for (const b of scoped) {
    const key = b.brandId ?? "none";
    const brand = b.brandId ? brandById.get(b.brandId) : undefined;
    const row =
      rowMap.get(key) ??
      ({
        key,
        name: brand?.name ?? (b.brandId ? "Brand on hold" : "No brand"),
        color: brand?.color,
        href: b.brandId ? `/brands/${b.brandId}` : undefined,
        briefs: [],
        tasks: 0,
        done: 0,
        late: 0,
      } as BoardRow);
    row.briefs.push(b);
    row.tasks += b.taskCount;
    row.done += b.doneCount;
    if (kindOf(b) === "late") row.late += 1;
    // Upcoming only, as the current Brands table: a brief past its date is shown by its tile.
    if (b.deadline && b.deadline >= today && (!row.nextDeadline || b.deadline < row.nextDeadline)) row.nextDeadline = b.deadline;
    rowMap.set(key, row);
  }
  const boardRows = [...rowMap.values()].sort(
    (a, b) => b.late - a.late || b.tasks - b.done - (a.tasks - a.done) || a.name.localeCompare(b.name)
  );
  for (const r of boardRows) r.briefs.sort((a, b) => (a.deadline ?? Infinity) - (b.deadline ?? Infinity));
  const stageTotals: Record<string, number> = {};
  for (const b of scoped) stageTotals[b.status] = (stageTotals[b.status] ?? 0) + 1;
  const stages = STAGES.filter((s) => stageTotals[s]);
  const kindsOnBoard = [...new Set(scoped.map(kindOf))] as TileKind[];

  const stripItems = scoped.map((b) => ({ ...briefTile(b, now, horizon, workHref({ ...b, briefId: b._id })), deadline: b.deadline }));
  const stripKinds = [...new Set(stripItems.filter((t) => t.kind !== "open").map((t) => t.kind))] as TileKind[];

  const ownerMap = new Map<string, OwnerRow>();
  for (const b of scoped) {
    const name = b.managerName ?? "No owner";
    const o = ownerMap.get(name) ?? { name, briefs: 0, open: 0, late: 0, waiting: 0 };
    o.briefs += 1;
    o.open += b.taskCount - b.doneCount;
    const k = kindOf(b);
    if (k === "late") o.late += 1;
    if (k === "waiting") o.waiting += 1;
    ownerMap.set(name, o);
  }
  const owners = [...ownerMap.values()].sort((a, b) => b.open - a.open || b.late - a.late || a.name.localeCompare(b.name));

  const finding = loading
    ? null
    : scoped.length === 0
      ? d.isSuperAdmin
        ? "No open briefs anywhere."
        : d.hasManagedBrands
          ? "No open briefs in your brands."
          : "No brands are given to you yet."
      : past === 0
        ? "Every open brief is inside its date."
        : late === 0
          ? `${plural(past, "open brief")} past ${past === 1 ? "its" : "their"} date, all waiting on review or the client.`
          : `${plural(past, "open brief")} past ${past === 1 ? "its" : "their"} date: ${late} still being worked${waiting ? `, ${waiting} waiting on review or the client` : ""}.`;

  return (
    <div className="v3-dash">
      <div className="v3-title">
        <div className="min-w-0">
          <h1>{d.isSuperAdmin ? "All brands" : "Your brands"}</h1>
          <p className="v3-subline">
            <span>{d.todayLine}</span>
            {finding === null ? (
              <span className="v3-faint">Pulling up your day…</span>
            ) : (
              <span className={late ? "v3-finding v3-finding--bad" : "v3-finding"}>{finding}</span>
            )}
            {!loading && dueToday > 0 && <span>{plural(dueToday, "brief")} due today</span>}
            {d.heroLoaded &&
              d.digestSegments.map((seg) => (
                <Link key={seg.href} href={seg.href} className="v3-digest">
                  {seg.label}
                </Link>
              ))}
          </p>
        </div>
        {d.hasManagedBrands && (
          <Button variant="secondary" onClick={() => router.push("/brands-overview?filter=mine")} className="shrink-0">
            My Brands
            <ArrowRight className="h-3.5 w-3.5" />
          </Button>
        )}
      </div>

      <div className="v3-nudge">
        <EchoNudge email={d.user?.email} />
      </div>

      <div className="v3-grid">
        <div className="v3-col">
          <Slot order={2}>
            <Readout
              label="The agency at a glance"
              cells={[
                {
                  label: "Past their date",
                  value: loading ? undefined : past,
                  lead: true,
                  href: "/briefs",
                  note: loading ? undefined : past === 0 ? (
                    "None"
                  ) : (
                    <>
                      <span className={late ? "v3-bad" : ""}>{late} late</span> · {waiting} waiting
                    </>
                  ),
                },
                {
                  label: "Active briefs",
                  value: loading ? undefined : d.activeBriefs,
                  href: "/briefs",
                  note: d.newBriefsThisWeek > 0 ? `${d.newBriefsThisWeek} new this week` : "None new this week",
                },
                {
                  label: "Open tasks",
                  value: loading ? undefined : d.openTasks,
                  href: "/worklog",
                  note: d.overdueCount > 0 ? <span className="v3-bad">{d.overdueCount} overdue</span> : "None overdue",
                },
                {
                  label: "Client requests",
                  value: d.heroLoaded ? d.pendingRequests.length : undefined,
                  href: "/client-requests",
                  bad: d.pendingRequests.length > 0,
                  note: d.pendingRequests.length > 0 ? "Waiting for review" : "Queue is clear",
                },
                {
                  label: d.isSuperAdmin ? "Teams" : "My brands",
                  value: d.isSuperAdmin ? d.teamCount : d.myBrandCount,
                  href: d.isSuperAdmin ? "/users?tab=teams" : "/brands-overview?filter=mine",
                  note: `${d.employeeCount} people`,
                },
              ]}
            />
          </Slot>

          <Slot order={3}>
            <Block title={`Next ${HORIZON_DAYS} days`} id="v3-days" aside={<TileLegend kinds={stripKinds} />} action={{ label: "Calendar", href: "/calendar" }}>
              <DayStrip
                items={loading ? [] : stripItems}
                now={now}
                emptyText={loading ? "Reading the briefs…" : `No brief falls due in the next ${HORIZON_DAYS} days.`}
              />
            </Block>
          </Slot>
          <Slot order={7}>
            <Block
              title="Open briefs by brand and stage"
              count={loading ? undefined : scoped.length}
              id="v3-board"
              aside={<TileLegend kinds={kindsOnBoard} />}
              action={{ label: "All brands", href: "/brands-overview" }}
              className="v3-block--board"
            >
              {!loading && scoped.length === 0 ? (
                <Empty>
                  {d.isSuperAdmin
                    ? "No open briefs. New briefs appear here, one tile each, in their brand's row."
                    : d.hasManagedBrands
                      ? "None of your brands has an open brief."
                      : "No brands are given to you yet. Their briefs appear here, one tile each, once they are."}
                </Empty>
              ) : (
                <BrandBoard
                  rows={boardRows}
                  stages={loading ? ["active", "in-progress", "review"] : stages}
                  stageTotals={stageTotals}
                  now={now}
                  horizon={horizon}
                  hrefOf={(b) => workHref({ ...b, briefId: b._id })}
                  loading={loading}
                />
              )}
            </Block>
          </Slot>


        </div>

        <aside className="v3-col v3-col--side" aria-label="Decisions, today and load">
          <Slot order={1}>
            <Decisions d={d} />
          </Slot>
          <Slot order={4}>
            <EchoActionItems />
          </Slot>
          <Slot order={5}>
            <MyInterviews />
          </Slot>
          <Slot order={6}>
            <TodayMeetings />
          </Slot>
          <Slot order={6}>
            <TodayList tasks={d.tasks} onOpen={(id) => setSelectedTaskId(id)} />
          </Slot>
          <Slot order={8}>
            <Block title="Load by brief owner" count={owners.length || undefined} id="v3-owners" action={{ label: "All briefs", href: "/briefs" }}>
              {loading ? (
                <div className="v3-rows-loading">
                  <span className="v3-bone" style={{ width: "40%" }} />
                  <span className="v3-bone" style={{ width: "34%" }} />
                </div>
              ) : owners.length === 0 ? (
                <Empty>No one owns an open brief here yet.</Empty>
              ) : (
                <OwnerLoad rows={owners} />
              )}
            </Block>
          </Slot>
          {d.showMyTasks && (
            <Slot order={9}>
              <Block title="My tasks" id="v3-mytasks" action={{ label: "Open", href: "/my-tasks" }}>
                <Readout
                  label="My tasks"
                  cells={[
                    { label: "Yours", value: d.mineOpen, href: "/my-tasks" },
                    { label: "Supervising", value: d.supervisingOpen, href: "/my-tasks" },
                    { label: "To review", value: d.needsReview, href: "/deliverables" },
                  ]}
                />
              </Block>
            </Slot>
          )}
          {d.clientApprovalCounts && d.clientApprovalTotal > 0 && (
            <Slot order={10}>
              <Block title="Client approvals" count={d.clientApprovalTotal} id="v3-approvals" action={{ label: "View all", href: "/deliverables" }}>
                <Readout
                  label="Client approvals"
                  cells={[
                    { label: "Pending client", value: d.clientApprovalCounts.pendingClient, href: "/deliverables" },
                    { label: "Approved", value: d.clientApprovalCounts.approved, href: "/deliverables" },
                    { label: "Changes asked", value: d.clientApprovalCounts.changesRequested, href: "/deliverables" },
                    { label: "Denied", value: d.clientApprovalCounts.denied, href: "/deliverables" },
                  ]}
                />
              </Block>
            </Slot>
          )}
          {d.showTeams && (
            <Slot order={11}>
              <MyTeams d={d} />
            </Slot>
          )}
        </aside>
      </div>

      {selectedTaskId && <TaskDetailModal taskId={selectedTaskId} onClose={() => setSelectedTaskId(null)} />}
    </div>
  );
}

/** Teams you lead: one row each, opening in place to its members and their briefs. */
function MyTeams({ d }: { d: AdminDashboardData }) {
  const router = useRouter();
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  return (
    <Block title="My teams" count={d.myTeams.length} id="v3-teams" action={{ label: "View all", href: "/teams" }}>
      <div className="v3-teams">
        {d.pendingApprovalCount > 0 && (
          <Link href="/deliverables" className="v3-team-approvals">
            <ClipboardCheck className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
            <span className="flex-1">{plural(d.pendingApprovalCount, "approval")} pending</span>
            <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          </Link>
        )}
        {d.myTeams.map((t) => {
          const isOpen = open.has(t.team._id);
          return (
            <div key={t.team._id}>
              <button type="button" aria-expanded={isOpen} onClick={() => toggle(t.team._id)} className="v3-team">
                {isOpen ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
                <span className="v3-swatch" style={{ backgroundColor: t.team.color }} aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="v3-owner-who">{t.team.name}</span>
                  <span className="v3-owner-sub">{plural(t.members.length, "member")}</span>
                </span>
                <span className="v3-meter" aria-hidden>
                  <span style={{ width: `${t.progress}%` }} />
                </span>
                <span className="v3-num">
                  {t.doneTasks}
                  <span className="v3-unit">/{t.totalTasks}</span>
                </span>
              </button>
              {isOpen && (
                <ul className="v3-members">
                  {t.members.map((m) => (
                    <li key={m.user._id}>
                      <div className="v3-member">
                        {m.user.avatarUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={m.user.avatarUrl} alt="" className="v3-initial object-cover" />
                        ) : (
                          <span className="v3-initial" aria-hidden>
                            {(m.user.name ?? m.user.email ?? "?").charAt(0).toUpperCase()}
                          </span>
                        )}
                        <span className="min-w-0 flex-1">
                          <span className="v3-owner-who">{m.user.name ?? m.user.email}</span>
                          {m.user.designation && <span className="v3-owner-sub">{m.user.designation}</span>}
                        </span>
                        <span className="v3-num">
                          {m.done}
                          <span className="v3-unit">/{m.total}</span>
                        </span>
                      </div>
                      {m.briefs.length > 0 && (
                        <div className="v3-chips">
                          {m.briefs.map((b) => (
                            <button key={b._id} type="button" onClick={() => router.push(`/brief/${b._id}`)} className="v3-chip">
                              <span className="truncate">{b.title}</span>
                              <span className="v3-num v3-unit">
                                {b.doneCount}/{b.taskCount}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </div>
    </Block>
  );
}

// ═══════════════════════════════════════════
// EMPLOYEE: their own control room (the Queue)
// ═══════════════════════════════════════════
type QueueTask = {
  _id: string;
  title: string;
  status: string;
  deadline?: number;
  briefName?: string;
  briefStatus?: string;
  description?: string;
  briefDescription?: string;
  parentTaskTitle?: string | null;
  isHelper?: boolean;
  brandName?: string | null;
  brandColor?: string | null;
  deadlineExtended?: boolean;
  creativesRequired?: number;
  completedAt?: number;
  submittedForReviewAt?: number;
  assignedAt?: number;
  _creationTime?: number;
};

const COLUMNS = (["pending", "in-progress", "review", "done"] as const).map((key) => ({ key, ...TASK_STATUS_META[key] }));
const TAB_KEY = "v3-queue-tab";

export function EmployeeDashboard() {
  const d = useEmployeeDashboard();
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [showNewTask, setShowNewTask] = useState(false);
  const tasks = (d.tasks ?? []) as QueueTask[];
  const now = d.now;
  const horizon = startOfDay(now) + HORIZON_DAYS * DAY;

  const open = tasks.filter((t) => t.status !== "done" && t.briefStatus !== "archived");
  const stripItems: (TileItem & { deadline?: number })[] = open.map((t) => {
    const kind = tileKind(t.deadline, t.status !== "review", now, horizon);
    const meta = taskStatusMeta(t.status);
    const when = t.deadline
      ? t.deadline < now
        ? `was due ${new Date(t.deadline).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}`
        : `due ${new Date(t.deadline).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false })}`
      : "no date";
    return {
      id: t._id,
      title: t.title,
      onOpen: () => setSelectedTaskId(t._id),
      kind: isTaskOverdue(t, now) ? "late" : kind,
      note: `${meta.label}, ${when}${t.briefName ? `, ${t.briefName}` : ""}`,
      deadline: t.deadline,
    };
  });
  const stripKinds = [...new Set(stripItems.filter((t) => t.kind !== "open").map((t) => t.kind))] as TileKind[];
  const loading = d.tasks === undefined;

  return (
    <div className="v3-dash">
      <div className="v3-title">
        <div className="min-w-0">
          <h1>Your queue</h1>
          <p className="v3-subline">
            <span>{d.todayLine}</span>
            <span className={d.overdueCount > 0 ? "v3-finding v3-finding--bad" : "v3-finding"}>
              {d.overdueCount > 0
                ? `${d.overdueCount} overdue · ${d.dueThisWeek} due this week`
                : d.dueThisWeek > 0
                  ? `${d.dueThisWeek} due this week`
                  : "Nothing due this week"}
            </span>
          </p>
        </div>
        <Button onClick={() => setShowNewTask(true)} className="shrink-0">
          <Plus className="h-4 w-4" />
          New task
        </Button>
      </div>
      <NewSelfTaskModal open={showNewTask} onClose={() => setShowNewTask(false)} />

      <div className="v3-nudge">
        <EchoNudge email={d.user?.email} />
      </div>

      <div className="v3-grid">
        <div className="v3-col">
          <Slot order={2}>
            <Readout
              label="Your tasks at a glance"
              cells={[
                {
                  label: "Open tasks",
                  value: loading ? undefined : d.openCount,
                  lead: true,
                  href: "/my-tasks",
                  note: d.overdueCount > 0 ? <span className="v3-bad">{d.overdueCount} overdue</span> : "None overdue",
                },
                { label: "In progress", value: loading ? undefined : d.inProgressCount, href: "/my-tasks" },
                { label: "In review", value: loading ? undefined : d.inReviewCount, href: "/my-tasks", note: "Waiting on a reviewer" },
                { label: "Done this week", value: loading ? undefined : d.doneThisWeek, href: "/worklog" },
              ]}
            />
          </Slot>
          <Slot order={3}>
            <Block title={`Your next ${HORIZON_DAYS} days`} id="v3-days" aside={<TileLegend kinds={stripKinds} />}>
              <DayStrip
                items={stripItems}
                now={now}
                emptyText={loading ? "Reading your tasks…" : `Nothing of yours falls due in the next ${HORIZON_DAYS} days.`}
              />
            </Block>
          </Slot>
          <Slot order={8}>
            <TasksByState tasks={tasks} loading={loading} onSelect={setSelectedTaskId} onStart={d.startTask} now={now} />
          </Slot>
        </div>

        <aside className="v3-col v3-col--side" aria-label="Waiting on you">
          {d.overdue.length > 0 && (
            <Slot order={1}>
              <Block title="Needs attention" count={d.overdue.length} danger id="v3-overdue">
                <ul className="v3-decisions">
                  {d.overdue.map((ot) => (
                    <li key={ot._id} className="v3-decision">
                      <span className="v3-mark" data-tone="danger" aria-hidden />
                      <div className="v3-decision-body">
                        <button type="button" onClick={() => setSelectedTaskId(ot._id)} className="v3-decision-title text-left">
                          {ot.title}
                        </button>
                        <p className="v3-decision-sub">
                          {ot.briefTitle} · was due {new Date(ot.deadline).toLocaleDateString("en-IN", { day: "numeric", month: "short" })} · Manager{" "}
                          {ot.managerName}
                        </p>
                        {ot.contacted && <p className="v3-decision-sub">Waiting for {ot.managerName} to confirm.</p>}
                        {!ot.contacted && ot.overdueContactDenied && (
                          <p className="v3-decision-sub v3-bad">You haven&apos;t met the brand manager about this yet. Please contact them.</p>
                        )}
                        <div className="v3-decision-actions">
                          <Button onClick={() => d.contactManager(ot._id as Id<"tasks">)} disabled={ot.contacted}>
                            <Phone className="h-3 w-3" />
                            {ot.contacted ? "Contacted" : "Contact manager"}
                          </Button>
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              </Block>
            </Slot>
          )}
          <Slot order={4}>
            <EchoActionItems />
          </Slot>
          <Slot order={5}>
            <MyInterviews />
          </Slot>
          <Slot order={6}>
            <TodayMeetings />
          </Slot>
          <Slot order={7}>
            <TodayList tasks={d.tasks} onOpen={setSelectedTaskId} />
          </Slot>
        </aside>
      </div>

      {selectedTaskId && <TaskDetailModal taskId={selectedTaskId} onClose={() => setSelectedTaskId(null)} />}
    </div>
  );
}

/** Every task of yours in four columns by state (one at a time, as tabs, on a phone), with Start on what has not begun. */
function TasksByState({
  tasks,
  loading,
  onSelect,
  onStart,
  now,
}: {
  tasks: QueueTask[];
  loading: boolean;
  onSelect: (id: string) => void;
  onStart: (id: string) => void;
  now: number;
}) {
  const [tab, setTabState] = useState<string>(() => {
    try {
      const saved = localStorage.getItem(TAB_KEY);
      if (saved && COLUMNS.some((c) => c.key === saved)) return saved;
    } catch {}
    return "in-progress";
  });
  const setTab = (next: string) => {
    setTabState(next);
    try {
      localStorage.setItem(TAB_KEY, next);
    } catch {}
  };
  const [showOnHold, setShowOnHold] = useState(false);

  // A task in an on-hold brief is parked: the server refuses to start it.
  const onHold = tasks.filter((t) => t.briefStatus === "on_hold");
  const active = tasks.filter((t) => t.briefStatus !== "on_hold");

  // Queue to zero: celebrated on the change to empty, never on arriving at an empty queue.
  const { celebrate } = useCelebrate();
  const prevOpen = useRef<number | null>(null);
  const openCount = active.filter((t) => t.status !== "done").length;
  useEffect(() => {
    const prev = prevOpen.current;
    if (prev !== null && prev > 0 && openCount === 0) celebrate("Queue clear", "Nothing left on your plate. Well done.");
    prevOpen.current = openCount;
  }, [openCount, celebrate]);

  const grouped: Record<string, QueueTask[]> = { pending: [], "in-progress": [], review: [], done: [] };
  for (const t of active) (grouped[t.status] ?? grouped.pending).push(t);
  const dateKey = (t: QueueTask) => t.completedAt ?? t.submittedForReviewAt ?? t.assignedAt ?? t.deadline ?? t._creationTime ?? 0;
  for (const k of Object.keys(grouped)) grouped[k].sort((a, b) => dateKey(b) - dateKey(a));

  return (
    <Block title="All my tasks, by state" count={loading ? undefined : active.length} id="v3-states" action={{ label: "History", href: "/history" }}>
      {loading ? (
        <div className="v3-rows-loading">
          <span className="v3-bone" style={{ width: "50%" }} />
          <span className="v3-bone" style={{ width: "38%" }} />
        </div>
      ) : tasks.length === 0 ? (
        <Empty>No tasks assigned to you yet. New tasks appear here as soon as someone assigns them to you.</Empty>
      ) : (
        <>
          <div className="v3-tabs" role="tablist" aria-label="Task state">
            {COLUMNS.map((c) => (
              <button
                key={c.key}
                type="button"
                role="tab"
                aria-selected={tab === c.key}
                onClick={() => setTab(c.key)}
                className="v3-tab"
              >
                <span className="v3-dot" style={{ backgroundColor: c.dot }} aria-hidden />
                {c.label}
                <span className="v3-num v3-unit">{grouped[c.key].length}</span>
              </button>
            ))}
          </div>
          <div className="v3-states">
            {COLUMNS.map((c) => (
              <section key={c.key} className="v3-state" data-active={tab === c.key || undefined} aria-label={c.label}>
                <h3 className="v3-state-head">
                  <span className="v3-dot" style={{ backgroundColor: c.dot }} aria-hidden />
                  {c.label}
                  <span className="v3-num v3-unit">{grouped[c.key].length}</span>
                </h3>
                {grouped[c.key].length === 0 ? (
                  <p className="v3-state-empty">Nothing here.</p>
                ) : (
                  <ul className="v3-state-list">
                    {grouped[c.key].map((t) => (
                      <QueueRow key={t._id} task={t} onSelect={onSelect} onStart={onStart} now={now} />
                    ))}
                  </ul>
                )}
              </section>
            ))}
          </div>
        </>
      )}
      {onHold.length > 0 && (
        <div className="v3-onhold">
          <button type="button" onClick={() => setShowOnHold((v) => !v)} aria-expanded={showOnHold} className="v3-onhold-toggle">
            {showOnHold ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            <span className="v3-ink">On hold</span>
            <span className="v3-num v3-unit">{onHold.length}</span>
            <span className="ml-auto v3-faint">Brief paused, no action needed</span>
          </button>
          {showOnHold && (
            <ul className="v3-state-list">
              {onHold.map((t) => (
                <QueueRow key={t._id} task={t} onSelect={onSelect} onStart={onStart} now={now} />
              ))}
            </ul>
          )}
        </div>
      )}
    </Block>
  );
}

function QueueRow({ task: t, onSelect, onStart, now }: { task: QueueTask; onSelect: (id: string) => void; onStart: (id: string) => void; now: number }) {
  const isOnHold = t.briefStatus === "on_hold";
  const overdue = isTaskOverdue(t, now);
  const creatives = t.creativesRequired ?? 0;
  return (
    <li className="v3-qrow" data-done={t.status === "done" || undefined}>
      <button type="button" onClick={() => onSelect(t._id)} className="v3-qrow-main">
        <span className="v3-qrow-title">{t.title}</span>
        {t.parentTaskTitle && <span className="v3-qrow-sub">↳ {t.parentTaskTitle}</span>}
        <span className="v3-qrow-sub">
          {t.brandName && (
            <span className="v3-ink">
              <span className="v3-dot" style={{ backgroundColor: t.brandColor ?? "var(--text-disabled)" }} aria-hidden /> {t.brandName}
            </span>
          )}
          {t.brandName && t.briefName ? " · " : ""}
          {t.briefName}
          {t.deadline ? (
            <span className={overdue ? "v3-bad" : ""}>
              {" · Due "}
              {new Date(t.deadline).toLocaleDateString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })}
            </span>
          ) : null}
        </span>
        {(overdue || t.isHelper || t.deadlineExtended || isOnHold || creatives > 0) && (
          <span className="v3-qrow-badges">
            {overdue && <Badge variant="danger">Overdue</Badge>}
            {isOnHold && <Badge>On hold</Badge>}
            {!!t.isHelper && <Badge>Helper</Badge>}
            {t.deadlineExtended && <Badge>Extended</Badge>}
            {creatives > 0 && <Badge>{plural(creatives, "creative")} required</Badge>}
          </span>
        )}
        {(t.description || t.briefDescription) && <span className="v3-qrow-desc">{t.description || t.briefDescription}</span>}
      </button>
      {t.status === "pending" && !isOnHold && (
        <Button variant="secondary" onClick={() => onStart(t._id)} className="shrink-0 self-start">
          <Play className="h-3 w-3" />
          Start
        </Button>
      )}
    </li>
  );
}

// ═══════════════════════════════════════════
// REVIEWER: an outside reviewer's account (Echo only)
// ═══════════════════════════════════════════
export function ReviewerDashboard({ firstName, email }: { firstName: string; email?: string }) {
  return (
    <div className="v3-dash">
      <div className="v3-title">
        <div className="min-w-0">
          <h1>
            {getGreeting()}
            {firstName ? `, ${firstName}` : ""}
          </h1>
          <p className="v3-subline">
            <span>
              This is a review account for Echo. Connect your Google Calendar on the Profile page to see today&apos;s meetings here; meetings
              Echo records for you appear under Meetings.
            </span>
          </p>
        </div>
      </div>
      <div className="v3-nudge">
        <EchoNudge email={email} />
      </div>
      <div className="v3-pair">
        <Slot order={1}>
          <EchoActionItems />
        </Slot>
        <Slot order={2}>
          <TodayMeetings />
        </Slot>
      </div>
    </div>
  );
}
