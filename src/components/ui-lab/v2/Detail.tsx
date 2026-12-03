"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { ArrowRight, CalendarClock, Phone, Play, Square, Trash2, X } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button, DatePicker, useToast } from "@/components/ui";
import { ActionItemActions } from "@/components/EchoActionItems";
import { combineDateTime, type AdminDashboardData, type EmployeeDashboardData } from "@/components/dashboard/data";
import { taskStatusMeta } from "@/lib/status";
import { formatLpa, parseCtcLpa } from "@/lib/recruitParse";
import { fmtDate } from "@/components/recruitment/hrShared";
import { todayIST } from "@/lib/hrHealth";
import { lateBy, type QItem } from "./queue";

// The open item: its facts and its actions, so most things are cleared
// without leaving the desk. Every action calls the same hook function with
// the same arguments as the current dashboard's panels.

const when = (ms: number) =>
  new Date(ms).toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
const clock = (ms: number) => new Date(ms).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });

const KIND_LABEL: Record<QItem["kind"], string> = {
  "my-overdue": "Your overdue task",
  overdue: "Overdue on a brief you manage",
  unassigned: "Brief overdue, no one assigned",
  own: "Your task",
  request: "Client request",
  review: "Deliverables to review",
  approvals: "Team approvals",
  verdicts: "Client verdicts",
  action: "Needs an owner or a date",
  interview: "Interview",
  meeting: "Meeting",
  echo: "Action item from a meeting",
};

export type DetailProps = {
  item: QItem;
  now: number;
  admin?: AdminDashboardData;
  employee?: EmployeeDashboardData;
  joinInterview: (id: string) => void;
  openTask: (id: string) => void;
};

function Fact({ label, children, tone }: { label: string; children: React.ReactNode; tone?: "late" | "warn" }) {
  return (
    <div className="v2-fact">
      <dt>{label}</dt>
      <dd data-tone={tone}>{children}</dd>
    </div>
  );
}

