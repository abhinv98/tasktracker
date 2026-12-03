"use client";

// Version 2, "Triage desk": the Dashboard as one queue and one open item.
// Data and actions come from components/dashboard/data (see ../README.md);
// meetings, interviews and Echo's action items from the same queries the
// today blocks make.

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useQuery } from "convex/react";
import { ArrowRight, Plus } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { TaskDetailModal, useCelebrate } from "@/components/ui";
import { NewSelfTaskModal } from "@/components/NewSelfTaskModal";
import { EchoNudge } from "@/components/dashboard/EchoNudge";
import { getGreeting, useAdminDashboard, useEmployeeDashboard } from "@/components/dashboard/data";
import { formatDeadline } from "@/lib/deadlineInput";
import { buildQueue, type QItem } from "./queue";
import { useCalls } from "./useCalls";
import { Desk } from "./Desk";
import { Detail } from "./Detail";
import { TaskBoard, WorkInHand } from "./Overview";

/** Re-read the clock every minute, so "22 h late" and the day line's "now" move on their own. */
function useMinuteTick() {
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), 60_000);
    return () => clearInterval(id);
  }, []);
}

type Figure = { label: string; value: number; hint?: string; bad?: boolean; href: string };

function Head({
  sub,
  figures,
  action,
  email,
}: {
  sub: React.ReactNode;
  figures?: Figure[];
  action?: React.ReactNode;
  email?: string;
}) {
  return (
    <>
      <div className="v2-head">
        <div className="v2-head-title">
          <h1>Desk</h1>
          <p className="v2-sub">{sub}</p>
        </div>
        {figures && (
          <div className="v2-figs v2-head-figs">
            {figures.map((f) => (
              <Link key={f.label} href={f.href}>
                <span>{f.label}</span>
                <b className="num">{f.value}</b>
                {f.hint && <em data-bad={f.bad || undefined}>{f.hint}</em>}
              </Link>
            ))}
          </div>
        )}
        {action}
      </div>
      <div className="v2-nudge">
        <EchoNudge email={email} />
      </div>
    </>
  );
}

function Tabs<T extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: { id: T; label: string; n?: number }[];
  value: T;
  onChange: (id: T) => void;
}) {
  return (
    <div className="v2-tabs" role="tablist" aria-label="Desk">
      {tabs.map((t) => (
        <button key={t.id} type="button" role="tab" aria-selected={value === t.id} onClick={() => onChange(t.id)}>
          {t.label}
          {t.n !== undefined && <span className="v2-tab-n">{t.n}</span>}
        </button>
      ))}
    </div>
  );
}

