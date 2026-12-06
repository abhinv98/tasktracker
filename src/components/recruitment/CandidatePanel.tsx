"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { Button, Skeleton, SkeletonList, Textarea, useToast } from "@/components/ui";
import { iconButtonClass } from "@/components/ui/classes";
import { useConfirm } from "@/components/ui/ConfirmModal";
import { POSITION_STATUSES, VERDICTS, positionStatus, stageMeta, type PositionStatus, type Stage, type Verdict } from "@/lib/recruitStages";
import { DECISIONS, Decide, UNDATED, useLast, useMoveApplicants } from "./ApplicantsTable";
import { MoveApplicants } from "./MoveApplicants";
import {
  formatLpa, formatYears, formatNotice,
  parseCtcLpa, parseYears, parseNoticeDays,
} from "@/lib/recruitParse";
import {
  X, FileText, ExternalLink, Mail, StickyNote, ArrowLeftRight, ArrowRight, Trash2, ChevronLeft, ChevronRight,
} from "lucide-react";

function when(ts: number) {
  return new Date(ts).toLocaleString("en-GB", {
    day: "numeric", month: "short", year: "2-digit", hour: "numeric", minute: "2-digit", hour12: true,
  });
}

const KEYS: Record<string, PositionStatus> = { s: "shortlisted", h: "on_hold", r: "rejected" };

/**
 * Everything about one applicant, in a slide-over: who they are, their CV, and
 * the decision. Given the list it was opened from, it steps through it: S, H or
 * R decides and moves on to the next person, the arrow keys look without deciding.
 */
