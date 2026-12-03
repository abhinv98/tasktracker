"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { BAND_LABEL, FILTERS, inFilter, type FilterId, type Meeting, type QItem } from "./queue";
import type { CalendarState } from "./useCalls";

// The desk: one queue on the left, the selected item opened on the right.
// Up/down or j/k move, Enter opens the item's page. On a phone the queue is
// the screen and an item opens over it.

const hhmm = (ms: number) => new Date(ms).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false });

/** A dialog or modal is open: the desk's keys stay out of its way. */
function overlayOpen() {
  return !!document.querySelector('dialog[open], [role="dialog"], [aria-modal="true"]');
}

export function CalendarNote({ state }: { state: CalendarState }) {
  if (state === "unavailable" || state === "ok") return null;
  return (
    <p className="v2-note">
      {state === "reconnect" ? (
        <>
          Echo does not have access to your calendar.{" "}
          <Link href="/profile">Disconnect and connect Google Calendar again on your profile</Link>, and tick the calendar box on
          Google&apos;s screen.
        </>
      ) : state === "disconnected" ? (
        <>
          <Link href="/profile">Connect Google Calendar</Link> on your profile to see today&apos;s meetings here and join them in one
          click.
        </>
      ) : state === "loading" ? (
        "Checking your calendar…"
      ) : (
        "Your calendar could not be read just now. It will be tried again in a few minutes."
      )}
    </p>
  );
}

/**
 * The day line: today's working hours as one ruler, with the calls as blocks,
 * your deadlines as ticks and the time now; what is already late is counted at
 * its left end. A mark picks its item in the queue.
 */
function DayLine({
  items,
  meetings,
  now,
  calendar,
  onPick,
  onLate,
}: {
  items: QItem[];
  meetings: Meeting[];
  now: number;
  calendar: CalendarState;
  onPick: (key: string) => void;
  onLate: () => void;
}) {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  const d0 = day.getTime();
  const H = 3_600_000;
  const todays = items.filter((i) => i.at !== undefined && i.at >= d0 && i.at < d0 + 24 * H && i.band !== "late");
  const overMeetings = meetings.filter((m) => m.end <= now);
  const times = [...todays.flatMap((i) => [i.at!, i.end ?? i.at!]), ...overMeetings.flatMap((m) => [m.start, m.end]), now];
  const from = Math.min(d0 + 9 * H, ...times.map((t) => Math.floor((t - d0) / H) * H + d0));
  const to = Math.max(d0 + 20 * H, ...times.map((t) => Math.ceil((t - d0) / H) * H + d0));
  const pct = (t: number) => `${((Math.min(Math.max(t, from), to) - from) / (to - from)) * 100}%`;
  const hours: number[] = [];
  for (let t = from; t <= to; t += H) hours.push(t);
  const late = items.filter((i) => i.band === "late").length;
  const calls = todays.filter((i) => i.end !== undefined);
  const ticks = todays.filter((i) => i.end === undefined);
  // Two lanes, so a call that overlaps the one before it drops below.
  const laneEnd = [0, 0];
  const lanes: number[] = [];
  for (const c of calls) {
    const lane = c.at! >= laneEnd[0] ? 0 : 1;
    laneEnd[lane] = c.end!;
    lanes.push(lane);
  }
  const empty = todays.length === 0 && overMeetings.length === 0;

  return (
    <div className="v2-dayline" aria-label="Today">
      <button type="button" className="v2-dayline-late" onClick={onLate} disabled={late === 0} data-has={late > 0 || undefined}>
        {late > 0 ? (
          <>
            <span className="v2-dayline-n">{late}</span>
            <span>late, carried into today</span>
          </>
        ) : (
          <span>Nothing carried over from before today</span>
        )}
      </button>
      <div className="v2-dayline-track">
        {hours.map((t, i) => (
          <span key={t} className="v2-hour" style={{ left: pct(t) }} data-label={i % 2 === 0 || undefined}>
            {i % 2 === 0 && i < hours.length - 1 && !(t > now - 50 * 60_000 && t < now + 15 * 60_000) && <span>{new Date(t).getHours().toString().padStart(2, "0")}</span>}
          </span>
        ))}
        {overMeetings.map((m) => (
          <span
            key={m.id}
            className="v2-call"
            data-over
            style={{ left: pct(m.start), width: `calc(${pct(m.end)} - ${pct(m.start)})` }}
            title={`${m.title}, ${hhmm(m.start)} to ${hhmm(m.end)} (over)`}
          >
            {m.title}
          </span>
        ))}
        {calls.map((c, i) => (
          <button
            key={c.key}
            type="button"
            className="v2-call"
            data-lane={lanes[i]}
            data-kind={c.kind}
            style={{ left: pct(c.at!), width: `calc(${pct(c.end!)} - ${pct(c.at!)})` }}
            onClick={() => onPick(c.key)}
            title={`${c.title}, ${hhmm(c.at!)}`}
          >
            {c.title}
          </button>
        ))}
        {ticks.map((t) => (
          <button
            key={t.key}
            type="button"
            className="v2-tick"
            data-past={t.at! < now || undefined}
            style={{ left: pct(t.at!) }}
            onClick={() => onPick(t.key)}
            title={`${t.title}, due ${hhmm(t.at!)}`}
            aria-label={`${t.title}, due ${hhmm(t.at!)}`}
          />
        ))}
        <span className="v2-now" style={{ left: pct(now) }}>
          <span>{hhmm(now)}</span>
        </span>
        {empty && (
          <span
            className="v2-dayline-empty"
            style={(now - from) / (to - from) > 0.5 ? { right: `calc(100% - ${pct(now)} + 12px)` } : { left: `calc(${pct(now)} + 12px)` }}
          >
            {calendar === "ok" ? "No meetings or deadlines on your day." : "No deadlines on your day."}
          </span>
        )}
      </div>
    </div>
  );
}

