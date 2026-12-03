// Interview booking's time maths, with no database and no clock of its own, so
// scripts/slots.check.ts can test it. Everything people type or read is India
// time (IST, UTC+5:30, no daylight saving); everything stored is a UTC instant.

export const IST = 330 * 60_000;
export const DAY = 86_400_000;
/** How far ahead a candidate can book, and how soon at the earliest. */
export const HORIZON_DAYS = 14;
export const NOTICE_MS = 2 * 3_600_000;
export const LENGTHS = [15, 20, 30, 45, 60, 90] as const;
export const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

/** A weekly free time in India time: day 0 is Sunday, times are "HH:MM". */
export type Window = { day: number; start: string; end: string };
export type Span = { start: number; end: number };

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** "2026-11-24" in India time. */
export const istDate = (ms: number) => new Date(ms + IST).toISOString().slice(0, 10);
/** "17:30" in India time. */
export const istTime = (ms: number) => new Date(ms + IST).toISOString().slice(11, 16);
/** The instant of an India date and time, as the trackers keep them. */
export const fromIst = (date: string, time: string) => Date.parse(`${date}T${time}:00Z`) - IST;

/**
 * A planned online interview still to come, with this interviewer, that has no Google event and no link to
 * join: one scheduled before they connected Google Calendar. It is planned when they connect (echo.saveCalendar).
 */
export function awaitsLink(fields: Record<string, unknown>, interviewer: string, now: number) {
  const s = (key: string) => (typeof fields[key] === "string" ? (fields[key] as string) : "");
  return (
    s("status") === "Planned" &&
    s("interviewer") === interviewer &&
    ["", "Google Meet"].includes(s("mode")) &&
    !s("calEventId") &&
    !s("meetLink") &&
    /^\d{4}-\d\d-\d\d$/.test(s("date")) &&
    /^\d\d:\d\d$/.test(s("time")) &&
    fromIst(s("date"), s("time")) > now
  );
}

/** "5:30 pm" in India time. */
export const clockIst = (ms: number) =>
  new Date(ms + IST).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "UTC" }).toLowerCase();
/** "Tuesday, 24 November" in India time. */
export const dayIst = (ms: number) =>
  new Date(ms + IST).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
/** "Tuesday, 24 November 2026, 5:30 pm" in India time. */
export const whenIst = (ms: number) => `${dayIst(ms)} ${new Date(ms + IST).getUTCFullYear()}, ${clockIst(ms)}`;

/** What someone saved, checked. Throws a readable message on the first problem. */
export function cleanSlots(windows: readonly Window[], minutes: number): { windows: Window[]; minutes: number } {
  if (!(LENGTHS as readonly number[]).includes(minutes)) throw new Error("Pick a slot length from the list");
  if (windows.length > 21) throw new Error("At most 21 free times");
  const out = windows.map((w) => {
    if (!Number.isInteger(w.day) || w.day < 0 || w.day > 6) throw new Error("Pick a day for every free time");
    if (!HHMM.test(w.start) || !HHMM.test(w.end)) throw new Error(`${DAYS[w.day]}: give a start and an end time`);
    if (minutesOf(w.end) - minutesOf(w.start) < minutes) {
      throw new Error(`${DAYS[w.day]} ${w.start} to ${w.end} is shorter than one ${minutes} minute slot`);
    }
    return { day: w.day, start: w.start, end: w.end };
  });
  return { windows: out.sort((a, b) => a.day - b.day || a.start.localeCompare(b.start)), minutes };
}

/**
 * The slot start times a candidate may pick: each weekly window cut into
 * `minutes`-long slots, from `notice` after now to `days` ahead, leaving out any
 * slot that touches a busy span. Sorted, no repeats (windows may overlap).
 */
export function freeSlots(o: {
  windows: readonly Window[];
  minutes: number;
  busy: readonly Span[];
  now: number;
  days?: number;
  notice?: number;
}): number[] {
  const { windows, minutes, busy, now, days = HORIZON_DAYS, notice = NOTICE_MS } = o;
  const len = minutes * 60_000;
  const first = now + notice;
  const last = now + days * DAY;
  const out = new Set<number>();
  // One more India day than the horizon, so the last partial day is covered.
  const today = Date.parse(`${istDate(now)}T00:00:00Z`) - IST;
  for (let d = 0; d <= days; d++) {
    const midnight = today + d * DAY;
    const weekday = new Date(midnight + IST).getUTCDay();
    for (const w of windows) {
      if (w.day !== weekday) continue;
      const end = midnight + minutesOf(w.end) * 60_000;
      for (let start = midnight + minutesOf(w.start) * 60_000; start + len <= end; start += len) {
        if (start < first || start >= last) continue;
        if (busy.some((b) => start < b.end && start + len > b.start)) continue;
        out.add(start);
      }
    }
  }
  return [...out].sort((a, b) => a - b);
}

