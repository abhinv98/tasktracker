"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowRight, ChevronDown, ChevronRight, ClipboardCheck, Play } from "lucide-react";
import { Badge, Button } from "@/components/ui";
import type { AdminDashboardData } from "@/components/dashboard/data";
import { BRIEF_STATUS_COLORS, BRIEF_STATUS_LABELS } from "@/lib/statusColors";
import { formatDeadline } from "@/lib/deadlineInput";
import { isTaskOverdue, TASK_STATUS_META } from "@/lib/status";

// What is not a queue item: the work in hand across brands, briefs by stage,
// your tasks, client verdicts and your teams (admin); all your tasks by status
// (employee). Shown as the sheet's second tab, and in the desk's right side
// while the queue is empty.

function Block({
  title,
  count,
  link,
  children,
  className = "",
}: {
  title: string;
  count?: number;
  link?: { label: string; href: string };
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={`v2-block ${className}`}>
      <header className="v2-block-head">
        <h3>
          {title}
          {count !== undefined && <span className="v2-block-n">{count}</span>}
        </h3>
        {link && (
          <Link href={link.href} className="v2-text-link">
            {link.label}
            <ArrowRight className="h-3 w-3" />
          </Link>
        )}
      </header>
      {children}
    </section>
  );
}

export function WorkInHand({ d }: { d: AdminDashboardData }) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const brands = d.brandRows.slice(0, 8);
  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="v2-wih">
      <Block title="Brands" count={d.brandRows.length} link={{ label: "All brands", href: "/brands-overview" }} className="v2-wih-brands">
        {d.brandRows.length === 0 ? (
          <p className="v2-block-empty">No open briefs on your brands.</p>
        ) : (
          <table className="v2-table">
            <thead>
              <tr>
                <th>Brand</th>
                <th className="num">Open briefs</th>
                <th>Tasks done</th>
                <th className="num">In review</th>
                <th className="num">Next deadline</th>
              </tr>
            </thead>
            <tbody>
              {brands.map((r) => (
                <tr key={r._id}>
                  <td>
                    <Link href={`/brands/${r._id}`} className="v2-brand-cell">
                      <span className="v2-swatch" style={{ backgroundColor: r.color ?? "var(--text-disabled)" }} aria-hidden />
                      <span className="truncate">{r.name}</span>
                    </Link>
                  </td>
                  <td className="num" data-label="open briefs">{r.briefs}</td>
                  <td data-label="tasks done">
                    <span className="v2-progress">
                      <span className="v2-progress-track">
                        <span style={{ width: `${r.tasks > 0 ? (r.done / r.tasks) * 100 : 0}%` }} />
                      </span>
                      <span className="num">
                        {r.done}/{r.tasks}
                      </span>
                    </span>
                  </td>
                  <td className="num" data-dim={!r.inReview || undefined} data-label="in review">
                    {r.inReview || "–"}
                  </td>
                  <td className="num" data-dim={!r.nextDeadline || undefined} data-label="next">
                    {r.nextDeadline ? formatDeadline(r.nextDeadline) : "–"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {d.brandRows.length > brands.length && (
          <p className="v2-block-foot">{d.brandRows.length - brands.length} more with open briefs</p>
        )}
      </Block>

      <div className="v2-wih-side">
        <Block title="Briefs by status" count={d.activeBriefs} link={{ label: "All briefs", href: "/briefs" }}>
          {d.statusRows.length === 0 ? (
            <p className="v2-block-empty">No open briefs.</p>
          ) : (
            <ul className="v2-status">
              {d.statusRows.map((r) => (
                <li key={r.status}>
                  <span className="v2-status-name">
                    <span className="v2-dot" style={{ backgroundColor: BRIEF_STATUS_COLORS[r.status] }} aria-hidden />
                    {BRIEF_STATUS_LABELS[r.status]}
                  </span>
                  <span className="v2-bar">
                    <span style={{ width: `${(r.count / d.statusMax) * 100}%` }} />
                  </span>
                  <span className="num">{r.count}</span>
                </li>
              ))}
            </ul>
          )}
        </Block>

        {d.showMyTasks && (
          <Block title="My tasks" link={{ label: "Open", href: "/my-tasks" }}>
            <div className="v2-figs v2-figs-3">
              <Link href="/my-tasks">
                <span>Yours</span>
                <b className="num">{d.mineOpen}</b>
              </Link>
              <Link href="/my-tasks">
                <span>Supervising</span>
                <b className="num">{d.supervisingOpen}</b>
              </Link>
              <Link href="/deliverables">
                <span>To review</span>
                <b className="num">{d.needsReview}</b>
              </Link>
            </div>
          </Block>
        )}

        {d.clientApprovalCounts && d.clientApprovalTotal > 0 && (
          <Block title="Client approvals" count={d.clientApprovalTotal} link={{ label: "View all", href: "/deliverables" }}>
            <div className="v2-figs v2-figs-4">
              <Link href="/deliverables">
                <span>Pending client</span>
                <b className="num">{d.clientApprovalCounts.pendingClient}</b>
              </Link>
              <Link href="/deliverables">
                <span>Approved</span>
                <b className="num">{d.clientApprovalCounts.approved}</b>
              </Link>
              <Link href="/deliverables">
                <span>Changes</span>
                <b className="num">{d.clientApprovalCounts.changesRequested}</b>
              </Link>
              <Link href="/deliverables">
                <span>Denied</span>
                <b className="num">{d.clientApprovalCounts.denied}</b>
              </Link>
            </div>
          </Block>
        )}

        {d.showTeams && (
          <Block title="My teams" count={d.myTeams.length} link={{ label: "View all", href: "/teams" }}>
            <div className="v2-teams">
              {d.pendingApprovalCount > 0 && (
                <Link href="/deliverables" className="v2-team-row">
                  <ClipboardCheck className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                  <span className="flex-1 font-medium">
                    {d.pendingApprovalCount} approval{d.pendingApprovalCount !== 1 ? "s" : ""} pending
                  </span>
                  <ArrowRight className="h-3.5 w-3.5 text-[var(--text-disabled)]" />
                </Link>
              )}
              {d.myTeams.map((t) => {
                const open = expanded.has(t.team._id);
                return (
                  <div key={t.team._id}>
                    <button type="button" aria-expanded={open} onClick={() => toggle(t.team._id)} className="v2-team-row">
                      {open ? <ChevronDown className="h-4 w-4 v2-muted-icon" /> : <ChevronRight className="h-4 w-4 v2-muted-icon" />}
                      <span className="v2-swatch" style={{ backgroundColor: t.team.color }} aria-hidden />
                      <span className="min-w-0 flex-1 text-left">
                        <span className="block truncate font-medium">{t.team.name}</span>
                        <span className="block text-[12px] text-[var(--text-muted)]">
                          {t.members.length} member{t.members.length !== 1 ? "s" : ""}
                        </span>
                      </span>
                      <span className="v2-progress">
                        <span className="v2-progress-track v2-progress-short">
                          <span style={{ width: `${t.progress}%` }} />
                        </span>
                        <span className="num">
                          {t.doneTasks}/{t.totalTasks}
                        </span>
                      </span>
                    </button>
                    {open && (
                      <div className="v2-members">
                        {t.members.map((m) => (
                          <div key={m.user._id} className="v2-member">
                            <div className="flex items-center gap-2.5">
                              {m.user.avatarUrl ? (
                                // eslint-disable-next-line @next/next/no-img-element -- a 28px avatar from any host, as the current panel draws it
                                <img src={m.user.avatarUrl} alt="" className="v2-avatar" />
                              ) : (
                                <span className="v2-avatar">{(m.user.name ?? m.user.email ?? "?").charAt(0).toUpperCase()}</span>
                              )}
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-[13px] font-medium">{m.user.name ?? m.user.email}</span>
                                {m.user.designation && <span className="block truncate text-[12px] text-[var(--text-muted)]">{m.user.designation}</span>}
                              </span>
                              <span className="num text-[12px] text-[var(--text-secondary)]">
                                {m.done}/{m.total}
                              </span>
                            </div>
                            {m.briefs.length > 0 && (
                              <div className="v2-member-briefs">
                                {m.briefs.map((b) => (
                                  <Link key={b._id} href={`/brief/${b._id}`} className="v2-brief-chip">
                                    <span className="truncate">{b.title}</span>
                                    <span className="num">
                                      {b.doneCount}/{b.taskCount}
                                    </span>
                                  </Link>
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
          </Block>
        )}
      </div>
    </div>
  );
}

type BoardTask = {
  _id: string;
  title: string;
  status: string;
  deadline?: number;
  briefName?: string;
  briefStatus?: string;
  brandName?: string | null;
  brandColor?: string | null;
  parentTaskTitle?: string | null;
  isHelper?: boolean;
  deadlineExtended?: boolean;
  creativesRequired?: number;
  completedAt?: number;
  submittedForReviewAt?: number;
  assignedAt?: number;
  _creationTime?: number;
};

const COLUMNS = (["pending", "in-progress", "review", "done"] as const).map((key) => ({
  key,
  label: TASK_STATUS_META[key].label,
  dot: TASK_STATUS_META[key].dot,
}));

function BoardCard({ t, onOpen, onStart }: { t: BoardTask; onOpen: (id: string) => void; onStart: (id: string) => void }) {
  const onHold = t.briefStatus === "on_hold";
  const overdue = isTaskOverdue(t);
  const creatives = t.creativesRequired ?? 0;
  return (
    <div className="v2-card" data-done={t.status === "done" || undefined}>
      <button type="button" className="v2-card-body" onClick={() => onOpen(t._id)}>
        <span className="v2-card-title">{t.title}</span>
        {t.parentTaskTitle && <span className="v2-card-sub">↳ {t.parentTaskTitle}</span>}
        <span className="v2-card-sub">
          {t.brandName && (
            <>
              <span className="v2-dot" style={{ backgroundColor: t.brandColor ?? "var(--text-disabled)" }} aria-hidden />
              {t.brandName}
              {t.briefName ? " · " : ""}
            </>
          )}
          {t.briefName}
          {t.deadline ? ` · Due ${formatDeadline(t.deadline)}` : ""}
        </span>
        {(overdue || onHold || t.isHelper || t.deadlineExtended || creatives > 0) && (
          <span className="v2-card-badges">
            {overdue && <Badge variant="danger">Overdue</Badge>}
            {onHold && <Badge>On hold</Badge>}
            {!!t.isHelper && <Badge>Helper</Badge>}
            {t.deadlineExtended && <Badge>Extended</Badge>}
            {creatives > 0 && (
              <Badge>
                {creatives} creative{creatives !== 1 ? "s" : ""} required
              </Badge>
            )}
          </span>
        )}
      </button>
      {t.status === "pending" && !onHold && (
        <Button variant="secondary" onClick={() => onStart(t._id)} className="v2-card-start">
          <Play className="h-3 w-3" />
          Start
        </Button>
      )}
    </div>
  );
}

/** All your tasks by status, newest first in each; tasks of paused briefs folded away. */
export function TaskBoard({
  tasks,
  onOpen,
  onStart,
}: {
  tasks: BoardTask[];
  onOpen: (id: string) => void;
  onStart: (id: string) => void;
}) {
  const [showHold, setShowHold] = useState(false);
  if (tasks.length === 0)
    return (
      <div className="v2-block">
        <p className="v2-block-empty">No tasks assigned to you yet. New tasks appear here as soon as someone assigns them to you.</p>
      </div>
    );
  const onHold = tasks.filter((t) => t.briefStatus === "on_hold");
  const active = tasks.filter((t) => t.briefStatus !== "on_hold");
  const dateKey = (t: BoardTask) => t.completedAt ?? t.submittedForReviewAt ?? t.assignedAt ?? t.deadline ?? t._creationTime ?? 0;
  const grouped = new Map<string, BoardTask[]>(COLUMNS.map((c) => [c.key, []]));
  for (const t of active) (grouped.get(t.status) ?? grouped.get("pending")!).push(t);
  for (const list of grouped.values()) list.sort((a, b) => dateKey(b) - dateKey(a));

  return (
    <div className="v2-board-wrap">
      <div className="v2-board">
        {COLUMNS.map((c) => {
          const list = grouped.get(c.key)!;
          return (
            <section key={c.key} className="v2-col" aria-label={c.label}>
              <h3 className="v2-col-head">
                <span className="v2-dot" style={{ backgroundColor: c.dot }} aria-hidden />
                {c.label}
                <span className="v2-block-n">{list.length}</span>
              </h3>
              {list.length === 0 ? (
                <p className="v2-col-empty">Nothing here.</p>
              ) : (
                list.map((t) => <BoardCard key={t._id} t={t} onOpen={onOpen} onStart={onStart} />)
              )}
            </section>
          );
        })}
      </div>
      {onHold.length > 0 && (
        <section className="v2-block">
          <button type="button" className="v2-team-row" aria-expanded={showHold} onClick={() => setShowHold((v) => !v)}>
            {showHold ? <ChevronDown className="h-3.5 w-3.5 v2-muted-icon" /> : <ChevronRight className="h-3.5 w-3.5 v2-muted-icon" />}
            <span className="font-medium">On hold</span>
            <span className="v2-block-n">{onHold.length}</span>
            <span className="ml-auto text-[12px] text-[var(--text-muted)]">Brief paused, no action needed</span>
          </button>
          {showHold && (
            <div className="v2-hold">
              {onHold.map((t) => (
                <BoardCard key={t._id} t={t} onOpen={onOpen} onStart={onStart} />
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