export type DeskProps = {
  items: QItem[];
  loaded: boolean;
  now: number;
  meetings: Meeting[];
  calendar: CalendarState;
  /** What fills the right side while the queue is empty: the reference data, not a blank pane. */
  clear: React.ReactNode;
  /** One or two lines under "Desk clear": what is next today. */
  next: React.ReactNode;
  renderDetail: (item: QItem) => React.ReactNode;
  /** Items that open in place (a task's own window) rather than on a page. */
  openInPlace: (item: QItem) => void;
};

export function Desk({ items, loaded, now, meetings, calendar, clear, next, renderDetail, openInPlace }: DeskProps) {
  const router = useRouter();
  const [filter, setFilter] = useState<FilterId>("all");
  // The selected item, and where it stood, so clearing it selects the one now in its place.
  const [sel, setSel] = useState<{ key: string; index: number } | null>(null);
  const [phoneOpen, setPhoneOpen] = useState(false);
  const listRef = useRef<HTMLUListElement>(null);

  const counts = new Map(FILTERS.map((f) => [f.id, items.filter((i) => inFilter(i, f.id)).length]));
  // A filter emptied by clearing its last item falls back to everything.
  const active: FilterId = counts.get(filter) ? filter : "all";
  const shown = items.filter((i) => inFilter(i, active));
  // The first item is selected on load.
  let index = sel ? shown.findIndex((i) => i.key === sel.key) : 0;
  if (index < 0) index = Math.min(sel?.index ?? 0, shown.length - 1);
  const selected = shown[Math.max(0, index)] ?? null;
  const setSelectedKey = (key: string | null) => setSel(key ? { key, index: Math.max(0, shown.findIndex((i) => i.key === key)) } : null);

  function open(item: QItem) {
    if (!item.href) openInPlace(item);
    else if (item.external) window.open(item.href, "_blank", "noopener,noreferrer");
    else router.push(item.href);
  }

  function select(key: string) {
    setSelectedKey(key);
    const el = listRef.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }

  // Keys: up/down and j/k move through the queue, Enter opens the selected item's page.
  const keyState = useRef({ shown, selected, open, select });
  useEffect(() => {
    keyState.current = { shown, selected, open, select };
  });
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;
      if (overlayOpen()) return;
      const { shown, selected, open, select } = keyState.current;
      if (!shown.length) return;
      const i = selected ? shown.indexOf(selected) : 0;
      const down = e.key === "ArrowDown" || e.key === "j";
      const up = e.key === "ArrowUp" || e.key === "k";
      if (down || up) {
        e.preventDefault();
        const nextItem = shown[Math.min(shown.length - 1, Math.max(0, i + (down ? 1 : -1)))];
        select(nextItem.key);
        listRef.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(nextItem.key)}"]`)?.focus({ preventScroll: true });
      } else if (e.key === "Enter" && selected) {
        // Enter on a button elsewhere (an action in the open item) does that button's job.
        const onBody = !t || t === document.body || !!listRef.current?.contains(t);
        if (!onBody) return;
        e.preventDefault();
        open(selected);
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  if (!loaded) {
    return (
      <div className="v2-desk" aria-busy>
        <div className="v2-queue">
          <ul className="v2-rows">
            {[62, 48, 55, 40, 52].map((w, i) => (
              <li key={i} className="v2-row v2-row-skel">
                <span className="v2-skel" style={{ width: `${w}%`, height: 14 }} />
                <span className="v2-skel" style={{ width: `${w - 18}%`, height: 12 }} />
              </li>
            ))}
          </ul>
        </div>
        <div className="v2-pane">
          <div className="v2-detail">
            <span className="v2-skel" style={{ width: 160, height: 12 }} />
            <span className="v2-skel" style={{ width: "50%", height: 22, marginTop: 12 }} />
            <span className="v2-skel" style={{ width: "35%", height: 13, marginTop: 10 }} />
          </div>
        </div>
      </div>
    );
  }

  return (
    <>
      <DayLine items={items} meetings={meetings} now={now} calendar={calendar} onPick={select} onLate={() => setFilter("late")} />
      <div className="v2-desk" data-empty={items.length === 0 || undefined}>
        <section className="v2-queue" aria-label="Waiting on you">
          {items.length > 0 && (
            <div className="v2-filters" role="tablist" aria-label="Show">
              {FILTERS.filter((f) => f.id === "all" || counts.get(f.id)).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  role="tab"
                  aria-selected={active === f.id}
                  className="v2-chip"
                  onClick={() => {
                    setFilter(f.id);
                    setSelectedKey(null);
                  }}
                >
                  {f.label}
                  <span className="v2-chip-n">{counts.get(f.id)}</span>
                </button>
              ))}
            </div>
          )}
          {items.length === 0 ? (
            <div className="v2-clear">
              <p className="v2-clear-title">Desk clear.</p>
              <div className="v2-clear-next">{next}</div>
              <CalendarNote state={calendar} />
            </div>
          ) : (
            <ul className="v2-rows" ref={listRef} role="listbox" aria-label="Queue">
              {shown.map((item, i) => {
                const head = i === 0 || shown[i - 1].band !== item.band;
                const isSel = selected?.key === item.key;
                return (
                  <li key={item.key} role="presentation">
                    {head && (
                      <p className="v2-band" data-band={item.band}>
                        {BAND_LABEL[item.band]}
                        <span>{shown.filter((i) => i.band === item.band).length}</span>
                      </p>
                    )}
                    <button
                      type="button"
                      role="option"
                      aria-selected={isSel}
                      data-key={item.key}
                      tabIndex={isSel ? 0 : -1}
                      className="v2-row"
                      onClick={() => {
                        select(item.key);
                        setPhoneOpen(true);
                      }}
                      onDoubleClick={() => open(item)}
                    >
                      <span className="v2-row-line">
                        <span className="v2-row-title">{item.title}</span>
                        <span className="v2-row-when" data-tone={item.tone}>
                          {item.when}
                        </span>
                      </span>
                      <span className="v2-row-who">
                        {item.swatch && <span className="v2-dot" style={{ backgroundColor: item.swatch }} aria-hidden />}
                        {item.who}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {items.length > 0 && <CalendarNote state={calendar} />}
          <p className="v2-keys" aria-hidden>
            <kbd>↑</kbd>
            <kbd>↓</kbd> or <kbd>j</kbd>
            <kbd>k</kbd> to move · <kbd>↵</kbd> to open
          </p>
        </section>
        <div className="v2-pane" data-open={phoneOpen || undefined}>
          {selected ? (
            <>
              <button type="button" className="v2-pane-back" onClick={() => setPhoneOpen(false)}>
                <ArrowLeft className="h-4 w-4" />
                Desk
              </button>
              <div key={selected.key}>{renderDetail(selected)}</div>
            </>
          ) : (
            <div className="v2-pane-clear">{clear}</div>
          )}
        </div>
      </div>
    </>
  );
}
