"use client";

import { useAction, useMutation, useQuery } from "convex/react";
import { useRef, useState } from "react";
import Link from "next/link";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { Button, Modal, PageHeader, Panel, PanelEmpty, Select, useToast } from "@/components/ui";
import { ActionItemActions } from "@/components/EchoActionItems";
import { ArrowLeft, Mail } from "lucide-react";

export const meetingWhen = (ms: number) =>
  new Date(ms).toLocaleString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

export const meetingLength = (ms: number) => {
  const minutes = Math.round(ms / 60000);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
};

const when = meetingWhen;
const length = meetingLength;

/** One block of the notes: the shared panel frame with padded content. */
function Section({ title, count, children }: { title: string; count?: number; children: React.ReactNode }) {
  return (
    <Panel title={title} count={count}>
      <div className="px-4 py-3.5">{children}</div>
    </Panel>
  );
}

/** One meeting in full: the notes, who was in it, where it is filed, and the
 *  recording with its transcript. Used by My Meetings and by Recruitment. */
export function MeetingDetail({
  meetingId,
  onBack,
  backLabel = "All meetings",
}: {
  meetingId: Id<"echoMeetings">;
  onBack: () => void;
  backLabel?: string;
}) {
  const m = useQuery(api.echo.get, { meetingId });
  const brands = useQuery(api.echo.brandOptions, {});
  const setBrand = useMutation(api.echo.setBrand);
  // Positions this person may file a meeting under: empty unless they work in recruitment.
  const positions = useQuery(api.echo.recruitFolders, {});
  const setRecruitFolder = useMutation(api.echo.setRecruitFolder);
  const removeViewer = useMutation(api.echo.removeViewer);
  const recordingUrl = useAction(api.echo.recordingUrl);
  const { toast } = useToast();
  const audio = useRef<HTMLAudioElement>(null);
  const [recording, setRecording] = useState<string | null>(null);
  const [mailing, setMailing] = useState(false);
  const people = m ? [...m.attendees.map((a) => a.name), ...m.seenNames] : [];

  /** Loads the recording (the link is made on demand and expires) and plays it from `seconds`. */
  const play = async (seconds = 0) => {
    const el = audio.current;
    if (!el) return;
    if (!recording) {
      const src = await recordingUrl({ meetingId }).catch(() => null);
      if (!src) return toast("error", "The recording is not available");
      el.src = src;
      setRecording(src);
    }
    const start = () => {
      el.currentTime = seconds;
      void el.play();
    };
    if (el.readyState >= 1) start();
    else el.addEventListener("loadedmetadata", start, { once: true });
  };

  return (
    <div className="p-4 sm:p-6 lg:p-8">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-1.5 text-[13px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors mb-4"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden /> {backLabel}
      </button>
      {m === undefined ? (
        <p className="text-[13px] text-[var(--text-secondary)]">Loading...</p>
      ) : m === null ? (
        <p className="text-[13px] text-[var(--text-secondary)]">This meeting is not available.</p>
      ) : (
        <>
          <PageHeader
            title={m.title}
            subtitle={`${when(m.startedAt)} · ${length(m.durationMs)}${
              m.notesEmailed
                ? ` · Notes emailed on ${new Date(m.notesEmailed.at).toLocaleDateString("en-IN", { day: "numeric", month: "short" })} to ${m.notesEmailed.count} ${m.notesEmailed.count === 1 ? "person" : "people"}`
                : ""
            }`}
            actions={
              // Never offered for an interview or hiring call: the server refuses those too.
              m.notes && !m.notes.refused && (
                <Button variant="secondary" onClick={() => setMailing(true)}>
                  <Mail className="h-4 w-4" aria-hidden /> Email notes
                </Button>
              )
            }
          />
          {mailing && m.notes && (
            <EmailNotes
              meetingId={meetingId}
              to={m.notes.to}
              noEmail={m.notes.noEmail}
              applicants={m.notes.applicants}
              sentBefore={m.notesEmailed}
              onClose={() => setMailing(false)}
            />
          )}
          {/* The notes on the left; who, where it is filed, and the recording
              with its transcript beside them, so a line can be played while
              reading the summary. Below xl the rail stacks under the notes. */}
          <div className="grid gap-4 xl:grid-cols-5 items-start">
            <div className="min-w-0 flex flex-col gap-4 xl:col-span-3">
              <Section title="Summary">
                {m.summary.length === 0 ? (
                  <p className="text-[13px] text-[var(--text-muted)]">
                    {m.transcript.trim()
                      ? "There was nothing in this meeting to summarise."
                      : "No speech was picked up in this recording, so there are no notes. If people were talking, they may have been muted in Meet."}
                  </p>
                ) : (
                  <ul className="list-disc pl-5 text-[13px] leading-relaxed text-[var(--text-primary)] flex flex-col gap-1.5">
                    {m.summary.map((s, i) => (
                      <li key={i}>{s}</li>
                    ))}
                  </ul>
                )}
              </Section>
              <Panel title="Action items" count={m.actionItems.length}>
                {m.actionItems.length === 0 ? (
                  <PanelEmpty>None found.</PanelEmpty>
                ) : (
                  <ul className="divide-y divide-[var(--border-subtle)]">
                    {m.actionItems.map((a, i) => {
                      // Given to me: answer it here, or see the task it became.
                      const mine = m.myItems.find((x) => x.task === a.task);
                      return (
                        <li key={i} className="px-4 py-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                          <div className="min-w-0">
                            <p className="text-[13px] font-medium text-[var(--text-primary)]">{a.task}</p>
                            <p className="text-[12px] text-[var(--text-muted)] mt-0.5">
                              {a.ownerName ?? "No owner yet"}
                              {(a.dueDate || a.dueText) && ` · due ${a.dueDate ?? a.dueText}`}
                            </p>
                            {mine?.made && (
                              <p className="text-[12px] text-[var(--text-secondary)] mt-0.5">
                                Task:{" "}
                                <Link
                                  href={`/brief/${mine.made.briefId}?task=${mine.made._id}`}
                                  className="font-medium text-[var(--text-primary)] hover:underline"
                                >
                                  {mine.made.title}
                                </Link>
                              </p>
                            )}
                          </div>
                          {mine?.status === "suggested" && (
                            <ActionItemActions item={{ _id: mine._id, task: mine.task, dueDate: mine.dueDate, brandId: m.brandId }} />
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </Panel>
              {m.decisions.length > 0 && (
                <Section title="Decisions" count={m.decisions.length}>
                  <ul className="list-disc pl-5 text-[13px] leading-relaxed text-[var(--text-primary)] flex flex-col gap-1.5">
                    {m.decisions.map((d, i) => (
                      <li key={i}>
                        {d.text}
                        {d.by && <span className="text-[var(--text-muted)]"> · {d.by}</span>}
                      </li>
                    ))}
                  </ul>
                </Section>
              )}
              {m.openQuestions.length > 0 && (
                <Section title="Open questions" count={m.openQuestions.length}>
                  <ul className="list-disc pl-5 text-[13px] leading-relaxed text-[var(--text-primary)] flex flex-col gap-1.5">
                    {m.openQuestions.map((q, i) => (
                      <li key={i}>{q}</li>
                    ))}
                  </ul>
                </Section>
              )}
              {m.nextMeeting && (
                <Section title="Next meeting">
                  <p className="text-[13px] text-[var(--text-primary)]">{m.nextMeeting}</p>
                </Section>
              )}
            </div>

            <aside className="min-w-0 flex flex-col gap-4 xl:col-span-2">
              <Panel title="Details">
                <dl className="px-4 py-3.5 grid grid-cols-[72px_1fr] gap-x-3 gap-y-2 text-[13px]">
                  <dt className="text-[var(--text-muted)]">When</dt>
                  <dd className="text-[var(--text-primary)]">{when(m.startedAt)}</dd>
                  <dt className="text-[var(--text-muted)]">Length</dt>
                  <dd className="text-[var(--text-primary)] tabular-nums">{length(m.durationMs)}</dd>
                  <dt className="text-[var(--text-muted)]">People</dt>
                  <dd className="text-[var(--text-primary)]">
                    {people.length ? [...new Set(people)].join(", ") : "Not known"}
                  </dd>
                  {m.recordedBy && (
                    <>
                      <dt className="text-[var(--text-muted)]">Recorded</dt>
                      <dd className="text-[var(--text-primary)]">
                        by {m.recordedBy}&apos;s Echo.{" "}
                        {m.viaRecruitment
                          ? "They filed it under Recruitment, which is why you can read it."
                          : "You were in the same call, so the notes are shared with you."}
                      </dd>
                    </>
                  )}
                  {m.sharedWith.length > 0 && (
                    <>
                      <dt className="text-[var(--text-muted)]">Shared</dt>
                      <dd className="text-[var(--text-primary)]">
                        <p className="text-[var(--text-secondary)]">
                          Their Echo was in the same call, so they see these notes too.
                        </p>
                        <ul className="mt-1 flex flex-col gap-1">
                          {m.sharedWith.map((p) => (
                            <li key={p.userId} className="flex items-center justify-between gap-2">
                              <span>{p.name}</span>
                              {m.mine && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    removeViewer({ meetingId, userId: p.userId }).catch((err) =>
                                      toast("error", err instanceof Error ? err.message : "Could not remove them")
                                    )
                                  }
                                  className="text-[12px] font-medium text-[var(--text-muted)] hover:text-[var(--danger)] transition-colors"
                                >
                                  Remove
                                </button>
                              )}
                            </li>
                          ))}
                        </ul>
                      </dd>
                    </>
                  )}
                  {m.continuesSessionId && (
                    <>
                      <dt className="text-[var(--text-muted)]">Note</dt>
                      <dd className="text-[var(--text-primary)]">
                        This carries on from an earlier recording of the same call, made before its recorder left.
                      </dd>
                    </>
                  )}
                </dl>
                {m.canFile && (
                <div className="px-4 py-3.5 border-t border-[var(--border-subtle)]">
                  {m.mine ? (
                    <>
                      <Select
                        label="Brand folder"
                        value={m.brandId ?? ""}
                        onChange={(e) =>
                          setBrand({
                            meetingId,
                            brandId: (e.target.value || null) as Id<"brands"> | null,
                          }).catch((err) =>
                            toast("error", err instanceof Error ? err.message : "Could not file it")
                          )
                        }
                        options={[
                          { value: "", label: "Not filed under a brand" },
                          ...(brands ?? []).map((b) => ({ value: b._id, label: b.name })),
                        ]}
                      />
                      <p className="text-[12px] text-[var(--text-muted)] mt-2">
                        {m.brandId
                          ? `${
                              m.brandSource === "auto" ? "Filed by Echo from who was in the meeting. " : ""
                            }The notes are also in this brand's Meeting Minutes, and Echo files the next meeting with these people here by itself.`
                          : "Pick the brand once. Echo remembers the people in this meeting and files their next one by itself."}
                      </p>
                    </>
                  ) : (
                    // Filing belongs to whoever recorded it, so two people cannot file one meeting two ways.
                    <p className="text-[13px] text-[var(--text-secondary)]">
                      <span className="text-[var(--text-muted)]">Brand folder</span>{" "}
                      <span className="font-medium text-[var(--text-primary)]">{m.brandName ?? "Not filed under a brand"}</span>
                      . {m.recordedBy} can change it.
                    </p>
                  )}
                </div>
                )}
                {/* An interview or hiring call can also go into Recruitment, where
                    HR and the people hiring for that position can read it. */}
                {/* Still shown to an owner who has since lost their positions, so they can take it out. */}
                {m.mine && ((positions?.length ?? 0) > 0 || m.recruitJobSourceId != null) ? (
                  <div className="px-4 py-3.5 border-t border-[var(--border-subtle)]">
                    <Select
                      label="Recruitment folder"
                      value={m.recruitJobSourceId != null ? String(m.recruitJobSourceId) : ""}
                      onChange={(e) =>
                        setRecruitFolder({
                          meetingId,
                          jobSourceId: e.target.value ? Number(e.target.value) : null,
                        }).catch((err) => toast("error", err instanceof Error ? err.message : "Could not file it"))
                      }
                      options={[
                        { value: "", label: "Not in Recruitment" },
                        ...(positions ?? []).map((p) => ({ value: String(p.id), label: p.name })),
                        ...(m.recruitJobSourceId != null && !(positions ?? []).some((p) => p.id === m.recruitJobSourceId)
                          ? [{ value: String(m.recruitJobSourceId), label: m.recruitJobName ?? "A position" }]
                          : []),
                      ]}
                    />
                    <p className="text-[12px] text-[var(--text-muted)] mt-2">
                      {m.recruitJobSourceId != null
                        ? "HR and everyone hiring for this position can read these notes and play the recording under Recruitment, Meetings."
                        : "Optional. Pick a position to share this meeting with HR and the people hiring for it."}
                    </p>
                  </div>
                ) : (
                  m.recruitJobName && (
                    <p className="px-4 py-3.5 border-t border-[var(--border-subtle)] text-[13px] text-[var(--text-secondary)]">
                      <span className="text-[var(--text-muted)]">Recruitment folder</span>{" "}
                      <span className="font-medium text-[var(--text-primary)]">{m.recruitJobName}</span>
                    </p>
                  )
                )}
              </Panel>

              <Panel title="Transcript">
                {m.hasRecording && (
                  <div className="px-4 py-3 border-b border-[var(--border-subtle)]">
                    {!recording && (
                      <Button variant="secondary" onClick={() => play()}>
                        Listen to the recording
                      </Button>
                    )}
                    <audio
                      ref={audio}
                      controls
                      className={recording ? "w-full" : "hidden"}
                      // The link expires after a few hours: drop it, so Listen comes back and fetches a new one.
                      onError={() => {
                        if (!recording) return;
                        setRecording(null);
                        toast("error", "The recording stopped loading. Press Listen again.");
                      }}
                    />
                    <p className="text-[12px] text-[var(--text-muted)] mt-2">
                      Click a line below to hear the meeting from that moment.
                    </p>
                  </div>
                )}
                {!m.transcript.trim() ? (
                  <PanelEmpty>No speech was picked up.</PanelEmpty>
                ) : (
                <>
                <div className="px-4 pt-3">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      // The transcript as a plain text file, named after the meeting.
                      const url = URL.createObjectURL(new Blob([`${m.title}\n\n${m.transcript}\n`], { type: "text/plain;charset=utf-8" }));
                      const link = Object.assign(document.createElement("a"), { href: url, download: `${m.title.replace(/[^\w\- ]+/g, "").trim() || "meeting"} transcript.txt` });
                      link.click();
                      URL.revokeObjectURL(url);
                    }}
                  >
                    Download transcript
                  </Button>
                </div>
                <div className="px-4 py-3 max-h-[60vh] overflow-y-auto flex flex-col text-[12px] leading-5 text-[var(--text-primary)]">
                  {m.transcript.split("\n").map((line, i) => {
                    const at = line.match(/^\[(\d+):(\d\d)\]/);
                    // With a recording, a line plays the meeting from that moment.
                    return at && m.hasRecording ? (
                      <button
                        key={i}
                        type="button"
                        onClick={() => play(Number(at[1]) * 60 + Number(at[2]))}
                        className="text-left rounded px-1 -mx-1 hover:bg-[var(--bg-hover)] transition-colors"
                      >
                        {line}
                      </button>
                    ) : (
                      <p key={i}>{line}</p>
                    );
                  })}
                </div>
                </>
                )}
              </Panel>
            </aside>
          </div>
        </>
      )}
    </div>
  );
}

/** The owner's confirm step before the notes go out: everyone in the meeting
 *  with an address, ticked, and who will not get them: job applicants, and
 *  anyone without an address. */
function EmailNotes({
  meetingId,
  to,
  noEmail,
  applicants,
  sentBefore,
  onClose,
}: {
  meetingId: Id<"echoMeetings">;
  to: { name: string; email: string }[];
  noEmail: string[];
  applicants: string[];
  sentBefore?: { at: number; count: number };
  onClose: () => void;
}) {
  const emailNotes = useAction(api.echo.emailNotes);
  const { toast } = useToast();
  const [ticked, setTicked] = useState(() => new Set(to.map((p) => p.email)));
  const [sending, setSending] = useState(false);

  async function send() {
    setSending(true);
    try {
      const { sent, reason } = await emailNotes({ meetingId, emails: [...ticked] });
      if (sent > 0) toast("success", `Sent to ${sent} ${sent === 1 ? "person" : "people"}${reason ? `. Some did not go: ${reason}` : ""}`);
      else toast("error", reason || "The notes were not sent");
      if (sent > 0) onClose();
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "The notes were not sent");
    } finally {
      setSending(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Email the notes"
      footer={
        <>
          <Button variant="ghost" type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={send} disabled={ticked.size === 0} loading={sending}>
            {sentBefore ? "Send again" : "Send"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-[13px]">
        {sentBefore && (
          <p className="text-[var(--warning)]">
            These notes were already emailed on {meetingWhen(sentBefore.at)} to {sentBefore.count}{" "}
            {sentBefore.count === 1 ? "person" : "people"}. Send them again?
          </p>
        )}
        <p className="text-[var(--text-secondary)]">
          Each person gets their own email with the summary, action items, decisions and open questions. Replies come to you.
        </p>
        {to.length === 0 && applicants.length === 0 && (
          <p className="text-[var(--text-muted)]">Nobody in this meeting has an email address on the invite.</p>
        )}
        <ul className="flex flex-col gap-1.5">
          {to.map((p) => (
            <li key={p.email}>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={ticked.has(p.email)}
                  onChange={(e) => {
                    const next = new Set(ticked);
                    if (e.target.checked) next.add(p.email);
                    else next.delete(p.email);
                    setTicked(next);
                  }}
                />
                <span className="text-[var(--text-primary)]">{p.name}</span>
                <span className="text-[var(--text-muted)]">{p.email}</span>
              </label>
            </li>
          ))}
          {applicants.map((name) => (
            <li key={`applicant ${name}`} className="flex items-center gap-2 text-[var(--text-muted)]">
              <input type="checkbox" disabled checked={false} readOnly />
              {name} · a job applicant
            </li>
          ))}
          {noEmail.map((name) => (
            <li key={name} className="flex items-center gap-2 text-[var(--text-muted)]">
              <input type="checkbox" disabled checked={false} readOnly />
              {name} · no email address
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}
