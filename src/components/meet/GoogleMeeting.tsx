"use client";

import { useAction, useQuery } from "convex/react";
import { useState } from "react";
import { Check, Copy, Plus, Video, X } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button, useToast } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { fieldBaseClass, fieldClass, iconButtonDangerClass } from "@/components/ui/classes";

// Making a meeting: an event with a Google Meet link on my own Google Calendar (convex/gmeet.ts).
// One form for everywhere a meeting can start from: the Calendar, a note, a line of the daily worklog.

const LABEL = "mb-1 block text-[12px] font-medium text-[var(--text-secondary)]";
const pad = (n: number) => String(n).padStart(2, "0");
const errorText = (e: unknown, fallback: string) => (e instanceof Error ? e.message.replace(/^.*Uncaught Error: /, "").split("\n")[0] : fallback);
/** The next half hour that is at least five minutes away. */
export const nextHalfHour = () => Math.ceil((Date.now() + 5 * 60_000) / 1_800_000) * 1_800_000;

export type Made = { title: string; link: string; eventId: string };

/** A link with its Copy button. */
export function LinkRow({ link }: { link: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-3">
      <span className={LABEL}>Link to share</span>
      <div className="flex items-center gap-2">
        <input readOnly value={link} aria-label="Meeting link" onFocus={(e) => e.target.select()} className={`${fieldBaseClass} h-control min-w-0 flex-1`} />
        <Button
          variant="secondary"
          onClick={() => {
            void navigator.clipboard.writeText(link);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? <Check size={14} /> : <Copy size={14} />}
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
    </div>
  );
}

/** What is shown once a meeting is made: where it went, and its link. */
export function MeetingMadeModal({ made, onClose }: { made: Made; onClose: () => void }) {
  return (
    <Modal
      open
      onClose={onClose}
      title={made.title}
      size="md"
      footer={
        made.link ? (
          <Button onClick={() => window.open(made.link, "_blank", "noopener")}>
            <Video size={14} />
            Open in Google Meet
          </Button>
        ) : undefined
      }
    >
      <p className="text-[13px] text-[var(--text-primary)]">The meeting is on your Google Calendar, and Google has emailed the invitation to everyone you added.</p>
      {made.link ? <LinkRow link={made.link} /> : <p className="mt-2 text-[13px] text-[var(--text-muted)]">Its Meet link will show on the event in a moment.</p>}
    </Modal>
  );
}

/** A new meeting. `title` and `note` start it off from whatever it is being made out of. */
export function GoogleMeetingForm({ start, title = "", note: firstNote = "", onClose, onMade }: { start?: number; title?: string; note?: string; onClose: () => void; onMade: (m: Made) => void }) {
  const options = useQuery(api.meet.options);
  const calendar = useQuery(api.echo.calendarStatus, {});
  const connect = useAction(api.echo.googleAuthUrl);
  const make = useAction(api.gmeet.create);
  const { toast } = useToast();
  const [d, setD] = useState(() => {
    const at = new Date(start ?? nextHalfHour());
    return {
      title: title.slice(0, 120),
      date: `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`,
      time: `${pad(at.getHours())}:${pad(at.getMinutes())}`,
      minutes: 30,
      staffIds: [] as string[],
      guests: [] as { name: string; email: string }[],
    };
  });
  const [note, setNote] = useState(firstNote.slice(0, 2000));
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<typeof d>) => setD((x) => ({ ...x, ...patch }));
  const canMake = calendar?.write === true;

  async function save() {
    const startsAt = new Date(`${d.date}T${d.time}:00`).getTime();
    if (!d.title.trim()) return toast("error", "Give the meeting a title");
    if (!Number.isFinite(startsAt)) return toast("error", "Pick a date and a time");
    const guests = d.guests.filter((g) => g.name.trim() || g.email.trim());
    if (guests.some((g) => !g.email.trim())) return toast("error", "Each guest needs an email, so Google can invite them");
    setSaving(true);
    try {
      const got = await make({ title: d.title, startsAt, minutes: d.minutes, staffIds: d.staffIds as Id<"users">[], guests: guests.map((g) => ({ email: g.email, ...(g.name.trim() ? { name: g.name } : {}) })), ...(note.trim() ? { note } : {}) });
      if (got.ok) onMade({ title: d.title.trim(), link: got.link, eventId: got.eventId });
      else toast("error", got.problem);
    } catch (e) {
      toast("error", errorText(e, "Could not make the meeting"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="New meeting"
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={saving} disabled={!canMake} onClick={save}>
            Make the meeting
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {calendar && !canMake && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-control bg-[var(--bg-hover)] px-3 py-2">
            <p className="min-w-0 flex-1 text-[13px] text-[var(--text-primary)]">
              {!calendar.available ? "Google Calendar is not set up on this server, so meetings cannot be made here yet." : "Connect your Google Calendar first: the meeting and its Meet link are made on it."}
            </p>
            {calendar.available && (
              <Button
                variant="secondary"
                onClick={async () => {
                  try {
                    window.location.href = await connect({});
                  } catch (e) {
                    toast("error", errorText(e, "Could not start the connection"));
                  }
                }}
              >
                {calendar.email ? "Connect again" : "Connect"}
              </Button>
            )}
          </div>
        )}
        <label className="block">
          <span className={LABEL}>Title</span>
          <input autoFocus value={d.title} maxLength={120} onChange={(e) => set({ title: e.target.value })} placeholder="For example Monthly review" className={`${fieldClass} w-full`} />
        </label>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <label className="block">
            <span className={LABEL}>Date</span>
            <input type="date" value={d.date} onChange={(e) => set({ date: e.target.value })} className={`${fieldClass} w-full`} />
          </label>
          <label className="block">
            <span className={LABEL}>Starts</span>
            <input type="time" step={900} value={d.time} onChange={(e) => set({ time: e.target.value })} className={`${fieldClass} w-full`} />
          </label>
          <label className="block">
            <span className={LABEL}>Length</span>
            <select value={d.minutes} onChange={(e) => set({ minutes: Number(e.target.value) })} className={`${fieldClass} w-full`}>
              {[15, 30, 45, 60, 90, 120].map((m) => (
                <option key={m} value={m}>
                  {m < 60 ? `${m} minutes` : m === 60 ? "1 hour" : `${m / 60} hours`}
                </option>
              ))}
            </select>
          </label>
        </div>

        <fieldset>
          <legend className={LABEL}>Team</legend>
          <div className="max-h-36 overflow-y-auto rounded-control border border-[var(--border)] p-1">
            {(options?.people ?? []).length === 0 && <p className="px-2 py-1.5 text-[13px] text-[var(--text-muted)]">Nobody else on the team yet.</p>}
            {(options?.people ?? []).map((p) => (
              <label key={p._id} className="flex min-h-8 cursor-pointer items-center gap-2 rounded px-2 text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]">
                <input type="checkbox" checked={d.staffIds.includes(p._id)} onChange={(e) => set({ staffIds: e.target.checked ? [...d.staffIds, p._id] : d.staffIds.filter((id) => id !== p._id) })} />
                {p.name}
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend className={LABEL}>Guests from outside</legend>
          <div className="flex flex-col gap-2">
            {d.guests.map((g, i) => (
              <div key={i} className="flex items-center gap-2">
                <input aria-label={`Guest ${i + 1} email`} type="email" placeholder="Email" value={g.email} maxLength={200} onChange={(e) => set({ guests: d.guests.map((x, j) => (j === i ? { ...x, email: e.target.value } : x)) })} className={`${fieldClass} min-w-0 flex-1`} />
                <input aria-label={`Guest ${i + 1} name`} placeholder="Name (optional)" value={g.name} maxLength={80} onChange={(e) => set({ guests: d.guests.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} className={`${fieldClass} min-w-0 flex-1`} />
                <button type="button" aria-label={`Remove guest ${i + 1}`} className={iconButtonDangerClass} onClick={() => set({ guests: d.guests.filter((_, j) => j !== i) })}>
                  <X size={14} />
                </button>
              </div>
            ))}
            <button type="button" onClick={() => set({ guests: [...d.guests, { name: "", email: "" }] })} className="inline-flex h-8 w-fit items-center gap-1.5 rounded-control px-2 text-[13px] font-medium text-[var(--accent-admin-text)] hover:bg-[var(--bg-hover)]">
              <Plus size={14} />
              Add a guest
            </button>
          </div>
        </fieldset>

        <label className="block">
          <span className={LABEL}>Note for the invitation</span>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} rows={2} placeholder="Optional. What the meeting is about." className={`${fieldBaseClass} w-full py-2`} />
        </label>
        <p className="text-[12px] text-[var(--text-muted)]">It goes on your Google Calendar with a Google Meet link, and Google emails the invitation to everyone above.</p>
      </div>
    </Modal>
  );
}