// ═══════════════════════════════════════════
// ADMIN: super admins, and admins who manage brands
// ═══════════════════════════════════════════
export function AdminDashboard() {
  useMinuteTick();
  const d = useAdminDashboard();
  const calls = useCalls();
  // The same two queries the dashboard already makes (data.ts, EchoActionItems): the rows, not just the lines.
  const halt = useQuery(api.tasks.getOverdueHaltStatus);
  const echo = useQuery(api.echo.myActionItems, {});
  const [tab, setTab] = useState<"desk" | "work">("desk");
  const [taskId, setTaskId] = useState<string | null>(null);

  // Contacted, by the server or in this session: the hook's own line drops its "Contact" then.
  const notYetContacted = new Set(d.attentionRows.filter((r) => r.kind === "my-overdue" && r.contact).map((r) => r.contact!.taskId as string));
  const items = buildQueue({
    now: d.now,
    myOverdue: (halt ?? []).map((r) => ({ ...r, contacted: !notYetContacted.has(r._id) })),
    overdueAlerts: d.overdueAlerts,
    actionNeeded: d.actionNeeded,
    requests: d.pendingRequests,
    needsReview: d.needsReview,
    approvalsPending: d.pendingApprovalCount,
    verdicts: d.clientApprovalCounts,
    ownTasks: d.tasks,
    meetings: calls.meetings,
    interviews: calls.interviews,
    echo,
    brandColor: new Map(d.brandRows.map((b) => [b._id as string, b.color])),
  });
  const loaded = d.attentionLoaded && d.tasks !== undefined && calls.interviewsLoaded && echo !== undefined;
  const nextBrand = d.brandRows
    .filter((b) => b.nextDeadline)
    .sort((a, b) => a.nextDeadline! - b.nextDeadline!)[0];

  return (
    <div className="v2-dash">
      <Head
        email={d.user?.email}
        sub={
          <>
            {d.todayLine}
            <span className="v2-sep">·</span>
            {!d.heroLoaded ? (
              <span className="v2-muted">Pulling up your day…</span>
            ) : d.digestSegments.length === 0 ? (
              <span>Nothing urgent today</span>
            ) : (
              d.digestSegments.map((seg, i) => (
                <span key={seg.href}>
                  {i > 0 && <span className="v2-sep">·</span>}
                  <Link href={seg.href} className="v2-digest">
                    {seg.label}
                  </Link>
                </span>
              ))
            )}
          </>
        }
        figures={[
          {
            label: "Active briefs",
            value: d.activeBriefs,
            hint: d.newBriefsThisWeek > 0 ? `${d.newBriefsThisWeek} new this week` : "None new this week",
            href: "/briefs",
          },
          { label: "Open tasks", value: d.openTasks, hint: d.overdueCount > 0 ? `${d.overdueCount} overdue` : "None overdue", bad: d.overdueCount > 0, href: "/worklog" },
          {
            label: "Client requests",
            value: d.pendingRequests.length,
            hint: d.pendingRequests.length > 0 ? "Waiting for review" : "Queue is clear",
            bad: d.pendingRequests.length > 0,
            href: "/client-requests",
          },
          {
            label: d.isSuperAdmin ? "Teams" : "My brands",
            value: d.isSuperAdmin ? d.teamCount : d.myBrandCount,
            hint: `${d.employeeCount} people`,
            href: d.isSuperAdmin ? "/users?tab=teams" : "/brands-overview?filter=mine",
          },
        ]}
        action={
          d.hasManagedBrands && (
            <Link href="/brands-overview?filter=mine" className="v2-btn v2-head-action">
              My Brands
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          )
        }
      />
      <Tabs
        tabs={[
          { id: "desk", label: "Waiting on you", n: loaded ? items.length : undefined },
          { id: "work", label: "Work in hand", n: d.activeBriefs },
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === "work" ? (
        <div className="v2-tabpanel">
          <WorkInHand d={d} />
        </div>
      ) : (
        <Desk
          items={items}
          loaded={loaded}
          now={d.now}
          meetings={calls.meetings}
          calendar={calls.calendarState}
          openInPlace={(item: QItem) => setTaskId(item.kind === "own" ? item.row._id : null)}
          renderDetail={(item) => (
            <Detail item={item} now={d.now} admin={d} joinInterview={calls.joinInterview} openTask={setTaskId} />
          )}
          next={
            <>
              <p>Nothing overdue, nothing waiting on your review, and the client queue is empty.</p>
              {nextBrand && (
                <p>
                  Next brief deadline:{" "}
                  <Link href={`/brands/${nextBrand._id}`} className="v2-text-link">
                    {nextBrand.name}, {formatDeadline(nextBrand.nextDeadline!)}
                  </Link>
                </p>
              )}
              {calls.hasSlots && (
                <p>
                  No interviews booked yet.{" "}
                  <Link href="/interview-slots" className="v2-text-link">
                    My interview slots
                  </Link>
                </p>
              )}
            </>
          }
          clear={<WorkInHand d={d} />}
        />
      )}
      {taskId && <TaskDetailModal taskId={taskId} onClose={() => setTaskId(null)} />}
    </div>
  );
}

// ═══════════════════════════════════════════
// EMPLOYEE: the same desk for one person
// ═══════════════════════════════════════════
export function EmployeeDashboard() {
  useMinuteTick();
  const e = useEmployeeDashboard();
  const calls = useCalls();
  const echo = useQuery(api.echo.myActionItems, {});
  const [tab, setTab] = useState<"desk" | "all">("desk");
  const [taskId, setTaskId] = useState<string | null>(null);
  const [newTask, setNewTask] = useState(false);

  const items = buildQueue({
    now: e.now,
    myOverdue: e.overdue,
    ownTasks: e.tasks,
    meetings: calls.meetings,
    interviews: calls.interviews,
    echo,
  });
  const loaded = e.tasks !== undefined && calls.interviewsLoaded && echo !== undefined;
  const tasks = e.tasks ?? [];

  // Queue-to-zero: fires on the change to empty, never on arriving at an empty queue.
  const { celebrate } = useCelebrate();
  const prevOpen = useRef<number | null>(null);
  const openCount = tasks.filter((t) => t.briefStatus !== "on_hold" && t.status !== "done").length;
  useEffect(() => {
    const prev = prevOpen.current;
    if (prev !== null && prev > 0 && openCount === 0) celebrate("Queue clear", "Nothing left on your plate. Well done.");
    prevOpen.current = openCount;
  }, [openCount, celebrate]);

  const board = <TaskBoard tasks={tasks} onOpen={setTaskId} onStart={e.startTask} />;

  return (
    <div className="v2-dash">
      <Head
        email={e.user?.email}
        sub={
          <>
            {e.todayLine}
            <span className="v2-sep">·</span>
            {e.overdueCount > 0
              ? `${e.overdueCount} overdue · ${e.dueThisWeek} due this week`
              : e.dueThisWeek > 0
                ? `${e.dueThisWeek} due this week`
                : "Nothing due this week"}
          </>
        }
        figures={[
          { label: "Open tasks", value: e.openCount, hint: e.overdueCount > 0 ? `${e.overdueCount} overdue` : "None overdue", bad: e.overdueCount > 0, href: "/my-tasks" },
          { label: "In progress", value: e.inProgressCount, href: "/my-tasks" },
          { label: "In review", value: e.inReviewCount, hint: "Waiting on a reviewer", href: "/my-tasks" },
          { label: "Done this week", value: e.doneThisWeek, href: "/worklog" },
        ]}
        action={
          <button type="button" onClick={() => setNewTask(true)} className="v2-btn v2-btn-primary v2-head-action">
            <Plus className="h-4 w-4" />
            New task
          </button>
        }
      />
      <NewSelfTaskModal open={newTask} onClose={() => setNewTask(false)} />
      <Tabs
        tabs={[
          { id: "desk", label: "Waiting on you", n: loaded ? items.length : undefined },
          { id: "all", label: "All my tasks", n: tasks.length },
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === "all" ? (
        <div className="v2-tabpanel">{board}</div>
      ) : (
        <Desk
          items={items}
          loaded={loaded}
          now={e.now}
          meetings={calls.meetings}
          calendar={calls.calendarState}
          openInPlace={(item) => setTaskId(item.kind === "own" ? item.row._id : null)}
          renderDetail={(item) => (
            <Detail item={item} now={e.now} employee={e} joinInterview={calls.joinInterview} openTask={setTaskId} />
          )}
          next={
            <>
              <p>Nothing overdue, and nothing of yours is due in the next 7 days.</p>
              {calls.hasSlots && (
                <p>
                  No interviews booked yet.{" "}
                  <Link href="/interview-slots" className="v2-text-link">
                    My interview slots
                  </Link>
                </p>
              )}
            </>
          }
          clear={board}
        />
      )}
      {taskId && <TaskDetailModal taskId={taskId} onClose={() => setTaskId(null)} />}
    </div>
  );
}

// ═══════════════════════════════════════════
// REVIEWER: an outside reviewer's account (users.isReviewer): their own
// calendar and Echo, nothing of Ecultify's work.
// ═══════════════════════════════════════════
export function ReviewerDashboard({ firstName, email }: { firstName: string; email?: string }) {
  const calls = useCalls({ interviews: false });
  const echo = useQuery(api.echo.myActionItems, {});
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  const items = buildQueue({ now, meetings: calls.meetings, echo });

  return (
    <div className="v2-dash">
      <Head
        email={email}
        sub={
          <>
            {getGreeting(now)}
            {firstName ? `, ${firstName}` : ""}. This is a review account for Echo. Connect your Google Calendar on the Profile page to
            see today&apos;s meetings here; meetings Echo records for you appear under Meetings.
          </>
        }
      />
      <Desk
        items={items}
        loaded={echo !== undefined}
        now={now}
        meetings={calls.meetings}
        calendar={calls.calendarState}
        openInPlace={() => {}}
        renderDetail={(item) => <Detail item={item} now={now} joinInterview={calls.joinInterview} openTask={() => {}} />}
        next={<p>No meetings left today and no action items waiting.</p>}
        clear={null}
      />
    </div>
  );
}
