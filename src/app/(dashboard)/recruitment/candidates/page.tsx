"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useQuery } from "convex/react";
import { ArrowLeftRight, Check, Pause, Plus, RotateCcw, Upload, Users2, X } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button, EmptyState, PageHeader, SkeletonPageHeader, SkeletonTable } from "@/components/ui";
import { FilterTray, SearchField, StatChips } from "@/components/ui/Tray";
import { ApplicantsTable, useChanged, NarrowTray, placesOf, useLast, useMoveApplicants, type Applicant } from "@/components/recruitment/ApplicantsTable";
import { CandidatePanel } from "@/components/recruitment/CandidatePanel";
import { MoveApplicants } from "@/components/recruitment/MoveApplicants";
import { ImportApplicants } from "@/components/recruitment/ImportApplicants";
import { AddApplicant } from "@/components/recruitment/AddApplicant";
import { DateRange, inRange, type Range } from "@/components/recruitment/DateRange";
import { useHrData } from "@/components/recruitment/hrShared";
import { NO_NARROW, narrow, type Narrow } from "@/lib/applicantSearch";
import { POSITION_STATUSES, isPositionStatus, positionStatus, type PositionStatus } from "@/lib/recruitStages";

type Chip = PositionStatus | "all";
const NEWEST = 200;

/**
 * Everyone who applied, across every position. A position's page answers "who
 * applied for this"; this answers "who do we know", which is the question when a
 * role opens and someone good applied for another one six months ago.
 */
export default function AllApplicantsPage() {
  return (
    <Suspense>
      <AllApplicants />
    </Suspense>
  );
}

