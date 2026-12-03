"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  ArrowRight, Calendar, CalendarClock, CalendarOff, ChevronDown, ChevronRight, ClipboardCheck, Clock, Phone, Play, Plus, Trash2, UserX, X,
} from "lucide-react";
import { Id } from "@/convex/_generated/dataModel";
import { NewSelfTaskModal } from "@/components/NewSelfTaskModal";
import { EchoActionItems } from "@/components/EchoActionItems";
import { Badge, Button, DatePicker, Panel, PanelEmpty, Skeleton, StatStrip, StatTile, TaskDetailModal } from "@/components/ui";
import { TodayList } from "@/components/dashboard/TodayList";
import { MyInterviews } from "@/components/dashboard/MyInterviews";
import { EchoNudge } from "@/components/dashboard/EchoNudge";
import {
  actionNeededLabel, combineDateTime, getGreeting, useAdminDashboard, useEmployeeDashboard, workHref, type AdminDashboardData,
} from "@/components/dashboard/data";
import { BRIEF_STATUS_COLORS, BRIEF_STATUS_LABELS } from "@/lib/statusColors";
import { formatDeadline } from "@/lib/deadlineInput";
import { DayRuler, MeetingsPanel, useNow, useTodayInterviews, useTodayMeetings, type DayItem } from "./today";
import { EmployeeTaskViews } from "./tasks";

// Version 1, "Morning brief". The greeting is the title and the sentence under
// it is today's one finding with its action; then the day as a ruler, the
// numbers as type, and flat panels on a 12-column grid whose spans change by
// row but share column lines. Data and actions come from
// components/dashboard/data, exactly as the current Dashboard takes them.

const s = (n: number, one = "", many = "s") => (n === 1 ? one : many);
const first = (name: string) => name.split(" ")[0];
const dayDate = (ms: number) => new Date(ms).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
const hhmm = (ms: number) => new Date(ms).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false });

function dayBounds(now: number) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return { start: d.getTime(), end: d.getTime() + 86_400_000 };
}

type Finding = {
  tone: "danger" | "calm";
  text: React.ReactNode;
  action?: { label: string; href?: string; onClick?: () => void };
};

// ─── The brief: greeting, finding, date ───────────────────────────────────

function Brief({
  title,
  finding,
  meta,
  aside,
}: {
  title: string;
  finding: Finding | null;
  meta: React.ReactNode;
  aside?: React.ReactNode;
}) {
  const a = finding?.action;
  return (
    <header className="v1-brief">
      <div className="min-w-0">
        <h1 className="v1-greeting">{title}</h1>
        <p className={`v1-finding ${finding?.tone === "danger" ? "is-danger" : ""}`}>
          {finding ? finding.text : <span className="text-[var(--text-muted)]">Pulling up your day…</span>}
          {a &&
            (a.href ? (
              <Link href={a.href} className="v1-finding-act">
                {a.label}
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            ) : (
              <button type="button" onClick={a.onClick} className="v1-finding-act">
                {a.label}
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            ))}
        </p>
        <p className="v1-meta">{meta}</p>
      </div>
      {aside && <div className="v1-brief-aside">{aside}</div>}
    </header>
  );
}

// ─── Numbers as type ──────────────────────────────────────────────────────

type Figure = { label: string; value: number; hint?: string; bad?: boolean; href: string };

function Figures({ cells }: { cells: Figure[] }) {
  return (
    <div className="v1-figures">
      {cells.map((c) => (
        <Link key={c.label} href={c.href} className="v1-fig">
          <span className="v1-fig-label">{c.label}</span>
          <span className="v1-fig-value">{c.value}</span>
          <span className={`v1-fig-hint ${c.bad ? "is-bad" : ""}`}>{c.hint ?? " "}</span>
        </Link>
      ))}
    </div>
  );
}

/** EchoNudge and EchoActionItems draw nothing most days; the slot then takes no room. */
function Slot({ children }: { children: React.ReactNode }) {
  return <div className="v1-slot">{children}</div>;
}

// ─── Reviewer ─────────────────────────────────────────────────────────────

