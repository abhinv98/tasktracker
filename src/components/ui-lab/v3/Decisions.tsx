"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ArrowRight, CalendarClock, Phone, Play, Trash2, X } from "lucide-react";
import { Id } from "@/convex/_generated/dataModel";
import { Badge, Button, DatePicker } from "@/components/ui";
import { iconButtonClass, iconButtonDangerClass } from "@/components/ui/classes";
import { actionNeededLabel, combineDateTime, workHref, type AdminDashboardData } from "@/components/dashboard/data";
import { Block, Empty } from "./parts";

type Overdue = AdminDashboardData["overdueAlerts"][number];
type Action = AdminDashboardData["actionNeeded"][number];

const CAP = 8;

/** Everything waiting on a decision from the person looking, in the order the
 *  current "Needs attention" list keeps (your own overdue work, your review
 *  queue, overdue work you manage, tasks with no owner or no date, client
 *  requests), each with the actions the current page offers for it. */
export function Decisions({ d }: { d: AdminDashboardData }) {
  const [showAll, setShowAll] = useState(false);
  const overdueById = new Map(d.overdueAlerts.map((o) => [`overdue-${o._id}`, o]));
  const actionById = new Map(d.actionNeeded.map((t) => [`action-${t._id}`, t]));
  const rows = d.attentionRows;
  const visible = showAll ? rows : rows.slice(0, CAP);
  const danger = rows.some((r) => r.tone === "danger");

  return (
    <Block title="Waiting on a decision" count={d.attentionLoaded ? rows.length : undefined} danger={danger} id="v3-decisions">
      {!d.attentionLoaded ? (
        <div className="v3-rows-loading">
          <span className="v3-bone" style={{ width: "62%" }} />
          <span className="v3-bone" style={{ width: "48%" }} />
          <span className="v3-bone" style={{ width: "55%" }} />
        </div>
      ) : rows.length === 0 ? (
        <Empty>Nothing overdue, nothing waiting on your review, no task without an owner or a date, and the client queue is empty.</Empty>
      ) : (
        <ul className="v3-decisions">
          {visible.map((row) => {
            const ot = overdueById.get(row.key);
            const at = actionById.get(row.key);
            if (ot) return <OverdueRow key={row.key} ot={ot} d={d} />;
            if (at) return <ActionRow key={row.key} t={at} d={d} />;
            return (
              <li key={row.key} className="v3-decision">
                <span className="v3-mark" data-tone={row.tone} aria-hidden />
                <div className="v3-decision-body">
                  <Link href={row.href} className="v3-decision-title">
                    {row.title}
                  </Link>
                  <p className="v3-decision-sub">{row.context}</p>
                  {row.contact && (
                    <div className="v3-decision-actions">
                      <Button variant="secondary" onClick={() => d.contactManager(row.contact!.taskId, row.contact!.managerName)}>
                        <Phone className="h-3 w-3" /> Contact {row.contact.managerName.split(" ")[0]}
                      </Button>
                    </div>
                  )}
                </div>
                <Link href={row.href} className={iconButtonClass} aria-label={`Open ${row.title}`}>
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      {rows.length > CAP && (
        <footer className="v3-block-foot">
          <span className="v3-hovernote">
            {showAll ? `All ${rows.length} shown` : `${rows.length - CAP} more below the first ${CAP}`}
          </span>
          <button type="button" className="v3-link" onClick={() => setShowAll((v) => !v)}>
            {showAll ? "Show fewer" : `Show all ${rows.length}`}
          </button>
        </footer>
      )}
    </Block>
  );
}

/** "Is this task already done?" (or, for a brief nobody was given, "Delete this brief?") under a row. */
function ResolveConfirm({
  question,
  onDelete,
  onContinue,
  onCancel,
}: {
  question: string;
  onDelete: () => Promise<void>;
  onContinue: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="v3-confirm">
      <p>{question}</p>
      <div className="v3-decision-actions">
        <Button variant="destructive" onClick={onDelete}>
          Yes, Delete
        </Button>
        <Button variant="secondary" onClick={onContinue}>
          No, Continue
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function OverdueRow({ ot, d }: { ot: Overdue; d: AdminDashboardData }) {
  const router = useRouter();
  const [extending, setExtending] = useState(false);
  const [date, setDate] = useState<number | undefined>(undefined);
  const [time, setTime] = useState("");
  const [resolving, setResolving] = useState(false);
  const unassigned = ot.alertType === "unassigned";
  const hours = Math.round((d.now - ot.deadline) / (1000 * 60 * 60));
  const closeExtend = () => {
    setExtending(false);
    setDate(undefined);
    setTime("");
  };

  return (
    <li className="v3-decision">
      <span className="v3-mark" data-tone="danger" aria-hidden />
      <div className="v3-decision-body">
        <Link href={workHref(ot)} className="v3-decision-title">
          {ot.title}
        </Link>
        <p className="v3-decision-sub">
          {unassigned ? (
            <span className="v3-warn">No one is assigned yet.</span>
          ) : (
            <>
              {ot.briefTitle} · <span className="v3-ink">{ot.assigneeName}</span>
            </>
          )}
          {ot.briefType === "content_calendar" && " · Content calendar"}
        </p>
        <p className="v3-decision-sub v3-num">
          <span className="v3-bad">
            {new Date(ot.deadline).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })} ({hours}h
            overdue)
          </span>
          {ot.deadlineExtended && (
            <>
              {" "}
              <Badge>Extended</Badge>
            </>
          )}
        </p>

        {!unassigned && ot.overdueContacted && (
          <div className="v3-confirm">
            <p>
              <Phone className="inline h-3 w-3 mr-1 -mt-px" />
              {ot.assigneeName} has contacted you. Have you had the meeting?
            </p>
            <div className="v3-decision-actions">
              <Button onClick={async () => void (await d.confirmOverdueContact({ taskId: ot._id as Id<"tasks">, confirmed: true }))}>Yes</Button>
              <Button
                variant="secondary"
                onClick={async () => void (await d.confirmOverdueContact({ taskId: ot._id as Id<"tasks">, confirmed: false }))}
              >
                No
              </Button>
            </div>
          </div>
        )}

        <div className="v3-decision-actions">
          {unassigned ? (
            <Button variant="secondary" onClick={() => router.push(workHref(ot))}>
              {ot.briefType === "content_calendar" ? "Open Calendar" : "Assign Tasks"}
              <ArrowRight className="h-3 w-3" />
            </Button>
          ) : (
            <>
              <Button variant="secondary" onClick={async () => void (await d.resumeOverdueTask({ taskId: ot._id as Id<"tasks"> }))}>
                <Play className="h-3 w-3" />
                Resume
              </Button>
              {extending ? (
                <span className="v3-extend">
                  <span className="v3-extend-date">
                    <DatePicker value={date} onChange={setDate} placeholder="New deadline" />
                  </span>
                  <input
                    type="time"
                    value={time}
                    onChange={(e) => setTime(e.target.value)}
                    aria-label="New deadline time"
                    className="v3-time"
                  />
                  <Button
                    onClick={async () => {
                      if (!date) return;
                      await d.extendTaskDeadline({ taskId: ot._id as Id<"tasks">, newDeadline: combineDateTime(date, time) });
                      closeExtend();
                    }}
                  >
                    Save
                  </Button>
                  <button type="button" onClick={closeExtend} aria-label="Cancel" className={iconButtonClass}>
                    <X className="h-3.5 w-3.5" />
                  </button>
                </span>
              ) : (
                <Button variant="secondary" onClick={() => setExtending(true)}>
                  <CalendarClock className="h-3 w-3" />
                  Extend Deadline
                </Button>
              )}
            </>
          )}
          {!resolving && (
            <button type="button" onClick={() => setResolving(true)} aria-label={`Remove ${ot.title}`} title="Remove" className={`${iconButtonDangerClass} v3-push`}>
              <Trash2 className="h-3 w-3" />
            </button>
          )}
        </div>

        {resolving && (
          <ResolveConfirm
            question={unassigned ? "Delete this brief and all its data?" : "Is this task already done?"}
            onDelete={async () => {
              if (unassigned) await d.deleteBrief({ briefId: ot.briefId as Id<"briefs"> });
              else await d.deleteTask({ taskId: ot._id as Id<"tasks"> });
              setResolving(false);
            }}
            onContinue={() => {
              router.push(workHref(ot));
              setResolving(false);
            }}
            onCancel={() => setResolving(false)}
          />
        )}
      </div>
    </li>
  );
}

function ActionRow({ t, d }: { t: Action; d: AdminDashboardData }) {
  const router = useRouter();
  const [resolving, setResolving] = useState(false);
  return (
    <li className="v3-decision">
      <span className="v3-mark" data-tone="muted" aria-hidden />
      <div className="v3-decision-body">
        <Link href={workHref(t)} className="v3-decision-title">
          {t.title}
        </Link>
        <p className="v3-decision-sub">
          {t.briefTitle} · {t.brandName}
          {t.briefType === "content_calendar" && " · Content calendar"}
        </p>
        <div className="v3-decision-actions">
          <Badge>{actionNeededLabel(t.category)}</Badge>
          <Button variant="secondary" onClick={() => router.push(workHref(t))}>
            {t.briefType === "content_calendar" ? "Open Calendar" : "Take Action"}
            <ArrowRight className="h-3 w-3" />
          </Button>
          {!resolving && (
            <button type="button" onClick={() => setResolving(true)} aria-label={`Remove ${t.title}`} title="Remove" className={`${iconButtonDangerClass} v3-push`}>
              <Trash2 className="h-3 w-3" />
            </button>
          )}
        </div>
        {resolving && (
          <ResolveConfirm
            question="Is this task already done?"
            onDelete={async () => {
              await d.deleteTask({ taskId: t._id as Id<"tasks"> });
              setResolving(false);
            }}
            onContinue={() => {
              router.push(workHref(t));
              setResolving(false);
            }}
            onCancel={() => setResolving(false)}
          />
        )}
      </div>
    </li>
  );
}
