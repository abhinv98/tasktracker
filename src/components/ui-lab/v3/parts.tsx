"use client";

import Link from "next/link";
import { useState } from "react";
import { BRIEF_STATUS_LABELS } from "@/lib/statusColors";
import { formatDeadline } from "@/lib/deadlineInput";

// Version 3, "Control room": the pieces both boards are built from. The unit
// of the whole screen is the tile: one open brief (or, on the employee's
// screen, one task), drawn the same way on the brand board and on the strip
// of days, so a late brief is the same red square wherever it shows.

export const DAY = 86_400_000;
/** How far ahead the strip of days looks. */
export const HORIZON_DAYS = 14;

/** What a tile says about its piece of work, judged at `now`. */
export type TileKind = "late" | "waiting" | "soon" | "open";

/** Past its date and still in someone's hands is late (red); past its date
 *  but sitting in review or with the client is waiting (hatched), as the app
 *  never counts review as overdue (lib/status isTaskOverdue). */
export function tileKind(deadline: number | undefined | null, inHand: boolean, now: number, horizon: number): TileKind {
  if (deadline && deadline < now) return inHand ? "late" : "waiting";
  if (deadline && deadline < horizon) return "soon";
  return "open";
}

export const TILE_WORDS: Record<TileKind, string> = {
  late: "Late",
  waiting: "Past date, waiting",
  soon: `Due in ${HORIZON_DAYS} days`,
  open: "Later or no date",
};

export function startOfDay(ms: number) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

const shortDate = (ms: number) => new Date(ms).toLocaleDateString("en-IN", { day: "numeric", month: "short" });

export type TileItem = { id: string; title: string; href?: string; onOpen?: () => void; kind: TileKind; note: string };

/** One piece of work as a square. A link when it opens a page, a button when it opens a dialog. */
export function Tile({ item, onFocusTile }: { item: TileItem; onFocusTile?: (t: TileItem | null) => void }) {
  const label = `${item.title}. ${item.note}`;
  const common = {
    className: "v3-tile",
    "data-kind": item.kind,
    "aria-label": label,
    title: label,
    onMouseEnter: () => onFocusTile?.(item),
    onMouseLeave: () => onFocusTile?.(null),
    onFocus: () => onFocusTile?.(item),
    onBlur: () => onFocusTile?.(null),
  };
  return item.href ? <Link href={item.href} {...common} /> : <button type="button" onClick={item.onOpen} {...common} />;
}

/** The legend: each swatch is the tile itself, and only kinds on screen are listed. */
export function TileLegend({ kinds }: { kinds: TileKind[] }) {
  const order: TileKind[] = ["late", "waiting", "soon", "open"];
  const shown = order.filter((k) => kinds.includes(k));
  if (shown.length === 0) return null;
  return (
    <ul className="v3-legend" aria-label="Key">
      {shown.map((k) => (
        <li key={k}>
          <span className="v3-tile v3-tile--key" data-kind={k} aria-hidden />
          {TILE_WORDS[k]}
        </li>
      ))}
    </ul>
  );
}

