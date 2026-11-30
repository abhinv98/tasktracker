"use client";

import { useAction, useMutation, useQuery } from "convex/react";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { CalendarPlus, Check, ChevronLeft, ChevronRight, Copy, Plus, Trash2, Users, Video, X } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button, PageHeader, useToast } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { fieldBaseClass, fieldClass, iconButtonClass, iconButtonDangerClass } from "@/components/ui/classes";

/**
 * My week: the meetings I host or am invited to, my interviews, and the hours
 * I have opened for booking. A meeting is made here, for a brand if it has one,
 * and gets its own link on our video server.
 */

// Our own video rooms (convex/meet.ts) are switched off here for now: a meeting made from this page is a
// Google Calendar event with a Google Meet link, on the Google account the person connected (convex/gmeet.ts).
const OWN_ROOMS = false;
const DAY = 86_400_000;
const HOUR = 52;
const pad = (n: number) => String(n).padStart(2, "0");
const dayKey = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const clock = (ms: number) => new Date(ms).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
const monday = (ms: number) => {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
};
const mins = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const errorText = (e: unknown, fallback: string) => (e instanceof Error ? e.message.replace(/^.*Uncaught Error: /, "").split("\n")[0] : fallback);

type Meeting = NonNullable<ReturnType<typeof useQuery<typeof api.meet.list>>>[number];
type Draft = { code?: string; title: string; date: string; time: string; minutes: number; brandId: string; staffIds: string[]; guests: { name: string; email: string }[]; lobby: boolean };
type Item = { key: string; start: number; minutes: number; title: string; sub: string; color: string; meeting?: Meeting; google?: GoogleEvent; href?: string };
type GoogleEvent = { id: string; title: string; start: number; end: number; joinUrl: string | null; people: number; mine: boolean };

/** "On now", "in 25 min", or the day and time. */
function until(start: number, minutes: number, now: number) {
  if (start <= now && now < start + minutes * 60_000) return "On now";
  const m = Math.round((start - now) / 60_000);
  if (m >= 0 && m < 60) return m <= 1 ? "Starting now" : `in ${m} min`;
  return `${dayKey(start) === dayKey(now) ? "Today" : new Date(start).toLocaleDateString("en-IN", { weekday: "long" })}, ${clock(start)}`;
}

