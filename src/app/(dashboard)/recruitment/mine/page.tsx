"use client";

import Link from "next/link";
import { Suspense, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useMutation, useQuery } from "convex/react";
import { ExternalLink } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { Button, PageHeader, Panel, PanelEmpty, SegmentedTabs, SkeletonList, Textarea, useToast } from "@/components/ui";
import { HealthBadge, fmtDate } from "@/components/recruitment/hrShared";
import { REVIEW_DECISIONS, type ReviewDecision } from "@/convex/lib/hrTrackers";
import { webLink } from "@/convex/lib/links";
import { todayIST } from "@/lib/hrHealth";

/**
 * Assigned to me: what HR has named this person on, for anyone without the full Interviews and Assignments lists. The assignments they review (the work, the
 * brief, and their decision, which goes to HR) and the interviews they take (the way in, and the feedback
 * page). Anyone on staff can open it; it shows only their own. A notification about an assignment opens it
 * here with ?open=<id>, the review form ready.
 */

type Data = NonNullable<FunctionReturnType<typeof api.recruitReview.mine>>;
type Assignment = Data["assignments"][number];
type Interview = Data["interviews"][number];

const DECISION: Record<ReviewDecision, string> = { Shortlisted: "Shortlist", Rework: "Needs rework", Rejected: "Not a fit" };
const SAID: Record<string, string> = { Shortlisted: "Shortlisted", Rework: "Needs rework", Rejected: "Not a fit", Reviewed: "Reviewed" };
const BUTTON = "inline-flex h-control shrink-0 items-center rounded-control px-3 text-[13px] font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-admin)]";
const PRIMARY = "bg-[var(--text-primary)] text-white hover:bg-[#2a2a2a]";
const QUIET = "border border-[var(--border)] bg-white text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]";

/** Where an assignment stands, as the Assignments list says it (lib/hrHealth.ts). */
function standing(a: Assignment, today: string) {
  if (a.decided) return "Reviewed";
  if (!a.submission && !a.receivedDate) return a.submissionDue && a.submissionDue < today ? "Candidate overdue" : "Awaiting submission";
  return a.reviewDue && a.reviewDue < today ? "Review overdue" : "Under review";
}

function Out({ href, label }: { href: string; label: string }) {
  const url = webLink(href);
  if (!url) return null;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[13px] font-medium text-[var(--accent-admin-text)] underline-offset-2 hover:underline">
      {label} <ExternalLink size={12} aria-hidden />
    </a>
  );
}

export default function MyRecruitWorkPage() {
  // ?open= is read in the browser.
  return (
    <Suspense>
      <MyRecruitWork />
    </Suspense>
  );
}

function MyRecruitWork() {
  const data = useQuery(api.recruitReview.mine);
  const opened = useSearchParams().get("open");
  const today = todayIST();
  const [show, setShow] = useState<"all" | "assignments" | "interviews">("all");

  if (data === undefined) {
    return (
      <div className="p-4 sm:p-6 lg:p-8">
        <PageHeader title="Assigned to me" />
        <SkeletonList rows={4} what="what is assigned to you" />
      </div>
    );
  }
  const assignments = data?.assignments ?? [];
  const interviews = data?.interviews ?? [];
  const toReview = assignments.filter((a) => a.submission && !a.decided).length;
  const toDo = interviews.filter((i) => i.open).length;

  return (
    <div className="p-4 sm:p-6 lg:p-8">
      <PageHeader
        title="Assigned to me"
        subtitle="The assignments you review and the interviews you take. What you decide goes straight to HR."
        actions={
          <SegmentedTabs
            value={show}
            onChange={setShow}
            options={[
              { value: "all", label: "All", count: assignments.length + interviews.length },
              { value: "assignments", label: "Assignments", count: assignments.length },
              { value: "interviews", label: "Interviews", count: interviews.length },
            ]}
          />
        }
      />
      <div className="flex flex-col gap-4">
        {show !== "interviews" && (
        <Panel title="Assignments to review" count={toReview || undefined}>
          {assignments.length === 0 ? (
            <PanelEmpty>No assignments yet. When HR makes you the reviewer of one, it shows here and you get a notification.</PanelEmpty>
          ) : (
            <ul className="divide-y divide-[var(--border-subtle)]">
              {assignments.map((a) => (
                <AssignmentRow key={a._id} a={a} today={today} start={a._id === opened} />
              ))}
            </ul>
          )}
        </Panel>
        )}

        {show !== "assignments" && (
        <Panel title="Interviews" count={toDo || undefined}>
          {interviews.length === 0 ? (
            <PanelEmpty>No interviews yet. When HR makes you the interviewer, it shows here and on your dashboard.</PanelEmpty>
          ) : (
            <ul className="divide-y divide-[var(--border-subtle)]">
              {interviews.map((i) => (
                <InterviewRow key={i._id} i={i} today={today} />
              ))}
            </ul>
          )}
        </Panel>
        )}
      </div>
    </div>
  );
}

