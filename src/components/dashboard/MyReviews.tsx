"use client";

import Link from "next/link";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { Panel } from "@/components/ui";
import { fmtDate } from "@/components/recruitment/hrShared";
import { todayIST } from "@/lib/hrHealth";

/**
 * Candidates' assignments that are in and wait for this person's review, beside Your interviews. Shown to
 * any staff member HR makes a reviewer, whether or not they can open Recruitment; hidden when none wait.
 * Review opens the assignment on Interviews & assignments with the form ready.
 */
export function MyReviews() {
  const data = useQuery(api.recruitReview.mine);
  const waiting = (data?.assignments ?? []).filter((a) => a.submission && !a.decided);
  if (waiting.length === 0) return null;
  const today = todayIST();
  return (
    <Panel title="Assignments to review" count={waiting.length} action={{ label: "All", href: "/recruitment/mine" }}>
      <ul className="divide-y divide-[var(--border-subtle)]">
        {waiting.map((a) => {
          const late = a.reviewDue !== "" && a.reviewDue < today;
          return (
            <li key={a._id} className="flex items-center gap-3 px-4 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14px] font-medium text-[var(--text-primary)]">
                  {a.candidate}
                  {a.role && <span className="font-normal text-[var(--text-muted)]"> · {a.role}</span>}
                </p>
                <p className="truncate text-[12px] tabular-nums text-[var(--text-muted)]">
                  {a.task}
                  {a.reviewDue && <span className={late ? "font-medium text-[var(--danger)]" : ""}> · {late ? "review overdue" : `review by ${fmtDate(a.reviewDue, today)}`}</span>}
                </p>
              </div>
              <Link
                href={`/recruitment/mine?open=${a._id}`}
                className="inline-flex h-control shrink-0 items-center rounded-control bg-[var(--text-primary)] px-3 text-[13px] font-medium text-white transition-colors hover:bg-[#2a2a2a] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-admin)]"
              >
                Review
              </Link>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}
