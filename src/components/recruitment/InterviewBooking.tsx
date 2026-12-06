"use client";

import { useState } from "react";
import Link from "next/link";
import { useAction, useMutation, useQuery } from "convex/react";
import { Plus, Trash2 } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button, SkeletonList, TimePicker, useToast } from "@/components/ui";
import { fieldClass, iconButtonDangerClass } from "@/components/ui/classes";
import { TRACKERS } from "@/convex/lib/hrTrackers";
import { DAYS, LENGTHS, type Window } from "@/convex/lib/slots";

const errorText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

/**
 * When someone takes interviews: weekly free times in India time, cut into
 * slots. Candidates book these from the link HR sends them. HR and super
 * admins can set anyone's.
 */
export function InterviewSlots({ userId: initial }: { userId?: string }) {
  const [userId, setUserId] = useState(initial);
  const data = useQuery(api.booking.slots, { userId });
  const save = useMutation(api.booking.saveSlots);
  const googleAuthUrl = useAction(api.echo.googleAuthUrl);
  const { toast } = useToast();
  // What is typed, for the person it was typed for; the saved value otherwise.
  const [draft, setDraft] = useState<{ for: string; windows: Window[]; minutes: number } | null>(null);
  const [saving, setSaving] = useState(false);

  if (data === undefined) {
    return (
      <div className="max-w-2xl">
        <SkeletonList rows={3} what="interview slots" />
      </div>
    );
  }
  if (data === null) return <p className="text-[13px] text-[var(--text-muted)]">You cannot set these slots.</p>;
  const mine = draft?.for === data.userId ? draft : { for: data.userId, windows: data.windows, minutes: data.minutes };
  const edit = (change: Partial<typeof mine>) => setDraft({ ...mine, ...change });
  const setWindow = (i: number, change: Partial<Window>) => edit({ windows: mine.windows.map((w, j) => (j === i ? { ...w, ...change } : w)) });
  const who = data.self ? "your" : `${data.name}'s`;

  async function submit() {
    setSaving(true);
    try {
      await save({ userId: data!.userId, windows: mine.windows, minutes: mine.minutes });
      setDraft(null);
      toast("success", "Interview slots saved");
    } catch (e) {
      toast("error", errorText(e, "Could not save the slots"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex max-w-2xl flex-col gap-4">
      {data.people && (
        <label className="text-[12px] font-medium text-[var(--text-secondary)]">
          Whose slots
          <select value={data.userId} onChange={(e) => setUserId(e.target.value)} className={`${fieldClass} mt-1 block w-full sm:w-72`}>
            {data.people.map((p) => (
              <option key={p._id} value={p._id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      )}

      {data.calendar !== "write" && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-[var(--warning-dim)] px-3 py-2.5 text-[13px] text-[var(--text-primary)]">
          <span>
            {data.self
              ? data.calendar === "read"
                ? "Your Google Calendar is connected to read only. Reconnect it so bookings go on your calendar with a Meet link."
                : "Connect your Google Calendar first. Bookings go on it with a Meet link, and your busy times are left out."
              : `${data.name} has to ${data.calendar === "read" ? "reconnect" : "connect"} Google Calendar from their profile before slots can be set.`}
          </span>
          {data.self && (
            <Button
              variant="secondary"
              onClick={async () => {
                try {
                  window.location.href = await googleAuthUrl({});
                } catch (e) {
                  toast("error", errorText(e, "Could not start the connection"));
                }
              }}
            >
              {data.calendar === "read" ? "Reconnect Google Calendar" : "Connect Google Calendar"}
            </Button>
          )}
        </div>
      )}

      <section className="rounded-lg border border-[var(--border)] bg-white p-4">
        <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">When {who} interviews can be booked</h2>
        <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
          India time, every week. Candidates see the free slots for the next 14 days, at least 2 hours ahead. Busy times on the Google Calendar and interviews already planned are left out.
        </p>
        <ul className="mt-3 flex flex-col gap-2">
          {mine.windows.map((w, i) => (
            <li key={i} className="flex flex-wrap items-center gap-2">
              <select value={w.day} aria-label="Day" onChange={(e) => setWindow(i, { day: Number(e.target.value) })} className={`${fieldClass} w-36`}>
                {DAYS.map((d, n) => (
                  <option key={d} value={n}>
                    {d}
                  </option>
                ))}
              </select>
              <TimePicker value={w.start} aria-label="From" onChange={(start) => setWindow(i, { start })} className="w-32" />
              <span className="text-[13px] text-[var(--text-muted)]">to</span>
              <TimePicker value={w.end} aria-label="To" onChange={(end) => setWindow(i, { end })} className="w-32" />
              <button type="button" aria-label="Remove this time" className={iconButtonDangerClass} onClick={() => edit({ windows: mine.windows.filter((_, j) => j !== i) })}>
                <Trash2 size={14} />
              </button>
            </li>
          ))}
        </ul>
        {mine.windows.length === 0 && <p className="mt-2 text-[13px] text-[var(--text-muted)]">No free times yet, so no booking links can be sent.</p>}
        <Button
          variant="secondary"
          className="mt-3"
          onClick={() => {
            const last = mine.windows.at(-1);
            edit({ windows: [...mine.windows, last ? { ...last, day: (last.day + 1) % 7 } : { day: 1, start: "17:00", end: "19:00" }] });
          }}
        >
          <Plus size={14} />
          Add a time
        </Button>
        <div className="mt-4 flex flex-wrap items-end justify-between gap-3 border-t border-[var(--border-subtle)] pt-3">
          <label className="text-[12px] font-medium text-[var(--text-secondary)]">
            Each slot
            <select value={mine.minutes} onChange={(e) => edit({ minutes: Number(e.target.value) })} className={`${fieldClass} mt-1 block w-36`}>
              {LENGTHS.map((m) => (
                <option key={m} value={m}>
                  {m} minutes
                </option>
              ))}
            </select>
          </label>
          <Button loading={saving} disabled={!draft || (data.calendar !== "write" && mine.windows.length > 0)} onClick={submit}>
            Save slots
          </Button>
        </div>
      </section>
    </div>
  );
}

/**
 * Scheduling an interview: HR picks the interviewer and the round, and the
 * candidate gets a link to book a slot. Where the interviewer has no slots, or
 * HR would rather, the plain form (`children`) takes a date and time.
 */
export function BookInterview({
  candidateId,
  round: presetRound,
  interviewer: presetInterviewer,
  people,
  full,
  onDone,
  children,
}: {
  candidateId: string;
  round?: string;
  interviewer?: string;
  people: { _id: string; name: string }[];
  /** HR: may set the interviewer's slots for them. */
  full: boolean;
  onDone: () => void;
  children: React.ReactNode;
}) {
  const ready = useQuery(api.booking.bookableInterviewers, {});
  const invite = useAction(api.booking.invite);
  const { toast } = useToast();
  const [round, setRound] = useState(presetRound ?? "");
  const [interviewer, setInterviewer] = useState(presetInterviewer ?? "");
  const [byHand, setByHand] = useState(false);
  const [sending, setSending] = useState(false);
  if (byHand) return <>{children}</>;
  const name = people.find((p) => p._id === interviewer)?.name ?? "";
  const bookable = !!interviewer && !!ready?.includes(interviewer as Id<"users">);

  async function send() {
    setSending(true);
    try {
      const { email } = await invite({ candidateId: candidateId as Id<"hrRecords">, interviewerId: interviewer as Id<"users">, round });
      toast("success", `Booking link sent to ${email}`);
      onDone();
    } catch (e) {
      toast("error", errorText(e, "Could not send the booking link"));
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label className="text-[12px] font-medium text-[var(--text-secondary)]">
          Round
          <input value={round} list="booking-rounds" maxLength={60} onChange={(e) => setRound(e.target.value)} className={`${fieldClass} mt-1 block w-full`} />
          <datalist id="booking-rounds">
            {(TRACKERS.interviews.fields.find((f) => f.key === "round")?.options ?? []).map((o) => (
              <option key={o} value={o} />
            ))}
          </datalist>
        </label>
        <label className="text-[12px] font-medium text-[var(--text-secondary)]">
          Interviewer
          <select value={interviewer} onChange={(e) => setInterviewer(e.target.value)} className={`${fieldClass} mt-1 block w-full`}>
            <option value="">Pick one</option>
            {people.map((p) => (
              <option key={p._id} value={p._id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {interviewer && ready !== undefined && !bookable ? (
        <>
          <p className="text-[13px] text-[var(--text-secondary)]">
            {name} has no interview slots set, so a booking link would have nothing to pick. Pick a date and time below.
            {full && (
              <>
                {" "}
                <Link href={`/interview-slots?user=${interviewer}`} className="font-medium text-[var(--accent-admin-text)] underline-offset-2 hover:underline">
                  Set their slots
                </Link>
              </>
            )}
          </p>
          {children}
        </>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <Button loading={sending} disabled={!bookable} onClick={send}>
            Send booking link
          </Button>
          <button type="button" onClick={() => setByHand(true)} className="text-[12px] font-medium text-[var(--text-muted)] underline-offset-2 hover:text-[var(--text-primary)] hover:underline">
            Pick a date and time instead
          </button>
          <button type="button" onClick={onDone} className="ml-auto text-[12px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]">
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}