function AllApplicants() {
  const params = useSearchParams();
  const asked = params.get("status");
  // When they applied, counted and listed by the server. Legacy imports have no date: they show only under All time.
  // A number on Overview or Positions brings its dates (and position) along, so the list matches it.
  const [range, setRange] = useState<Range>(() => ({ from: params.get("from") ?? "", to: params.get("to") ?? "" }));
  const days = { ...(range.from ? { from: range.from } : {}), ...(range.to ? { to: range.to } : {}) };
  // The last counts stay up while the next ones load.
  const jobs = useLast(useQuery(api.recruitment.listJobsApplied, days));
  const hr = useHrData();
  const move = useMoveApplicants();
  const [chip, setChip] = useState<Chip>(asked === "all" || isPositionStatus(asked) ? asked : params.get("q") ? "all" : "new");
  const [filter, setFilter] = useState<Narrow>({ ...NO_NARROW, search: params.get("q") ?? "" });
  const [job, setJob] = useState(params.get("job") ?? "");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [moving, setMoving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [adding, setAdding] = useState(false);
  const [panel, setPanel] = useState<{ id: Id<"recruitCandidates">; order: Id<"recruitCandidates">[] } | null>(null);

  // The newest of the list picked, or a search of everyone. The last answer
  // stays up while the next one loads, so typing never empties the page.
  const search = filter.search.trim();
  const searching = search.length >= 2;
  // The Filters tray narrows what is listed here, which the server's counts know nothing of. With one set, every
  // decision is fetched, as a search does, so each chip counts what clicking it lists.
  const narrowing = !!(filter.years || filter.expected || filter.notice);
  const newest = useQuery(
    api.recruitment.recentApplicants,
    searching ? "skip" : { limit: NEWEST, ...(chip === "all" || narrowing ? {} : { status: chip }), ...(job ? { jobSourceId: Number(job) } : {}), ...days }
  );
  const found = useQuery(api.recruitment.searchCandidates, searching ? { search, limit: 300, ...days } : "skip");
  const list = useLast((searching ? found : newest) as Applicant[] | undefined, searching ? "search" : `${narrowing ? "all" : chip} ${job} ${range.from} ${range.to}`);

  // N adds an applicant, unless something is being typed or another window is open.
  const busy = adding || importing || moving || panel !== null;
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const el = e.target as HTMLElement | null;
      if (busy || e.metaKey || e.ctrlKey || e.altKey || e.key?.toLowerCase() !== "n") return;
      if (el && (["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) || el.isContentEditable || el.closest("dialog,[role=dialog]"))) return;
      e.preventDefault();
      setAdding(true);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy]);

  const places = useMemo(() => placesOf(hr), [hr]);
  /** The position someone is for: the role they named, where they named one (the server works it out). */
  const at = (a: Applicant) => String((a as Applicant & { positionId?: number }).positionId ?? a.jobSourceId);
  // Whoever was just decided on, or moved, stays on this list, marked, until it is changed.
  const changed = useChanged(`${chip} ${job} ${JSON.stringify(filter)} ${range.from} ${range.to}`);
  const rows = useMemo(
    () =>
      // Matched here too: while the next answer loads, the last one is narrowed to what is typed now.
      changed.keep(narrow(list ?? [], searching ? filter : { ...filter, search: "" }), (a) => (!job || at(a) === job) && (chip === "all" || positionStatus(a.stage) === chip) && inRange(a.createdAt, range)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [list, filter, job, chip, range, searching, changed.map, changed.live]
  );
  const picks = useMemo(() => new Set(rows.filter((r) => selected.has(r._id)).map((r) => r._id as string)), [rows, selected]);

  if (jobs === undefined) {
    return (
      <div className="p-4 sm:p-6 lg:p-8">
        <SkeletonPageHeader />
        <SkeletonTable rows={8} cols={6} what="applicants" />
      </div>
    );
  }

  const total = (key: "fresh" | "shortlisted" | "onHold" | "rejected" | "total") =>
    jobs.filter((j) => !job || String(j.sourceId) === job).reduce((n, j) => n + j[key], 0);
  const matching = narrow(list ?? [], searching ? filter : { ...filter, search: "" }).filter((a) => (!job || at(a) === job) && inRange(a.createdAt, range));
  const found_ = (c: Chip) => (list ? matching.filter((a) => c === "all" || positionStatus(a.stage) === c).length : undefined);
  const ids = [...picks] as Id<"recruitCandidates">[];
  const reset = (fn: () => void) => {
    fn();
    setSelected(new Set());
  };
  /** Their row says what was done at once, and once it has gone through they are no longer among the ticked. */
  function decided(id: string, to: PositionStatus, done: Promise<boolean>) {
    changed.decided(rows.filter((r) => r._id === id), to, done);
    void done.then((ok) => ok && setSelected((was) => new Set([...was].filter((x) => x !== id))));
  }
  /** How many are on this list, without those just dealt with that stay in sight. */
  const listed = found_(chip) ?? 0;
  async function moveSelected(to: PositionStatus) {
    if (!ids.length) return;
    const done = move(ids, to);
    changed.decided(rows.filter((r) => picks.has(r._id)), to, done);
    if (await done) setSelected(new Set());
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8">
      <PageHeader
        title="All applicants"
        subtitle="Everyone who applied, across every position."
        icon={Users2}
        actions={
          <>
            <Button variant="secondary" onClick={() => setImporting(true)}>
              <Upload size={14} />
              Import CSV
            </Button>
            <Button onClick={() => setAdding(true)} aria-keyshortcuts="N" title="Add an applicant (N)">
              <Plus size={14} />
              Add applicant
              <kbd className="ml-1 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[4px] border border-white/30 px-1 font-sans text-[11px] font-medium leading-none text-white/80"><span className="block [text-box:trim-both_cap_alphabetic]">N</span></kbd>
            </Button>
          </>
        }
      />
      {importing && <ImportApplicants onClose={() => setImporting(false)} />}
      {adding && <AddApplicant position={job} onClose={() => setAdding(false)} />}

      <StatChips<Chip>
        className="mb-3"
        label="Filter by decision"
        value={chip}
        onChange={(c) => reset(() => setChip(c))}
        options={(
          [
            ["new", "fresh"],
            ["shortlisted", "shortlisted"],
            ["on_hold", "onHold"],
            ["rejected", "rejected"],
          ] as const
        )
          .map(([value, key]) => {
            const s = POSITION_STATUSES.find((x) => x.value === value)!;
            return { value: value as Chip, label: s.label, dot: s.color, count: searching || narrowing ? found_(value) : total(key) };
          })
          .concat({ value: "all" as Chip, label: "All", dot: "", count: searching || narrowing ? found_("all") : total("total") })
          .map((o) => ({ ...o, dot: o.dot || undefined }))}
      />

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <SearchField
          value={filter.search}
          onChange={(text) => reset(() => setFilter((f) => ({ ...f, search: text })))}
          placeholder="Name, email, phone or role"
          label="Search all applicants"
        />
        <FilterTray
          label="Position"
          allLabel="Any position"
          value={job}
          // A role sits under its position, and is picked like one.
          options={jobs.map((j) => ({ value: String(j.sourceId), label: `${j.parentSourceId != null ? "\u2003" : ""}${j.name}` }))}
          onChange={(v) => reset(() => setJob(v))}
        />
        <NarrowTray pay={hr?.pay !== false} value={filter} onChange={(n) => reset(() => setFilter(n))} />
        <DateRange value={range} onChange={(r) => reset(() => setRange(r))} />
        <span className="ml-auto text-[12px] tabular-nums text-[var(--text-muted)]">
          {list === undefined
            ? "Looking…"
            : searching
            ? `${listed}${list.length === 300 ? "+" : ""} ${listed === 1 ? "match" : "matches"}`
            : list.length === NEWEST
              ? `The newest ${NEWEST}. Search to reach everyone.`
              : `${listed}`}
        </span>
      </div>

      {picks.size > 0 && (
        <div className="sticky top-2 z-10 mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border-strong)] bg-white px-3 py-2 shadow-sm">
          <span className="text-[13px] font-medium tabular-nums text-[var(--text-primary)]">{picks.size} selected</span>
          <div className="ml-auto flex flex-wrap gap-2">
            <Button onClick={() => moveSelected("shortlisted")}>
              <Check size={14} />
              Shortlist
            </Button>
            <Button variant="secondary" onClick={() => moveSelected("on_hold")}>
              <Pause size={14} />
              Hold
            </Button>
            <Button variant="secondary" onClick={() => moveSelected("rejected")}>
              <X size={14} />
              Reject
            </Button>
            <Button variant="secondary" onClick={() => moveSelected("new")}>
              <RotateCcw size={14} />
              Back to New
            </Button>
            <Button variant="secondary" onClick={() => setMoving(true)}>
              <ArrowLeftRight size={14} />
              Move
            </Button>
          </div>
        </div>
      )}

      {list === undefined ? (
        <SkeletonTable rows={8} cols={6} what="applicants" />
      ) : rows.length === 0 ? (
        <EmptyState icon={Users2} title="Nobody matches" description="Try fewer letters, another list above, or clear the filters." />
      ) : (
        <ApplicantsTable
          rows={rows}
          roleColumn={{ label: "Position", of: (a) => a.jobName ?? "" }}
          selected={picks}
          onSelect={setSelected}
          onOpen={(id, order) => setPanel({ id, order })}
          onMove={(a, to) => decided(a._id, to, move([a._id], to, a.name))}
          changed={changed.map}
          places={places}
          // The server has left the figures out already; this only drops the empty columns.
          pay={hr?.pay !== false}
        />
      )}

      {moving && (
        <MoveApplicants
          ids={ids}
          who={ids.length === 1 ? rows.find((r) => r._id === ids[0])?.name : undefined}
          onClose={() => setMoving(false)}
          onMoved={(to) => {
            changed.moved(rows.filter((r) => picks.has(r._id)), to);
            setSelected(new Set());
          }}
        />
      )}

      {panel && (
        <CandidatePanel
          candidateId={panel.id}
          order={panel.order}
          onGo={(id) => setPanel((p) => p && { ...p, id })}
          onClose={() => setPanel(null)}
          onDecided={decided}
          onMoved={(id, to) => changed.moved(rows.filter((r) => r._id === id), to)}
          onOpenOther={(id) => setPanel((p) => p && { ...p, id })}
        />
      )}
    </div>
  );
}