/** How often a candidate may change a booked time from the link, and how long between two changes. */
export const MAX_CHANGES = 3;
export const CHANGE_GAP_MS = 10 * 60_000;
/** Why the booked time cannot be changed from the link now, or "" when it can. The first booking is not a change. */
export function changeRefused(changes: number | undefined, changedAt: number | undefined, now: number): string {
  if ((changes ?? 0) >= MAX_CHANGES) return "The time has already been changed as often as this link allows. To change it again, please write to hr@ecultify.com.";
  if (changedAt !== undefined && now - changedAt < CHANGE_GAP_MS) return "The time was changed a few minutes ago. To change it again, please wait 10 minutes or write to hr@ecultify.com.";
  return "";
}

const icsText = (s: string) => s.replace(/[\\;,]/g, (c) => `\\${c}`).replace(/\r?\n/g, "\\n");
/** A name as a quoted CN parameter: a colon or semicolon in it would otherwise end the parameter early. */
const icsName = (s: string) => `"${s.replace(/["\r\n]/g, " ").trim()}"`;
const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";

/** A calendar invite (.ics) a mail client offers to add. A later one with the same uid and a higher sequence moves it, or with `cancelled` removes it. */
export function icsInvite(o: {
  uid: string;
  sequence: number;
  /** A start and length, or a whole India day ("2026-11-24"). */
  when: { start: number; minutes: number } | { day: string };
  title: string;
  details: string;
  location?: string;
  organizer: { name: string; email: string };
  attendee: { name: string; email: string };
  /** Called off: the same uid with a higher sequence takes it out of their calendar. */
  cancelled?: boolean;
}) {
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Ecultify//Tasktracker//EN",
    `METHOD:${o.cancelled ? "CANCEL" : "REQUEST"}`,
    "BEGIN:VEVENT",
    `UID:${o.uid}`,
    `SEQUENCE:${o.sequence}`,
    `DTSTAMP:${stamp(Date.now())}`,
    ...("day" in o.when
      ? [`DTSTART;VALUE=DATE:${o.when.day.replace(/-/g, "")}`]
      : [`DTSTART:${stamp(o.when.start)}`, `DTEND:${stamp(o.when.start + o.when.minutes * 60_000)}`]),
    `SUMMARY:${icsText(o.title)}`,
    `DESCRIPTION:${icsText(o.details)}`,
    ...(o.location ? [`LOCATION:${icsText(o.location)}`, `URL:${o.location}`] : []),
    `ORGANIZER;CN=${icsName(o.organizer.name)}:mailto:${o.organizer.email}`,
    `ATTENDEE;CN=${icsName(o.attendee.name)};RSVP=TRUE:mailto:${o.attendee.email}`,
    ...(o.cancelled ? ["STATUS:CANCELLED"] : []),
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
}

/** An .ics as ZeptoMail takes an attachment. */
export const icsAttachment = (ics: string) => ({
  name: "interview.ics",
  mime_type: "text/calendar",
  content: btoa(String.fromCharCode(...new TextEncoder().encode(ics))),
});

export type GoogleEvent = {
  status?: string;
  transparency?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  attendees?: { self?: boolean; responseStatus?: string }[];
};
/** The time a Google Calendar event takes up, or null when it leaves the time free. All-day ones run midnight to midnight, India time. */
export function busyOf(e: GoogleEvent): Span | null {
  // Cancelled, marked "free", or turned down: not busy.
  if (e.status === "cancelled" || e.transparency === "transparent") return null;
  if (e.attendees?.find((a) => a.self)?.responseStatus === "declined") return null;
  const at = (t?: { dateTime?: string; date?: string }) =>
    t?.dateTime ? Date.parse(t.dateTime) : t?.date ? Date.parse(`${t.date}T00:00:00Z`) - IST : NaN;
  const start = at(e.start);
  const end = at(e.end);
  return Number.isFinite(start) && Number.isFinite(end) && end > start ? { start, end } : null;
}
