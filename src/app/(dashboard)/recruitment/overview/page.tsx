"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery } from "convex/react";
import { Briefcase, ListTodo } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button, PageHeader, Panel, PanelEmpty, SegmentedTabs, SkeletonPageHeader, SkeletonRows, SkeletonTiles, StatStrip, StatTile, StatusBadge, Sparkline } from "@/components/ui";
import { fieldClass } from "@/components/ui/classes";
import { AssignTaskModal } from "@/components/recruitment/AssignTask";
import { Decide, placesOf, useLast, useMoveApplicants, type Applicant } from "@/components/recruitment/ApplicantsTable";
import { CandidatePanel } from "@/components/recruitment/CandidatePanel";
import { DateRange, lastDays, type Range } from "@/components/recruitment/DateRange";
import { OpenRoundModal } from "@/components/recruitment/OpenRound";
import { useQuickSave } from "@/components/recruitment/hrFields";
import { HealthBadge, addDays, fmtDate, isMine, rowTitle, useHrData } from "@/components/recruitment/hrShared";
import { TRACKERS, TRACKER_KEYS } from "@/convex/lib/hrTrackers";
import { ATTENTION, health, openHrTasks, radar, todayIST, tone, type Row } from "@/lib/hrHealth";
import { formatLpa, formatYears, parseCtcLpa, parseYears } from "@/lib/recruitParse";
import { positionStatus } from "@/lib/recruitStages";
import { COUNTED, type Counted } from "@/convex/lib/recruitOverview";
import { taskStatusMeta } from "@/lib/status";

const ROW =
  "flex w-full items-center gap-3 px-4 py-2 text-left hover:bg-[var(--bg-hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent-admin)]";
const MAIN = "block truncate text-[13px] font-medium text-[var(--text-primary)]";
const SUB = "block truncate text-[12px] text-[var(--text-muted)]";
/** How many of one kind to list before pointing at its own page. */
const SHOW = 5;

/** The date behind an alert: the one that passed, not just any date on the row. */
function dueFor(row: Row, label: string): string {
  const pick = (...keys: string[]) => keys.map((k) => String(row.fields[k] ?? "")).find(Boolean) ?? "";
  if (row.tracker === "interviews") return label === "Interview overdue" ? pick("date") : pick("feedbackDue");
  if (row.tracker === "assignments") return label === "Review overdue" ? pick("reviewDue") : pick("submissionDue");
  if (row.tracker === "campus") return pick("nextFollowUp");
  if (row.tracker === "interns") return pick("nextReview");
  if (row.tracker === "projects") return label === "Feedback overdue" ? pick("feedbackDue") : pick("nextDue");
  return pick("nextDue");
}

const ago = (ts: number) => {
  const days = Math.floor((Date.now() - ts) / 86_400_000);
  return days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
};

/**
 * Where recruitment opens: the numbers, who just applied (decide on them right
 * here), what is late, who is being interviewed, who has which task. Every
 * number and line leads to the page behind it.
 */