export default function CalendarPage() {
  const [week, setWeek] = useState(() => monday(Date.now()));
  const meetings = useQuery(api.meet.list, OWN_ROOMS ? { from: week, to: week + 7 * DAY } : "skip");
  const calendar = useQuery(api.echo.calendarStatus, {});
  const connect = useAction(api.echo.googleAuthUrl);
  const makeGoogle = useAction(api.gmeet.create);
  // Bumped after a meeting is made or deleted, to read the Google Calendar again.
  const [refresh, setRefresh] = useState(0);
  const [made, setMade] = useState<{ title: string; link: string } | null>(null);
  const [shownGoogle, setShownGoogle] = useState<GoogleEvent | null>(null);
  const interviews = useQuery(api.hrOps.myInterviews, {});
  const slots = useQuery(api.booking.slots, {});
  const create = useAction(api.meet.create);
  const googleBetween = useAction(api.echo.meetingsBetween);
  const { toast } = useToast();
  // The minute, so "in 25 min" and the line across today keep moving.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  // What is on the Google Calendar this person connected, read three days at a time (the most one call gives).
  const [google, setGoogle] = useState<{ week: number; events: GoogleEvent[] } | null>(null);
  useEffect(() => {
    let gone = false;
    Promise.all([0, 3, 6].map((d) => googleBetween({ from: week + d * DAY, to: week + Math.min(d + 3, 7) * DAY }).catch(() => ({ events: [] as GoogleEvent[] }))))
      .then((parts) => !gone && setGoogle({ week, events: parts.flatMap((x) => x.events) }));
    return () => {
      gone = true;
    };
  }, [week, googleBetween, refresh]);
  const nowLine = useRef<HTMLSpanElement>(null);
  const loaded = OWN_ROOMS ? meetings !== undefined : google !== null;
  useEffect(() => {
    // Open on the part of the day it is now.
    if (loaded) nowLine.current?.scrollIntoView({ block: "center" });
  }, [loaded]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  const days = [...Array(7)].map((_, i) => week + i * DAY);
  const items: Item[] = [
    ...(meetings ?? []).map((m) => ({
      key: m.code,
      start: m.startsAt,
      minutes: m.minutes,
      title: m.title,
      sub: m.brand?.name ?? (m.mine ? "My meeting" : `With ${m.host}`),
      color: m.brand?.color || "var(--accent-admin)",
      meeting: m,
    })),
    ...(interviews ?? [])
      .filter((i) => /^\d\d:\d\d$/.test(i.time))
      .map((i) => ({
        key: `i-${i._id}`,
        start: new Date(`${i.date}T${i.time}:00`).getTime(),
        minutes: 45,
        title: `Interview: ${i.candidate}`,
        sub: i.round || "Interview",
        color: "var(--accent-employee)",
        href: i.meetLink || undefined,
      })),
    ...(google?.week === week ? google.events : []).map((g) => ({
      key: `g-${g.id}`,
      start: g.start,
      minutes: Math.max(15, Math.round((g.end - g.start) / 60_000)),
      title: g.title || "Busy",
      sub: g.people > 1 ? `${g.people} people` : "Google Calendar",
      color: "var(--accent-manager)",
      google: g,
    })),
  ].filter((it) => it.start >= week && it.start < week + 7 * DAY);
  // The hours drawn: the working day, stretched to hold anything earlier or later.
  const first = Math.min(8, ...items.map((it) => new Date(it.start).getHours()));
  const last = Math.max(20, ...items.map((it) => Math.min(24, Math.ceil((new Date(it.start).getHours() * 60 + new Date(it.start).getMinutes() + it.minutes) / 60))));
  const next = items.filter((it) => it.start + it.minutes * 60_000 > now && it.meeting?.status !== "ended").sort((a, b) => a.start - b.start)[0];
  const shown = meetings?.find((m) => m.code === open) ?? null;

  const blank = (at: number): Draft => ({ title: "", date: dayKey(at), time: `${pad(new Date(at).getHours())}:${pad(new Date(at).getMinutes())}`, minutes: 30, brandId: "", staffIds: [], guests: [], lobby: true });
  const nextHalfHour = () => Math.ceil((Date.now() + 5 * 60_000) / 1_800_000) * 1_800_000;

  async function meetNow() {
    setStarting(true);
    try {
      if (!OWN_ROOMS) {
        const got = await makeGoogle({ title: "Quick meeting", startsAt: Date.now(), minutes: 30, staffIds: [], guests: [] });
        if (!got.ok) return toast("error", got.problem);
        setRefresh((n) => n + 1);
        if (got.link) window.open(got.link, "_blank", "noopener");
        else toast("success", "The meeting is on your Google Calendar. Its Meet link will show there in a moment.");
        return;
      }
      const code = await create({ title: "Quick meeting", startsAt: Date.now(), minutes: 30, staffIds: [], guests: [], lobby: true });
      window.open(`/meet/${code}`, "_blank", "noopener");
    } catch (e) {
      toast("error", errorText(e, "Could not start a meeting"));
    } finally {
      setStarting(false);
    }
  }

  return (
    <div className="p-4 sm:p-8">
      <PageHeader
        title="Calendar"
        subtitle="Your meetings and interviews. Make a meeting here and it goes on your Google Calendar with a Google Meet link."
        actions={
          <>
            <Link href="/interview-slots" className="text-[13px] font-medium text-[var(--text-secondary)] underline-offset-2 hover:underline">
              My free slots
            </Link>
            <Button variant="secondary" loading={starting} onClick={meetNow}>
              <Video size={14} />
              Meet now
            </Button>
            <Button onClick={() => setDraft(blank(nextHalfHour()))}>
              <CalendarPlus size={14} />
              New meeting
            </Button>
          </>
        }
      />

      {!OWN_ROOMS && calendar && !calendar.write && (
        <div role="status" className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-[var(--border)] bg-white px-4 py-3">
          <p className="min-w-0 flex-1 text-[13px] text-[var(--text-primary)]">
            {!calendar.available
              ? "Google Calendar is not set up on this server, so meetings cannot be made here yet."
              : calendar.email
                ? `Your Google Calendar (${calendar.email}) is connected to read only. Connect it again so meetings and their Meet links can be made from here.`
                : "Connect your Google Calendar to see your meetings here and make new ones with a Google Meet link."}
          </p>
          {calendar.available && (
            <Button
              onClick={async () => {
                try {
                  window.location.href = await connect({});
                } catch (e) {
                  toast("error", errorText(e, "Could not start the connection"));
                }
              }}
            >
              {calendar.email ? "Connect again" : "Connect Google Calendar"}
            </Button>
          )}
        </div>
      )}

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <button type="button" aria-label="Previous week" className={iconButtonClass} onClick={() => setWeek(week - 7 * DAY)}>
          <ChevronLeft size={16} />
        </button>
        <button type="button" aria-label="Next week" className={iconButtonClass} onClick={() => setWeek(week + 7 * DAY)}>
          <ChevronRight size={16} />
        </button>
        <Button variant="secondary" onClick={() => setWeek(monday(Date.now()))}>
          This week
        </Button>
        <span className="text-[14px] font-medium text-[var(--text-primary)]">
          {new Date(week).toLocaleDateString("en-IN", { day: "numeric", month: "short" })} to {new Date(week + 6 * DAY).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}
        </span>
      </div>

      {next && (
        <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-[var(--border)] bg-white px-4 py-3">
          <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: next.color }} aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="text-[12px] font-medium text-[var(--text-muted)]">Up next · {until(next.start, next.minutes, now)}</p>
            <p className="truncate text-[15px] font-semibold text-[var(--text-primary)]">{next.title}</p>
          </div>
          <span className="text-[13px] text-[var(--text-secondary)]">{next.sub}</span>
          {next.meeting ? (
            <Button onClick={() => window.open(`/meet/${next.meeting!.code}`, "_blank", "noopener")}>
              <Video size={14} />
              {next.meeting.status === "live" ? "Join, it is on now" : "Open the meeting"}
            </Button>
          ) : (
            (next.google?.joinUrl ?? next.href) && (
              <a href={next.google?.joinUrl ?? next.href} target="_blank" rel="noopener noreferrer" className="inline-flex h-control items-center gap-1.5 rounded-control bg-[var(--text-primary)] px-3 text-[13px] font-medium text-white hover:opacity-90">
                <Video size={14} />
                Join
              </a>
            )
          )}
        </div>
      )}

      {/* Narrow screens: the week as a list. */}
      <div className="flex flex-col gap-3 md:hidden">
        {days.map((d) => {
          const todays = items.filter((it) => dayKey(it.start) === dayKey(d)).sort((a, b) => a.start - b.start);
          return (
            <section key={d} className="rounded-lg border border-[var(--border)] bg-white">
              <h2 className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3 py-2 text-[13px] font-semibold text-[var(--text-primary)]">
                {new Date(d).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "short" })}
                <button type="button" aria-label="New meeting on this day" className={iconButtonClass} onClick={() => setDraft(blank(d + 10 * 3_600_000))}>
                  <Plus size={15} />
                </button>
              </h2>
              {todays.length === 0 ? (
                <p className="px-3 py-2 text-[13px] text-[var(--text-muted)]">Nothing planned.</p>
              ) : (
                <ul className="divide-y divide-[var(--border-subtle)]">
                  {todays.map((it) => (
                    <li key={it.key}>
                      <Entry it={it} onOpen={setOpen} onGoogle={setShownGoogle} className="flex min-h-11 w-full items-center gap-3 px-3 py-2 text-left hover:bg-[var(--bg-hover)]">
                        <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: it.color }} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13px] font-medium text-[var(--text-primary)]">{it.title}</span>
                          <span className="block truncate text-[12px] text-[var(--text-muted)]">
                            {clock(it.start)} · {it.sub}
                          </span>
                        </span>
                      </Entry>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          );
        })}
      </div>

      {/* Wide screens: the week as a grid of hours. Click an empty hour to make a meeting there. */}
      <div className="hidden overflow-x-auto rounded-lg border border-[var(--border)] bg-white md:block">
        <div className="grid min-w-[860px] grid-cols-[52px_repeat(7,minmax(0,1fr))]">
          <div className="border-b border-[var(--border-subtle)]" />
          {days.map((d) => {
            const today = dayKey(d) === dayKey(now);
            return (
              <div key={d} className={`border-b border-l border-[var(--border-subtle)] px-2 py-2 text-[12px] font-medium ${today ? "text-[var(--accent-admin-text)]" : "text-[var(--text-secondary)]"}`}>
                {new Date(d).toLocaleDateString("en-IN", { weekday: "short" })} <span className="text-[14px] font-semibold text-[var(--text-primary)]">{new Date(d).getDate()}</span>
              </div>
            );
          })}
          <div className="relative" style={{ height: (last - first) * HOUR }}>
            {[...Array(last - first)].map((_, h) => (
              <span key={h} className="absolute right-1.5 -translate-y-1/2 text-[11px] tabular-nums text-[var(--text-muted)]" style={{ top: h * HOUR }}>
                {h === 0 ? "" : `${pad(first + h)}:00`}
              </span>
            ))}
          </div>
          {days.map((d) => {
            const todays = items.filter((it) => dayKey(it.start) === dayKey(d));
            const free = (slots?.windows ?? []).filter((w) => w.day === new Date(d).getDay());
            return (
              <div
                key={d}
                className={`relative cursor-copy border-l border-[var(--border-subtle)] ${dayKey(d) === dayKey(now) ? "bg-[var(--accent-admin-dim)]/40" : ""}`}
                style={{ height: (last - first) * HOUR, backgroundImage: `repeating-linear-gradient(to bottom, transparent 0, transparent ${HOUR - 1}px, var(--border-subtle) ${HOUR - 1}px, var(--border-subtle) ${HOUR}px)` }}
                onClick={(e) => {
                  if (e.target !== e.currentTarget) return;
                  const y = e.clientY - e.currentTarget.getBoundingClientRect().top;
                  setDraft(blank(d + (first * 60 + Math.floor(((y / HOUR) * 60) / 30) * 30) * 60_000));
                }}
              >
                {dayKey(d) === dayKey(now) && new Date(now).getHours() >= first && new Date(now).getHours() < last && (
                  <span ref={nowLine} aria-hidden className="pointer-events-none absolute inset-x-0 z-[1] h-px bg-[var(--accent-admin-strong)]" style={{ top: ((new Date(now).getHours() * 60 + new Date(now).getMinutes() - first * 60) / 60) * HOUR }}>
                    <span className="absolute -left-1 -top-1 h-2 w-2 rounded-full bg-[var(--accent-admin-strong)]" />
                  </span>
                )}
                {free.map((w, i) => (
                  <span
                    key={i}
                    aria-hidden
                    title="Open for booking"
                    className="pointer-events-none absolute inset-x-0 bg-[var(--accent-employee)] opacity-[0.08]"
                    style={{ top: ((Math.max(mins(w.start), first * 60) - first * 60) / 60) * HOUR, height: ((Math.min(mins(w.end), last * 60) - Math.max(mins(w.start), first * 60)) / 60) * HOUR }}
                  />
                ))}
                {todays.map((it) => {
                  const at = new Date(it.start);
                  const top = ((at.getHours() * 60 + at.getMinutes() - first * 60) / 60) * HOUR;
                  if (top < 0 || top >= (last - first) * HOUR) return null;
                  return (
                    <Entry
                      key={it.key}
                      it={it}
                      onOpen={setOpen} onGoogle={setShownGoogle}
                      className="absolute inset-x-1 overflow-hidden rounded-md border border-black/5 bg-white px-2 py-1 text-left shadow-sm hover:shadow focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-admin)]"
                      style={{ top, height: Math.max(26, (it.minutes / 60) * HOUR - 2) }}
                    >
                      <span className="flex items-center gap-1.5 text-[12px] font-medium leading-4 text-[var(--text-primary)]">
                        <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: it.color }} aria-hidden />
                        <span className="truncate">{it.title}</span>
                      </span>
                      {it.minutes >= 45 && (
                        <span className="block truncate text-[11px] leading-4 text-[var(--text-muted)]">
                          {clock(it.start)} · {it.sub}
                        </span>
                      )}
                    </Entry>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
      <p className="mt-2 hidden flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-[var(--text-muted)] md:flex">
        <span>Click an empty hour to make a meeting there.</span>
        {[
          ...(OWN_ROOMS ? [["Our meetings", "var(--accent-admin)"]] : []),
          ["Interviews", "var(--accent-employee)"],
          ["Google Calendar", "var(--accent-manager)"],
        ].map(([label, color]) => (
          <span key={label} className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm" style={{ background: color }} />
            {label}
          </span>
        ))}
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-[var(--accent-employee)] opacity-25" />
          Open for booking
        </span>
      </p>

      {draft && OWN_ROOMS && (
        <MeetingForm
          draft={draft}
          onClose={() => setDraft(null)}
          onSaved={(code) => {
            setDraft(null);
            setOpen(code);
          }}
        />
      )}
      {draft && !OWN_ROOMS && (
        <GoogleMeetingForm
          draft={draft}
          canMake={calendar?.write === true}
          onClose={() => setDraft(null)}
          onMade={(m) => {
            setDraft(null);
            setRefresh((n) => n + 1);
            setMade(m);
          }}
        />
      )}
      {made && (
        <Modal open onClose={() => setMade(null)} title={made.title} size="md" footer={made.link ? <Button onClick={() => window.open(made.link, "_blank", "noopener")}><Video size={14} />Open in Google Meet</Button> : undefined}>
          <p className="text-[13px] text-[var(--text-primary)]">The meeting is on your Google Calendar, and Google has emailed the invitation to everyone you added.</p>
          {made.link ? <LinkRow link={made.link} /> : <p className="mt-2 text-[13px] text-[var(--text-muted)]">Its Meet link will show on the event in a moment.</p>}
        </Modal>
      )}
      {shownGoogle && (
        <GoogleCard
          g={shownGoogle}
          onClose={() => setShownGoogle(null)}
          onDeleted={() => {
            setShownGoogle(null);
            setRefresh((n) => n + 1);
          }}
        />
      )}
      {shown && (
        <MeetingCard
          m={shown}
          onClose={() => setOpen(null)}
          onEdit={() => {
            const at = new Date(shown.startsAt);
            setDraft({
              code: shown.code,
              title: shown.title,
              date: dayKey(shown.startsAt),
              time: `${pad(at.getHours())}:${pad(at.getMinutes())}`,
              minutes: shown.minutes,
              brandId: shown.brand?._id ?? "",
              staffIds: shown.staffIds,
              guests: shown.guests.map((g) => ({ name: g.name, email: g.email ?? "" })),
              lobby: shown.lobby,
            });
            setOpen(null);
          }}
        />
      )}
    </div>
  );
}

/** One thing on the calendar: a meeting opens its card, an interview its own link if it has one. */
function Entry({ it, onOpen, onGoogle, className, style, children }: { it: Item; onOpen: (code: string) => void; onGoogle: (g: GoogleEvent) => void; className: string; style?: React.CSSProperties; children: React.ReactNode }) {
  if (it.google) {
    const g = it.google;
    return (
      <button type="button" className={className} style={style} onClick={() => onGoogle(g)}>
        {children}
      </button>
    );
  }
  if (it.meeting) {
    const code = it.meeting.code;
    return (
      <button type="button" className={className} style={style} onClick={() => onOpen(code)}>
        {children}
      </button>
    );
  }
  return it.href ? (
    <a href={it.href} target="_blank" rel="noopener noreferrer" className={className} style={style}>
      {children}
    </a>
  ) : (
    <div className={className} style={style}>
      {children}
    </div>
  );
}

const LABEL = "mb-1 block text-[12px] font-medium text-[var(--text-secondary)]";

/** A link with its Copy button. */
function LinkRow({ link }: { link: string }) {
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

/** A meeting on the connected Google Calendar: when it is, how many are in it, the way in, and deleting one I made. */
function GoogleCard({ g, onClose, onDeleted }: { g: GoogleEvent; onClose: () => void; onDeleted: () => void }) {
  const remove = useAction(api.gmeet.remove);
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      open
      onClose={onClose}
      title={g.title}
      size="md"
      footer={
        <>
          {g.mine && (
            <Button
              variant="secondary"
              loading={busy}
              onClick={async () => {
                if (!window.confirm("Delete this meeting from your Google Calendar? Google tells everyone invited.")) return;
                setBusy(true);
                const got = await remove({ eventId: g.id }).catch(() => ({ ok: false, problem: "Could not delete it. Try again." }));
                setBusy(false);
                if (got.ok) onDeleted();
                else toast("error", got.problem ?? "Could not delete it");
              }}
            >
              <Trash2 size={14} />
              Delete
            </Button>
          )}
          {g.joinUrl && (
            <Button onClick={() => window.open(g.joinUrl!, "_blank", "noopener")}>
              <Video size={14} />
              Join
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-2 text-[13px] text-[var(--text-primary)]">
        <p>
          {new Date(g.start).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" })}, {clock(g.start)} to {clock(g.end)}
        </p>
        <p className="flex items-center gap-2 text-[var(--text-secondary)]">
          <Users size={14} aria-hidden />
          {g.people > 0 ? `${g.people} ${g.people === 1 ? "person" : "people"} invited` : "Nobody else invited"} · {g.mine ? "You made it" : "On your Google Calendar"}
        </p>
        {g.joinUrl ? <LinkRow link={g.joinUrl} /> : <p className="text-[var(--text-muted)]">This event has no call link.</p>}
      </div>
    </Modal>
  );
}

/** A new meeting, made as an event with a Google Meet link on my Google Calendar. */
function GoogleMeetingForm({ draft: first, canMake, onClose, onMade }: { draft: Draft; canMake: boolean; onClose: () => void; onMade: (m: { title: string; link: string }) => void }) {
  const options = useQuery(api.meet.options);
  const make = useAction(api.gmeet.create);
  const { toast } = useToast();
  const [d, setD] = useState(first);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }));

  async function save() {
    const startsAt = new Date(`${d.date}T${d.time}:00`).getTime();
    if (!d.title.trim()) return toast("error", "Give the meeting a title");
    if (!Number.isFinite(startsAt)) return toast("error", "Pick a date and a time");
    const guests = d.guests.filter((g) => g.name.trim() || g.email.trim());
    if (guests.some((g) => !g.email.trim())) return toast("error", "Each guest needs an email, so Google can invite them");
    setSaving(true);
    try {
      const got = await make({ title: d.title, startsAt, minutes: d.minutes, staffIds: d.staffIds as Id<"users">[], guests: guests.map((g) => ({ email: g.email, ...(g.name.trim() ? { name: g.name } : {}) })), ...(note.trim() ? { note } : {}) });
      if (got.ok) onMade({ title: d.title.trim(), link: got.link });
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
        {!canMake && <p className="rounded-control bg-[var(--bg-hover)] px-3 py-2 text-[13px] text-[var(--text-primary)]">Connect your Google Calendar first (the button is at the top of this page). The meeting and its Meet link are made on it.</p>}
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

function MeetingForm({ draft: first, onClose, onSaved }: { draft: Draft; onClose: () => void; onSaved: (code: string) => void }) {
  const options = useQuery(api.meet.options);
  const create = useAction(api.meet.create);
  const update = useMutation(api.meet.update);
  const { toast } = useToast();
  const [d, setD] = useState(first);
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }));

  async function save() {
    const startsAt = new Date(`${d.date}T${d.time}:00`).getTime();
    if (!d.title.trim()) return toast("error", "Give the meeting a title");
    if (!Number.isFinite(startsAt)) return toast("error", "Pick a date and a time");
    setSaving(true);
    const args = {
      title: d.title,
      startsAt,
      minutes: d.minutes,
      ...(d.brandId ? { brandId: d.brandId as Id<"brands"> } : {}),
      staffIds: d.staffIds as Id<"users">[],
      guests: d.guests.filter((g) => g.name.trim() || g.email.trim()).map((g) => ({ name: g.name, ...(g.email.trim() ? { email: g.email } : {}) })),
      lobby: d.lobby,
    };
    try {
      if (d.code) {
        await update({ code: d.code, ...args });
        onSaved(d.code);
      } else onSaved(await create(args));
    } catch (e) {
      toast("error", errorText(e, "Could not save the meeting"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={d.code ? "Change the meeting" : "New meeting"}
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={saving} onClick={save}>
            {d.code ? "Save" : "Make the meeting"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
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
        <label className="block">
          <span className={LABEL}>Brand</span>
          <select value={d.brandId} onChange={(e) => set({ brandId: e.target.value })} className={`${fieldClass} w-full`}>
            <option value="">Not for a brand</option>
            {(options?.brands ?? []).map((b) => (
              <option key={b._id} value={b._id}>
                {b.name}
              </option>
            ))}
          </select>
          <span className="mt-1 block text-[12px] text-[var(--text-muted)]">The notes are filed under this brand.</span>
        </label>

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
                <input aria-label={`Guest ${i + 1} name`} placeholder="Name" value={g.name} maxLength={80} onChange={(e) => set({ guests: d.guests.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} className={`${fieldClass} min-w-0 flex-1`} />
                <input aria-label={`Guest ${i + 1} email`} type="email" placeholder="Email (optional)" value={g.email} maxLength={200} onChange={(e) => set({ guests: d.guests.map((x, j) => (j === i ? { ...x, email: e.target.value } : x)) })} className={`${fieldClass} min-w-0 flex-1`} />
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

        <label className="flex cursor-pointer items-start gap-2 text-[13px] text-[var(--text-primary)]">
          <input type="checkbox" className="mt-0.5" checked={d.lobby} onChange={(e) => set({ lobby: e.target.checked })} />
          <span>
            Waiting lobby
            <span className="block text-[12px] text-[var(--text-muted)]">People from outside wait until someone on the team lets them in. The team always walks straight in.</span>
          </span>
        </label>
      </div>
    </Modal>
  );
}

function MeetingCard({ m, onClose, onEdit }: { m: Meeting; onClose: () => void; onEdit: () => void }) {
  const cancel = useMutation(api.meet.cancel);
  const remove = useMutation(api.meet.remove);
  const { toast } = useToast();
  const came = m.came.team.length + m.came.guests.length;
  const [copied, setCopied] = useState(false);
  const link = typeof window === "undefined" ? "" : `${window.location.origin}/meet/${m.code}`;
  const people = [...m.guests.map((g) => (g.email ? `${g.name} (${g.email})` : g.name))];

  return (
    <Modal
      open
      onClose={onClose}
      title={m.title}
      size="md"
      footer={
        <>
          {m.mine && m.status !== "live" && (
            <Button
              variant="secondary"
              onClick={async () => {
                if (!window.confirm(m.status === "ended" ? "Delete this meeting from the calendar? Its notes stay under Meetings." : "Delete this meeting? Its link will stop working.")) return;
                await remove({ code: m.code }).then(onClose, (e) => toast("error", errorText(e, "Could not delete it")));
              }}
            >
              <Trash2 size={14} />
              Delete
            </Button>
          )}
          {m.mine && m.status === "planned" && (
            <>
              <Button
                variant="secondary"
                onClick={async () => {
                  if (!window.confirm("Cancel this meeting? Its link will stop working.")) return;
                  await cancel({ code: m.code }).then(onClose, (e) => toast("error", errorText(e, "Could not cancel it")));
                }}
              >
                Cancel meeting
              </Button>
              <Button variant="secondary" onClick={onEdit}>
                Change
              </Button>
            </>
          )}
          {m.status !== "ended" && (
            <Button onClick={() => window.open(`/meet/${m.code}`, "_blank", "noopener")}>
              <Video size={14} />
              {m.status === "live" ? "Join, it is on now" : "Open the meeting"}
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-3 text-[13px] text-[var(--text-primary)]">
        <p>
          {new Date(m.startsAt).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" })}, {clock(m.startsAt)} · {m.minutes} minutes
        </p>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[var(--text-secondary)]">
          {m.brand && (
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full" style={{ background: m.brand.color || "#888" }} />
              {m.brand.name}
            </span>
          )}
          <span>{m.mine ? "You are the host" : `Hosted by ${m.host}`}</span>
          <span>{m.lobby ? "Guests wait in the lobby" : "Guests come straight in"}</span>
        </p>
        {m.status === "planned" ? (
          (m.invited.length > 0 || people.length > 0) && <p className="text-[var(--text-secondary)]">Invited: {[...m.invited, ...people].join(", ")}</p>
        ) : (
          <div className="rounded-lg border border-[var(--border-subtle)] px-3 py-2.5">
            <p className="flex items-center gap-2 font-medium text-[var(--text-primary)]">
              <Users size={14} aria-hidden />
              {came === 0 ? "Nobody has come in yet" : `${came} ${came === 1 ? "person" : "people"} ${m.status === "live" ? "in the meeting so far" : "were in the meeting"}`}
            </p>
            {came > 0 && (
              <p className="mt-1 text-[var(--text-secondary)]">
                {[...m.came.team, ...m.came.guests.map((g) => `${g} (guest)`)].join(", ")}
              </p>
            )}
          </div>
        )}

        {m.status === "ended" ? (
          m.notes === "ready" && m.echoMeetingId ? (
            <Link href={`/meetings?id=${m.echoMeetingId}`} className="font-medium text-[var(--accent-admin-text)] underline-offset-2 hover:underline">
              Open the notes
            </Link>
          ) : (
            <p className="text-[var(--text-muted)]">{m.notes === "writing" ? "Echo is writing the notes." : m.notes === "failed" ? "The notes were not written. Open the meeting's link to try again." : "This meeting has ended. Echo was off, so there are no notes."}</p>
          )
        ) : (
          <div>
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
        )}
      </div>
    </Modal>
  );
}