function AssignmentRow({ a, today, start }: { a: Assignment; today: string; start: boolean }) {
  const review = useMutation(api.recruitReview.review);
  const { toast } = useToast();
  const [open, setOpen] = useState(start && !a.decided);
  const [decision, setDecision] = useState<ReviewDecision | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const here = useRef<HTMLLIElement>(null);
  // Opened from a notification, also while the page is already up.
  const [started, setStarted] = useState(start);
  if (start !== started) {
    setStarted(start);
    if (start && !a.decided) setOpen(true);
  }
  useEffect(() => {
    if (start) here.current?.scrollIntoView({ block: "center" });
  }, [start]);

  const status = standing(a, today);
  const when = [
    a.task,
    a.sentDate && `sent ${fmtDate(a.sentDate, today)}`,
    a.receivedDate ? `handed in ${fmtDate(a.receivedDate, today)}` : a.submissionDue && `due back ${fmtDate(a.submissionDue, today)}`,
    !a.decided && a.reviewDue && (a.submission || a.receivedDate) && `review by ${fmtDate(a.reviewDue, today)}`,
  ].filter(Boolean);
  const edit = () => {
    setDecision(a.decided && (REVIEW_DECISIONS as readonly string[]).includes(a.decision) ? (a.decision as ReviewDecision) : null);
    setNote(a.feedback);
    setOpen(true);
  };

  async function send() {
    if (!decision) return;
    setBusy(true);
    try {
      await review({ id: a._id as Id<"hrRecords">, decision, feedback: note });
      toast("success", `Sent to HR: ${DECISION[decision]}`);
      setOpen(false);
    } catch (e) {
      toast("error", e instanceof Error ? e.message.replace(/^.*Uncaught Error: /, "").split("\n")[0] : "That did not save. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <li ref={here} className={`px-4 py-2.5 ${start ? "bg-[var(--bg-primary)]" : ""}`}>
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14px] font-medium text-[var(--text-primary)]">
            {a.candidate}
            {a.role && <span className="font-normal text-[var(--text-muted)]"> · {a.role}</span>}
          </p>
          <p className="truncate text-[12px] tabular-nums text-[var(--text-muted)]">{when.join(" · ")}</p>
          <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1">
            {a.submission ? <Out href={a.submission} label="Their work" /> : a.form && <Out href={a.form} label="Submissions sheet" />}
            {a.link && <Out href={a.link} label="The assignment" />}
            {a.resume && <Out href={a.resume} label="Resume" />}
          </div>
        </div>
        <HealthBadge label={status} />
        {!open && (
          // Their work has to be in before there is anything to review.
          <button
            type="button"
            onClick={edit}
            disabled={!a.decided && !a.submission}
            title={!a.decided && !a.submission ? "Opens once their work is handed in" : undefined}
            className={`${BUTTON} ${!a.decided && a.submission ? PRIMARY : QUIET} disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-white`}
          >
            {a.decided ? "Change" : "Review"}
          </button>
        )}
      </div>

      {a.decided && !open && (
        <div className="mt-2 rounded-control bg-[var(--bg-primary)] px-3 py-2 text-[13px] text-[var(--text-primary)]">
          <p>
            <span className="text-[var(--text-secondary)]">Decision: </span>
            <span className="font-semibold">{SAID[a.decision] ?? a.decision}</span>
            {a.reviewedDate && <span className="text-[var(--text-muted)]"> · {fmtDate(a.reviewedDate, today)}</span>}
          </p>
          {a.feedback && <p className="mt-1 whitespace-pre-wrap">{a.feedback}</p>}
        </div>
      )}

      {a.notes && <p className="mt-2 whitespace-pre-wrap text-[12px] text-[var(--text-secondary)]">HR notes: {a.notes}</p>}

      {!a.decided && !a.submission && !open && (
        <p className="mt-1 text-[12px] text-[var(--text-muted)]">Their work is not in yet. You will get a notification when HR adds it.</p>
      )}

      {open && (
        <form
          className="mt-3 flex flex-col gap-2.5 border-t border-[var(--border-subtle)] pt-3"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Your decision">
            {REVIEW_DECISIONS.map((d) => (
              <button
                key={d}
                type="button"
                aria-pressed={decision === d}
                onClick={() => setDecision(d)}
                className={`h-control rounded-control border px-3 text-[13px] font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-admin)] ${
                  decision === d ? "border-[var(--text-primary)] bg-[var(--text-primary)] text-white" : "border-[var(--border)] bg-white text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                {DECISION[d]}
              </button>
            ))}
          </div>
          <Textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            aria-label={`Your feedback on ${a.candidate}'s assignment`}
            placeholder="What worked, what did not, and why"
            maxLength={5000}
            className="min-h-[100px] text-[13px]"
          />
          <div className="flex items-center justify-end gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" size="sm" loading={busy} disabled={!decision || !note.trim()}>
              Send to HR
            </Button>
          </div>
        </form>
      )}
    </li>
  );
}

function InterviewRow({ i, today }: { i: Interview; today: string }) {
  const due = i.open && i.date !== "" && i.date <= today;
  const late = due && i.feedbackDue !== "" && i.feedbackDue < today;
  const canJoin = !!i.meetLink && i.status === "Planned" && i.date >= today;
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2.5">
      <div className="min-w-0 flex-1">
        <p className="truncate text-[14px] font-medium text-[var(--text-primary)]">
          {i.candidate}
          {i.role && <span className="font-normal text-[var(--text-muted)]"> · {i.role}</span>}
        </p>
        <p className="text-[12px] tabular-nums text-[var(--text-muted)]">
          {[i.date ? fmtDate(i.date, today) : "No date yet", i.time, i.round, i.mode].filter(Boolean).join(" · ")}
          {due && <span className={late ? "font-medium text-[var(--danger)]" : ""}> · {late ? "feedback overdue" : "feedback due"}</span>}
          {!i.open && <span> · {i.said ? `you said: ${i.said}` : i.status}</span>}
        </p>
      </div>
      {i.resume && <Out href={i.resume} label="Resume" />}
      {canJoin && (
        <a href={i.meetLink} target="_blank" rel="noopener noreferrer" className={`${BUTTON} ${QUIET}`}>
          Join
        </a>
      )}
      <Link href={`/interview/${i._id}`} className={`${BUTTON} ${due ? PRIMARY : QUIET}`}>
        {due ? "Give feedback" : "Open"}
      </Link>
    </li>
  );
}
