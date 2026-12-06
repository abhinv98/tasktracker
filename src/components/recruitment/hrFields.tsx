"use client";

import { useState } from "react";
import { useMutation } from "convex/react";
import { ExternalLink, Mail, Phone, Plus, X } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button, DatePicker, TimePicker, useToast } from "@/components/ui";
import { fieldBaseClass, fieldClass, iconButtonClass, iconButtonDangerClass } from "@/components/ui/classes";
import { CONTACT_MAX, maxLength, parseContacts, type Field, type TrackerKey } from "@/convex/lib/hrTrackers";
import type { Row } from "@/lib/hrHealth";
import { CLOSING } from "@/convex/lib/hirePipeline";
import { webLink } from "@/convex/lib/links";
import { rowTitle, seenFields, startingValues, type HrData } from "./hrShared";

/** The steps someone being filled in would go through. */
function stepsIn(draft: Record<string, string>, data: HrData) {
  const round = data.byId.get(draft.reqId ?? "");
  return round && (round.fields.job || round.fields.pipeline) ? data.stepsOf(round) : data.stepsFor(data.positionOf(draft)?.id);
}

/** The teams to pick from: the position's when it has some, else all of them. The one picked stays on the list. */
function teamsIn(draft: Record<string, string>, value: string, data: HrData) {
  const of = data.positionOf(draft)?.teams ?? [];
  return data.teams.filter((t) => !of.length || of.includes(t._id) || t._id === value).map((t) => ({ value: t._id, label: t.name }));
}

/** One field's control, by its kind. Values travel as text; the save turns numbers back. */
export function FieldInput({
  field,
  value,
  onChange,
  data,
  draft = {},
  autoFocus,
}: {
  field: Field;
  value: string;
  onChange: (value: string) => void;
  data: HrData;
  /** The rest of the form. */
  draft?: Record<string, string>;
  autoFocus?: boolean;
}) {
  const common = {
    value,
    required: field.required,
    autoFocus,
    onChange: (e: { target: { value: string } }) => onChange(e.target.value),
  };
  if (field.type === "long") {
    return <textarea {...common} rows={3} maxLength={maxLength(field)} className={`${fieldBaseClass} w-full py-2`} />;
  }
  if (field.type === "link") {
    const href = webLink(value);
    return (
      <span className="flex items-center gap-2">
        <input {...common} aria-label={field.label} inputMode="url" placeholder="Optional. Paste a link" maxLength={maxLength(field)} className={`${fieldClass} min-w-0 flex-1`} />
        {href && (
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            aria-label={`Open ${field.label.toLowerCase()}`}
            className="inline-flex h-control items-center gap-1 rounded-control border border-[var(--border)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            Open <ExternalLink size={12} aria-hidden />
          </a>
        )}
      </span>
    );
  }
  // A candidate's stage: the steps of their hiring round's pipeline, else their position's.
  const stage = field.free && field.key === "stage";
  if (field.free && !stage) {
    const steps = [...new Set([...(field.options ?? []), ...data.book.pipeline.flatMap((r) => data.stepsOf(r)).filter((s) => s.kind === "interview").map((s) => s.name)])];
    return (
      <>
        <input {...common} list={`free-${field.key}`} maxLength={300} className={`${fieldClass} w-full`} />
        <datalist id={`free-${field.key}`}>
          {steps.map((o) => (
            <option key={o} value={o} />
          ))}
        </datalist>
      </>
    );
  }
  if (["select", "user", "ref", "job", "pipeline", "team"].includes(field.type)) {
    const options =
      field.type === "select"
        ? (stage ? [...stepsIn(draft, data).map((s) => s.name), ...CLOSING] : (field.options ?? [])).map((o) => ({ value: o, label: o }))
        : field.type === "job"
          ? data.jobs.map((j) => ({ value: j.id, label: j.name }))
          : field.type === "pipeline"
            ? data.pipelines.map((p) => ({ value: p.key, label: p.name }))
          : field.type === "team"
            ? teamsIn(draft, value, data)
          : field.type === "user"
            ? // Only HR and the founders where the field says so; whoever it is set to stays on the list.
              data.people.filter((p) => !field.hrOrFounder || p.hrOrFounder || p._id === value).map((p) => ({ value: p._id, label: p.name }))
            : data.book[field.ref as TrackerKey].map((r) => ({ value: r._id, label: `${r.code} · ${rowTitle(r, data)}` }));
    return (
      <select {...common} className={`${fieldClass} w-full`}>
        <option value="">
          {field.required ? "Select…" : stage ? "Where their pipeline starts" : field.type === "pipeline" ? "The position's own" : field.type === "team" ? "As the position says" : "–"}
        </option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    );
  }
  if (field.type === "date") return <DatePicker value={value} onChange={onChange} required={field.required} className="w-full" />;
  if (field.type === "time") return <TimePicker value={value} onChange={onChange} required={field.required} className="w-full" />;
  return (
    <input
      {...common}
      type={field.type === "number" ? "number" : "text"}
      min={field.type === "number" ? 0 : undefined}
      step={field.type === "number" ? "any" : undefined}
      maxLength={field.type === "text" ? maxLength(field) : undefined}
      className={`${fieldClass} w-full`}
    />
  );
}

