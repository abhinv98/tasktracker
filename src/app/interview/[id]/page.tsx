"use client";

import Link from "next/link";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { useParams } from "next/navigation";
import { useState } from "react";
import { FileText, Video } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button, Textarea } from "@/components/ui";
import { VERDICTS, type Verdict } from "@/lib/recruitStages";
import { formatLpa, formatYears, parseCtcLpa, parseYears } from "@/lib/recruitParse";

/**
 * Where an interviewer lands after the call. Join on the dashboard opens the call in a new tab and brings
 * this page up in its place, so when the call ends the candidate and the feedback form are what is there:
 * say how it went, and close the tab. Left unsaid, the dashboard keeps asking with Give feedback.
 * Someone else who may work on the candidate (a second interviewer on the call) gives theirs here too.
 */

const ROW = "grid grid-cols-[96px_minmax(0,1fr)] gap-2";
const LINK = "font-medium text-[var(--accent-admin-text)] underline-offset-2 hover:underline";

export default function InterviewAfterPage() {
  const { id } = useParams<{ id: string }>();
  const { isLoading } = useConvexAuth();
  const it = useQuery(api.hrOps.interviewAfter, { id });
  const giveFeedback = useMutation(api.hrOps.giveFeedback);
  const feedbackOn = useMutation(api.hrOps.feedbackOn);
  const noShow = useMutation(api.hrOps.noShow);
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [done, setDone] = useState("");

  async function run(what: () => Promise<unknown>, said: string) {
    setBusy(true);
    setProblem("");
    try {
      await what();
      setDone(said);
    } catch (e) {
      setProblem(e instanceof Error ? e.message.replace(/^.*Uncaught Error: /, "").split("\n")[0] : "That did not save. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const shell = (inside: React.ReactNode) => (
    <main className="min-h-dvh bg-[var(--bg-primary)] px-4 py-8 sm:py-14">
      <div className="mx-auto w-full max-w-[640px] rounded-xl border border-[var(--border)] bg-white">{inside}</div>
    </main>
  );
  const back = (
    <Link href="/dashboard" className={`text-[13px] ${LINK}`}>
      Back to the dashboard
    </Link>
  );

  // While the sign-in is still being read the answer is "nobody": that is not yet "not yours".
  if (it === undefined || (it === null && isLoading)) return shell(<p className="px-6 py-10 text-[14px] text-[var(--text-muted)]">Opening the interview…</p>);
  if (it === null) {
    return shell(
      <div className="flex flex-col gap-3 px-6 py-10 text-[14px] text-[var(--text-primary)]">
        <p className="font-semibold">This interview is not yours to open.</p>
        <p className="text-[var(--text-secondary)]">
          It may have been removed, or you may be signed out.{" "}
          <Link href="/sign-in" className={LINK}>
            Sign in
          </Link>
        </p>
        {back}
      </div>
    );
  }

  const at = it.date ? new Date(`${it.date}T${it.time || "00:00"}:00+05:30`) : null;
  const when = at
    ? `${at.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", timeZone: "Asia/Kolkata" })}${it.time ? `, ${at.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" })}` : ""}`
    : "Not set";
  const about = [
    "experience" in it && parseYears(it.experience) !== null && `${formatYears(parseYears(it.experience))} experience`,
    "notice" in it && it.notice?.trim() && `Notice: ${it.notice.trim()}`,
    "currentCtc" in it && parseCtcLpa(it.currentCtc) !== null && `Current CTC ${formatLpa(parseCtcLpa(it.currentCtc))}`,
    "expectedCtc" in it && parseCtcLpa(it.expectedCtc) !== null && `Expected CTC ${formatLpa(parseCtcLpa(it.expectedCtc))}`,
  ].filter(Boolean);
  // The interviewer answers on their own interview; anyone else who may work on the candidate adds theirs to the application.
  const on = ["Planned", "Completed"].includes(it.status);
  const open = on && (it.mine ? !it.said : !!it.applicantId);
  const send = () =>
    verdict &&
    run(
      () => (it.mine ? giveFeedback({ id: it._id as Id<"hrRecords">, recommendation: verdict, feedback: text }) : feedbackOn({ applicantId: it.applicantId!, recommendation: verdict, feedback: text })),
      "Your feedback is saved."
    );

  return shell(
    <>
      <header className="border-b border-[var(--border-subtle)] px-6 py-5">
        <p className="text-[12px] font-medium text-[var(--accent-employee-text)]">Recruitment interview</p>
        <h1 className="mt-1 text-[20px] font-semibold tracking-tight text-[var(--text-primary)]">{it.candidate}</h1>
        <p className="text-[13px] text-[var(--text-secondary)]">{[it.role, it.round].filter(Boolean).join(" · ")}</p>
      </header>

      <section className="flex flex-col gap-2.5 px-6 py-5 text-[13px] text-[var(--text-primary)]">
        <p className={ROW}>
          <span className="text-[var(--text-muted)]">When</span>
          <span>
            {when}
            {it.mode ? ` · ${it.mode}` : ""}
          </span>
        </p>
        <p className={ROW}>
          <span className="text-[var(--text-muted)]">Interviewer</span>
          <span>{it.mine ? "You" : it.interviewer || "Not set"}</span>
        </p>
        {about.length > 0 && (
          <p className={ROW}>
            <span className="text-[var(--text-muted)]">Candidate</span>
            <span className="tabular-nums">{about.join(" · ")}</span>
          </p>
        )}
        {it.notes && (
          <p className={ROW}>
            <span className="text-[var(--text-muted)]">Notes</span>
            <span className="whitespace-pre-wrap">{it.notes}</span>
          </p>
        )}
        <div className="mt-1 flex flex-wrap gap-2">
          {it.resume && (
            <Button variant="secondary" onClick={() => window.open(it.resume, "_blank", "noopener")}>
              <FileText size={14} />
              Open resume
            </Button>
          )}
          {it.meetLink && on && !it.said && !done && (
            <Button variant="secondary" onClick={() => window.open(it.meetLink, "_blank", "noopener")}>
              <Video size={14} />
              Join the call
            </Button>
          )}
        </div>
      </section>

      <section aria-label="Your feedback" className="border-t border-[var(--border-subtle)] px-6 py-5">
        {done ? (
          <div role="status" className="flex flex-col gap-2 text-[14px] text-[var(--text-primary)]">
            <p className="font-semibold">{done}</p>
            <p className="text-[var(--text-secondary)]">HR has it. You can close this tab.</p>
            {back}
          </div>
        ) : it.mine && it.said ? (
          <div className="flex flex-col gap-2 text-[14px] text-[var(--text-primary)]">
            <p>
              <span className="text-[var(--text-secondary)]">You said: </span>
              <span className="font-semibold">{it.said}</span>
            </p>
            {it.feedback && <p className="whitespace-pre-wrap text-[13px]">{it.feedback}</p>}
            {back}
          </div>
        ) : !open ? (
          <div className="flex flex-col gap-2 text-[14px] text-[var(--text-secondary)]">
            <p>Feedback on this interview is closed.</p>
            {back}
          </div>
        ) : (
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">How was it?</h2>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Your verdict">
              {(Object.keys(VERDICTS) as Verdict[]).map((key) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={verdict === key}
                  onClick={() => setVerdict(key)}
                  className={`h-control rounded-control border px-3 text-[13px] font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-admin)] ${
                    verdict === key ? "border-[var(--text-primary)] bg-[var(--text-primary)] text-white" : "border-[var(--border)] bg-white text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {VERDICTS[key].label}
                </button>
              ))}
            </div>
            <Textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              aria-label="Your feedback"
              placeholder="What stood out, any concerns, and why"
              maxLength={5000}
              className="min-h-[110px] text-[13px]"
            />
            {problem && (
              <p role="alert" className="rounded-control bg-[var(--danger-dim)] px-3 py-2 text-[13px] text-[var(--danger)]">
                {problem}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-between gap-3">
              {it.applicantId ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => window.confirm(`Mark ${it.candidate} as a no show?`) && run(() => noShow({ applicantId: it.applicantId!, interviewId: it._id as Id<"hrRecords"> }), "Marked as a no show.")}
                  className="rounded px-1 text-[13px] text-[var(--text-muted)] hover:text-[var(--danger)] disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-admin)]"
                >
                  They did not show up
                </button>
              ) : (
                <span />
              )}
              <div className="flex items-center gap-3">
                <Link href="/dashboard" className="text-[13px] text-[var(--text-muted)] hover:text-[var(--text-primary)]">
                  Later
                </Link>
                <Button type="submit" loading={busy} disabled={!verdict || !text.trim()}>
                  Send to HR
                </Button>
              </div>
            </div>
          </form>
        )}
      </section>
    </>
  );
}