/** "Is this task already done?": Yes, Delete / No, Continue / Cancel, as on the current panels. */
function RemoveConfirm({
  question,
  onDelete,
  continueHref,
  onCancel,
}: {
  question: string;
  onDelete: () => Promise<unknown>;
  continueHref: string;
  onCancel: () => void;
}) {
  const router = useRouter();
  return (
    <div className="v2-confirm" role="group" aria-label={question}>
      <p>{question}</p>
      <div className="v2-actions">
        <Button
          variant="destructive"
          onClick={async () => {
            await onDelete();
            onCancel();
          }}
        >
          Yes, Delete
        </Button>
        <Button
          variant="secondary"
          onClick={() => {
            router.push(continueHref);
            onCancel();
          }}
        >
          No, Continue
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function RemoveButton({ title, onClick }: { title: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-label={`Remove ${title}`} title="Remove" className="v2-remove">
      <Trash2 className="h-3.5 w-3.5" />
      Remove
    </button>
  );
}

/** Start or stop the timer on one of your tasks: the toggle TodayList offers, with the same queries. */
function TimerToggle({ taskId, title }: { taskId: string; title: string }) {
  const active = useQuery(api.timeTracking.getActiveTimer);
  const startTimer = useMutation(api.timeTracking.startTimer);
  const stopTimer = useMutation(api.timeTracking.stopTimer);
  const { toast } = useToast();
  const running = active?.taskId === taskId;
  async function toggle() {
    try {
      if (active && active.taskId === taskId) await stopTimer({ entryId: active._id });
      else await startTimer({ taskId: taskId as Id<"tasks"> });
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "Couldn't update the timer");
    }
  }
  return (
    <Button variant="secondary" onClick={() => void toggle()} aria-label={running ? `Stop timer on ${title}` : `Start timer on ${title}`}>
      {running ? <Square className="h-3 w-3" /> : <Play className="h-3 w-3" />}
      {running ? "Stop timer" : "Start timer"}
    </Button>
  );
}

function OpenLink({ href, children, primary }: { href: string; children: React.ReactNode; primary?: boolean }) {
  return (
    <Link href={href} className={primary ? "v2-btn v2-btn-primary" : "v2-btn"}>
      {children}
      <ArrowRight className="h-3 w-3" />
    </Link>
  );
}

export function Detail({ item, now, admin, employee, joinInterview, openTask }: DetailProps) {
  const [extending, setExtending] = useState(false);
  const [extendDate, setExtendDate] = useState<number | undefined>(undefined);
  const [extendTime, setExtendTime] = useState("");
  const [removing, setRemoving] = useState(false);
  const today = todayIST();

  let next = "";
  let facts: React.ReactNode = null;
  let actions: React.ReactNode = null;
  let extra: React.ReactNode = null;

  switch (item.kind) {
    case "overdue": {
      const ot = item.row;
      const taskId = ot._id as Id<"tasks">;
      next = ot.overdueContacted
        ? `${ot.assigneeName} has contacted you about it. Say whether you have met.`
        : "Your call: resume it, give it more time, or remove it.";
      facts = (
        <>
          <Fact label="Brief">{ot.briefTitle}</Fact>
          <Fact label="Assignee">{ot.assigneeName}</Fact>
          <Fact label="Was due">{when(ot.deadline)}</Fact>
          <Fact label="Overdue" tone="late">
            {Math.round((now - ot.deadline) / (1000 * 60 * 60))} h
          </Fact>
          {ot.deadlineExtended && <Fact label="Deadline">Extended once already</Fact>}
          {ot.briefType === "content_calendar" && <Fact label="Where">Content calendar</Fact>}
        </>
      );
      if (admin && ot.overdueContacted)
        extra = (
          <div className="v2-confirm">
            <p>
              <Phone className="inline h-3 w-3 mr-1 -mt-px" />
              {ot.assigneeName} has contacted you. Have you had the meeting?
            </p>
            <div className="v2-actions">
              <Button onClick={async () => void (await admin.confirmOverdueContact({ taskId, confirmed: true }))}>Yes</Button>
              <Button variant="secondary" onClick={async () => void (await admin.confirmOverdueContact({ taskId, confirmed: false }))}>
                No
              </Button>
            </div>
          </div>
        );
      actions = admin && (
        <>
          <Button variant={ot.overdueContacted ? "secondary" : "primary"} onClick={async () => void (await admin.resumeOverdueTask({ taskId }))}>
            <Play className="h-3 w-3" />
            Resume
          </Button>
          {extending ? (
            <div className="v2-extend">
              <div className="v2-extend-date">
                <DatePicker value={extendDate} onChange={setExtendDate} placeholder="New deadline" />
              </div>
              <input
                type="time"
                value={extendTime}
                onChange={(e) => setExtendTime(e.target.value)}
                aria-label="New deadline time"
                className="v2-time"
              />
              <Button
                onClick={async () => {
                  if (!extendDate) return;
                  await admin.extendTaskDeadline({ taskId, newDeadline: combineDateTime(extendDate, extendTime) });
                  setExtending(false);
                  setExtendDate(undefined);
                  setExtendTime("");
                }}
              >
                Save
              </Button>
              <button
                type="button"
                onClick={() => {
                  setExtending(false);
                  setExtendDate(undefined);
                  setExtendTime("");
                }}
                aria-label="Cancel"
                className="v2-icon-btn"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <Button variant="secondary" onClick={() => setExtending(true)}>
              <CalendarClock className="h-3 w-3" />
              Extend Deadline
            </Button>
          )}
          <OpenLink href={item.href!}>{ot.briefType === "content_calendar" ? "Open Calendar" : "Open brief"}</OpenLink>
          {!removing && <RemoveButton title={ot.title} onClick={() => setRemoving(true)} />}
        </>
      );
      if (admin && removing)
        extra = (
          <>
            {extra}
            <RemoveConfirm
              question="Is this task already done?"
              onDelete={() => admin.deleteTask({ taskId })}
              continueHref={item.href!}
              onCancel={() => setRemoving(false)}
            />
          </>
        );
      break;
    }
    case "unassigned": {
      const ot = item.row;
      next = "No one is assigned yet. Give it people and dates, or remove the brief.";
      facts = (
        <>
          <Fact label="Brief">{ot.briefTitle}</Fact>
          <Fact label="Was due">{when(ot.deadline)}</Fact>
          <Fact label="Overdue" tone="late">
            {Math.round((now - ot.deadline) / (1000 * 60 * 60))} h
          </Fact>
          <Fact label="Assigned" tone="warn">
            No one is assigned yet.
          </Fact>
          {ot.briefType === "content_calendar" && <Fact label="Where">Content calendar</Fact>}
        </>
      );
      actions = admin && (
        <>
          <OpenLink href={item.href!} primary>
            {ot.briefType === "content_calendar" ? "Open Calendar" : "Assign Tasks"}
          </OpenLink>
          {!removing && <RemoveButton title={ot.title} onClick={() => setRemoving(true)} />}
        </>
      );
      if (admin && removing)
        extra = (
          <RemoveConfirm
            question="Delete this brief and all its data?"
            onDelete={() => admin.deleteBrief({ briefId: ot.briefId as Id<"briefs"> })}
            continueHref={item.href!}
            onCancel={() => setRemoving(false)}
          />
        );
      break;
    }
    case "action": {
      const t = item.row;
      const missing = t.category === "neither" ? "No assignee, no deadline" : t.category === "no_assignee" ? "No assignee" : "No deadline";
      next = t.category === "no_deadline" ? "Give it a deadline, or remove it if it is done." : "Give it someone to do it, or remove it if it is done.";
      facts = (
        <>
          <Fact label="Brief">{t.briefTitle}</Fact>
          <Fact label="Brand">{t.brandName}</Fact>
          <Fact label="Missing" tone="warn">
            {missing}
          </Fact>
          {t.briefType === "content_calendar" && <Fact label="Where">Content calendar</Fact>}
        </>
      );
      actions = admin && (
        <>
          <OpenLink href={item.href!} primary>
            {t.briefType === "content_calendar" ? "Open Calendar" : "Take Action"}
          </OpenLink>
          {!removing && <RemoveButton title={t.title} onClick={() => setRemoving(true)} />}
        </>
      );
      if (admin && removing)
        extra = (
          <RemoveConfirm
            question="Is this task already done?"
            onDelete={() => admin.deleteTask({ taskId: t._id as Id<"tasks"> })}
            continueHref={item.href!}
            onCancel={() => setRemoving(false)}
          />
        );
      break;
    }
    case "my-overdue": {
      const ot = item.row;
      const first = ot.managerName.split(" ")[0];
      next = ot.contacted
        ? `Waiting for ${ot.managerName} to confirm.`
        : `Talk to ${first} about it: they decide whether it resumes or gets more time.`;
      facts = (
        <>
          <Fact label="Brief">{ot.briefTitle}</Fact>
          <Fact label="Was due">{when(ot.deadline)}</Fact>
          <Fact label="Late" tone="late">
            {lateBy(ot.deadline, now)}
          </Fact>
          <Fact label="Manager">{ot.managerName}</Fact>
          {!ot.contacted && ot.overdueContactDenied && (
            <Fact label="Note" tone="late">
              You haven&apos;t met the brand manager about this yet. Please contact them.
            </Fact>
          )}
        </>
      );
      if (employee)
        actions = (
          <>
            <Button onClick={() => employee.contactManager(ot._id as Id<"tasks">)} disabled={ot.contacted}>
              <Phone className="h-3 w-3" />
              {ot.contacted ? "Contacted" : "Contact manager"}
            </Button>
            <Button variant="secondary" onClick={() => openTask(ot._id)}>
              Open task
            </Button>
          </>
        );
      else
        actions = (
          <>
            {!ot.contacted && admin && (
              <Button onClick={() => admin.contactManager(ot._id as Id<"tasks">, ot.managerName)}>
                <Phone className="h-3 w-3" /> Contact {first}
              </Button>
            )}
            <OpenLink href={item.href!}>Open brief</OpenLink>
          </>
        );
      break;
    }
    case "own": {
      const t = item.row as typeof item.row & { briefStatus?: string };
      const meta = taskStatusMeta(t.status);
      const onHold = t.briefStatus === "on_hold";
      next =
        item.band === "late"
          ? "Past its deadline. Finish it, or tell your manager."
          : t.status === "pending"
            ? "Not started yet."
            : t.status === "review"
              ? "With a reviewer."
              : "In hand.";
      facts = (
        <>
          {t.briefName && <Fact label="Brief">{t.briefName}</Fact>}
          {t.brandName && <Fact label="Brand">{t.brandName}</Fact>}
          {t.parentTaskTitle && <Fact label="Part of">{t.parentTaskTitle}</Fact>}
          <Fact label="Status">
            <span className="v2-dot" style={{ backgroundColor: meta.dot }} aria-hidden />
            {meta.label}
          </Fact>
          {t.deadline && (
            <Fact label="Due" tone={item.band === "late" ? "late" : undefined}>
              {when(t.deadline)}
              {item.band === "late" ? ` · ${lateBy(t.deadline, now)}` : ""}
            </Fact>
          )}
          {t.deadlineExtended && <Fact label="Deadline">Extended</Fact>}
          {onHold && <Fact label="Brief">On hold</Fact>}
        </>
      );
      actions = (
        <>
          {employee && t.status === "pending" && !onHold && (
            <Button onClick={() => employee.startTask(t._id)}>
              <Play className="h-3 w-3" />
              Start
            </Button>
          )}
          {t.status !== "review" && <TimerToggle taskId={t._id} title={t.title} />}
          <Button variant="secondary" onClick={() => openTask(t._id)}>
            Open task
          </Button>
        </>
      );
      break;
    }
    case "request": {
      const r = item.row;
      next = "Review it on Client Requests: accept it into a brief, or decline it.";
      facts = (
        <>
          <Fact label="Brand">
            <span className="v2-dot" style={{ backgroundColor: r.brandColor }} aria-hidden />
            {r.brandName}
          </Fact>
          <Fact label="Sent">{when(r.createdAt)}</Fact>
          <Fact label="From">{r.viaPortal ? "The client portal" : "Logged by the team"}</Fact>
          <Fact label="Assigned to">{r.assigneeName ?? "—"}</Fact>
          {r.description && <Fact label="Asks">{r.description}</Fact>}
        </>
      );
      actions = (
        <OpenLink href="/client-requests" primary>
          Review on Client Requests
        </OpenLink>
      );
      break;
    }
    case "review":
      next = "Approve or send back so work keeps moving.";
      facts = <Fact label="Waiting">{item.count}</Fact>;
      actions = (
        <OpenLink href="/deliverables" primary>
          Open Deliverables
        </OpenLink>
      );
      break;
    case "approvals":
      next = "Deliverables from the teams you lead, waiting for your sign-off.";
      facts = <Fact label="Pending">{item.count}</Fact>;
      actions = (
        <OpenLink href="/deliverables" primary>
          Open Deliverables
        </OpenLink>
      );
      break;
    case "verdicts": {
      const c = item.counts;
      next = "What clients said about the work sent to them.";
      facts = (
        <>
          <Fact label="Changes requested">{c.changesRequested}</Fact>
          <Fact label="Client denied">{c.denied}</Fact>
          <Fact label="Pending client">{c.pendingClient}</Fact>
          <Fact label="Client approved">{c.approved}</Fact>
        </>
      );
      actions = (
        <OpenLink href="/deliverables" primary>
          Open Deliverables
        </OpenLink>
      );
      break;
    }
    case "interview": {
      const it = item.row;
      const cur = parseCtcLpa(it.currentCtc ?? "");
      const exp = parseCtcLpa(it.expectedCtc ?? "");
      next = it.ask
        ? it.late
          ? "Your feedback is overdue. HR is waiting on it."
          : "Write your feedback while it is fresh."
        : it.soon
          ? "Starting soon."
          : "Booked in one of your free slots.";
      facts = (
        <>
          {it.role && <Fact label="Role">{it.role}</Fact>}
          {it.round && <Fact label="Round">{it.round}</Fact>}
          <Fact label="When">{[it.date && fmtDate(it.date, today), it.time].filter(Boolean).join(" · ") || "—"}</Fact>
          {it.mode && <Fact label="Mode">{it.mode}</Fact>}
          {cur !== null && <Fact label="Current CTC">{formatLpa(cur)}</Fact>}
          {exp !== null && <Fact label="Expected CTC">{formatLpa(exp)}</Fact>}
          {it.feedbackDue && (
            <Fact label="Feedback due" tone={it.late ? "late" : undefined}>
              {fmtDate(it.feedbackDue, today)}
            </Fact>
          )}
        </>
      );
      actions = (
        <>
          {it.ask && (
            <Link href={`/interview/${it._id}`} className="v2-btn v2-btn-primary">
              Give feedback
            </Link>
          )}
          {it.canJoin && (
            <a
              href={it.meetLink}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => joinInterview(it._id)}
              className={it.soon && !it.ask ? "v2-btn v2-btn-primary" : "v2-btn"}
            >
              {it.ask ? "Join again" : "Join"}
            </a>
          )}
          {it.resume && (
            <a href={it.resume} target="_blank" rel="noopener noreferrer" className="v2-btn">
              Resume
            </a>
          )}
          <Link href="/interview-slots" className="v2-text-link">
            My interview slots
          </Link>
        </>
      );
      break;
    }
    case "meeting": {
      const m = item.row;
      const live = m.start <= now && m.end > now;
      next = live ? "On now. Echo records it once you are in the call." : "Join from here; Echo starts recording by itself once you are in.";
      facts = (
        <>
          <Fact label="Time">
            {clock(m.start)} to {clock(m.end)}
          </Fact>
          {m.people > 1 && <Fact label="People">{m.people}</Fact>}
          <Fact label="From">Your Google Calendar</Fact>
        </>
      );
      actions = m.joinUrl ? (
        <a href={m.joinUrl} target="_blank" rel="noopener noreferrer" className={live || item.band === "now" ? "v2-btn v2-btn-primary" : "v2-btn"}>
          Join
        </a>
      ) : (
        <p className="v2-muted">No call link on this event.</p>
      );
      break;
    }
    case "echo": {
      const e = item.row;
      next = "Given to you in a meeting. Accept or delegate it if it is real, dismiss it if not.";
      facts = (
        <>
          <Fact label="Meeting">
            <Link href={`/meetings?id=${e.meetingId}`} className="v2-text-link">
              {e.meetingTitle}
            </Link>
          </Fact>
          <Fact label="Due">{e.dueDate ?? "—"}</Fact>
        </>
      );
      actions = <ActionItemActions item={e as unknown as Parameters<typeof ActionItemActions>[0]["item"]} />;
      break;
    }
  }

  return (
    <article className="v2-detail" aria-label={item.title}>
      <p className="v2-kicker">
        {item.swatch && <span className="v2-dot" style={{ backgroundColor: item.swatch }} aria-hidden />}
        {KIND_LABEL[item.kind]}
        <span className="v2-kicker-when" data-tone={item.tone}>
          {item.when}
        </span>
      </p>
      <h2 className="v2-detail-title">{item.title}</h2>
      <p className="v2-detail-who">{item.who}</p>
      <p className="v2-next">{next}</p>
      {facts && <dl className="v2-facts">{facts}</dl>}
      {extra}
      {actions && <div className="v2-actions v2-detail-actions">{actions}</div>}
    </article>
  );
}