// An outside reviewer's account (users.isReviewer): their own calendar and Echo only.
export function ReviewerDashboard({ firstName, email }: { firstName: string; email?: string }) {
  const meetings = useTodayMeetings();
  const now = useNow();
  return (
    <div className="v1-dash">
      <Brief
        title={`${getGreeting()}${firstName ? `, ${firstName}` : ""}`}
        finding={{
          tone: "calm",
          text: (
            <>
              This is a review account for Echo. Connect your Google Calendar on the Profile page to see today&apos;s meetings
              here; meetings Echo records for you appear under Meetings.
            </>
          ),
          action: { label: "Profile", href: "/profile" },
        }}
        meta={new Date(now).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" })}
      />
      {meetings.available && meetings.connected && (
        <DayRuler items={meetingItems(meetings.events)} now={now} empty="No meetings on your calendar today." />
      )}
      <Slot>
        <EchoNudge email={email} />
      </Slot>
      <Slot>
        <EchoActionItems />
      </Slot>
      <MeetingsPanel data={meetings} now={now} />
    </div>
  );
}

function meetingItems(events: ReturnType<typeof useTodayMeetings>["events"]): DayItem[] {
  return events.map((e) => ({
    key: `m-${e.id}`,
    kind: "meeting",
    start: e.start,
    end: e.end,
    title: e.title,
    sub: e.people > 1 ? `${e.people} people` : undefined,
    href: e.joinUrl ?? undefined,
    external: !!e.joinUrl,
  }));
}

type DayTask = { _id: string; title: string; status: string; deadline?: number; briefStatus?: string; briefName?: string };

/** Everything on today's ruler: calls, interviews, your tasks due today, and (for brand work) briefs due today. */
function useDayItems({
  tasks,
  now,
  onOpenTask,
  extra = [],
}: {
  tasks: DayTask[] | undefined;
  now: number;
  onOpenTask: (id: string) => void;
  extra?: DayItem[];
}) {
  const meetings = useTodayMeetings();
  const interviews = useTodayInterviews();
  const { start, end } = dayBounds(now);
  const items: DayItem[] = [
    ...meetingItems(meetings.events),
    ...interviews.today.map(
      (it): DayItem => ({
        key: `i-${it._id}`,
        kind: "interview",
        start: it.start,
        end: it.start + 45 * 60_000,
        title: it.candidate,
        sub: [it.role, it.round].filter(Boolean).join(" · ") || undefined,
        href: `/interview/${it._id}`,
      })
    ),
    ...(tasks ?? [])
      .filter((t) => t.status !== "done" && t.briefStatus !== "archived" && !!t.deadline && t.deadline >= start && t.deadline < end)
      .map(
        (t): DayItem => ({
          key: `t-${t._id}`,
          kind: "task",
          start: t.deadline!,
          title: t.title,
          sub: t.briefName,
          onClick: () => onOpenTask(t._id),
        })
      ),
    ...extra,
  ];
  return { meetings, interviews, items };
}

// ─── Admin ────────────────────────────────────────────────────────────────

function adminFinding(d: AdminDashboardData, briefsToday: { name: string }[], dueToday: number): Finding | null {
  if (!d.heroLoaded || !d.attentionLoaded) return null;
  const mine = d.attentionRows.filter((r) => r.kind === "my-overdue");
  if (mine.length > 0) {
    const row = mine[0];
    return {
      tone: "danger",
      text:
        mine.length === 1 ? (
          <>Your task <b>{row.title}</b> is overdue.</>
        ) : (
          <>{mine.length} of your own tasks are overdue, starting with <b>{row.title}</b>.</>
        ),
      action: row.contact
        ? { label: `Contact ${first(row.contact.managerName)}`, onClick: () => void d.contactManager(row.contact!.taskId, row.contact!.managerName) }
        : { label: "Open the brief", href: row.href },
    };
  }
  if (d.overdueCount > 0) {
    const oldest = [...d.overdueAlerts].sort((a, b) => a.deadline - b.deadline)[0];
    const hours = Math.round((d.now - oldest.deadline) / 3_600_000);
    return {
      tone: "danger",
      text: (
        <>
          {d.overdueCount} task{s(d.overdueCount)} on briefs you manage {d.overdueCount === 1 ? "is" : "are"} overdue
          {d.overdueCount > 1 ? ", the oldest " : ": "}
          <b>{oldest.title}</b>, by {hours} h.
        </>
      ),
      action: { label: "Deal with them", href: "#v1-overdue" },
    };
  }
  if (d.needsReview > 0)
    return {
      tone: "calm",
      text: <>{d.needsReview} deliverable{s(d.needsReview)} {d.needsReview === 1 ? "waits" : "wait"} on your review.</>,
      action: { label: "Open the review queue", href: "/deliverables" },
    };
  if (d.pendingRequests.length > 0) {
    const n = d.pendingRequests.length;
    return {
      tone: "calm",
      text: <>{n} client request{s(n)} {n === 1 ? "is" : "are"} waiting for review.</>,
      action: { label: "Open client requests", href: "/client-requests" },
    };
  }
  if (d.actionNeeded.length > 0) {
    const n = d.actionNeeded.length;
    return {
      tone: "calm",
      text: <>{n} task{s(n)} {n === 1 ? "has" : "have"} no assignee or no deadline yet.</>,
      action: { label: "Sort them out", href: "#v1-action-needed" },
    };
  }
  if (dueToday > 0)
    return {
      tone: "calm",
      text: <>Nothing is overdue. {dueToday} of your tasks {dueToday === 1 ? "is" : "are"} due today.</>,
      action: { label: "My tasks", href: "/my-tasks" },
    };
  const calm = "Nothing is overdue and no client is waiting.";
  if (briefsToday.length > 0) {
    const names = briefsToday.map((b) => b.name);
    const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
    return {
      tone: "calm",
      text: (
        <>
          {calm} <b>{list}</b> {names.length === 1 ? "has" : "have"} a brief due today.
        </>
      ),
      action: { label: "Open briefs", href: "/briefs" },
    };
  }
  const inReview = d.statusRows.find((r) => r.status === "review")?.count ?? 0;
  return {
    tone: "calm",
    text: inReview > 0 ? <>{calm} {inReview} brief{s(inReview)} {inReview === 1 ? "is" : "are"} in review.</> : <>{calm} Nothing urgent today.</>,
    action: inReview > 0 ? { label: "All briefs", href: "/briefs" } : undefined,
  };
}

export function AdminDashboard() {
  const router = useRouter();
  const d = useAdminDashboard();
  const {
    user, firstName, greeting, todayLine, heroLoaded, digestSegments, isSuperAdmin, hasManagedBrands, myBrandCount, teamCount,
    employeeCount, activeBriefs, newBriefsThisWeek, openTasks, overdueCount, pendingRequests, attentionLoaded, attentionRows, tasks,
    clientApprovalCounts, clientApprovalTotal, overdueAlerts, actionNeeded, brandRows, statusRows, statusMax, mineOpen, supervisingOpen,
    needsReview, showMyTasks, myTeams, pendingApprovalCount, showTeams, contactManager,
  } = d;
  const now = useNow();
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);

  const { start, end } = dayBounds(now);
  const briefsToday = brandRows.filter((r) => r.nextDeadline && r.nextDeadline >= start && r.nextDeadline < end);
  const dueToday = (tasks ?? []).filter((t) => t.status !== "done" && t.deadline && t.deadline >= start && t.deadline < end).length;
  const { meetings, interviews, items } = useDayItems({
    tasks,
    now,
    onOpenTask: setSelectedTaskId,
    extra: briefsToday.map(
      (r): DayItem => ({
        key: `b-${r._id}`,
        kind: "brief",
        start: r.nextDeadline!,
        title: r.name,
        sub: "brief due",
        href: `/brands/${r._id}`,
        color: r.color ?? undefined,
      })
    ),
  });
  const finding = adminFinding(d, briefsToday, dueToday);

  const attentionVisible = attentionRows.slice(0, 6);
  // Brands sit beside Briefs by status: show one brand more than there are stages (4 to 8) so the two end level.
  const brandRowsVisible = brandRows.slice(0, Math.min(8, Math.max(4, statusRows.length + 1)));
  const hasBrands = brandRows.length > 0;
  const showStatus = statusRows.length > 0;

  // The last row holds whatever of these this person has, at spans that close on 12.
  const extras: { key: string; node: React.ReactNode }[] = [];
  if (clientApprovalCounts && clientApprovalTotal > 0)
    extras.push({
      key: "approvals",
      node: (
        <Panel title="Client approvals" count={clientApprovalTotal} action={{ label: "View all", href: "/deliverables" }}>
          <StatStrip bare>
            <StatTile label="Pending client" value={clientApprovalCounts.pendingClient} href="/deliverables" />
            <StatTile label="Client approved" value={clientApprovalCounts.approved} href="/deliverables" />
            <StatTile label="Changes requested" value={clientApprovalCounts.changesRequested} href="/deliverables" />
            <StatTile label="Client denied" value={clientApprovalCounts.denied} href="/deliverables" />
          </StatStrip>
        </Panel>
      ),
    });
  if (showMyTasks)
    extras.push({
      key: "mytasks",
      node: (
        <Panel title="My tasks" action={{ label: "Open", href: "/my-tasks" }}>
          <StatStrip bare>
            <StatTile label="Yours" value={mineOpen} href="/my-tasks" />
            <StatTile label="Supervising" value={supervisingOpen} href="/my-tasks" />
            <StatTile label="To review" value={needsReview} href="/deliverables" />
          </StatStrip>
        </Panel>
      ),
    });
  if (showStatus && !hasBrands) extras.push({ key: "status", node: <StatusPanel rows={statusRows} max={statusMax} total={activeBriefs} /> });
  if (showTeams)
    extras.push({ key: "teams", node: <TeamsPanel teams={myTeams} pendingApprovalCount={pendingApprovalCount} onBrief={(id) => router.push(`/brief/${id}`)} /> });
  const extraSpan = extras.length === 1 ? 12 : extras.length === 3 ? 4 : 6;

  const todayStack = (
    <>
      {interviews.shown && <MyInterviews />}
      <MeetingsPanel data={meetings} now={now} />
      <div id="v1-week">
        <TodayList tasks={tasks} onOpen={setSelectedTaskId} />
      </div>
    </>
  );

  return (
    <div className="v1-dash">
      <Brief
        title={`${greeting}, ${firstName}`}
        finding={finding}
        meta={
          <>
            {todayLine}
            {heroLoaded &&
              digestSegments.map((seg) => (
                <span key={seg.href}>
                  <span className="v1-sep">·</span>
                  <Link href={seg.href} className="v1-meta-link">
                    {seg.label}
                  </Link>
                </span>
              ))}
          </>
        }
        aside={
          hasManagedBrands && (
            <Button variant="secondary" onClick={() => router.push("/brands-overview?filter=mine")}>
              My Brands
              <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          )
        }
      />

      <DayRuler items={items} now={now} empty="Nothing booked on your day: no calls, no interviews, nothing of yours due." />

      <Slot>
        <EchoNudge email={user?.email} />
      </Slot>
      <Slot>
        <EchoActionItems />
      </Slot>

      <Figures
        cells={[
          { label: "Active briefs", value: activeBriefs, hint: newBriefsThisWeek > 0 ? `${newBriefsThisWeek} new this week` : "None new this week", href: "/briefs" },
          { label: "Open tasks", value: openTasks, hint: overdueCount > 0 ? `${overdueCount} overdue` : "None overdue", bad: overdueCount > 0, href: "/worklog" },
          {
            label: "Client requests",
            value: pendingRequests.length,
            hint: pendingRequests.length > 0 ? "Waiting for review" : "Queue is clear",
            bad: pendingRequests.length > 0,
            href: "/client-requests",
          },
          {
            label: isSuperAdmin ? "Teams" : "My brands",
            value: isSuperAdmin ? teamCount : myBrandCount,
            hint: `${employeeCount} people`,
            href: isSuperAdmin ? "/users?tab=teams" : "/brands-overview?filter=mine",
          },
        ]}
      />

      <div className="v1-grid">
        {/* Needs attention: the block that asks the reader to do something. */}
        <div className="v1-s8" id="v1-attention">
          <Panel title="Needs attention" count={attentionLoaded ? attentionRows.length : undefined} tone="danger">
            {!attentionLoaded ? (
              <div className="p-4 flex flex-col gap-3">
                <Skeleton className="h-[13px] w-[60%]" />
                <Skeleton className="h-[13px] w-[45%]" />
                <Skeleton className="h-[13px] w-[52%]" />
              </div>
            ) : attentionRows.length === 0 ? (
              <PanelEmpty>Nothing overdue, nothing waiting on your review, and the client queue is empty.</PanelEmpty>
            ) : (
              <ul className="v1-rows">
                {attentionVisible.map((row) => {
                  const RowIcon = row.icon;
                  return (
                    <li key={row.key} className="v1-row is-link">
                      <Link href={row.href} className="group flex-1 min-w-0 flex items-center gap-3">
                        <RowIcon className={`h-4 w-4 shrink-0 ${row.tone === "danger" ? "text-[var(--danger)]" : "text-[var(--text-muted)]"}`} />
                        <span className="min-w-0 flex-1">
                          <span className="v1-row-title">{row.title}</span>
                          <span className="v1-row-sub">{row.context}</span>
                        </span>
                        <ArrowRight className="h-4 w-4 shrink-0 text-[var(--text-disabled)] group-hover:text-[var(--text-primary)] transition-colors" />
                      </Link>
                      {row.contact && (
                        <Button variant="secondary" onClick={() => contactManager(row.contact!.taskId, row.contact!.managerName)} className="shrink-0">
                          <Phone className="h-3 w-3" /> Contact {first(row.contact.managerName)}
                        </Button>
                      )}
                    </li>
                  );
                })}
                {attentionRows.length > attentionVisible.length && (
                  <li className="v1-row-more">{attentionRows.length - attentionVisible.length} more in the sections below</li>
                )}
              </ul>
            )}
          </Panel>
        </div>
        <div className="v1-s4 v1-stack">{todayStack}</div>

        {overdueAlerts.length > 0 && (
          <div className="v1-s12" id="v1-overdue">
            <OverdueAlertsPanel d={d} />
          </div>
        )}
        {actionNeeded.length > 0 && (
          <div className="v1-s12" id="v1-action-needed">
            <ActionNeededPanel d={d} />
          </div>
        )}

        {hasBrands && (
          <div className="v1-s8">
            <Panel title="Brands" count={brandRows.length} action={{ label: "All brands", href: "/brands-overview" }}>
              <div className="overflow-x-auto">
                <table className="v1-table">
                  <thead>
                    <tr>
                      <th>Brand</th>
                      <th className="num">Open briefs</th>
                      <th>Tasks done</th>
                      <th className="num">Briefs in review</th>
                      <th className="num">Next deadline</th>
                    </tr>
                  </thead>
                  <tbody>
                    {brandRowsVisible.map((r) => (
                      <tr key={r._id}>
                        <td className="v1-brand">
                          <Link href={`/brands/${r._id}`}>
                            <span className="v1-swatch" style={{ backgroundColor: r.color ?? "var(--text-disabled)" }} aria-hidden />
                            <span className="truncate">{r.name}</span>
                          </Link>
                        </td>
                        <td className="num" data-label="Open briefs">{r.briefs}</td>
                        <td>
                          <span className="v1-progress">
                            <span className="v1-bar">
                              <span style={{ width: `${r.tasks > 0 ? (r.done / r.tasks) * 100 : 0}%` }} />
                            </span>
                            <span className="tabular-nums text-[var(--text-secondary)]">
                              {r.done}/{r.tasks}
                            </span>
                          </span>
                        </td>
                        <td className={`num ${r.inReview ? "" : "is-none"}`} data-label="In review">
                          {r.inReview || "–"}
                        </td>
                        <td className={`num whitespace-nowrap ${r.nextDeadline ? "text-[var(--text-secondary)]" : "is-none"}`} data-label="Next">
                          {r.nextDeadline ? formatDeadline(r.nextDeadline) : "–"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {brandRows.length > brandRowsVisible.length && (
                <p className="v1-row-more is-foot">{brandRows.length - brandRowsVisible.length} more with open briefs</p>
              )}
            </Panel>
          </div>
        )}
        {hasBrands && showStatus && (
          <div className="v1-s4 v1-stretch">
            <StatusPanel rows={statusRows} max={statusMax} total={activeBriefs} />
          </div>
        )}

        {extras.map((x) => (
          <div key={x.key} className={`v1-s${extraSpan}`}>
            {x.node}
          </div>
        ))}
      </div>

      {selectedTaskId && <TaskDetailModal taskId={selectedTaskId} onClose={() => setSelectedTaskId(null)} />}
    </div>
  );
}

function StatusPanel({ rows, max, total }: { rows: AdminDashboardData["statusRows"]; max: number; total: number }) {
  return (
    <Panel title="Briefs by status" count={total} action={{ label: "All briefs", href: "/briefs" }}>
      <ul className="v1-status">
        {rows.map((r) => (
          <li key={r.status}>
            <span className="v1-status-name">
              <span className="v1-status-dot" style={{ backgroundColor: BRIEF_STATUS_COLORS[r.status] }} aria-hidden />
              {BRIEF_STATUS_LABELS[r.status]}
            </span>
            <span className="v1-bar is-ink">
              <span style={{ width: `${(r.count / max) * 100}%` }} />
            </span>
            <span className="v1-status-count">{r.count}</span>
          </li>
        ))}
      </ul>
      <p className="v1-panel-foot">
        <span>
          {total} open brief{s(total)}
        </span>
      </p>
    </Panel>
  );
}

function OverdueAlertsPanel({ d }: { d: AdminDashboardData }) {
  const router = useRouter();
  const { overdueAlerts, now, resumeOverdueTask, extendTaskDeadline, confirmOverdueContact, deleteTask, deleteBrief } = d;
  const [extendingTaskId, setExtendingTaskId] = useState<string | null>(null);
  const [extendDeadline, setExtendDeadline] = useState<number | undefined>(undefined);
  const [extendDeadlineTime, setExtendDeadlineTime] = useState("");
  const [resolvingTaskId, setResolvingTaskId] = useState<string | null>(null);

  return (
    <Panel title="Overdue alerts" count={overdueAlerts.length} action={{ label: "View all", href: "/worklog" }}>
      <div className="v1-cards">
        {overdueAlerts.map((ot) => (
          <div key={ot._id} className="v1-card">
            <div className="mb-2">
              <p className="v1-row-title">{ot.title}</p>
              {ot.alertType === "unassigned" ? (
                <p className="text-[12px] text-[var(--warning)] mt-0.5 font-medium">No one is assigned yet.</p>
              ) : (
                <p className="v1-row-sub">
                  {ot.briefTitle} &middot; <span className="font-medium text-[var(--text-primary)]">{ot.assigneeName}</span>
                </p>
              )}
              <p className="text-[12px] text-[var(--danger)] mt-0.5 tabular-nums">
                <Clock className="inline h-3 w-3 mr-1 -mt-px" />
                {new Date(ot.deadline).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })}{" "}
                ({Math.round((now - ot.deadline) / (1000 * 60 * 60))}h overdue)
              </p>
              {ot.deadlineExtended && <Badge className="mt-1">Extended</Badge>}
            </div>
            {ot.alertType !== "unassigned" && ot.overdueContacted && (
              <div className="v1-ask">
                <p>
                  <Phone className="inline h-3 w-3 mr-1 -mt-px" />
                  {ot.assigneeName} has contacted you. Have you had the meeting?
                </p>
                <div className="flex items-center gap-2">
                  <Button onClick={async () => { await confirmOverdueContact({ taskId: ot._id as Id<"tasks">, confirmed: true }); }}>Yes</Button>
                  <Button variant="secondary" onClick={async () => { await confirmOverdueContact({ taskId: ot._id as Id<"tasks">, confirmed: false }); }}>
                    No
                  </Button>
                </div>
              </div>
            )}
            {ot.briefType === "content_calendar" && (
              <p className="text-[12px] text-[var(--text-muted)] mt-1 flex items-center gap-1">
                <Calendar className="h-3 w-3" /> Content calendar
              </p>
            )}
            <div className="v1-card-actions">
              {ot.alertType === "unassigned" ? (
                <Button variant="secondary" onClick={() => router.push(workHref(ot))}>
                  {ot.briefType === "content_calendar" ? "Open Calendar" : "Assign Tasks"}
                  <ArrowRight className="h-3 w-3" />
                </Button>
              ) : (
                <>
                  <Button variant="secondary" onClick={async () => { await resumeOverdueTask({ taskId: ot._id as Id<"tasks"> }); }}>
                    <Play className="h-3 w-3" />
                    Resume
                  </Button>
                  {extendingTaskId === ot._id ? (
                    <div className="flex items-center gap-1.5 flex-1 min-w-0">
                      <div className="flex-1 min-w-[100px]">
                        <DatePicker value={extendDeadline} onChange={setExtendDeadline} placeholder="New deadline" />
                      </div>
                      <input
                        type="time"
                        value={extendDeadlineTime}
                        onChange={(e) => setExtendDeadlineTime(e.target.value)}
                        aria-label="New deadline time"
                        className="w-24 px-2 rounded-md border border-[var(--border)] bg-white"
                      />
                      <Button
                        onClick={async () => {
                          if (!extendDeadline) return;
                          const finalDeadline = combineDateTime(extendDeadline, extendDeadlineTime);
                          await extendTaskDeadline({ taskId: ot._id as Id<"tasks">, newDeadline: finalDeadline });
                          setExtendingTaskId(null);
                          setExtendDeadline(undefined);
                          setExtendDeadlineTime("");
                        }}
                      >
                        Save
                      </Button>
                      <button
                        onClick={() => { setExtendingTaskId(null); setExtendDeadline(undefined); setExtendDeadlineTime(""); }}
                        aria-label="Cancel"
                        className="v1-iconbtn"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ) : (
                    <Button variant="secondary" onClick={() => setExtendingTaskId(ot._id)}>
                      <CalendarClock className="h-3 w-3" />
                      Extend Deadline
                    </Button>
                  )}
                </>
              )}
              {resolvingTaskId !== ot._id && (
                <button onClick={() => setResolvingTaskId(ot._id)} aria-label={`Remove ${ot.title}`} title="Remove" className="v1-iconbtn is-danger ml-auto">
                  <Trash2 className="h-3 w-3" />
                </button>
              )}
            </div>
            {resolvingTaskId === ot._id && (
              <div className="v1-ask">
                <p>{ot.alertType === "unassigned" ? "Delete this brief and all its data?" : "Is this task already done?"}</p>
                <div className="flex items-center gap-2">
                  <Button
                    variant="destructive"
                    onClick={async () => {
                      if (ot.alertType === "unassigned") await deleteBrief({ briefId: ot.briefId as Id<"briefs"> });
                      else await deleteTask({ taskId: ot._id as Id<"tasks"> });
                      setResolvingTaskId(null);
                    }}
                  >
                    Yes, Delete
                  </Button>
                  <Button variant="secondary" onClick={() => { router.push(workHref(ot)); setResolvingTaskId(null); }}>
                    No, Continue
                  </Button>
                  <Button variant="ghost" onClick={() => setResolvingTaskId(null)}>
                    Cancel
                  </Button>
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
    </Panel>
  );
}

function ActionNeededPanel({ d }: { d: AdminDashboardData }) {
  const router = useRouter();
  const { actionNeeded, deleteTask } = d;
  const [resolvingTaskId, setResolvingTaskId] = useState<string | null>(null);
  return (
    <Panel title="Action needed" count={actionNeeded.length}>
      <div className="v1-cards">
        {actionNeeded.map((t) => {
          const IconComp = t.category === "no_deadline" ? CalendarOff : UserX;
          return (
            <div key={t._id} className="v1-card">
              <div className="flex items-start gap-2 mb-2">
                <IconComp className="h-4 w-4 mt-0.5 shrink-0 text-[var(--text-muted)]" />
                <div className="min-w-0 flex-1">
                  <p className="v1-row-title">{t.title}</p>
                  <p className="v1-row-sub">
                    {t.briefTitle} &middot; {t.brandName}
                  </p>
                </div>
              </div>
              {t.briefType === "content_calendar" && (
                <p className="text-[12px] text-[var(--text-muted)] mb-1 flex items-center gap-1">
                  <Calendar className="h-3 w-3" /> Content calendar
                </p>
              )}
              <div className="v1-card-actions justify-between">
                <Badge>{actionNeededLabel(t.category)}</Badge>
                <div className="flex items-center gap-1.5">
                  <Button variant="secondary" onClick={() => router.push(workHref(t))}>
                    {t.briefType === "content_calendar" ? "Open Calendar" : "Take Action"}
                    <ArrowRight className="h-3 w-3" />
                  </Button>
                  {resolvingTaskId !== t._id && (
                    <button onClick={() => setResolvingTaskId(t._id)} aria-label={`Remove ${t.title}`} title="Remove" className="v1-iconbtn is-danger">
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                </div>
              </div>
              {resolvingTaskId === t._id && (
                <div className="v1-ask">
                  <p>Is this task already done?</p>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="destructive"
                      onClick={async () => {
                        await deleteTask({ taskId: t._id as Id<"tasks"> });
                        setResolvingTaskId(null);
                      }}
                    >
                      Yes, Delete
                    </Button>
                    <Button variant="secondary" onClick={() => { router.push(workHref(t)); setResolvingTaskId(null); }}>
                      No, Continue
                    </Button>
                    <Button variant="ghost" onClick={() => setResolvingTaskId(null)}>
                      Cancel
                    </Button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </Panel>
  );
}

function TeamsPanel({
  teams,
  pendingApprovalCount,
  onBrief,
}: {
  teams: AdminDashboardData["myTeams"];
  pendingApprovalCount: number;
  onBrief: (briefId: string) => void;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  return (
    <Panel title="My teams" count={teams.length} action={{ label: "View all", href: "/teams" }}>
      <div className="v1-rows">
        {pendingApprovalCount > 0 && (
          <Link href="/deliverables" className="v1-row is-link group">
            <ClipboardCheck className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
            <span className="flex-1 font-medium text-[13px] text-[var(--text-primary)]">
              {pendingApprovalCount} approval{s(pendingApprovalCount)} pending
            </span>
            <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-disabled)] group-hover:text-[var(--text-primary)] transition-colors" />
          </Link>
        )}
        {teams.map((teamData) => {
          const isExpanded = expanded.has(teamData.team._id);
          return (
            <div key={teamData.team._id}>
              <button type="button" aria-expanded={isExpanded} onClick={() => toggle(teamData.team._id)} className="v1-row is-link w-full text-left">
                {isExpanded ? <ChevronDown className="h-4 w-4 text-[var(--text-muted)] shrink-0" /> : <ChevronRight className="h-4 w-4 text-[var(--text-muted)] shrink-0" />}
                <span className="v1-swatch" style={{ backgroundColor: teamData.team.color }} aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="v1-row-title">{teamData.team.name}</span>
                  <span className="v1-row-sub">
                    {teamData.members.length} member{s(teamData.members.length)}
                  </span>
                </span>
                <span className="v1-progress">
                  <span className="v1-bar is-short">
                    <span style={{ width: `${teamData.progress}%` }} />
                  </span>
                  <span className="text-[12px] text-[var(--text-secondary)] tabular-nums">
                    {teamData.doneTasks}/{teamData.totalTasks}
                  </span>
                </span>
              </button>
              {isExpanded && (
                <div className="v1-members">
                  {teamData.members.map((m) => (
                    <div key={m.user._id} className="v1-member">
                      <div className="flex items-center gap-2.5">
                        {m.user.avatarUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={m.user.avatarUrl} alt="" className="w-7 h-7 rounded-full object-cover shrink-0" />
                        ) : (
                          <div className="v1-avatar is-small">{(m.user.name ?? m.user.email ?? "?").charAt(0).toUpperCase()}</div>
                        )}
                        <div className="flex-1 min-w-0">
                          <p className="font-medium text-[13px] text-[var(--text-primary)] truncate">{m.user.name ?? m.user.email}</p>
                          {m.user.designation && <p className="text-[12px] text-[var(--text-muted)] truncate">{m.user.designation}</p>}
                        </div>
                        <span className="shrink-0 text-[12px] text-[var(--text-secondary)] tabular-nums">
                          {m.done}/{m.total}
                        </span>
                      </div>
                      {m.briefs.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 mt-2 ml-[37px]">
                          {m.briefs.map((b) => (
                            <button key={b._id} onClick={() => onBrief(b._id)} className="v1-chip">
                              <span className="text-[var(--text-primary)] truncate max-w-[160px]">{b.title}</span>
                              <span className="text-[var(--text-muted)] tabular-nums shrink-0">
                                {b.doneCount}/{b.taskCount}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </Panel>
  );
}

// ─── Employee ─────────────────────────────────────────────────────────────

export function EmployeeDashboard() {
  const {
    user, greeting, firstName, todayLine, tasks, openCount, overdueCount: myOverdue, dueThisWeek, doneThisWeek, inProgressCount,
    inReviewCount, overdue, contactManager, startTask,
  } = useEmployeeDashboard();
  const now = useNow();
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [showNewTask, setShowNewTask] = useState(false);
  const { meetings, interviews, items } = useDayItems({ tasks, now, onOpenTask: setSelectedTaskId });

  const { start, end } = dayBounds(now);
  const open = (tasks ?? []).filter((t) => t.status !== "done" && t.briefStatus !== "archived");
  const dueToday = open.filter((t) => t.deadline && t.deadline >= now && t.deadline < end && t.deadline >= start).sort((a, b) => a.deadline! - b.deadline!);
  const toStart = open.filter((t) => t.status === "pending" && t.briefStatus !== "on_hold");

  let finding: Finding | null = null;
  if (tasks !== undefined) {
    if (overdue.length > 0) {
      const o = overdue[0];
      finding = {
        tone: "danger",
        text: (
          <>
            <b>{o.title}</b> was due {dayDate(o.deadline)}
            {overdue.length > 1 ? ` and ${overdue.length - 1} more ${overdue.length === 2 ? "is" : "are"} overdue` : ""}.{" "}
            {o.contacted ? `Waiting for ${o.managerName} to confirm.` : `Talk to ${o.managerName} to move it on.`}
          </>
        ),
        action: o.contacted
          ? { label: "Open it", onClick: () => setSelectedTaskId(o._id) }
          : { label: `Contact ${first(o.managerName)}`, onClick: () => contactManager(o._id as Id<"tasks">) },
      };
    } else if (dueToday.length > 0) {
      const t = dueToday[0];
      finding = {
        tone: "calm",
        text:
          dueToday.length === 1 ? (
            <>
              <b>{t.title}</b> is due today at {hhmm(t.deadline!)}.
            </>
          ) : (
            <>
              {dueToday.length} of your tasks are due today, <b>{t.title}</b> first at {hhmm(t.deadline!)}.
            </>
          ),
        action: { label: "Open it", onClick: () => setSelectedTaskId(t._id) },
      };
    } else if (toStart.length > 0) {
      const t = toStart[0];
      finding = {
        tone: "calm",
        text: (
          <>
            <b>{t.title}</b> is waiting to be started{toStart.length > 1 ? `, with ${toStart.length - 1} more after it` : ""}.
          </>
        ),
        action: { label: "Start it", onClick: () => startTask(t._id) },
      };
    } else if (openCount === 0) {
      // The title row's New task is the action here; the finding does not repeat it.
      finding = { tone: "calm", text: <>Your queue is clear. Nothing is due this week.</> };
    } else {
      finding = {
        tone: "calm",
        text: (
          <>
            {inProgressCount} task{s(inProgressCount)} in progress and {inReviewCount} with a reviewer;{" "}
            {dueThisWeek > 0 ? `${dueThisWeek} due this week.` : "nothing due this week."}
          </>
        ),
        action: { label: "Your tasks", href: "#v1-tasks" },
      };
    }
  }

  const today = (
    <>
      {interviews.shown && <MyInterviews />}
      <MeetingsPanel data={meetings} now={now} />
    </>
  );
  const hasToday = interviews.shown || meetings.available;

  return (
    <div className="v1-dash">
      <Brief
        title={`${greeting}, ${firstName}`}
        finding={finding}
        meta={
          <>
            {todayLine}
            <span className="v1-sep">·</span>
            {myOverdue > 0
              ? `${myOverdue} overdue · ${dueThisWeek} due this week`
              : dueThisWeek > 0
                ? `${dueThisWeek} due this week`
                : "Nothing due this week"}
          </>
        }
        aside={
          <Button onClick={() => setShowNewTask(true)}>
            <Plus className="h-4 w-4" />
            New task
          </Button>
        }
      />
      <NewSelfTaskModal open={showNewTask} onClose={() => setShowNewTask(false)} />

      <DayRuler items={items} now={now} empty="Nothing booked on your day: no calls, no interviews, nothing due today." />

      <Slot>
        <EchoNudge email={user?.email} />
      </Slot>
      <Slot>
        <EchoActionItems />
      </Slot>

      <Figures
        cells={[
          { label: "Open tasks", value: openCount, hint: myOverdue > 0 ? `${myOverdue} overdue` : "None overdue", bad: myOverdue > 0, href: "/my-tasks" },
          { label: "In progress", value: inProgressCount, href: "/my-tasks" },
          { label: "In review", value: inReviewCount, hint: "Waiting on a reviewer", href: "/my-tasks" },
          { label: "Done this week", value: doneThisWeek, href: "/worklog" },
        ]}
      />

      <div className="v1-grid">
        <div className={`${hasToday ? "v1-s8" : "v1-s12"} v1-stack`}>
          {overdue.length > 0 && (
            <Panel title="Needs attention" count={overdue.length} tone="danger">
              <ul className="v1-rows">
                {overdue.map((ot) => (
                  <li key={ot._id} className="v1-row flex-wrap">
                    <button type="button" onClick={() => setSelectedTaskId(ot._id)} className="min-w-0 flex-1 text-left">
                      <span className="v1-row-title">{ot.title}</span>
                      <span className="v1-row-sub">
                        {ot.briefTitle} · was due {dayDate(ot.deadline)} · Manager {ot.managerName}
                      </span>
                      {ot.contacted && <span className="block text-[12px] text-[var(--text-secondary)] mt-0.5">Waiting for {ot.managerName} to confirm.</span>}
                      {!ot.contacted && ot.overdueContactDenied && (
                        <span className="block text-[12px] text-[var(--danger)] mt-0.5">
                          You haven&apos;t met the brand manager about this yet. Please contact them.
                        </span>
                      )}
                    </button>
                    <Button onClick={() => contactManager(ot._id as Id<"tasks">)} disabled={ot.contacted} className="shrink-0">
                      <Phone className="h-3 w-3" />
                      {ot.contacted ? "Contacted" : "Contact manager"}
                    </Button>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
          <div id="v1-week">
            <TodayList tasks={tasks} onOpen={setSelectedTaskId} />
          </div>
        </div>
        {hasToday && <div className="v1-s4 v1-stack">{today}</div>}

        <section className="v1-s12" id="v1-tasks">
          <h2 className="v1-section">All my tasks</h2>
          <EmployeeTaskViews tasks={tasks ?? []} onSelectTask={setSelectedTaskId} onStartTask={startTask} startingTaskId={null} />
        </section>
      </div>

      {selectedTaskId && <TaskDetailModal taskId={selectedTaskId} onClose={() => setSelectedTaskId(null)} />}
    </div>
  );
}
