"use client";

import Link from "next/link";
import { useQuery } from "convex/react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api } from "@/convex/_generated/api";
import { Panel, PanelEmpty } from "@/components/ui";
import { fmtDate } from "@/components/recruitment/hrShared";
import { todayIST } from "@/lib/hrHealth";
import { formatLpa, parseCtcLpa } from "@/lib/recruitParse";

const JOINED = "interviews-joined";
/** Interviews whose call this person has opened from here, kept in the browser: after that the row asks for feedback. */
const joinedOnes = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(JOINED) ?? "[]");
  } catch {
    return [];
  }
};
const BUTTON = "inline-flex h-control shrink-0 items-center rounded-control px-3 text-[13px] font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-admin)]";
const PRIMARY = "bg-[var(--text-primary)] text-white hover:bg-[#2a2a2a]";
const QUIET = "border border-[var(--border)] bg-white text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]";

/**
 * Interviews this person is taking: the ones coming up, and the ones done that
 * still need their written feedback. Shown to any staff member HR names as an
 * interviewer, whether or not they can open Recruitment. Hidden when there are none and no slots are set.
 * A row has the resume and the way in. Join opens the call in a new tab and puts the feedback page
 * (/interview/<id>) in this one, so it is what is there when the call ends. Once joined, or once the
 * interview's time has passed, the row asks for the feedback instead.
 */
export function MyInterviews() {
  const interviews = useQuery(api.hrOps.myInterviews, {});
  // Their free times for booking: with some set, the panel stays as the way back to them.
  const slots = useQuery(api.booking.slots, {});
  const router = useRouter();
  const [now, setNow] = useState(() => Date.now());
  const [joined, setJoined] = useState<string[]>([]);
  useEffect(() => {
    // Read once the page is in the browser: the server has no local storage.
    queueMicrotask(() => setJoined(joinedOnes()));
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(tick);
  }, []);

  if (!interviews || (interviews.length === 0 && !slots?.windows.length)) return null;
  const today = todayIST();

  function join(id: string) {
    const next = [...new Set([...joinedOnes(), id])].slice(-50);
    localStorage.setItem(JOINED, JSON.stringify(next));
    setJoined(next);
    // The call has opened in its own tab (the link's target); this tab waits with the feedback page.
    router.push(`/interview/${id}`);
  }

  return (
    <Panel title="Your interviews" count={interviews.length} action={{ label: "My interview slots", href: "/interview-slots" }}>
      {interviews.length === 0 && <PanelEmpty>No interviews coming up. Candidates book them in your free slots.</PanelEmpty>}
      <ul className="divide-y divide-[var(--border-subtle)]">
        {interviews.map((it) => {
          const start = it.date && /^\d\d:\d\d$/.test(it.time) ? Date.parse(`${it.date}T${it.time}:00+05:30`) : null;
          // Over: marked completed, a day gone by, or 45 minutes past its start. With no time, its day having come.
          const over = it.status === "Completed" || (it.date !== "" && it.date < today) || (start !== null ? now >= start + 45 * 60_000 : it.date !== "" && it.date <= today);
          const soon = start !== null && !over && start - now <= 10 * 60_000;
          const late = it.feedbackDue !== "" && it.feedbackDue < today;
          // The way in stays for the whole of its day: a call can start late or run long.
          const canJoin = !!it.meetLink && it.status === "Planned" && it.date >= today;
          const ask = over || joined.includes(it._id);
          return (
            <li key={it._id} className="flex items-center gap-3 px-4 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14px] font-medium text-[var(--text-primary)]">
                  {it.candidate}
                  {it.role && <span className="font-normal text-[var(--text-muted)]"> · {it.role}</span>}
                </p>
                <p className="text-[12px] tabular-nums text-[var(--text-muted)]">
                  {[it.date && fmtDate(it.date, today), it.time, it.round, it.mode].filter(Boolean).join(" · ")}
                  {soon && !ask && " · starting soon"}
                  {over && (
                    <span className={late ? "font-medium text-[var(--danger)]" : ""}>
                      {" · "}
                      {late ? "feedback overdue" : "feedback due"}
                    </span>
                  )}
                </p>
                {/* Only sent to whoever HR lets see CTC. */}
                {"currentCtc" in it && (parseCtcLpa(it.currentCtc) !== null || parseCtcLpa(it.expectedCtc) !== null) && (
                  <p className="text-[12px] tabular-nums text-[var(--text-muted)]">
                    {[
                      parseCtcLpa(it.currentCtc) !== null && `Current CTC ${formatLpa(parseCtcLpa(it.currentCtc))}`,
                      parseCtcLpa(it.expectedCtc) !== null && `Expected CTC ${formatLpa(parseCtcLpa(it.expectedCtc))}`,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                )}
              </div>
              {it.resume && (
                <a href={it.resume} target="_blank" rel="noopener noreferrer" className="shrink-0 text-[13px] font-medium text-[var(--accent-admin-text)] underline-offset-2 hover:underline">
                  Resume
                </a>
              )}
              {canJoin && (
                <a href={it.meetLink} target="_blank" rel="noopener noreferrer" onClick={() => join(it._id)} className={`${BUTTON} ${ask ? QUIET : soon ? PRIMARY : QUIET}`}>
                  {ask ? "Join again" : "Join"}
                </a>
              )}
              {ask && (
                <Link href={`/interview/${it._id}`} className={`${BUTTON} ${PRIMARY}`}>
                  Give feedback
                </Link>
              )}
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}