/** A labelled grid of fields, two across. Long text takes the full width. */
export function FieldGrid({
  fields,
  draft,
  onChange,
  data,
}: {
  fields: readonly Field[];
  draft: Record<string, string>;
  onChange: (key: string, value: string) => void;
  data: HrData;
}) {
  const old = fields.filter((f) => f.old);
  return (
    <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
      {fields.filter((f) => !f.old).map((f) =>
        f.type === "contacts" ? (
          <ContactsInput
            key={f.key}
            value={draft[f.key] ?? ""}
            onChange={(value) => onChange(f.key, value)}
            old={old.map((o) => ({ label: o.label, text: (draft[o.key] ?? "").trim() }))}
            onClearOld={() => old.forEach((o) => onChange(o.key, ""))}
          />
        ) : (
        <label key={f.key} className={`block ${f.type === "long" ? "sm:col-span-2" : ""}`}>
          <span className="mb-1 block text-[12px] font-medium text-[var(--text-secondary)]">
            {f.label}
            {f.required && <span className="text-[var(--danger)]"> *</span>}
          </span>
          <FieldInput field={f} value={draft[f.key] ?? ""} onChange={(value) => onChange(f.key, value)} data={data} draft={draft} />
        </label>
        )
      )}
    </div>
  );
}

const labelClass = "mb-1 block text-[12px] font-medium text-[var(--text-secondary)]";

/**
 * Points of contact: a list of people, the first the main contact. The value
 * travels as JSON text like any other field (hrTrackers.cleanContacts checks it).
 * `old` is what was typed into the boxes this replaced, shown until cleared.
 */
function ContactsInput({
  value,
  onChange,
  old,
  onClearOld,
}: {
  value: string;
  onChange: (value: string) => void;
  old: { label: string; text: string }[];
  onClearOld: () => void;
}) {
  const list = parseContacts(value);
  // The earlier entry shows while the row, as it was opened, has no contacts: retyping it does not hide it.
  const [hadNone] = useState(list.every((c) => !c.name.trim()));
  const earlier = hadNone ? old.filter((o) => o.text) : [];
  const set = (next: typeof list) => onChange(next.length ? JSON.stringify(next) : "");
  const edit = (i: number, key: keyof (typeof list)[number], text: string) => set(list.map((c, j) => (j === i ? { ...c, [key]: text } : c)));

  return (
    <fieldset className="min-w-0 sm:col-span-2">
      <legend className={labelClass}>Points of contact</legend>
      {earlier.length > 0 && (
        <div className="mb-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-2.5 text-[12px]">
          <p className="font-medium text-[var(--text-primary)]">Earlier entry</p>
          <p className="mt-0.5 text-[var(--text-muted)]">Retype it as contacts below, then clear it.</p>
          <dl className="mt-2 space-y-1">
            {earlier.map((o) => (
              <div key={o.label}>
                <dt className="inline text-[var(--text-muted)]">{o.label}: </dt>
                <dd className="inline whitespace-pre-wrap break-words text-[var(--text-primary)]">{o.text}</dd>
              </div>
            ))}
          </dl>
          <Button type="button" size="sm" variant="secondary" className="mt-2" onClick={onClearOld}>
            Clear earlier entry
          </Button>
        </div>
      )}
      <ol className="space-y-3">
        {list.map((c, i) => {
          const line = i === 0 ? "Main contact" : `Contact ${i + 1}`;
          const email = c.email.trim();
          const phone = c.phone.replace(/[^\d+]/g, "");
          return (
            <li key={i} className="rounded-lg border border-[var(--border-subtle)] p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-[12px] font-medium text-[var(--text-primary)]">{line}</span>
                <button type="button" aria-label={`Remove ${line.toLowerCase()}`} className={iconButtonDangerClass} onClick={() => set(list.filter((_, j) => j !== i))}>
                  <X size={14} />
                </button>
              </div>
              <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
                <label className="block">
                  <span className={labelClass}>
                    Name<span className="text-[var(--danger)]"> *</span>
                  </span>
                  <input value={c.name} required maxLength={CONTACT_MAX.name} onChange={(e) => edit(i, "name", e.target.value)} className={`${fieldClass} w-full`} />
                </label>
                <label className="block">
                  <span className={labelClass}>Role</span>
                  <input value={c.role} placeholder="For example Placement head" maxLength={CONTACT_MAX.role} onChange={(e) => edit(i, "role", e.target.value)} className={`${fieldClass} w-full`} />
                </label>
                <label className="block">
                  <span className={labelClass}>Email</span>
                  <span className="flex items-center gap-1">
                    <input type="email" value={c.email} maxLength={CONTACT_MAX.email} onChange={(e) => edit(i, "email", e.target.value)} className={`${fieldClass} min-w-0 flex-1`} />
                    {email && (
                      <a href={`mailto:${email}`} aria-label={`Email ${c.name.trim() || line.toLowerCase()}`} className={iconButtonClass}>
                        <Mail size={14} aria-hidden />
                      </a>
                    )}
                  </span>
                </label>
                <label className="block">
                  <span className={labelClass}>Phone</span>
                  <span className="flex items-center gap-1">
                    <input type="tel" value={c.phone} maxLength={CONTACT_MAX.phone} onChange={(e) => edit(i, "phone", e.target.value)} className={`${fieldClass} min-w-0 flex-1`} />
                    {/\d/.test(phone) && (
                      <a href={`tel:${phone}`} aria-label={`Call ${c.name.trim() || line.toLowerCase()}`} className={iconButtonClass}>
                        <Phone size={14} aria-hidden />
                      </a>
                    )}
                  </span>
                </label>
              </div>
            </li>
          );
        })}
      </ol>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        className={list.length ? "mt-3" : ""}
        disabled={list.length >= CONTACT_MAX.count}
        onClick={() => set([...list, { name: "", role: "", email: "", phone: "" }])}
      >
        <Plus size={13} />
        {list.length >= CONTACT_MAX.count ? `${CONTACT_MAX.count} contacts at most` : "Add a contact"}
      </Button>
    </fieldset>
  );
}

