"use client";

import { useAction, useQuery } from "convex/react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api } from "@/convex/_generated/api";
import { todayIST } from "@/lib/hrHealth";
import type { Interview, Meeting } from "./queue";

// Today's meetings and the interviews this person takes, as the queue's rows.
// The same queries, refresh and rules as TodayMeetings and MyInterviews
// (components/dashboard); only the drawing differs.

const JOINED = "interviews-joined";
const joinedOnes = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(JOINED) ?? "[]");
  } catch {
    return [];
  }
};

/** Where the person's Google Calendar stands, as TodayMeetings words it. */
export type CalendarState = "unavailable" | "disconnected" | "reconnect" | "loading" | "failed" | "ok";

/** `interviews: false` for an outside reviewer's account, whose dashboard never asked for them. */
export function useCalls({ interviews: withInterviews = true }: { interviews?: boolean } = {}) {
  const router = useRouter();
  const calendar = useQuery(api.echo.calendarStatus, {});
  const load = useAction(api.echo.meetingsBetween);
  const day = todayIST();
  const dayInterviews = useQuery(api.hrOps.calendarInterviews, { from: day, to: day });
  const mine = useQuery(api.hrOps.myInterviews, withInterviews ? {} : "skip");
  const slots = useQuery(api.booking.slots, withInterviews ? {} : "skip");
  const [result, setResult] = useState<{ connected: boolean; reconnect?: boolean; events: Meeting[] } | "failed" | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [joined, setJoined] = useState<string[]>([]);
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

  useEffect(() => {
    queueMicrotask(() => setJoined(joinedOnes()));
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(tick);
  }, []);

  const connected = !!connectedAs && !(result && result !== "failed" && !result.connected);
  const state: CalendarState = !calendar?.available
    ? "unavailable"
    : result && result !== "failed" && result.reconnect
      ? "reconnect"
      : !connected
        ? "disconnected"
        : result === null
          ? "loading"
          : result === "failed"
            ? "failed"
            : "ok";
  // A recruitment interview of their own is left out: it is an interview row, with the candidate and the feedback.
  const meetings = (state === "ok" && result && result !== "failed" ? result.events : []).filter(
    (e) => !e.joinUrl || !(dayInterviews ?? []).some((i) => i.mine && i.meetLink === e.joinUrl)
  );

  const today = todayIST();
  const interviews: Interview[] = (mine ?? []).map((it) => {
    const start = it.date && /^\d\d:\d\d$/.test(it.time) ? Date.parse(`${it.date}T${it.time}:00+05:30`) : null;
    // Over: marked completed, a day gone by, or 45 minutes past its start. With no time, its day having come.
    const over =
      it.status === "Completed" ||
      (it.date !== "" && it.date < today) ||
      (start !== null ? now >= start + 45 * 60_000 : it.date !== "" && it.date <= today);
    return {
      ...it,
      currentCtc: "currentCtc" in it ? it.currentCtc : undefined,
      expectedCtc: "expectedCtc" in it ? it.expectedCtc : undefined,
      start,
      over,
      soon: start !== null && !over && start - now <= 10 * 60_000,
      late: it.feedbackDue !== "" && it.feedbackDue < today,
      // The way in stays for the whole of its day: a call can start late or run long.
      canJoin: !!it.meetLink && it.status === "Planned" && it.date >= today,
      ask: over || joined.includes(it._id),
    };
  });

  /** Join opens the call in its own tab (the link's target) and puts the feedback page in this one. */
  function joinInterview(id: string) {
    const next = [...new Set([...joinedOnes(), id])].slice(-50);
    try {
      localStorage.setItem(JOINED, JSON.stringify(next));
    } catch {}
    setJoined(next);
    router.push(`/interview/${id}`);
  }

  return {
    calendarState: state,
    /** Today's meetings, including those already over (the day line draws them faded). */
    meetings,
    interviews,
    interviewsLoaded: !withInterviews || mine !== undefined,
    /** They have free times set for booking: the way back to them stays on the desk. */
    hasSlots: !!slots?.windows.length,
    joinInterview,
  };
}

export type Calls = ReturnType<typeof useCalls>;