export default function RecruitmentOverview() {
  const data = useHrData();
  const [range, setRange] = useState<Range>(() => lastDays(30));
  const [job, setJob] = useState("");
  const jobs = useQuery(api.recruitment.listJobs, {});
  // The last numbers stay up while the next ones load.
  const counts = useLast(useQuery(api.recruitOverview.stats, { ...range, today: todayIST(), ...(job ? { job: Number(job) } : {}) }));
  const recent = useQuery(api.recruitment.recentApplicants, { limit: 8 });
  const tasks = useQuery(api.recruitTasks.open);
  const move = useMoveApplicants();
  const quickSave = useQuickSave();
  const router = useRouter();
  const [everyone, setEveryone] = useState<boolean | null>(null);
  const [panel, setPanel] = useState<{ id: Id<"recruitCandidates">; order: Id<"recruitCandidates">[] } | null>(null);
  const [dialog, setDialog] = useState<"round" | "task" | null>(null);
  // Rounds closed from here stay in sight, to reopen; the rest of the closed ones on asking.
  const [justClosed, setJustClosed] = useState<Set<string>>(new Set());
  const [showClosed, setShowClosed] = useState(false);

  if (!data) {
    return (
      <div className="p-4 sm:p-6 lg:p-8">
        <SkeletonPageHeader />
        {/* The same numbers as below, still to come, then the panels. */}
        <StatStrip className="mb-4 lg:grid-flow-row! lg:grid-cols-5!">
          {["New positions", "New applicants", "Shortlisted", "Rejected", "Moved to next round", "Interviews done", "Assignments given", "Assignments received", "Offers", "Hiring rounds open"].map((label) => (
            <StatTile key={label} label={label} value={undefined} />
          ))}
        </StatStrip>
        <SkeletonTiles count={4} className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]" what="the overview" />
      </div>
    );
  }

  const { book, today } = data;
  const places = placesOf(data);
  const open = (row: Row) => router.push(`/recruitment/t/${row.tracker === "rounds" ? "pipeline" : row.tracker}?open=${row._id}`);

  // Everything late, stuck or missing its next date, worst first.
  const flagged = TRACKER_KEYS.flatMap((key) =>
    book[key].map((row) => ({ row, label: health(row, book, today) })).filter(({ label }) => ATTENTION[key].includes(label))
  ).sort((a, b) => Number(tone(b.label) === "bad") - Number(tone(a.label) === "bad"));
  // Until someone picks: your own list if you have one, otherwise everyone's.
  const all = everyone ?? !flagged.some(({ row }) => isMine(row, data));
  const shown = flagged.filter(({ row }) => all || isMine(row, data));

  const week = addDays(today, 7);
  const interviews = book.interviews
    .filter((r) => r.fields.status === "Planned" && String(r.fields.date ?? "") >= today && String(r.fields.date ?? "") <= week)
    .sort((a, b) => `${a.fields.date} ${a.fields.time ?? ""}`.localeCompare(`${b.fields.date} ${b.fields.time ?? ""}`));
  const live = (r: Row) => !String(r.fields.hiringStatus ?? "").startsWith("Closed");
  const openRounds = book.rounds.filter(live).length;
  const rounds = book.rounds
    .filter((r) => live(r) || showClosed || justClosed.has(r._id))
    // Everyone in it, as the Candidates rail counts them and the round's list shows them.
    .map((r) => ({ r, people: book.pipeline.filter((c) => c.fields.reqId === r._id).length }))
    .sort(
      (a, b) =>
        Number(live(b.r)) - Number(live(a.r)) ||
        Number(b.r.fields.hiringStatus === "Open") - Number(a.r.fields.hiringStatus === "Open") ||
        b.people - a.people
    );
  // The same save and the same values as Hiring status in Round details: whoever may edit the round may close it.
  const setRoundStatus = async (r: Row, to: string) => {
    if (await quickSave(r, { hiringStatus: to }, `${r.code} ${to === "Open" ? "reopened" : "closed"}`) && to !== "Open") {
      setJustClosed((s) => new Set(s).add(r._id));
    }
  };
  // HR's own tasks (HR Office, HR tasks) are tasks too: the same ones "Everything HR runs" counts, for whoever sees it.
  const hrTasks = data.full ? openHrTasks(book) : [];
  const lateTasks =
    (tasks ?? []).filter((t) => t.deadline !== null && t.deadline < Date.parse(`${today}T00:00:00+05:30`)).length +
    hrTasks.filter((r) => String(r.fields.nextDue ?? "") !== "" && String(r.fields.nextDue) < today).length;
  const n = (key: Exclude<keyof NonNullable<typeof counts>, "series">) => (counts ? counts[key].toLocaleString() : "–");
  // A tile's sparkline: its count spread over the dates picked, oldest first. Not drawn until the server sends it.
  // With no start date the server draws the 12 weeks up to the end date, or up to today.
  const drawn = range.from ? "over these dates" : range.to ? "over the 12 weeks up to the end date" : "over the last 12 weeks";
  const line = (key: keyof NonNullable<NonNullable<typeof counts>["series"]>, color: string, what: string) => {
    const values = counts?.series?.[key];
    return values && values.length > 1 ? <Sparkline values={values} color={color} title={`${what} ${drawn}: ${values.join(", ")}`} /> : undefined;
  };
  // A number opens only a list that shows the same number. Positions and the list of who is rejected now have no
  // dates to pick, so New positions and Rejected open them only for All time.
  const allTime = !range.from && !range.to;
  const dates = { ...(range.from ? { from: range.from } : {}), ...(range.to ? { to: range.to } : {}) };
  const applicants = (status: string) => `/recruitment/candidates?${new URLSearchParams({ status, ...dates, ...(job ? { job } : {}) })}`;
  /** A tracker list showing just what this number counted, over the same dates and position. */
  const counted = (key: Counted, more: Record<string, string> = {}) =>
    `/recruitment/t/${COUNTED[key].tracker}?${new URLSearchParams({ counted: key, ...dates, ...(job ? { position: job } : {}), ...more })}`;

  return (
    <div className="p-4 sm:p-6 lg:p-8">
      <PageHeader
        title="Recruitment"
        subtitle="Who applied, who is moving and what is waiting on whom."
        actions={
          <>
            <Button variant="secondary" onClick={() => setDialog("task")}>
              <ListTodo size={14} />
              Assign a task
            </Button>
            <Button onClick={() => setDialog("round")}>
              <Briefcase size={14} />
              Open a hiring round
            </Button>
          </>
        }
      />

      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <DateRange value={range} onChange={setRange} />
        <select aria-label="Position" value={job} onChange={(e) => setJob(e.target.value)} className={`${fieldClass} w-auto max-w-[260px]`}>
          <option value="">All positions</option>
          {(jobs ?? []).map((j) => (
            <option key={j._id} value={j.sourceId}>
              {j.parentName ? `${j.parentName}: ${j.name}` : j.name}
            </option>
          ))}
        </select>
      </div>

      {/* Two rows of five on wide screens: ten in one row leaves no room for a label. */}
      <StatStrip className="mb-4 lg:grid-flow-row! lg:grid-cols-5!">
        <StatTile label="New positions" value={n("newPositions")} hint="Opened" href={allTime && !job ? "/recruitment/applicants" : undefined} chart={line("newPositions", "var(--accent-admin)", "Positions opened")} />
        <StatTile label="New applicants" value={n("newApplicants")} hint="Applied" href={applicants("all")} chart={line("newApplicants", "var(--accent-manager)", "Applicants")} />
        <StatTile label="Shortlisted" value={n("shortlisted")} hint="Onto Candidates" href={counted("shortlisted")} chart={line("shortlisted", "var(--accent-employee)", "Shortlisted")} />
        <StatTile label="Rejected" value={n("rejected")} hint="Applicants turned down" href={allTime ? applicants("rejected") : undefined} chart={line("rejected", "var(--text-muted)", "Turned down")} />
        <StatTile label="Moved to next round" value={n("moved")} hint="Moved a stage on" href={counted("moved", { view: "board" })} chart={line("moved", "var(--accent-manager)", "Moved a stage on")} />
        <StatTile label="Interviews done" value={n("interviewsDone")} hint={counts ? `${counts.interviewsToday} done today` : undefined} href={counted("interviewsDone")} chart={line("interviewsDone", "var(--accent-admin)", "Interviews done")} />
        <StatTile label="Assignments given" value={n("assignmentsGiven")} hint="Sent" href={counted("assignmentsGiven")} chart={line("assignmentsGiven", "var(--accent-manager)", "Assignments given")} />
        <StatTile label="Assignments received" value={n("assignmentsReceived")} hint="Handed in" href={counted("assignmentsReceived")} chart={line("assignmentsReceived", "var(--accent-employee)", "Assignments handed in")} />
        <StatTile label="Offers" value={n("offers")} hint="Sent, or being agreed" href={counted("offers")} chart={line("offers", "var(--accent-employee)", "Offers")} />
        <StatTile label="Hiring rounds open" value={n("roundsOpen")} hint="Not closed yet, any dates" href={job ? undefined : "/recruitment/t/pipeline"} />
      </StatStrip>

      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="flex min-w-0 flex-col gap-4">
          <Panel title="Recent applicants" action={{ label: "All applicants", href: "/recruitment/candidates" }}>
            {recent === undefined ? (
              <SkeletonRows rows={4} what="recent applicants" />
            ) : recent.length === 0 ? (
              <PanelEmpty>Nobody has applied yet.</PanelEmpty>
            ) : (
              <ul className="divide-y divide-[var(--border-subtle)]">
                {recent.map((a) => {
                  const place = positionStatus(a.stage) === "shortlisted" ? places.get(a._id) : undefined;
                  return (
                    <li key={a._id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2 hover:bg-[var(--bg-hover)]">
                      <button
                        type="button"
                        onClick={() => setPanel({ id: a._id, order: recent.map((r) => r._id) })}
                        className="min-w-[180px] flex-1 text-left focus:outline-none focus-visible:underline"
                      >
                        <span className={MAIN}>{a.name}</span>
                        <span className={SUB}>
                          {[
                            a.position || a.jobName,
                            formatYears(parseYears(a.experience)),
                            parseCtcLpa(a.expectedCtc) !== null && `wants ${formatLpa(parseCtcLpa(a.expectedCtc))}`,
                            a.createdAt && ago(a.createdAt),
                          ]
                            .filter(Boolean)
                            .join("  ·  ")}
                        </span>
                      </button>
                      {place && (
                        <Link
                          href={`/recruitment/t/pipeline?open=${place.id}`}
                          className="text-[12px] text-[var(--accent-admin-text)] underline-offset-2 hover:underline"
                        >
                          On Candidates: {place.stage}
                        </Link>
                      )}
                      <Decide stage={a.stage} name={a.name} onMove={(to) => move([(a as Applicant)._id], to, a.name)} />
                    </li>
                  );
                })}
              </ul>
            )}
            <div className="flex flex-wrap gap-2 border-t border-[var(--border-subtle)] px-4 py-2.5">
              <Button variant="secondary" onClick={() => router.push("/recruitment/applicants")}>
                Positions
              </Button>
              <Button variant="secondary" onClick={() => router.push("/recruitment/t/pipeline?view=board")}>
                Candidates board
              </Button>
            </div>
          </Panel>

          <section className="overflow-hidden rounded-lg border border-[var(--border)] bg-white">
            <div className="flex h-11 items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-4">
              <h2 className="flex items-center gap-2 text-[14px] font-semibold text-[var(--text-primary)]">
                Needs attention
                <span className="font-normal tabular-nums text-[var(--text-muted)]">{shown.length}</span>
              </h2>
              <div role="group" aria-label="Whose work">
                <SegmentedTabs
                  value={all ? "everyone" : "mine"}
                  options={[
                    { value: "mine", label: "Mine" },
                    { value: "everyone", label: "Everyone" },
                  ]}
                  onChange={(v) => setEveryone(v === "everyone")}
                />
              </div>
            </div>
            {shown.length === 0 ? (
              <PanelEmpty>
                {all ? "Nothing is late or stuck. " : "Nothing of yours is late or stuck. "}
                Rows show up here when a due date passes, an update is more than five days old, or a next step has no date.
              </PanelEmpty>
            ) : (
              TRACKER_KEYS.filter((key) => shown.some(({ row }) => row.tracker === key)).map((key) => {
                const these = shown.filter(({ row }) => row.tracker === key);
                return (
                  <section key={key} className="border-b border-[var(--border-subtle)] last:border-0">
                    <h3 className="flex items-baseline justify-between px-4 pb-1 pt-3 text-[12px] font-semibold text-[var(--text-secondary)]">
                      <span>
                        {TRACKERS[key].label} <span className="font-normal tabular-nums text-[var(--text-muted)]">{these.length}</span>
                      </span>
                      {these.length > SHOW && (
                        <Link href={`/recruitment/t/${key}`} className="font-medium text-[var(--accent-admin-text)] underline-offset-2 hover:underline">
                          See all
                        </Link>
                      )}
                    </h3>
                    <ul>
                      {these.slice(0, SHOW).map(({ row, label }) => {
                        const due = dueFor(row, label);
                        return (
                          <li key={row._id}>
                            <button type="button" onClick={() => open(row)} className={ROW}>
                              <span className="min-w-0 flex-1">
                                <span className={MAIN}>{rowTitle(row, data) || row.code}</span>
                                <span className={SUB}>
                                  {[row.code, row.fields.nextAction && String(row.fields.nextAction), due && `due ${fmtDate(due, today)}`]
                                    .filter(Boolean)
                                    .join("  ·  ")}
                                </span>
                              </span>
                              <HealthBadge label={label} />
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                );
              })
            )}
          </section>
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          <Panel title="Interviews in the next 7 days" count={interviews.length} action={{ label: "Interviews", href: "/recruitment/t/interviews" }}>
            {interviews.length === 0 ? (
              <PanelEmpty>None planned. Open a candidate and use Schedule interview: the interviewer is told and gets a calendar invite.</PanelEmpty>
            ) : (
              <ul className="divide-y divide-[var(--border-subtle)]">
                {interviews.map((row) => (
                  <li key={row._id}>
                    <button type="button" onClick={() => open(row)} className={ROW}>
                      <span className="w-[86px] shrink-0 text-[12px] tabular-nums text-[var(--text-secondary)]">
                        {String(row.fields.date) === today ? "Today" : fmtDate(String(row.fields.date), today)}
                        {row.fields.time ? ` ${row.fields.time}` : ""}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className={MAIN}>{rowTitle(row, data)}</span>
                        <span className={SUB}>
                          {[row.fields.round, data.personName(String(row.fields.interviewer ?? "")), row.fields.mode].filter(Boolean).join("  ·  ")}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <div id="tasks" className="scroll-mt-4">
            {/* Only recruitment briefs, not every brief in the company (briefs page reads ?type=). */}
            <Panel
              title={lateTasks ? `Tasks, ${lateTasks} late` : "Tasks"}
              tone={lateTasks ? "danger" : "neutral"}
              count={tasks && tasks.length + hrTasks.length}
              action={{ label: "Recruitment briefs", href: "/briefs?type=recruitment" }}
            >
              {tasks === undefined ? (
                <SkeletonRows rows={3} what="tasks" />
              ) : tasks.length + hrTasks.length === 0 ? (
                <PanelEmpty>None open. Assign one here or from a candidate; it goes into that person&apos;s own task list.</PanelEmpty>
              ) : (
                <ul className="divide-y divide-[var(--border-subtle)]">
                  {hrTasks.map((r) => (
                    <li key={r._id}>
                      <Link href={`/recruitment/t/projects?open=${r._id}`} className={ROW}>
                        <span className="min-w-0 flex-1">
                          <span className={MAIN}>{rowTitle(r, data) || r.code}</span>
                          <span className={SUB}>
                            {["HR task", data.personName(String(r.fields.owner ?? "")), r.fields.nextDue && `due ${fmtDate(String(r.fields.nextDue), today)}`]
                              .filter(Boolean)
                              .join("  ·  ")}
                          </span>
                        </span>
                        <HealthBadge label={health(r, book, today)} />
                      </Link>
                    </li>
                  ))}
                  {tasks.slice(0, 10).map((t) => (
                    <li key={t._id}>
                      <Link href={`/brief/${t.briefId}?task=${t._id}&returnTo=/recruitment/overview`} className={ROW}>
                        <span className="min-w-0 flex-1">
                          <span className={MAIN}>{t.title}</span>
                          <span className={SUB}>
                            {[t.candidate, t.assignee, t.deadline && `due ${fmtDate(new Date(t.deadline + 5.5 * 3_600_000).toISOString().slice(0, 10), today)}`]
                              .filter(Boolean)
                              .join("  ·  ")}
                          </span>
                        </span>
                        <StatusBadge color={taskStatusMeta(t.status).dot} label={taskStatusMeta(t.status).label} />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </div>

          <Panel title="Hiring rounds" count={openRounds} action={{ label: "Candidates", href: "/recruitment/t/pipeline" }}>
            {rounds.length === 0 ? (
              <PanelEmpty>None open. Open a hiring round above, or from a position.</PanelEmpty>
            ) : (
              <ul className="divide-y divide-[var(--border-subtle)]">
                {rounds.slice(0, showClosed ? rounds.length : 8 + justClosed.size).map(({ r, people }) => (
                  <li key={r._id} className={`flex items-center gap-2 pr-3 hover:bg-[var(--bg-hover)] ${live(r) ? "" : "bg-[var(--bg-primary)]"}`}>
                    <Link href={`/recruitment/t/pipeline?view=board&reqId=${r._id}`} className={`${ROW} min-w-0 flex-1 hover:bg-transparent`}>
                      <span className="min-w-0 flex-1">
                        <span className={MAIN}>{String(r.fields.role ?? "")}</span>
                        <span className={SUB}>{[r.code, r.fields.hiringStatus, !r.fields.job && "not tied to a position yet"].filter(Boolean).join("  ·  ")}</span>
                      </span>
                      <span className="shrink-0 text-[12px] tabular-nums text-[var(--text-secondary)]">
                        {people} {people === 1 ? "candidate" : "candidates"}
                      </span>
                    </Link>
                    {live(r) ? (
                      <select
                        aria-label={`Close ${String(r.fields.role ?? r.code)}`}
                        value=""
                        onChange={(e) => setRoundStatus(r, e.target.value)}
                        className={`${fieldClass} w-auto shrink-0`}
                      >
                        <option value="" disabled>
                          Close
                        </option>
                        <option value="Closed - Filled">Filled</option>
                        <option value="Closed - Cancelled">Cancelled</option>
                      </select>
                    ) : (
                      <Button size="sm" variant="secondary" onClick={() => setRoundStatus(r, "Open")}>
                        Reopen
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {book.rounds.some((r) => !live(r)) && (
              <div className="border-t border-[var(--border-subtle)] px-4 py-2.5">
                <Button size="sm" variant="secondary" onClick={() => setShowClosed((s) => !s)}>
                  {showClosed ? "Hide closed rounds" : "Show closed rounds"}
                </Button>
              </div>
            )}
          </Panel>

          {data.full && (
            <Panel title="Everything HR runs">
              <ul className="divide-y divide-[var(--border-subtle)]">
                {radar(book, today).map((line) => (
                  <li key={line.key}>
                    <Link href={`/recruitment/t/${line.key}`} title={line.check} className={ROW}>
                      <span className="min-w-0 flex-1 truncate text-[13px] text-[var(--text-primary)]">{line.label}</span>
                      <span className="w-16 text-right text-[12px] tabular-nums text-[var(--text-muted)]">{line.open} open</span>
                      <span
                        className={`w-20 text-right text-[12px] tabular-nums ${line.attention > 0 ? "font-semibold text-[var(--danger)]" : "text-[var(--text-disabled)]"}`}
                      >
                        {line.attention > 0 ? `${line.attention} stuck` : "fine"}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>
      </div>

      {panel && (
        <CandidatePanel
          candidateId={panel.id}
          order={panel.order}
          onGo={(id) => setPanel((p) => p && { ...p, id })}
          onClose={() => setPanel(null)}
          onOpenOther={(id) => setPanel((p) => p && { ...p, id })}
        />
      )}
      {dialog === "round" && <OpenRoundModal data={data} onClose={() => setDialog(null)} />}
      {dialog === "task" && <AssignTaskModal data={data} onClose={() => setDialog(null)} />}
    </div>
  );
}
