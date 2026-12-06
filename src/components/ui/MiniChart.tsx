import { useId } from "react";

// The sparkline along the foot of a stat tile, the way shadcn-style dashboards draw one: a smooth line over
// a soft fill of its own colour, edge to edge, with no axes, grid or labels. The tile's number and note say
// what it is; `title` says the series in words for a pointer or a screen reader.

/** `values` in time order, oldest first. A run that never changes is a level line; one of all zeros lies on the floor. */
export function Sparkline({ values, color = "var(--accent-admin)", title }: { values: number[]; color?: string; title: string }) {
  const fill = `spark${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const w = 100;
  const h = 40;
  const top = 5;
  const floor = h - 2;
  const max = Math.max(...values);
  const min = Math.min(...values);
  const y = (v: number) => (max === min ? (max > 0 ? (top + floor) / 2 : floor) : floor - ((v - min) / (max - min)) * (floor - top));
  const pts = values.map((v, i) => [(i / Math.max(1, values.length - 1)) * w, y(v)] as const);
  // Each step is an S-curve between two points: smooth, and never dipping past either of them.
  const line = pts.reduce((d, [px, py], i) => {
    if (i === 0) return `M${px},${py}`;
    const [qx, qy] = pts[i - 1];
    const mid = (qx + px) / 2;
    return `${d} C${mid},${qy} ${mid},${py} ${px},${py}`;
  }, "");
  return (
    <svg role="img" aria-label={title} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="block h-11 w-full">
      <title>{title}</title>
      <defs>
        <linearGradient id={fill} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity={0.3} />
          <stop offset="100%" stopColor={color} stopOpacity={0.02} />
        </linearGradient>
      </defs>
      <path d={`${line} L${w},${h} L0,${h} Z`} fill={`url(#${fill})`} />
      <path d={line} fill="none" stroke={color} strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