const fmtDay = (date: string) => new Date(`${date}T00:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

export function CandidatePanel({
  candidateId,
  order = [],
  onGo,
  onClose,
  onOpenOther,
  onDecided,
  onMoved,
  team,
}: {
  candidateId: Id<"recruitCandidates">;
  /** The team shortlisting from here puts them in, where the position hires into several. */
  team?: { _id: string; name: string };
  /** The list it was opened from, as it stood then. */
  order?: Id<"recruitCandidates">[];
  onGo?: (id: Id<"recruitCandidates">) => void;
  onClose: () => void;
  onOpenOther?: (id: Id<"recruitCandidates">, jobSourceId: number) => void;
  /** Told what was done from here as it is pressed, so the list behind can show it on their row. `done`: whether it went through. */
  onDecided?: (id: Id<"recruitCandidates">, to: PositionStatus, done: Promise<boolean>) => void;
  onMoved?: (id: Id<"recruitCandidates">, to: { id: number; name: string }) => void;
}) {
  // The last person stays on screen while the next one loads, so stepping does not flicker.
  const c = useLast(useQuery(api.recruitment.getCandidate, { candidateId }));
  const ready = c?._id === candidateId;
  const moveApplicants = useMoveApplicants();
  const addNote = useMutation(api.recruitment.addNote);
  const feedbackOn = useMutation(api.hrOps.feedbackOn);
  // What is being written about each person: a verdict and why.
  const [verdicts, setVerdicts] = useState<Record<string, { verdict?: Verdict; text: string }>>({});
  const mine = verdicts[candidateId] ?? { text: "" };
  const setMine = (change: Partial<{ verdict: Verdict; text: string }>) => setVerdicts((v) => ({ ...v, [candidateId]: { ...mine, ...change } }));
  const [sending, setSending] = useState(false);
  async function sendFeedback() {
    if (!mine.verdict || !mine.text.trim() || !ready) return;
    setSending(true);
    try {
      await feedbackOn({ applicantId: candidateId, recommendation: mine.verdict, feedback: mine.text });
      toast("success", c?.full ? "Feedback saved" : "Feedback sent to HR");
      setVerdicts((v) => ({ ...v, [candidateId]: { text: "" } }));
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "Could not save your feedback");
    } finally {
      setSending(false);
    }
  }
  const noShow = useMutation(api.hrOps.noShow);
  const clearFeedback = useMutation(api.hrOps.clearFeedback);
  const askConfirm = useConfirm();
  function markNoShow() {
    askConfirm({
      title: `${c?.name ?? "They"} did not show up?`,
      message: "Their interview is marked No show, and their row under Candidates says so.",
      confirmLabel: "Mark",
      onConfirm: async () => {
        await noShow({ applicantId: candidateId });
        toast("success", "Marked as no show");
      },
    });
  }
  function removeFeedback(id: Id<"hrRecords">, wasNoShow: boolean) {
    askConfirm({
      title: wasNoShow ? "Remove the no show?" : "Remove this feedback?",
      message: wasNoShow ? "The no show is taken back." : "The verdict and what was written are removed. This cannot be undone.",
      confirmLabel: "Remove",
      onConfirm: async () => {
        await clearFeedback({ id });
        toast("success", wasNoShow ? "No show removed" : "Feedback removed");
      },
    });
  }
  const deleteActivity = useMutation(api.recruitment.deleteActivity);
  const { toast } = useToast();
  const [saving, setSaving] = useState(false);
  const [moving, setMoving] = useState(false);

  // What is typed belongs to the person it was typed on, also while stepping through the list.
  const [notes, setNotes] = useState<Record<string, string>>({});
  const note = notes[candidateId] ?? "";
  const setNote = (text: string) => setNotes((n) => ({ ...n, [candidateId]: text }));

  const at = order.indexOf(candidateId);
  const before = at > 0 ? order[at - 1] : undefined;
  const after = at >= 0 ? order[at + 1] : undefined;
  const go = (id?: Id<"recruitCandidates">) => id && onGo?.(id);

  function decide(to: PositionStatus) {
    if (!c || !ready) return;
    // A fresh application is dealt with: on to the next one straight away. If the
    // save fails, its message names the person.
    if (positionStatus(c.stage as Stage) === "new") go(after);
    // Saved first, on its own line: `onDecided?.(…, moveApplicants(…))` would skip the save where no onDecided is given.
    const saved = moveApplicants([candidateId], to, c.name, team?._id);
    onDecided?.(candidateId, to, saved);
  }

  // The page behind shouldn't scroll under the panel.
  useEffect(() => {
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = "";
    };
  }, []);

  // Escape closes, arrows step, S H R decide. Never while typing a note.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A dialog on top has the keyboard to itself.
      if (document.querySelector("dialog[open]")) return;
      if (e.key === "Escape") return e.defaultPrevented ? undefined : onClose();
      const el = e.target as HTMLElement;
      // Nor while giving feedback: after a verdict is picked, the next keys are the feedback, not a decision.
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable || el.closest("[data-feedback]")) return;
      if (e.key === "ArrowRight") go(after);
      else if (e.key === "ArrowLeft") go(before);
      else {
        // A key only decides. Taking a decision back is a click, so a second press cannot undo one.
        const to = KEYS[e.key.toLowerCase()];
        if (to && c && to !== positionStatus(c.stage as Stage)) decide(to);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  const isPdf = !!c?.resume && /\.pdf($|\?)/i.test(c.resume);
  /** The step they are at on Candidates, while they are in the running. */
  const inPlay = c?.onCandidates.find((row) => row.active)?.stage;
  const standing = POSITION_STATUSES.find((s) => s.value === positionStatus(c?.stage as Stage))!;

  async function saveNote() {
    if (!note.trim() || !ready) return;
    setSaving(true);
    try {
      await addNote({ candidateId, body: note });
      setNote("");
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "Failed");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className="fixed inset-0 z-40 bg-black/40" onClick={onClose} />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Candidate details"
        className="animate-slidePanelIn fixed right-0 top-0 z-50 flex h-full w-full max-w-[860px] flex-col bg-white shadow-2xl"
      >
        {c === undefined ? (
          <>
            <div className="flex h-14 shrink-0 items-center border-b border-[var(--border-subtle)] px-5">
              <Skeleton className="h-[15px] w-[180px]" />
            </div>
            <div className="p-6">
              <SkeletonList rows={4} what="the applicant" />
            </div>
          </>
        ) : c === null ? (
          <div className="p-6 text-[13px] text-[var(--text-secondary)]">Candidate not found.</div>
        ) : (
          <>
            {/* Header */}
            <div className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5">
              <div className="min-w-0">
                <h2 className="flex items-center gap-2 text-[15px] font-semibold text-[var(--text-primary)]">
                  <span className="truncate">{c.name}</span>
                  {/* Where they stand, in one look. It changes the moment something is done. */}
                  <span
                    className="inline-flex h-5 shrink-0 items-center gap-1.5 rounded-full border border-[var(--border)] px-2 text-[12px] font-medium text-[var(--text-secondary)]"
                    aria-label={`Status: ${standing.label}`}
                  >
                    <span className="h-1.5 w-1.5 rounded-full" style={{ background: standing.color }} aria-hidden />
                    {standing.label}
                    {standing.value === "shortlisted" && inPlay ? ` · ${inPlay}` : ""}
                  </span>
                </h2>
                <p className="mt-0.5 truncate text-[12px] text-[var(--text-muted)]">
                  {c.position || c.jobName}
                  {c.createdAt ? ` · applied ${when(c.createdAt).split(",")[0]}` : ` · applied b${UNDATED.slice(1)}`}
                  {c.through ? ` · through ${c.through}` : ""}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {order.length > 1 && (
                  <>
                    <span className="mr-1 text-[12px] tabular-nums text-[var(--text-muted)]">
                      {at + 1} of {order.length.toLocaleString()}
                    </span>
                    <button type="button" aria-label="Previous applicant" disabled={!before} onClick={() => go(before)} className={`${iconButtonClass} disabled:opacity-30`}>
                      <ChevronLeft size={16} />
                    </button>
                    <button type="button" aria-label="Next applicant" disabled={!after} onClick={() => go(after)} className={`${iconButtonClass} disabled:opacity-30`}>
                      <ChevronRight size={16} />
                    </button>
                  </>
                )}
                <button type="button" onClick={onClose} aria-label="Close panel" className={iconButtonClass}>
                  <X size={16} />
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-[var(--border-subtle)] px-6 py-3">
              <div className="flex flex-wrap gap-1">
                <Decide stage={c.stage as Stage} name={c.name} onMove={decide} large />
                {c.full && (
                  <Button type="button" variant="secondary" disabled={!ready} onClick={() => setMoving(true)}>
                    <ArrowLeftRight size={14} />
                    Move to another position
                  </Button>
                )}
              </div>
              {c.onCandidates.length > 0 ? (
                <span className="flex flex-wrap gap-x-3 text-[13px]">
                  {c.onCandidates.map((row) =>
                    c.full ? (
                      <Link
                        key={row._id}
                        href={`/recruitment/t/pipeline?open=${row._id}`}
                        className="font-medium text-[var(--accent-admin-text)] underline-offset-2 hover:underline"
                      >
                        On Candidates: {row.stage}
                        {row.round ? ` (${row.round})` : ""}
                      </Link>
                    ) : (
                      // Someone hiring for the position sees where HR has them; Candidates itself is HR's.
                      <span key={row._id} className="text-[var(--text-secondary)]">
                        With HR at: <span className="font-medium text-[var(--text-primary)]">{row.stage}</span>
                      </span>
                    )
                  )}
                </span>
              ) : (
                <span className="text-[12px] text-[var(--text-muted)]">
                  {DECISIONS.includes(positionStatus(c.stage as Stage) as (typeof DECISIONS)[number])
                    ? ""
                    : c.full
                      ? `Shortlisting puts them on Candidates${team ? ` for ${team.name}` : ""}, where interviews, tasks and the offer are.`
                      : "Shortlist the ones worth meeting. After the interview, your feedback goes here."}
                </span>
              )}
            </div>

            {/* Side by side from md up. On a phone one under the other, scrolled together, so neither is squeezed. */}
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto md:flex-row md:overflow-visible">
              {/* Left: facts, notes, timeline */}
              <div className="flex shrink-0 flex-col border-b border-[var(--border-subtle)] md:w-[46%] md:min-w-[320px] md:shrink md:overflow-y-auto md:border-b-0 md:border-r">
                <div className="grid grid-cols-2 gap-x-4 gap-y-3 px-6 py-4">
                  {[
                    ["Email", c.email, `mailto:${c.email}`],
                    ["Phone", c.number, c.number ? `tel:${c.number}` : null],
                    ["Experience", formatYears(parseYears(c.experience)), null],
                    ["Notice", formatNotice(parseNoticeDays(c.noticePeriod)), null],
                    ...(c.pay
                      ? [
                          ["Current", formatLpa(parseCtcLpa(c.currentCtc)), null],
                          ["Expected", formatLpa(parseCtcLpa(c.expectedCtc)), null],
                        ]
                      : []),
                  ].map(([label, value, href]) => (
                    <div key={label as string} className="min-w-0">
                      <p className="text-[12px] font-medium text-[var(--text-muted)]">
                        {label}
                      </p>
                      {value ? (
                        href ? (
                          <a href={href as string} className="block truncate text-[13px] text-[var(--text-primary)] hover:underline">
                            {value}
                          </a>
                        ) : (
                          <p className="truncate text-[13px] text-[var(--text-primary)]">{value}</p>
                        )
                      ) : (
                        <p className="text-[13px] text-[var(--text-muted)]">Not provided</p>
                      )}
                    </div>
                  ))}
                </div>

                {c.alsoApplied.length > 0 && (
                  <div className="mx-6 mb-4 rounded-md bg-[var(--bg-primary)] px-3 py-2">
                    <p className="text-[12px] font-medium text-[var(--text-primary)]">
                      Also applied for {c.alsoApplied.length} other{" "}
                      {c.alsoApplied.length === 1 ? "role" : "roles"}
                    </p>
                    <div className="mt-1 flex flex-col gap-0.5">
                      {c.alsoApplied.map((o) => (
                        <button
                          key={o._id}
                          onClick={() => onOpenOther?.(o._id, o.jobSourceId)}
                          className="text-left text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:underline underline-offset-2"
                        >
                          {o.jobName} — {stageMeta(o.stage as Stage).label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Interviews, and what each interviewer said. Anyone hiring for the position adds theirs here. */}
                {(c.interviews.length > 0 || c.onCandidates.some((row) => row.active)) && (
                  <section aria-label="Interview feedback" data-feedback className="mx-6 mb-4 rounded-lg border border-[var(--border)]">
                    <h3 className="border-b border-[var(--border-subtle)] px-3 py-2 text-[13px] font-semibold text-[var(--text-primary)]">Interview feedback</h3>
                    {c.interviews.length > 0 && (
                      <ul className="divide-y divide-[var(--border-subtle)]">
                        {c.interviews.map((it) => (
                          <li key={it._id} className="px-3 py-2">
                            <p className="flex flex-wrap items-center gap-x-2 text-[12px] text-[var(--text-muted)]">
                              <span>{[it.round || "Interview", it.date && fmtDay(it.date), it.time, it.mine ? "you" : it.by].filter(Boolean).join(" · ")}</span>
                              {it.noShow ? (
                                <span className="font-semibold text-[var(--danger)]">Did not show up</span>
                              ) : it.verdict in VERDICTS ? (
                                <span className={`font-semibold ${VERDICTS[it.verdict as Verdict].tone}`}>{VERDICTS[it.verdict as Verdict].label}</span>
                              ) : (
                                <span>{it.mine ? "your feedback is awaited" : "no feedback yet"}</span>
                              )}
                              {it.mayRemove && (it.noShow || it.verdict in VERDICTS) && (
                                <button
                                  type="button"
                                  onClick={() => removeFeedback(it._id, it.noShow)}
                                  className="ml-auto rounded px-1 text-[12px] text-[var(--text-muted)] hover:text-[var(--danger)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-admin)]"
                                >
                                  Remove
                                </button>
                              )}
                            </p>
                            {it.feedback && <p className="mt-0.5 whitespace-pre-wrap text-[13px] text-[var(--text-primary)]">{it.feedback}</p>}
                          </li>
                        ))}
                      </ul>
                    )}
                    {c.onCandidates.some((row) => row.active) && (
                      <div className={`flex flex-col gap-2 px-3 py-2.5 ${c.interviews.length ? "border-t border-[var(--border-subtle)]" : ""}`}>
                        <div className="flex items-baseline justify-between gap-2">
                          <p className="text-[12px] font-medium text-[var(--text-secondary)]">After you have met them, how was it?</p>
                          <button
                            type="button"
                            disabled={!ready}
                            onClick={markNoShow}
                            className="rounded px-1 text-[12px] text-[var(--text-muted)] hover:text-[var(--danger)] disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-admin)]"
                          >
                            They did not show up
                          </button>
                        </div>
                        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Your verdict">
                          {(Object.keys(VERDICTS) as Verdict[]).map((key) => (
                            <button
                              key={key}
                              type="button"
                              aria-pressed={mine.verdict === key}
                              onClick={() => setMine({ verdict: key })}
                              className={`h-control rounded-control border px-3 text-[13px] font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-admin)] ${
                                mine.verdict === key
                                  ? "border-[var(--text-primary)] bg-[var(--text-primary)] text-white"
                                  : "border-[var(--border)] bg-white text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                              }`}
                            >
                              {VERDICTS[key].label}
                            </button>
                          ))}
                        </div>
                        {mine.verdict && (
                          <>
                            <Textarea
                              value={mine.text}
                              onChange={(e) => setMine({ text: e.target.value })}
                              aria-label="Your feedback"
                              autoFocus
                              placeholder="What stood out, any concerns, and why"
                              maxLength={5000}
                              className="min-h-[70px] text-[13px]"
                            />
                            <div className="flex justify-end">
                              <Button loading={sending} disabled={!mine.text.trim() || !ready} onClick={sendFeedback}>
                                {c.full ? "Save feedback" : "Send to HR"}
                              </Button>
                            </div>
                          </>
                        )}
                      </div>
                    )}
                  </section>
                )}

                {/* Note composer */}
                <div className="px-6 pb-3">
                  <Textarea
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="Add a note — what was said, what's next…"
                    className="min-h-[70px] text-[13px]"
                  />
                  <div className="mt-2 flex justify-end">
                    <Button loading={saving} disabled={!note.trim() || !ready} onClick={saveNote}>
                      <StickyNote size={14} />
                      Add note
                    </Button>
                  </div>
                </div>

                {/* Timeline */}
                <div className="flex flex-col gap-2 px-6 pb-6">
                  <p className="text-[12px] font-medium text-[var(--text-muted)]">
                    History
                  </p>
                  {c.timeline.length === 0 ? (
                    <p className="text-[12px] text-[var(--text-muted)]">
                      Nothing recorded yet.
                    </p>
                  ) : (
                    c.timeline.map((t) => (
                      <div key={t.id} className="group flex gap-2.5 border-b border-[var(--border-subtle)] pb-2 last:border-0">
                        <div className="mt-0.5 shrink-0 text-[var(--text-muted)]">
                          {t.kind === "note" ? (
                            <StickyNote size={14} />
                          ) : t.kind === "email" ? (
                            <Mail size={14} className={t.ok ? "" : "text-[var(--danger)]"} />
                          ) : t.kind === "move" ? (
                            <ArrowLeftRight size={14} />
                          ) : (
                            <ArrowRight size={14} />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          {t.kind === "stage" ? (
                            <p className="text-[13px] text-[var(--text-primary)]">
                              {stageMeta((t.fromStage ?? "applied") as Stage).label} →{" "}
                              <strong>{stageMeta((t.toStage ?? "applied") as Stage).label}</strong>
                              {t.body ? ` — ${t.body}` : ""}
                            </p>
                          ) : t.kind === "email" ? (
                            <p className="text-[13px] text-[var(--text-primary)]">
                              {t.ok ? "Emailed" : "Email failed"} — {t.body}
                            </p>
                          ) : (
                            <p className="whitespace-pre-wrap text-[13px] text-[var(--text-primary)]">
                              {t.kind === "move" ? `Moved: ${t.body[0].toLowerCase()}${t.body.slice(1)}` : t.body}
                            </p>
                          )}
                          <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                            {[t.who, when(t.at)].filter(Boolean).join(" · ")}
                          </p>
                        </div>
                        {t.kind === "note" && (
                          <button
                            onClick={() =>
                              deleteActivity({ activityId: t.id as Id<"recruitActivity"> })
                            }
                            aria-label="Delete note"
                            className="shrink-0 self-start inline-flex items-center justify-center h-6 w-6 rounded-md text-[var(--text-muted)] opacity-0 transition-[opacity,color,background-color] hover:text-[var(--danger)] hover:bg-[var(--danger-dim)] group-hover:opacity-100 focus-visible:opacity-100"
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>

              {/* Right: the CV itself, rendered rather than linked away to */}
              <div className="flex min-h-[70vh] min-w-0 flex-1 flex-col bg-[var(--bg-primary)] md:min-h-0">
                <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2">
                  <span className="text-[12px] font-medium text-[var(--text-muted)]">
                    Résumé
                  </span>
                  <div className="flex items-center gap-1">
                    {c.portfolioLink && (
                      <a
                        href={c.portfolioLink}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
                      >
                        <ExternalLink size={14} />
                        Portfolio
                      </a>
                    )}
                    {c.resume && (
                      <a
                        href={c.resume}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
                      >
                        <FileText size={14} />
                        Open
                      </a>
                    )}
                  </div>
                </div>
                {isPdf ? (
                  <iframe
                    src={c.resume}
                    title={`Résumé — ${c.name}`}
                    className="w-full flex-1 border-0"
                  />
                ) : (
                  <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
                    <FileText size={26} className="text-[var(--text-muted)]" />
                    <p className="text-[13px] text-[var(--text-secondary)]">
                      {c.resume
                        ? "This CV is a link rather than a PDF, so it can't be shown here."
                        : "No résumé on file."}
                    </p>
                    {c.resume && (
                      <a
                        href={c.resume}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[12px] font-medium text-[var(--accent-admin-text)] hover:underline"
                      >
                        Open it in a new tab
                      </a>
                    )}
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </aside>
      {moving && c && (
        <MoveApplicants ids={[candidateId]} who={c.name} from={c.positionId} onClose={() => setMoving(false)} onMoved={(to) => onMoved?.(candidateId, to)} />
      )}
    </>
  );
}
