"use client";

import Link from "next/link";
import { useAction, useQuery } from "convex/react";
import { useEffect, useState } from "react";
import { api } from "@/convex/_generated/api";
import { Panel, PanelEmpty } from "@/components/ui";
import { todayIST } from "@/lib/hrHealth";

// Today, for version 1: the day's calls, interviews and deadlines drawn as one
// ruler under the greeting, and the meetings panel. The meetings come from the
// same calendar query and action TodayMeetings makes, called once here so the
// ruler and the panel share them (TodayMeetings itself would call the
// calendar a second time).

const HOUR = 3_600_000;
const clock = (ms: number) => new Date(ms).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
const hhmm = (ms: number) => new Date(ms).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false });

/** The clock, read again every 30 seconds ("on now", the Now line). */
export function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(tick);
  }, []);
  return now;
}

type Meeting = { id: string; title: string; start: number; end: number; joinUrl: string | null; people: number };
type CalendarResult = { connected: boolean; reconnect?: boolean; events: Meeting[] } | "failed" | null;

/** Today's meetings from the person's Google Calendar, exactly as TodayMeetings reads them. */
export function useTodayMeetings() {
  const calendar = useQuery(api.echo.calendarStatus, {});
  const load = useAction(api.echo.meetingsBetween);
  const day = todayIST();
  const interviews = useQuery(api.hrOps.calendarInterviews, { from: day, to: day });
  const [result, setResult] = useState<CalendarResult>(null);
  const connectedAs = calendar?.email ?? null;

  useEffect(() => {
    if (!connectedAs) return;
    let alive = true;
    const run = () => {
      const d = new Date();
      d.setHours(0, 0, 0, 0);
      load({ from: d.getTime(), to: d.getTime() + 86_400_000 }).then(
        (r) => alive && setResult(r),
        () => alive && setResult((old) => old ?? "failed") // keep what is on screen if a refresh fails
      );
    };
    run();
    // The calendar is not live data: look again every five minutes.
    const timer = setInterval(run, 5 * 60_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [load, connectedAs]);

  // A recruitment interview of their own is left out: it is under Your interviews.
  const events = (result && result !== "failed" ? result.events : []).filter(
    (e) => !e.joinUrl || !(interviews ?? []).some((i) => i.mine && i.meetLink === e.joinUrl)
  );
  return {
    /** Google Calendar is set up on the server; without it the panel is not shown at all. */
    available: calendar?.available === true,
    connected: !!connectedAs && !(result && result !== "failed" && !result.connected),
    result,
    events,
  };
}

export type TodayMeetingsData = ReturnType<typeof useTodayMeetings>;

/** The meetings panel: the same states and Join button as TodayMeetings. */
export function MeetingsPanel({ data, now }: { data: TodayMeetingsData; now: number }) {
  const { available, connected, result, events } = data;
  if (!available) return null;
  return (
    <Panel title="Today's meetings" count={connected ? events.length : undefined}>
      {result && result !== "failed" && result.reconnect ? (
        <PanelEmpty>
          Echo does not have access to your calendar.{" "}
          <Link href="/profile" className="font-medium text-[var(--accent-admin-text)] hover:underline underline-offset-2">
            Disconnect and connect Google Calendar again on your profile
          </Link>
          , and tick the calendar box on Google&apos;s screen.
        </PanelEmpty>
      ) : !connected ? (
        <PanelEmpty>
          <Link href="/profile" className="font-medium text-[var(--accent-admin-text)] hover:underline underline-offset-2">
            Connect Google Calendar
          </Link>{" "}
          on your profile to see today&apos;s meetings here and join them in one click.
        </PanelEmpty>
      ) : result === null ? (
        <PanelEmpty>Checking your calendar…</PanelEmpty>
      ) : result === "failed" ? (
        <PanelEmpty>Your calendar could not be read just now. It will be tried again in a few minutes.</PanelEmpty>
      ) : events.length === 0 ? (
        <PanelEmpty>No meetings on your calendar today.</PanelEmpty>
      ) : (
        <ul className="v1-rows">
          {events.map((e) => {
            const over = e.end <= now;
            const live = e.start <= now && !over;
            const soon = !live && !over && e.start - now <= 10 * 60_000;
            return (
              <li key={e.id} className={`v1-row ${over ? "opacity-55" : ""}`}>
                <div className="min-w-0 flex-1">
                  <p className="v1-row-title">{e.title}</p>
                  <p className="v1-row-sub tabular-nums">
                    {clock(e.start)} to {clock(e.end)}
                    {live ? " · on now" : soon ? " · starting soon" : ""}
                    {e.people > 1 ? ` · ${e.people} people` : ""}
                  </p>
                </div>
                {e.joinUrl && !over && (
                  <a
                    href={e.joinUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={`v1-btn ${live || soon ? "is-primary" : ""}`}
                  >
                    Join
                  </a>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

/** Interviews this person takes today, from the query MyInterviews makes (one subscription, shared). */
export function useTodayInterviews() {
  const interviews = useQuery(api.hrOps.myInterviews, {});
  const slots = useQuery(api.booking.slots, {});
  const today = todayIST();
  return {
    /** MyInterviews draws its panel: some interviews, or free slots set. */
    shown: !!interviews && (interviews.length > 0 || !!slots?.windows.length),
    today: (interviews ?? [])
      .filter((it) => it.date === today && /^\d\d:\d\d$/.test(it.time))
      .map((it) => ({ ...it, start: Date.parse(`${it.date}T${it.time}:00+05:30`) })),
  };
}

export type DayItem = {
  key: string;
  kind: "meeting" | "interview" | "task" | "brief";
  start: number;
  end?: number;
  title: string;
  sub?: string;
  href?: string;
  external?: boolean;
  onClick?: () => void;
  /** A brand's own colour, for a brief due. */
  color?: string;
};

const KIND_LABEL: Record<DayItem["kind"], string> = {
  meeting: "Call",
  interview: "Interview",
  task: "Your task due",
  brief: "Brief due",
};

/**
 * The signature: today as one ruler. Calls are pale blocks, interviews
 * outlined blocks, your tasks due an ink tick, a brief due a dot in its
 * brand's colour, and the Now line in terracotta. On a phone the same items
 * read as an agenda.
 */
export function DayRuler({ items, now, empty }: { items: DayItem[]; now: number; empty: string }) {
  const d0 = new Date(now);
  d0.setHours(0, 0, 0, 0);
  const day = d0.getTime();
  // 09:00 to 19:00, stretched to take in what is booked (never before 07:00 or past 22:00).
  let from = day + 9 * HOUR;
  let to = day + 19 * HOUR;
  for (const it of items) {
    const end = it.end ?? it.start;
    if (it.start >= day + 7 * HOUR && it.start < from) from = Math.floor((it.start - day) / HOUR) * HOUR + day;
    if (end <= day + 22 * HOUR && end > to) to = Math.ceil((end - day) / HOUR) * HOUR + day;
  }
  const span = to - from;
  const pct = (t: number) => ((t - from) / span) * 100;
  const sorted = [...items].sort((a, b) => a.start - b.start);
  const onAxis = sorted.filter((it) => it.start >= from && it.start < to);
  // Deadlines set to the day itself (00:00) or late at night sit at the end, as "by end of day".
  const later = sorted.filter((it) => !(it.start >= from && it.start < to));

  // Lanes: an item goes in the first lane free at its start; a label needs about a tenth of the axis.
  const lanes: number[] = [];
  const placed = onAxis.map((it) => {
    const left = pct(it.start);
    const right = Math.max(it.end ? pct(it.end) : left, left + (it.end ? 7 : 11));
    let lane = lanes.findIndex((edge) => edge <= left);
    if (lane === -1) {
      lane = lanes.length;
      lanes.push(right);
    } else lanes[lane] = right;
    return { it, left, width: it.end ? Math.max(pct(it.end) - left, 1.2) : 0, lane };
  });
  const laneCount = Math.max(1, lanes.length);
  const hours: number[] = [];
  for (let t = from; t <= to; t += HOUR) hours.push(t);
  const showNow = now >= from && now <= to;
  const kinds = [...new Set(items.map((i) => i.kind))];

  return (
    <section className="v1-day" aria-label="Your day">
      <div className="v1-day-head">
        <h2>Your day</h2>
        {kinds.length > 0 && (
          <ul className="v1-day-key">
            {kinds.map((k) => (
              <li key={k}>
                <span className={`v1-key v1-key-${k}`} aria-hidden />
                {KIND_LABEL[k]}
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Desktop and tablet: the ruler */}
      <div className="v1-day-body">
        <div className="v1-axis" style={{ ["--lanes" as string]: laneCount }}>
          <div className="v1-hours" aria-hidden>
            {hours.map((t, i) => (
              <span
                key={t}
                style={{ left: `${pct(t)}%` }}
                className={i === 0 ? "is-first" : i === hours.length - 1 ? "is-last" : ""}
              >
                {hhmm(t)}
              </span>
            ))}
          </div>
          <div className="v1-track">
            {hours.map((t) => (
              <span key={t} className="v1-hourline" style={{ left: `${pct(t)}%` }} aria-hidden />
            ))}
            {placed.length === 0 && <p className="v1-day-empty">{empty}</p>}
            {placed.map(({ it, left, width, lane }) => (
              <DayMark key={it.key} it={it} style={{ left: `${left}%`, width: it.end ? `${width}%` : undefined, top: `calc(${lane} * var(--lane))` }} />
            ))}
            {showNow && (
              <span className="v1-now" style={{ left: `${pct(now)}%` }}>
                <span className={pct(now) > 88 ? "is-left" : ""}>Now {hhmm(now)}</span>
              </span>
            )}
          </div>
        </div>
        {later.length > 0 && (
          <div className="v1-later">
            <p>By end of day</p>
            <ul>
              {later.map((it) => (
                <li key={it.key}>
                  <DayMark it={it} inline />
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {/* Phone: the same day as an agenda */}
      <ol className="v1-agenda">
        {sorted.length === 0 && <li className="v1-day-empty">{empty}</li>}
        {sorted.map((it, i) => (
          <li key={it.key}>
            {showNow && it.start > now && (i === 0 || sorted[i - 1].start <= now) && (
              <span className="v1-agenda-now">Now {hhmm(now)}</span>
            )}
            <span className="v1-agenda-time tabular-nums">{it.start >= from && it.start < to ? hhmm(it.start) : "Today"}</span>
            <DayMark it={it} inline />
          </li>
        ))}
      </ol>
    </section>
  );
}

function DayMark({ it, style, inline = false }: { it: DayItem; style?: React.CSSProperties; inline?: boolean }) {
  const label = (
    <>
      {(it.kind === "brief" || it.kind === "task") && (
        <span className="v1-dot" style={it.color ? { background: it.color } : undefined} aria-hidden />
      )}
      <span className="v1-mark-title">{it.title}</span>
      {it.sub && <span className="v1-mark-sub">{it.sub}</span>}
    </>
  );
  const cls = `v1-dmark v1-dmark-${it.kind} ${it.end && !inline ? "is-block" : "is-point"} ${inline ? "is-inline" : ""}`;
  const title = `${KIND_LABEL[it.kind]}: ${it.title}${it.sub ? ` · ${it.sub}` : ""} · ${hhmm(it.start)}${it.end ? ` to ${hhmm(it.end)}` : ""}`;
  if (it.onClick)
    return (
      <button type="button" onClick={it.onClick} className={cls} style={style} title={title}>
        {label}
      </button>
    );
  if (it.href)
    return it.external ? (
      <a href={it.href} target="_blank" rel="noopener noreferrer" className={cls} style={style} title={title}>
        {label}
      </a>
    ) : (
      <Link href={it.href} className={cls} style={style} title={title}>
        {label}
      </Link>
    );
  return (
    <span className={cls} style={style} title={title}>
      {label}
    </span>
  );
}
