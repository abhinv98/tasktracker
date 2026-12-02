"use client";

import { Download, Table2 } from "lucide-react";
import { ReactNode, useId, useState } from "react";

import { Button } from "@/components/hrms/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/hrms/ui/card";
import { downloadCsv } from "@/lib/hrms/csv";
import { cn } from "@/lib/hrms/utils";

/**
 * Small, dependency-free charts that follow the house rules: thin marks, one
 * baseline, hairline solid grid, values in text ink (never series colour),
 * a 2px surface gap between touching fills, a hover tooltip on every mark,
 * and a table twin behind a toggle so no number is gated behind colour.
 */

/** The task tracker's own accents, in the order series take them. */
export const SERIES = [
  "var(--accent-admin)",
  "var(--accent-manager)",
  "var(--accent-employee)",
  "var(--warning)",
  "var(--text-muted)",
] as const;

type Row = (string | number | null)[];

/** Card + title + table twin, with the table as a CSV when `csv` names the file. Every chart lives inside one. */
export function ChartCard({
  title,
  description,
  table,
  csv,
  action,
  children,
  className,
}: {
  title: string;
  description?: string;
  table: { columns: string[]; rows: Row[] };
  /** File name for "Download CSV", without the extension. */
  csv?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const [showTable, setShowTable] = useState(false);
  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
        <CardAction className="flex items-center gap-1">
          {action}
          {csv && (
            <Button
              variant="ghost"
              size="icon-sm"
              title="Download CSV"
              onClick={() => downloadCsv(`${csv}.csv`, table.columns, table.rows)}
              className="text-muted-foreground"
            >
              <Download aria-hidden />
              <span className="sr-only">Download CSV</span>
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            aria-pressed={showTable}
            onClick={() => setShowTable((v) => !v)}
            className="text-muted-foreground"
          >
            <Table2 aria-hidden />
            <span className="sr-only">
              {showTable ? "Show chart" : "Show table"}
            </span>
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        {showTable ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-xs text-muted-foreground">
                  {table.columns.map((c, i) => (
                    <th
                      key={c}
                      className={cn(
                        "py-1.5 font-medium",
                        i === 0 ? "text-left" : "text-right",
                      )}
                    >
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.rows.map((row, r) => (
                  <tr key={r} className="border-b last:border-0">
                    {row.map((cell, i) => (
                      <td
                        key={i}
                        className={cn(
                          "py-1.5",
                          i === 0 ? "text-left" : "text-right tabular-nums",
                        )}
                      >
                        {cell ?? "-"}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          children
        )}
      </CardContent>
    </Card>
  );
}

function Tip({
  x,
  y,
  children,
}: {
  x: number;
  y: number;
  children: ReactNode;
}) {
  return (
    <div
      role="tooltip"
      className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full rounded-md bg-foreground px-2.5 py-1.5 text-xs whitespace-nowrap text-background shadow-md"
      style={{ left: x, top: y - 8 }}
    >
      {children}
    </div>
  );
}

/** Horizontal bars for one nominal series. Every bar wears slot 1. */
export function BarList({
  items,
  max,
  format = (v) => String(v),
  color = SERIES[0],
}: {
  items: { label: string; value: number }[];
  max?: number;
  format?: (v: number) => string;
  color?: string;
}) {
  const top = max ?? Math.max(1, ...items.map((i) => i.value));
  if (items.length === 0) {
    return (
      <p className="py-6 text-center text-sm text-muted-foreground">
        No data yet.
      </p>
    );
  }
  return (
    <ul className="space-y-2.5">
      {items.map((item) => (
        <li
          key={item.label}
          className="grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-3 text-sm"
        >
          <span className="truncate">{item.label}</span>
          <div className="h-3 rounded-r-[4px] bg-muted/60">
            <div
              className="h-full rounded-r-[4px] transition-[width] duration-200"
              style={{
                width: `${(item.value / top) * 100}%`,
                background: color,
              }}
              aria-hidden
            />
          </div>
          <span className="w-10 text-right tabular-nums">
            {format(item.value)}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** A 100% stacked bar with a 2px surface gap between segments and a legend. */
export function StackedBar({
  segments,
  format = (v) => String(v),
}: {
  segments: { label: string; value: number; color: string }[];
  format?: (v: number) => string;
}) {
  const total = segments.reduce((s, x) => s + x.value, 0);
  const shown = segments.filter((s) => s.value > 0);
  if (total === 0) {
    return (
      <p className="py-6 text-center text-sm text-muted-foreground">
        No data yet.
      </p>
    );
  }
  return (
    <div>
      <div
        className="flex h-4 gap-0.5 overflow-hidden rounded-[4px]"
        role="img"
        aria-label={shown
          .map((s) => `${s.label} ${format(s.value)}`)
          .join(", ")}
      >
        {shown.map((s) => (
          <div
            key={s.label}
            title={`${s.label}: ${format(s.value)} (${Math.round((s.value / total) * 100)}%)`}
            style={{ flexGrow: s.value, background: s.color }}
            className="min-w-0.5"
          />
        ))}
      </div>
      <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 text-sm">
        {shown.map((s) => (
          <li key={s.label} className="flex items-center gap-1.5">
            <span
              className="size-2.5 rounded-sm"
              style={{ background: s.color }}
              aria-hidden
            />
            <span className="text-muted-foreground">{s.label}</span>
            <span className="tabular-nums">{format(s.value)}</span>
            <span className="text-xs text-muted-foreground">
              {Math.round((s.value / total) * 100)}%
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const W = 600;

/**
 * Columns per category. One series → one colour (or an ordinal ramp via
 * `colors`). Two series with `diverging` → the second hangs below the baseline.
 */
export function Columns({
  categories,
  series,
  diverging = false,
  colors,
  height = 180,
  format = (v) => String(v),
}: {
  categories: string[];
  series: { name: string; values: number[]; color: string }[];
  diverging?: boolean;
  /** Per-category colours for a single ordinal series. */
  colors?: string[];
  height?: number;
  format?: (v: number) => string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const id = useId();
  const pad = { top: 12, bottom: 24, left: 8, right: 8 };
  const plotH = height - pad.top - pad.bottom;
  const n = categories.length;
  const slot = (W - pad.left - pad.right) / Math.max(1, n);
  const barW = Math.min(24, slot * 0.55);

  const up = series[0]?.values ?? [];
  const down = diverging ? (series[1]?.values ?? []) : [];
  const maxUp = Math.max(1, ...up);
  const maxDown = Math.max(diverging ? 1 : 0, ...down);
  const scale = plotH / (maxUp + maxDown);
  const baseline = pad.top + maxUp * scale;

  const hovered = hover !== null;
  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${W} ${height}`}
        className="h-auto w-full"
        role="img"
        aria-labelledby={`${id}-title`}
        onMouseLeave={() => setHover(null)}
      >
        <title id={`${id}-title`}>
          {series.map((s) => s.name).join(" and ")} by period
        </title>
        <line
          x1={pad.left}
          x2={W - pad.right}
          y1={baseline}
          y2={baseline}
          stroke="var(--border)"
          strokeWidth={1}
        />
        {categories.map((cat, i) => {
          const cx = pad.left + slot * i + slot / 2;
          const upH = (up[i] ?? 0) * scale;
          const downH = (down[i] ?? 0) * scale;
          const fill = colors?.[i] ?? series[0]?.color;
          const dim = hovered && hover !== i;
          return (
            <g
              key={cat}
              opacity={dim ? 0.45 : 1}
              style={{ transition: "opacity 150ms" }}
            >
              <rect
                x={pad.left + slot * i}
                y={pad.top}
                width={slot}
                height={plotH}
                fill="transparent"
                onMouseEnter={() => setHover(i)}
                onFocus={() => setHover(i)}
                tabIndex={0}
                aria-label={`${cat}: ${series.map((s) => `${s.name} ${format(s.values[i] ?? 0)}`).join(", ")}`}
              />
              {upH > 0 && (
                <rect
                  x={cx - barW / 2}
                  y={baseline - upH}
                  width={barW}
                  height={upH}
                  rx={4}
                  fill={fill}
                  style={{ pointerEvents: "none" }}
                />
              )}
              {upH > 0 && (
                <rect
                  x={cx - barW / 2}
                  y={baseline - Math.min(4, upH)}
                  width={barW}
                  height={Math.min(4, upH)}
                  fill={fill}
                  style={{ pointerEvents: "none" }}
                />
              )}
              {diverging && downH > 0 && (
                <>
                  <rect
                    x={cx - barW / 2}
                    y={baseline + 2}
                    width={barW}
                    height={downH}
                    rx={4}
                    fill={series[1]?.color}
                    style={{ pointerEvents: "none" }}
                  />
                  <rect
                    x={cx - barW / 2}
                    y={baseline + 2}
                    width={barW}
                    height={Math.min(4, downH)}
                    fill={series[1]?.color}
                    style={{ pointerEvents: "none" }}
                  />
                </>
              )}
              <text
                x={cx}
                y={height - 6}
                textAnchor="middle"
                fontSize={11}
                fill="var(--muted-foreground)"
              >
                {cat}
              </text>
            </g>
          );
        })}
      </svg>
      {hover !== null && (
        <Tip x={((pad.left + slot * hover + slot / 2) / W) * 100 + 0} y={0}>
          <div className="font-medium">{categories[hover]}</div>
          {series.map((s) => (
            <div key={s.name} className="flex items-center gap-1.5 opacity-90">
              <span
                className="size-2 rounded-sm"
                style={{ background: colors?.[hover] ?? s.color }}
                aria-hidden
              />
              {s.name} {format(s.values[hover] ?? 0)}
            </div>
          ))}
        </Tip>
      )}
      {series.length > 1 && (
        <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {series.map((s) => (
            <li key={s.name} className="flex items-center gap-1.5">
              <span
                className="size-2.5 rounded-sm"
                style={{ background: s.color }}
                aria-hidden
              />
              {s.name}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A single-series line with a 10% wash, an end marker and an end label. */
export function TrendLine({
  points,
  color = SERIES[0],
  height = 160,
  domain,
  format = (v) => String(v),
}: {
  points: { label: string; value: number | null }[];
  color?: string;
  height?: number;
  /** Fixed y-range, e.g. [0, 100] for a percentage. */
  domain?: [number, number];
  format?: (v: number) => string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const id = useId();
  const pad = { top: 14, bottom: 24, left: 8, right: 44 };
  const plotW = W - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const values = points
    .map((p) => p.value)
    .filter((v): v is number => v !== null);
  const lo = domain?.[0] ?? Math.min(...values, 0);
  const hi = domain?.[1] ?? Math.max(...values, 1);
  const range = Math.max(1, hi - lo);
  const n = points.length;
  const x = (i: number) =>
    pad.left + (n === 1 ? plotW / 2 : (plotW * i) / (n - 1));
  const y = (v: number) => pad.top + plotH - ((v - lo) / range) * plotH;

  const path = points
    .map((p, i) =>
      p.value === null
        ? null
        : `${i === 0 || points[i - 1].value === null ? "M" : "L"}${x(i)},${y(p.value)}`,
    )
    .filter(Boolean)
    .join(" ");
  const lastIdx = (() => {
    for (let i = n - 1; i >= 0; i--) if (points[i].value !== null) return i;
    return -1;
  })();
  const area =
    values.length > 1 && lastIdx >= 0
      ? `${path} L${x(lastIdx)},${pad.top + plotH} L${x(points.findIndex((p) => p.value !== null))},${pad.top + plotH} Z`
      : "";
  const ticks = [lo, lo + range / 2, hi];

  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${W} ${height}`}
        className="h-auto w-full"
        role="img"
        aria-labelledby={`${id}-title`}
        onMouseLeave={() => setHover(null)}
      >
        <title id={`${id}-title`}>Trend over {n} periods</title>
        {ticks.map((t) => (
          <g key={t}>
            <line
              x1={pad.left}
              x2={W - pad.right}
              y1={y(t)}
              y2={y(t)}
              stroke="var(--border)"
              strokeWidth={1}
            />
            <text
              x={W - pad.right + 6}
              y={y(t) + 4}
              fontSize={10}
              fill="var(--muted-foreground)"
            >
              {format(Math.round(t))}
            </text>
          </g>
        ))}
        {area && <path d={area} fill={color} opacity={0.1} />}
        <path
          d={path}
          fill="none"
          stroke={color}
          strokeWidth={2}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
        {points.map((p, i) => (
          <g key={p.label}>
            <rect
              x={x(i) - plotW / Math.max(1, n - 1) / 2}
              y={pad.top}
              width={plotW / Math.max(1, n - 1)}
              height={plotH}
              fill="transparent"
              tabIndex={0}
              onMouseEnter={() => setHover(i)}
              onFocus={() => setHover(i)}
              aria-label={`${p.label}: ${p.value === null ? "no data" : format(p.value)}`}
            />
            {p.value !== null && (hover === i || i === lastIdx) && (
              <circle
                cx={x(i)}
                cy={y(p.value)}
                r={4}
                fill={color}
                stroke="var(--card)"
                strokeWidth={2}
                style={{ pointerEvents: "none" }}
              />
            )}
            {hover === i && (
              <line
                x1={x(i)}
                x2={x(i)}
                y1={pad.top}
                y2={pad.top + plotH}
                stroke="var(--foreground)"
                strokeOpacity={0.25}
                strokeWidth={1}
                style={{ pointerEvents: "none" }}
              />
            )}
            <text
              x={x(i)}
              y={height - 6}
              textAnchor="middle"
              fontSize={11}
              fill="var(--muted-foreground)"
            >
              {p.label}
            </text>
          </g>
        ))}
      </svg>
      {hover !== null && (
        <Tip x={(x(hover) / W) * 100} y={0}>
          <div className="font-medium">{points[hover].label}</div>
          <div className="opacity-90">
            {points[hover].value === null
              ? "No data"
              : format(points[hover].value!)}
          </div>
        </Tip>
      )}
    </div>
  );
}

/** Stat tile: label, value (proportional figures), optional delta and sparkline. */
export function StatTile({
  label,
  value,
  delta,
  hint,
  spark,
  className,
}: {
  label: string;
  value: string;
  delta?: { value: string; good: boolean | null } | null;
  hint?: string;
  spark?: (number | null)[];
  className?: string;
}) {
  const vals = (spark ?? []).filter((v): v is number => v !== null);
  const lo = Math.min(...vals, 0);
  const hi = Math.max(...vals, 1);
  const n = spark?.length ?? 0;
  const pts = (spark ?? [])
    .map((v, i) =>
      v === null
        ? null
        : `${(i / Math.max(1, n - 1)) * 100},${28 - ((v - lo) / Math.max(1, hi - lo)) * 26}`,
    )
    .filter(Boolean)
    .join(" ");
  return (
    <div
      className={cn(
        "rounded-xl bg-card p-4 ring-1 ring-border",
        className,
      )}
    >
      <div className="text-sm text-muted-foreground">{label}</div>
      <div className="mt-1 flex items-end justify-between gap-3">
        <div>
          <div className="text-2xl font-semibold tracking-tight">{value}</div>
          {(delta || hint) && (
            <div className="mt-0.5 flex items-center gap-1.5 text-xs">
              {delta && (
                <span
                  className={cn(
                    "font-medium tabular-nums",
                    delta.good === true && "text-success-ink",
                    delta.good === false && "text-danger-ink",
                    delta.good === null && "text-muted-foreground",
                  )}
                >
                  {delta.value}
                </span>
              )}
              {hint && <span className="text-muted-foreground">{hint}</span>}
            </div>
          )}
        </div>
        {spark && vals.length > 1 && (
          <svg
            viewBox="0 0 100 30"
            className="h-8 w-20 shrink-0"
            preserveAspectRatio="none"
            aria-hidden
          >
            <polyline
              points={pts}
              fill="none"
              stroke="var(--muted-foreground)"
              strokeOpacity={0.5}
              strokeWidth={1.5}
              vectorEffect="non-scaling-stroke"
            />
          </svg>
        )}
      </div>
    </div>
  );
}
