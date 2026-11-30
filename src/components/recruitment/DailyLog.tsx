"use client";

import { useState } from "react";
import { useMutation } from "convex/react";
import { Pencil, Plus, Trash2, X } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Badge, Button, EmptyState, Modal, PageHeader, SkeletonPageHeader, SkeletonTable, useConfirm, useToast } from "@/components/ui";
import { fieldClass, iconButtonClass, iconButtonDangerClass } from "@/components/ui/classes";
import { TRACKERS, type Field } from "@/convex/lib/hrTrackers";
import type { Row } from "@/lib/hrHealth";
import { ALL_TIME, DateRange, inRange, type Range } from "./DateRange";
import { FieldGrid, toValues } from "./hrFields";
import { fieldsOf, fmtDate, show, startingValues, type HrData, useHrData } from "./hrShared";

type Draft = Record<string, string>;

const FIELDS = fieldsOf("log");
const field = (key: string, label?: string): Field => {
  const f = FIELDS.find((x) => x.key === key)!;
  return label ? { ...f, label } : f;
};
/** Once per log: whose, and which day. */
const HEAD = ["date", "member"];
/** Each line: what was done, and whether the founder needs to see it. */
const MAIN = [field("workstream"), field("action", "Task done"), field("outcome", "Outcome (optional)")];
/** The rest of the line, behind "More". */
const MORE = FIELDS.filter((f) => !HEAD.includes(f.key) && !["workstream", "action", "outcome", "founderAttention"].includes(f.key));
/** ponytail: draws the latest this many days; page it if HR wants to scroll years back. */
const MAX_DAYS = 60;

const draftOf = (row: Row): Draft =>
  Object.fromEntries(Object.entries(row.fields).map(([key, value]) => [key, value === null ? "" : String(value)]));
const lineOf = (draft: Draft): Draft => Object.fromEntries(Object.entries(draft).filter(([key]) => !HEAD.includes(key)));

/**
 * The Daily HR Log as one log per day: HR writes the day's lines at the end of
 * it, each with a workstream and the task done. Stored as one log row per line
 * (hrOps.saveLog), so the Overview and health read it as before.
 */
