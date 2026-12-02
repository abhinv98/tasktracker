"use client";
import { Button } from "@/components/hrms/ui/button";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import {
  ActionButton,
  Editor,
  Field,
  perform,
  SelectField,
} from "@/components/hrms/workflows/shared";
import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { api } from "@/convex/_generated/api";
import { Doc, Id } from "@/convex/_generated/dataModel";
/** Put one person on a shift, from their profile. HR and above; HR's own is set by someone else. */
export function ShiftPicker({
  employeeId,
  current,
}: {
  employeeId: Id<"employees">;
  current?: Id<"hrShifts">;
}) {
  const shifts = useQuery(api.hrShifts.list);
  const assign = useMutation(api.hrShifts.assign);
  return (
    <SelectField
      label="Work shift"
      value={current ?? ""}
      onChange={(v) =>
        void perform(
          () =>
            assign({
              employeeId,
              shiftId: v ? (v as Id<"hrShifts">) : undefined,
            }),
          "Shift updated.",
        )
      }
      options={[
        { value: "", label: "Company default" },
        ...(shifts ?? [])
          .filter((s) => s.active)
          .map((s) => ({
            value: s._id,
            label: `${s.name}, ${s.startTime} to ${s.endTime}`,
          })),
      ]}
    />
  );
}
export function ShiftSettings() {
  const rows = useQuery(api.hrShifts.list);
  const seed = useMutation(api.hrShifts.ensureDefault);
  const activate = useMutation(api.hrShifts.setActive);
  const setDefault = useMutation(api.hrShifts.setDefault);
  const [editing, setEditing] = useState<Doc<"hrShifts"> | null | undefined>(
    undefined,
  );
  return (
    <div className="space-y-4">
      <div className="flex justify-between">
        <p className="text-sm text-muted-foreground">
          Working hours, grace period and attendance thresholds.
        </p>
        <Button onClick={() => setEditing(null)}>New shift</Button>
      </div>
      {!rows ? (
        <Skeleton className="h-40" />
      ) : !rows.length ? (
        <ActionButton action={() => seed({})}>
          Create general shift
        </ActionButton>
      ) : (
        rows.map((s) => (
          <div
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-4"
            key={s._id}
          >
            <div>
              <p className="font-medium">
                {s.name}
                {s.isDefault ? " · Default" : ""}
                {!s.active ? " · Archived" : ""}
              </p>
              <p className="text-xs text-muted-foreground">
                {s.startTime}–{s.endTime} · {s.timezone} · {s.headcount} people
                · {s.graceMinutes} min grace
              </p>
            </div>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => setEditing(s)}>
                Edit
              </Button>
              {!s.isDefault && s.active && (
                <ActionButton action={() => setDefault({ shiftId: s._id })}>
                  Make default
                </ActionButton>
              )}
              {!s.isDefault && (
                <ActionButton
                  action={() => activate({ shiftId: s._id, active: !s.active })}
                >
                  {s.active ? "Archive" : "Restore"}
                </ActionButton>
              )}
            </div>
          </div>
        ))
      )}
      <Editor
        title={editing ? "Edit shift" : "New shift"}
        open={editing !== undefined}
        onOpenChange={(o) => !o && setEditing(undefined)}
      >
        {editing !== undefined && (
          <ShiftForm
            key={editing?._id ?? "new"}
            row={editing}
            close={() => setEditing(undefined)}
          />
        )}
      </Editor>
    </div>
  );
}
function ShiftForm({
  row,
  close,
}: {
  row: Doc<"hrShifts"> | null;
  close: () => void;
}) {
  const create = useMutation(api.hrShifts.create);
  const update = useMutation(api.hrShifts.update);
  const [form, setForm] = useState({
    name: row?.name ?? "",
    startTime: row?.startTime ?? "09:30",
    endTime: row?.endTime ?? "18:30",
    timezone: row?.timezone ?? "Asia/Kolkata",
    graceMinutes: String(row?.graceMinutes ?? 15),
    fullDayMinutes: String(row?.fullDayMinutes ?? 480),
    halfDayMinutes: String(row?.halfDayMinutes ?? 240),
  });
  const [days, setDays] = useState(row?.workingDays ?? [1, 2, 3, 4, 5]);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const value = {
          ...form,
          graceMinutes: Number(form.graceMinutes),
          fullDayMinutes: Number(form.fullDayMinutes),
          halfDayMinutes: Number(form.halfDayMinutes),
          workingDays: days,
        };
        if (
          await perform(() =>
            row ? update({ shiftId: row._id, ...value }) : create(value),
          )
        )
          close();
        setBusy(false);
      }}
    >
      {Object.entries(form).map(([k, v]) => (
        <Field
          key={k}
          label={
            {
              name: "Name",
              startTime: "Starts",
              endTime: "Ends",
              timezone: "Timezone",
              graceMinutes: "Grace (minutes)",
              fullDayMinutes: "Full day (minutes)",
              halfDayMinutes: "Half day threshold (minutes)",
            }[k] ?? k
          }
          value={v}
          onChange={(v) => setForm((f) => ({ ...f, [k]: v }))}
          type={
            k.endsWith("Time")
              ? "time"
              : k.endsWith("Minutes")
                ? "number"
                : "text"
          }
          required
        />
      ))}
      <div className="flex flex-wrap gap-3">
        {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d, i) => (
          <label key={d} className="flex items-center gap-1 text-xs">
            <input
              type="checkbox"
              className="accent-[var(--accent-admin)]"
              checked={days.includes(i)}
              onChange={() =>
                setDays((p) =>
                  p.includes(i) ? p.filter((x) => x !== i) : [...p, i],
                )
              }
            />
            {d}
          </label>
        ))}
      </div>
      <Button type="submit" disabled={busy}>
        Save shift
      </Button>
    </form>
  );
}
