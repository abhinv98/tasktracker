"use client";

import Link from "next/link";
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import { Panel } from "@/components/ui";
import { fmtDate } from "@/components/recruitment/hrShared";
import { todayIST } from "@/lib/hrHealth";

const BUTTON = "inline-flex h-control shrink-0 items-center rounded-control px-3 text-[13px] font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-admin)]";

/**
 * The assignments this person reviews that have no decision yet, beside Your interviews: the ones handed in
 * first, with Review, then the ones still with the candidate, saying when they are due back. So the reviewer
 * sees on the dashboard when the work has come in. For staff without the full recruitment lists (the query
 * gives HR and super admins nothing); hidden when there are none. Review opens the assignment on Assigned to
 * me with the form ready.
 */
export function MyReviews() {
  const data = useQuery(api.recruitReview.mine);
  return <ReviewsPanel assignments={data?.assignments ?? []} />;
}

export function ReviewsPanel({ assignments }: { assignments: NonNullable<FunctionReturnType<typeof api.recruitReview.mine>>["assignments"] }) {
  const open = assignments.filter((a) => !a.decided);
  if (open.length === 0) return null;
  const today = todayIST();
  const handedIn = open.filter((a) => a.submission);
  const waiting = open.filter((a) => !a.submission);
  return (
    <Panel title="Assignments to review" count={handedIn.length || undefined} action={{ label: "All", href: "/recruitment/mine" }}>
      <ul className="divide-y divide-[var(--border-subtle)]">
        {[...handedIn, ...waiting].map((a) => {
          const late = a.submission ? a.reviewDue !== "" && a.reviewDue < today : a.submissionDue !== "" && a.submissionDue < today;
          return (
            <li key={a._id} className="flex items-center gap-3 px-4 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14px] font-medium text-[var(--text-primary)]">
                  {a.candidate}
                  {a.role && <span className="font-normal text-[var(--text-muted)]"> · {a.role}</span>}
                </p>
                <p className="truncate text-[12px] tabular-nums text-[var(--text-muted)]">
                  {a.submission ? (
                    <>
                      <span className="font-medium text-[var(--accent-employee-text)]">Handed in{a.receivedDate && ` ${fmtDate(a.receivedDate, today)}`}</span>
                      {a.reviewDue && <span className={late ? "font-medium text-[var(--danger)]" : ""}> · {late ? "review overdue" : `review by ${fmtDate(a.reviewDue, today)}`}</span>}
                    </>
                  ) : (
                    <span className={late ? "font-medium text-[var(--danger)]" : ""}>Not handed in yet{a.submissionDue && ` · due back ${fmtDate(a.submissionDue, today)}`}</span>
                  )}
                </p>
              </div>
              {a.submission ? (
                <Link href={`/recruitment/mine?open=${a._id}`} className={`${BUTTON} bg-[var(--text-primary)] text-white hover:bg-[#2a2a2a]`}>
                  Review
                </Link>
              ) : (
                <span title="Opens once their work is handed in" className={`${BUTTON} cursor-not-allowed border border-[var(--border)] bg-white text-[var(--text-primary)] opacity-50`}>
                  Review
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}