export function DailyLog() {
  const data = useHrData();
  const [range, setRange] = useState<Range>(ALL_TIME);
  const [founderOnly, setFounderOnly] = useState(false);
  const [editing, setEditing] = useState<{ row: Row | null } | null>(null);
  const remove = useMutation(api.hrOps.remove);
  const askConfirm = useConfirm();
  const meta = TRACKERS.log;

  if (!data) {
    return (
      <div className="p-4 sm:p-8">
        <SkeletonPageHeader />
        <SkeletonTable />
      </div>
    );
  }
  if (!data.full) {
    return (
      <div className="p-4 sm:p-8">
        <EmptyState title={`${meta.label} is for HR`} description="Ask HR or a super admin if you need to see it." />
      </div>
    );
  }

  const dayOf = (r: Row) => String(r.fields.date ?? "");
  const rows = data.book.log.filter((r) => inRange(dayOf(r), range) && (!founderOnly || r.fields.founderAttention === "Yes"));
  const allDays = [...new Set(rows.map(dayOf))].sort().reverse();
  const days = allDays.slice(0, MAX_DAYS).map((day) => {
    const lines = rows.filter((r) => dayOf(r) === day);
    const people = [...new Set(lines.map((r) => String(r.fields.member ?? "")))].sort((a, b) =>
      (data.personName(a) || "~").localeCompare(data.personName(b) || "~")
    );
    return { day, people: people.map((id) => ({ id, lines: lines.filter((r) => String(r.fields.member ?? "") === id).sort((a, b) => a.code.localeCompare(b.code)) })) };
  });
  const filtered = founderOnly || range.from !== "" || range.to !== "";

  return (
    <div className="p-4 sm:p-8">
      <PageHeader
        title={meta.label}
        subtitle="One log a day, written at the end of it: what was done in each workstream, and what the founder needs to see."
        actions={
          <Button onClick={() => setEditing({ row: null })}>
            <Plus size={14} />
            Write today&apos;s log
          </Button>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <DateRange value={range} onChange={setRange} />
        <label className="inline-flex items-center gap-2 text-[13px] text-[var(--text-primary)]">
          <input type="checkbox" checked={founderOnly} onChange={(e) => setFounderOnly(e.target.checked)} />
          Founder attention only
        </label>
        <span className="ml-auto text-[12px] tabular-nums text-[var(--text-muted)]">
          {rows.length} line{rows.length === 1 ? "" : "s"}
        </span>
      </div>

      {days.length === 0 ? (
        filtered ? (
          <EmptyState title="Nothing matches" description="Change or clear the filters to see more." />
        ) : (
          <EmptyState
            title="No log yet"
            description="At the end of the day, write what was done: one line per task."
            action={<Button onClick={() => setEditing({ row: null })}>Write today&apos;s log</Button>}
          />
        )
      ) : (
        <div className="flex max-w-4xl flex-col gap-4">
          {days.map(({ day, people }) => (
            <section key={day} className="rounded-lg border border-[var(--border)] bg-white">
              <h2 className="border-b border-[var(--border-subtle)] px-4 py-2.5 text-[14px] font-semibold text-[var(--text-primary)]">
                {day === data.today ? "Today" : fmtDate(day, data.today)}
              </h2>
              {people.map(({ id, lines }) => (
                <div key={id} className="border-b border-[var(--border-subtle)] px-4 py-3 last:border-0">
                  <p className="mb-1.5 text-[12px] font-medium text-[var(--text-muted)]">{data.personName(id) || "Nobody named"}</p>
                  <ul className="flex flex-col gap-2">
                    {lines.map((r) => (
                      <LogLine
                        key={r._id}
                        row={r}
                        data={data}
                        onEdit={() => setEditing({ row: r })}
                        onRemove={() =>
                          askConfirm({
                            title: `Delete ${r.code}?`,
                            message: "This line is removed for everyone. It cannot be undone.",
                            onConfirm: async () => {
                              await remove({ id: r._id as Id<"hrRecords"> });
                            },
                          })
                        }
                      />
                    ))}
                  </ul>
                </div>
              ))}
            </section>
          ))}
          {allDays.length > MAX_DAYS && (
            <p className="text-[12px] text-[var(--text-muted)]">Showing the latest {MAX_DAYS} days. Pick dates to see earlier ones.</p>
          )}
        </div>
      )}

      {editing && <LogForm key={editing.row?._id ?? "new"} row={editing.row} data={data} onClose={() => setEditing(null)} />}
    </div>
  );
}

function LogLine({ row, data, onEdit, onRemove }: { row: Row; data: HrData; onEdit: () => void; onRemove: () => void }) {
  const extra = MORE.filter((f) => f.key !== "notes")
    .map((f) => [f.label, show(f, row, data)] as const)
    .filter(([, value]) => value);
  return (
    <li className="group flex items-start gap-3">
      <div className="min-w-0 flex-1 text-[13px]">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {!!row.fields.workstream && <Badge variant="neutral">{String(row.fields.workstream)}</Badge>}
          <span className="font-medium text-[var(--text-primary)]">{String(row.fields.action ?? "")}</span>
          {!!row.fields.outcome && <span className="text-[var(--text-secondary)]">· {String(row.fields.outcome)}</span>}
          {row.fields.founderAttention === "Yes" && <Badge variant="warning">Founder attention</Badge>}
        </p>
        {extra.length > 0 && (
          <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">{extra.map(([label, value]) => `${label}: ${value}`).join(" · ")}</p>
        )}
        {!!row.fields.notes && <p className="mt-0.5 whitespace-pre-line text-[12px] text-[var(--text-secondary)]">{String(row.fields.notes)}</p>}
      </div>
      <div className="flex shrink-0 items-center">
        <button type="button" aria-label={`Edit ${row.code}`} className={iconButtonClass} onClick={onEdit}>
          <Pencil size={14} />
        </button>
        <button type="button" aria-label={`Delete ${row.code}`} className={iconButtonDangerClass} onClick={onRemove}>
          <Trash2 size={14} />
        </button>
      </div>
    </li>
  );
}

/** A new day's log with as many lines as needed, or one line being corrected. */
function LogForm({ row, data, onClose }: { row: Row | null; data: HrData; onClose: () => void }) {
  const start = row ? draftOf(row) : startingValues("log", data);
  const [head, setHead] = useState<Draft>({ date: start.date ?? data.today, member: start.member ?? "" });
  // _k keeps each line's own state when one above it is removed; the save ignores it.
  const blank = (): Draft => ({ ...lineOf(startingValues("log", data)), _k: crypto.randomUUID() });
  const [lines, setLines] = useState<Draft[]>(() => [row ? lineOf(start) : blank()]);
  const [saving, setSaving] = useState(false);
  const saveLog = useMutation(api.hrOps.saveLog);
  const save = useMutation(api.hrOps.save);
  const { toast } = useToast();

  const setLine = (i: number, key: string, value: string) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, [key]: value } : l)));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      if (row) {
        await save({ tracker: "log", id: row._id as Id<"hrRecords">, fields: toValues(FIELDS, { ...lines[0], ...head }, start) });
        toast("success", "Saved");
      } else {
        await saveLog({ lines: lines.map((l) => toValues(FIELDS, { ...l, ...head })) });
        toast("success", `${lines.length} line${lines.length === 1 ? "" : "s"} saved`);
      }
      onClose();
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "Could not save");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={row ? `Edit ${row.code}` : "Today's log"}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="daily-log" loading={saving}>
            {row ? "Save" : "Save log"}
          </Button>
        </>
      }
    >
      <form id="daily-log" onSubmit={submit} className="flex flex-col gap-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-[12px] font-medium text-[var(--text-secondary)]">Date</span>
            <input type="date" required className={`${fieldClass} w-full`} value={head.date} onChange={(e) => setHead((h) => ({ ...h, date: e.target.value }))} />
          </label>
          <label className="block">
            <span className="mb-1 block text-[12px] font-medium text-[var(--text-secondary)]">HR team member</span>
            <select className={`${fieldClass} w-full`} value={head.member} onChange={(e) => setHead((h) => ({ ...h, member: e.target.value }))}>
              <option value="">–</option>
              {data.people.map((p) => (
                <option key={p._id} value={p._id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        </div>

        {lines.map((line, i) => (
          <LineEditor
            key={line._k ?? i}
            n={row ? null : i + 1}
            value={line}
            data={data}
            onChange={(key, value) => setLine(i, key, value)}
            onRemove={lines.length > 1 ? () => setLines((ls) => ls.filter((_, j) => j !== i)) : undefined}
          />
        ))}
        {!row && (
          <div>
            <Button type="button" variant="secondary" onClick={() => setLines((ls) => [...ls, blank()])}>
              <Plus size={14} />
              Add a line
            </Button>
          </div>
        )}
      </form>
    </Modal>
  );
}

function LineEditor({
  n,
  value,
  data,
  onChange,
  onRemove,
}: {
  n: number | null;
  value: Draft;
  data: HrData;
  onChange: (key: string, value: string) => void;
  onRemove?: () => void;
}) {
  const [more, setMore] = useState(MORE.some((f) => value[f.key]));
  return (
    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-primary)] p-3">
      {(n !== null || onRemove) && (
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[12px] font-medium text-[var(--text-muted)]">{n !== null && `Line ${n}`}</span>
          {onRemove && (
            <button type="button" aria-label={`Remove line ${n}`} className={iconButtonClass} onClick={onRemove}>
              <X size={14} />
            </button>
          )}
        </div>
      )}
      <FieldGrid fields={MAIN} draft={value} onChange={onChange} data={data} />
      <div className="mt-3 flex flex-wrap items-center gap-4">
        <label className="inline-flex items-center gap-2 text-[13px] text-[var(--text-primary)]">
          <input type="checkbox" checked={value.founderAttention === "Yes"} onChange={(e) => onChange("founderAttention", e.target.checked ? "Yes" : "No")} />
          Founder attention
        </label>
        <button
          type="button"
          aria-expanded={more}
          onClick={() => setMore((m) => !m)}
          className="text-[12px] font-medium text-[var(--text-secondary)] underline underline-offset-2 hover:text-[var(--text-primary)]"
        >
          {more ? "Less" : "More"}
        </button>
      </div>
      {more && (
        <div className="mt-3">
          <FieldGrid fields={MORE} draft={value} onChange={onChange} data={data} />
        </div>
      )}
    </div>
  );
}
