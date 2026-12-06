import type { CSSProperties, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

// The sidebar's own icons. Each is the usual outline icon at rest; pointed at, its parts move the way the
// thing itself would: the dashboard's tiles land, a task gets ticked, the briefcase is picked up by its
// handle, a calendar fills its days. The moves are CSS (globals.css, the `.ni-` rules) and run only while
// the row is hovered or focused. An icon with no drawing here is the plain outline, drawn stroke by stroke.

/** When this part starts, after the row is pointed at. */
const at = (ms: number, more: Record<string, string> = {}) => ({ "--d": `${ms}ms`, ...more }) as CSSProperties;

const chartBars = (
  <>
    <path d="M3 3v16a2 2 0 0 0 2 2h16" />
    <path d="M8 17v-3" className="ni-rise" />
    <path d="M13 17V5" className="ni-rise" style={at(90)} />
    <path d="M18 17V9" className="ni-rise" style={at(180)} />
  </>
);

/** A tray, and something dropping into it. */
const tray = (
  <>
    <polyline points="22 12 16 12 14 15 10 15 8 12 2 12" />
    <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
    <g className="ni-drop-in">
      <path d="M12 6v5" />
      <path d="m10 9 2 2 2-2" />
    </g>
  </>
);

const BESPOKE: Record<string, ReactNode> = {
  // The four tiles land one after another, clockwise.
  "/dashboard": (
    <>
      <rect width="7" height="7" x="3" y="3" rx="1" className="ni-pop" />
      <rect width="7" height="7" x="14" y="3" rx="1" className="ni-pop" style={at(70)} />
      <rect width="7" height="7" x="14" y="14" rx="1" className="ni-pop" style={at(140)} />
      <rect width="7" height="7" x="3" y="14" rx="1" className="ni-pop" style={at(210)} />
    </>
  ),
  // The lines are written, then the second task is ticked.
  "/my-tasks": (
    <>
      <rect x="3" y="4" width="6" height="6" rx="1" />
      <path d="M13 5h8" pathLength={1} className="ni-draw" />
      <path d="M13 12h8" pathLength={1} className="ni-draw" style={at(90)} />
      <path d="M13 19h8" pathLength={1} className="ni-draw" style={at(180)} />
      <path d="m3 17 2 2 4-4" pathLength={1} className="ni-draw" style={at(320, { "--t": "0.3s" })} />
    </>
  ),
  // Picked up by its handle.
  "/briefs": (
    <>
      <path d="M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16" className="ni-handle" />
      <rect width="20" height="14" x="2" y="6" rx="2" />
    </>
  ),
  // Someone is typing: the three dots hop in turn.
  "/discussions": (
    <>
      <path d="M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719" />
      <path d="M8 12h.01" className="ni-hop" />
      <path d="M12 12h.01" className="ni-hop" style={at(110)} />
      <path d="M16 12h.01" className="ni-hop" style={at(220)} />
    </>
  ),
  // A message is written, line by line.
  "/messages": (
    <>
      <path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z" />
      <path d="M7 8h10" pathLength={1} className="ni-draw" />
      <path d="M7 12h6" pathLength={1} className="ni-draw" style={at(200)} />
    </>
  ),
  // The days fill in, one by one.
  "/calendar": (
    <>
      <path d="M8 2v4" />
      <path d="M16 2v4" />
      <rect width="18" height="18" x="3" y="4" rx="2" />
      <path d="M3 10h18" />
      <path d="M8 14h.01" className="ni-pop" />
      <path d="M12 14h.01" className="ni-pop" style={at(60)} />
      <path d="M16 14h.01" className="ni-pop" style={at(120)} />
      <path d="M8 18h.01" className="ni-pop" style={at(180)} />
      <path d="M12 18h.01" className="ni-pop" style={at(240)} />
      <path d="M16 18h.01" className="ni-pop" style={at(300)} />
    </>
  ),
  // Sound: the bars keep moving while you are on it.
  "/meetings": (
    <>
      <path d="M2 10v3" className="ni-eq" style={at(0, { "--t": "0.42s" })} />
      <path d="M6 6v11" className="ni-eq" style={at(120, { "--t": "0.5s" })} />
      <path d="M10 3v18" className="ni-eq" style={at(40, { "--t": "0.46s" })} />
      <path d="M14 8v7" className="ni-eq" style={at(200, { "--t": "0.38s" })} />
      <path d="M18 5v13" className="ni-eq" style={at(90, { "--t": "0.54s" })} />
      <path d="M22 10v3" className="ni-eq" style={at(160, { "--t": "0.44s" })} />
    </>
  ),
  // Two stretches of days are booked across the weeks.
  "/content-calendar": (
    <>
      <rect width="18" height="18" x="3" y="4" rx="2" />
      <path d="M16 2v4" />
      <path d="M3 10h18" />
      <path d="M8 2v4" />
      <path d="M7 14h.01" className="ni-pop" />
      <path d="M11 14h6" pathLength={1} className="ni-draw" style={at(80)} />
      <path d="M7 18h6" pathLength={1} className="ni-draw" style={at(260)} />
      <path d="M17 18h.01" className="ni-pop" style={at(460)} />
    </>
  ),
  "/brands-overview": chartBars,
  "/overview": chartBars,
  "/recruitment/overview": chartBars,
  "/client-requests": tray,
  "/recruitment/applicants": tray,
  // Signed off: the tick is made.
  "/deliverables": (
    <>
      <path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" />
      <path d="M14 2v5a1 1 0 0 0 1 1h5" />
      <path d="m9 15 2 2 4-4" pathLength={1} className="ni-draw" style={at(60, { "--t": "0.35s" })} />
    </>
  ),
  // The clip snaps down, then the day's entries are written.
  "/worklog": (
    <>
      <rect width="8" height="4" x="8" y="2" rx="1" ry="1" className="ni-press" />
      <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
      <path d="M8 11h.01" className="ni-pop" style={at(150)} />
      <path d="M12 11h4" pathLength={1} className="ni-draw" style={at(200, { "--t": "0.25s" })} />
      <path d="M8 16h.01" className="ni-pop" style={at(360)} />
      <path d="M12 16h4" pathLength={1} className="ni-draw" style={at(410, { "--t": "0.25s" })} />
    </>
  ),
  // The clasp opens and shuts.
  "/petty-cash": (
    <>
      <path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4" />
      <path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4" />
      <path d="M21 12h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1" className="ni-clasp" />
    </>
  ),
  // Someone joins.
  "/users": (
    <>
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <g className="ni-in-x">
        <path d="M16 3.128a4 4 0 0 1 0 7.744" />
        <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
      </g>
    </>
  ),
  // The glass looks around for someone.
  "/recruitment": (
    <>
      <circle cx="10" cy="7" r="4" />
      <path d="M10.3 15H7a4 4 0 0 0-4 4v2" />
      <g className="ni-search">
        <circle cx="17" cy="17" r="3" />
        <path d="m21 21-1.9-1.9" />
      </g>
    </>
  ),
  // The cog turns.
  "/freelancers": (
    <>
      <path d="M10 15H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <g className="ni-cog">
        <path d="m14.305 16.53.923-.382" />
        <path d="m15.228 13.852-.923-.383" />
        <path d="m16.852 12.228-.383-.923" />
        <path d="m16.852 17.772-.383.924" />
        <path d="m19.148 12.228.383-.923" />
        <path d="m19.53 18.696-.382-.924" />
        <path d="m20.772 13.852.924-.383" />
        <path d="m20.772 16.148.924.383" />
        <circle cx="18" cy="15" r="3" />
      </g>
    </>
  ),
  // The lid lifts and shuts.
  "/archive": (
    <>
      <rect width="20" height="5" x="2" y="3" rx="1" className="ni-lid" />
      <path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8" />
      <path d="M10 12h4" pathLength={1} className="ni-draw" style={at(300, { "--t": "0.25s" })} />
    </>
  ),
  // The pen writes.
  "/notebook": (
    <>
      <path d="M13.4 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7.4" />
      <path d="M2 6h4" />
      <path d="M2 10h4" />
      <path d="M2 14h4" />
      <path d="M2 18h4" />
      <path
        d="M21.378 5.626a1 1 0 1 0-3.004-3.004l-5.01 5.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z"
        className="ni-pen"
      />
    </>
  ),
  // Sent: the plane flies off, and the next one is ready.
  "/my-requests": (
    <g className="ni-plane">
      <path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z" />
      <path d="m21.854 2.147-10.94 10.939" />
    </g>
  ),
  // A face comes into the frame.
  "/profile": (
    <>
      <circle cx="12" cy="12" r="10" />
      <circle cx="12" cy="10" r="3" className="ni-pop" />
      <path d="M7 20.662V19a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v1.662" pathLength={1} className="ni-draw" style={at(180)} />
    </>
  ),
  // The lifebuoy turns in the water.
  "/hr-requests": (
    <>
      <circle cx="12" cy="12" r="10" />
      <circle cx="12" cy="12" r="4" />
      <g className="ni-buoy">
        <path d="m4.93 4.93 4.24 4.24" />
        <path d="m14.83 9.17 4.24-4.24" />
        <path d="m14.83 14.83 4.24 4.24" />
        <path d="m9.17 14.83-4.24 4.24" />
      </g>
    </>
  ),
  // The next candidate steps up.
  "/recruitment/t/pipeline": (
    <>
      <path d="M18 21a8 8 0 0 0-16 0" />
      <circle cx="10" cy="8" r="5" />
      <path d="M22 20c0-3.37-2-6.5-4-8a5 5 0 0 0-.45-8.3" className="ni-in-x" />
    </>
  ),
  // Two calls go out.
  "/recruitment/templates": (
    <g className="ni-horn">
      <path d="M11 6a13 13 0 0 0 8.4-2.8A1 1 0 0 1 21 4v12a1 1 0 0 1-1.6.8A13 13 0 0 0 11 14H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z" />
      <path d="M6 14a12 12 0 0 0 2.4 7.2 2 2 0 0 0 3.2-2.4A8 8 0 0 1 10 14" />
      <path d="M8 6v8" />
    </g>
  ),
  // The report's bars come up.
  "/recruitment/t/projects": (
    <>
      <path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" />
      <path d="M14 2v5a1 1 0 0 0 1 1h5" />
      <path d="M8 18v-1" className="ni-rise" />
      <path d="M12 18v-6" className="ni-rise" style={at(90)} />
      <path d="M16 18v-3" className="ni-rise" style={at(180)} />
    </>
  ),
};
BESPOKE["/teams"] = BESPOKE["/users"];

/** A sidebar row's icon: its own animated drawing where there is one, else the outline icon given. */
export function NavIcon({ href, Icon, className }: { href: string; Icon: LucideIcon; className: string }) {
  const parts = BESPOKE[href];
  if (!parts) return <Icon className={`nav-icon ${className}`} />;
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className={`nav-icon ni ${className}`}
    >
      {parts}
    </svg>
  );
}