/** The frame every block on this screen sits in: a 40px title bar over its rows. */
export function Block({
  title,
  count,
  danger,
  aside,
  action,
  className = "",
  children,
  id,
}: {
  title: string;
  count?: number;
  danger?: boolean;
  aside?: React.ReactNode;
  action?: { label: string; href: string };
  className?: string;
  children: React.ReactNode;
  id?: string;
}) {
  return (
    <section className={`v3-block ${className}`} aria-labelledby={id}>
      <header className="v3-block-head">
        <h2 id={id}>
          {title}
          {count !== undefined && count > 0 && (
            <span className={danger ? "v3-count v3-count--danger" : "v3-count"}>{count}</span>
          )}
        </h2>
        {aside}
        {action && (
          <Link href={action.href} className="v3-link">
            {action.label}
          </Link>
        )}
      </header>
      {children}
    </section>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <p className="v3-empty">{children}</p>;
}

/** A row of figures in one container split by hairlines: label over value over a note. */
export type ReadoutCell = {
  label: string;
  value: number | undefined;
  note?: React.ReactNode;
  href?: string;
  lead?: boolean;
  bad?: boolean;
};

export function Readout({ cells, label }: { cells: ReadoutCell[]; label: string }) {
  return (
    <div className="v3-readout" role="group" aria-label={label} style={{ "--cells": cells.length } as React.CSSProperties}>
      {cells.map((c) => {
        const inner = (
          <>
            <span className="v3-readout-label">{c.label}</span>
            <span className={`v3-readout-value${c.lead ? " v3-readout-value--lead" : ""}${c.bad ? " v3-bad" : ""}`}>
              {c.value === undefined ? <span className="v3-bone" aria-label="Loading" /> : c.value}
            </span>
            {c.note && <span className="v3-readout-note">{c.note}</span>}
          </>
        );
        return c.href ? (
          <Link key={c.label} href={c.href} className="v3-readout-cell">
            {inner}
          </Link>
        ) : (
          <div key={c.label} className="v3-readout-cell">
            {inner}
          </div>
        );
      })}
    </div>
  );
}

// ─── The brand board ─────────────────────────────────────────────────────

/** Open brief stages, in the order work moves through them. */
export const STAGES = ["draft", "active", "in-progress", "review", "sent_to_client", "on_hold", "rejected"] as const;
/** Stages in which a brief is still being worked, so a date passed there is late. */
export const IN_HAND = new Set(["draft", "active", "in-progress"]);

export type BoardBrief = {
  _id: string;
  title: string;
  status: string;
  deadline?: number;
  brandId?: string;
  briefType?: string | null;
  managerName?: string;
  taskCount: number;
  doneCount: number;
};

export type BoardRow = {
  key: string;
  name: string;
  color?: string;
  href?: string;
  briefs: BoardBrief[];
  tasks: number;
  done: number;
  late: number;
  nextDeadline?: number;
};

export function briefTile(b: BoardBrief, now: number, horizon: number, href: string): TileItem {
  const kind = tileKind(b.deadline, IN_HAND.has(b.status), now, horizon);
  const when = b.deadline ? (b.deadline < now ? `was due ${shortDate(b.deadline)}` : `due ${formatDeadline(b.deadline)}`) : "no date";
  const stage = BRIEF_STATUS_LABELS[b.status] ?? b.status;
  return { id: b._id, title: b.title, href, kind, note: `${stage}, ${when}${b.managerName ? `, ${b.managerName}` : ""}` };
}

/** Brands down the side, stages across, every open brief a tile in its cell. */
export function BrandBoard({
  rows,
  stages,
  stageTotals,
  now,
  horizon,
  hrefOf,
  loading,
}: {
  rows: BoardRow[];
  stages: string[];
  stageTotals: Record<string, number>;
  now: number;
  horizon: number;
  hrefOf: (b: BoardBrief) => string;
  loading: boolean;
}) {
  const [hover, setHover] = useState<TileItem | null>(null);
  const [showAll, setShowAll] = useState(false);
  const CAP = 14;
  const visible = showAll ? rows : rows.slice(0, CAP);
  return (
    <>
      <div className="v3-board-scroll">
        <table className="v3-board" style={{ "--stages": stages.length } as React.CSSProperties}>
          <thead>
            <tr>
              <th scope="col" className="v3-board-brand">
                Brand
              </th>
              {stages.map((s) => (
                <th scope="col" key={s} className="v3-board-stage">
                  <span>{BRIEF_STATUS_LABELS[s] ?? s}</span>
                  <span className="v3-num">{stageTotals[s] ?? 0}</span>
                </th>
              ))}
              <th scope="col" className="v3-board-done">
                Tasks done
              </th>
              <th scope="col" className="v3-board-next">
                Next date
              </th>
            </tr>
          </thead>
          <tbody>
            {loading
              ? [0, 1, 2, 3, 4].map((i) => (
                  <tr key={i}>
                    <td className="v3-board-brand">
                      <span className="v3-bone" style={{ width: 96 + i * 12 }} />
                    </td>
                    {stages.map((s) => (
                      <td key={s} />
                    ))}
                    <td />
                    <td />
                  </tr>
                ))
              : visible.map((r) => {
                  const byStage = new Map<string, BoardBrief[]>();
                  for (const b of r.briefs) byStage.set(b.status, [...(byStage.get(b.status) ?? []), b]);
                  return (
                    <tr key={r.key}>
                      <th scope="row" className="v3-board-brand">
                        <span className="v3-swatch" style={{ backgroundColor: r.color ?? "var(--text-disabled)" }} aria-hidden />
                        {r.href ? (
                          <Link href={r.href} className="v3-rowname">
                            {r.name}
                          </Link>
                        ) : (
                          <span className="v3-rowname v3-rowname--plain">{r.name}</span>
                        )}
                      </th>
                      {stages.map((s) => {
                        const here = byStage.get(s) ?? [];
                        return (
                          <td key={s} className="v3-board-cell">
                            {here.length === 0 ? (
                              <span className="v3-nil" aria-label="None">
                                ·
                              </span>
                            ) : (
                              <span className="v3-tiles">
                                {here.map((b) => (
                                  <Tile key={b._id} item={briefTile(b, now, horizon, hrefOf(b))} onFocusTile={setHover} />
                                ))}
                              </span>
                            )}
                          </td>
                        );
                      })}
                      <td className="v3-board-done">
                        <span className="v3-meter" aria-hidden>
                          <span style={{ width: `${r.tasks > 0 ? (r.done / r.tasks) * 100 : 0}%` }} />
                        </span>
                        <span className="v3-num">
                          {r.done}
                          <span className="v3-unit">/{r.tasks}</span>
                        </span>
                      </td>
                      <td className="v3-board-next v3-num">
                        {r.nextDeadline ? formatDeadline(r.nextDeadline) : <span className="v3-missing">–</span>}
                      </td>
                    </tr>
                  );
                })}
          </tbody>
        </table>
      </div>
      <footer className="v3-block-foot">
        <span className="v3-hovernote" aria-live="polite">
          {hover ? (
            <>
              <strong>{hover.title}</strong> · {hover.note}
            </>
          ) : (
            "Point at a tile to see its brief; click it to open."
          )}
        </span>
        {rows.length > CAP && (
          <button type="button" className="v3-link" onClick={() => setShowAll((v) => !v)}>
            {showAll ? "Show fewer" : `Show all ${rows.length} brands`}
          </button>
        )}
      </footer>
    </>
  );
}

// ─── The strip of days ───────────────────────────────────────────────────

/** A run of days from today, with what falls due on each, and a first column
 *  for everything already past its date. */
export function DayStrip({ items, now, emptyText }: { items: (TileItem & { deadline?: number })[]; now: number; emptyText: string }) {
  const [hover, setHover] = useState<TileItem | null>(null);
  const today = startOfDay(now);
  const days = Array.from({ length: HORIZON_DAYS }, (_, i) => {
    const d = new Date(today);
    d.setDate(d.getDate() + i);
    return d.getTime();
  });
  const end = days[days.length - 1] + DAY;
  const past = items.filter((t) => t.kind === "late" || t.kind === "waiting");
  const lateCount = past.filter((t) => t.kind === "late").length;
  const byDay = new Map<number, TileItem[]>();
  for (const t of items) {
    if (!t.deadline || t.deadline < now || t.deadline >= end) continue;
    const k = startOfDay(t.deadline);
    byDay.set(k, [...(byDay.get(k) ?? []), t]);
  }
  const inWindow = [...byDay.values()].reduce((n, l) => n + l.length, 0);
  return (
    <>
      <div className="v3-strip-scroll">
        <ol className="v3-strip" style={{ "--days": HORIZON_DAYS } as React.CSSProperties}>
          <li className="v3-day v3-day--past">
            <span className="v3-day-head">
              <span>Past date</span>
              <span className={`v3-num${lateCount ? " v3-bad" : ""}`}>{past.length}</span>
            </span>
            <span className="v3-tiles">
              {past.map((t) => (
                <Tile key={t.id} item={t} onFocusTile={setHover} />
              ))}
            </span>
          </li>
          {days.map((d, i) => {
            const date = new Date(d);
            const weekend = date.getDay() === 0 || date.getDay() === 6;
            const due = byDay.get(d) ?? [];
            return (
              <li key={d} className="v3-day" data-weekend={weekend || undefined} data-today={i === 0 || undefined}>
                <span className="v3-day-head">
                  <span>
                    {i === 0 && <span className="sr-only">Today, </span>}
                    {date.toLocaleDateString("en-IN", { weekday: "short" })}
                    <span className="v3-day-date"> {date.getDate()}</span>
                  </span>
                </span>
                <span className="v3-tiles">
                  {due.map((t) => (
                    <Tile key={t.id} item={t} onFocusTile={setHover} />
                  ))}
                </span>
              </li>
            );
          })}
        </ol>
      </div>
      <footer className="v3-block-foot">
        <span className="v3-hovernote" aria-live="polite">
          {hover ? (
            <>
              <strong>{hover.title}</strong> · {hover.note}
            </>
          ) : inWindow === 0 ? (
            emptyText
          ) : (
            `${inWindow} due in the next ${HORIZON_DAYS} days, through ${shortDate(days[days.length - 1])}.`
          )}
        </span>
      </footer>
    </>
  );
}

// ─── Load by brief owner ─────────────────────────────────────────────────

export type OwnerRow = { name: string; briefs: number; open: number; late: number; waiting: number };

export function OwnerLoad({ rows }: { rows: OwnerRow[] }) {
  const max = Math.max(1, ...rows.map((r) => r.open));
  return (
    <ul className="v3-owners">
      {rows.map((r) => (
        <li key={r.name} className="v3-owner">
          <span className="v3-initial" aria-hidden>
            {r.name === "No owner" ? "–" : r.name.charAt(0).toUpperCase()}
          </span>
          <span className="v3-owner-name">
            <span className="v3-owner-who">{r.name}</span>
            <span className="v3-owner-sub">
              {r.briefs} brief{r.briefs !== 1 ? "s" : ""}
              {r.late > 0 && <span className="v3-bad"> · {r.late} late</span>}
              {r.waiting > 0 && <span> · {r.waiting} waiting</span>}
            </span>
          </span>
          <span className="v3-owner-bar" aria-hidden>
            <span style={{ width: `${(r.open / max) * 100}%` }} />
          </span>
          <span className="v3-num v3-owner-open">
            {r.open}
            <span className="v3-unit"> open</span>
          </span>
        </li>
      ))}
    </ul>
  );
}