/** Text from a form, as the save wants it: blanks cleared, numbers as numbers. */
export function toValues(fields: readonly Field[], draft: Record<string, string>, before?: Record<string, string>) {
  const values: Record<string, string | number | null> = {};
  for (const f of fields) {
    if (f.stamp || f.auto) continue;
    const raw = (draft[f.key] ?? "").trim();
    // On an edit, only what this person changed goes up (see hrOps.save).
    if (before && raw === (before[f.key] ?? "").trim()) continue;
    values[f.key] = raw === "" ? null : f.type === "number" ? Number(raw) : raw;
  }
  return values;
}

/** Change a few fields of a row, with the result reported as a toast. */
export function useQuickSave() {
  const save = useMutation(api.hrOps.save);
  const { toast } = useToast();
  return async (row: Row, fields: Record<string, string | number | null>, done?: string) => {
    try {
      await save({ tracker: row.tracker, id: row._id as Id<"hrRecords">, fields });
      if (done) toast("success", done);
      return true;
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "Could not save");
      return false;
    }
  };
}

/**
 * A short form that adds a row to another tracker without leaving the page:
 * an interview from a candidate, say. `preset` carries the link back.
 */
export function InlineAdd({
  tracker,
  keys,
  required = [],
  preset,
  data,
  submitLabel,
  onSaved,
  onDone,
}: {
  tracker: TrackerKey;
  keys: string[];
  /** Fields this short form insists on, even where the tracker itself does not. */
  required?: string[];
  preset: Record<string, string>;
  data: HrData;
  submitLabel: string;
  /** With what was typed, once it is saved and before the form goes. */
  onSaved?: (values: Record<string, string>) => void;
  onDone: () => void;
}) {
  const fields = keys
    .map((key) => seenFields(tracker, data).find((f) => f.key === key))
    .filter((f): f is Field => !!f)
    .map((f) => (required.includes(f.key) ? { ...f, required: true } : f));
  const [draft, setDraft] = useState(() => startingValues(tracker, data, preset));
  const [saving, setSaving] = useState(false);
  const save = useMutation(api.hrOps.save);
  const { toast } = useToast();

  return (
    <form
      className="rounded-lg border border-[var(--border)] bg-[var(--bg-primary)] p-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setSaving(true);
        try {
          await save({ tracker, fields: toValues(seenFields(tracker, data), draft) });
          toast("success", "Added");
          onSaved?.(draft);
          onDone();
        } catch (err) {
          toast("error", err instanceof Error ? err.message : "Could not save");
        } finally {
          setSaving(false);
        }
      }}
    >
      <FieldGrid fields={fields} draft={draft} onChange={(key, value) => setDraft((d) => ({ ...d, [key]: value }))} data={data} />
      <div className="mt-3 flex justify-end gap-2">
        <Button type="button" size="sm" variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" size="sm" loading={saving}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
