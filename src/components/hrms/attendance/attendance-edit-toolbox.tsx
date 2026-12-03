"use client";

import { useMutation } from "convex/react";
import { Loader2 } from "lucide-react";
import { ReactElement, useState } from "react";
import { toast } from "sonner";

import {
  Toolbox,
  ToolboxBody,
  ToolboxFooter,
  ToolboxItem,
  ToolboxSeparator,
  useToolbox,
} from "@/components/hrms/toolbox";
import { Button } from "@/components/hrms/ui/button";
import { Input } from "@/components/hrms/ui/input";
import { Label } from "@/components/hrms/ui/label";
import { dayLabel, timeOnDate, toTimeInput } from "@/lib/hrms/dates";
import { formatDuration, formatTime } from "@/lib/hrms/format";
import { cn } from "@/lib/hrms/utils";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import {
  AttendanceStatus,
  EDITABLE_STATUSES,
  LEGEND_SWATCH,
  STATUS_LABEL,
} from "./attendance-tones";

export type AttendanceCell = {
  status: AttendanceStatus | null;
  checkInAt: number | null;
  checkOutAt: number | null;
  workedMinutes: number | null;
  note: string | null;
  source: "web" | "manual" | null;
  /** "Marked on leave by <name> on <date>" (hrAttendance markedNote). */
  marked?: string | null;
};

/**
 * HR's correction tray, opened from the status pill itself so fixing a day is
 * one click on the thing that looks wrong. The current record sits at the top
 * as the description, so what is being overwritten is never a mystery.
 */
export function AttendanceEditToolbox({
  employeeId,
  employeeName,
  date,
  cell,
  trigger,
  nativeButton,
}: {
  employeeId: Id<"employees">;
  employeeName: string;
  date: string;
  cell: AttendanceCell;
  trigger: ReactElement;
  nativeButton?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const current = cell.checkInAt
    ? `${formatTime(cell.checkInAt)} – ${formatTime(cell.checkOutAt)} · ${formatDuration(cell.workedMinutes)}`
    : cell.status
      ? STATUS_LABEL[cell.status]
      : "No record";
  return (
    <Toolbox
      open={open}
      onOpenChange={setOpen}
      trigger={trigger}
      nativeButton={nativeButton}
      title={`${employeeName} · ${dayLabel(date)}`}
      description={`${current}${cell.marked ? ` · ${cell.marked}` : cell.source === "manual" ? " · edited by HR" : ""}`}
      width="w-72"
    >
      {open && <EditForm employeeId={employeeId} date={date} cell={cell} />}
    </Toolbox>
  );
}

function EditForm({
  employeeId,
  date,
  cell,
}: {
  employeeId: Id<"employees">;
  date: string;
  cell: AttendanceCell;
}) {
  const { close } = useToolbox();
  const upsert = useMutation(api.hrAttendance.upsertManual);
  const [status, setStatus] = useState<AttendanceStatus>(
    cell.status && EDITABLE_STATUSES.includes(cell.status)
      ? cell.status
      : "present",
  );
  const [checkIn, setCheckIn] = useState(toTimeInput(cell.checkInAt));
  const [checkOut, setCheckOut] = useState(toTimeInput(cell.checkOutAt));
  const [note, setNote] = useState(cell.note ?? "");
  const [saving, setSaving] = useState(false);

  const hasTimes = status === "present" || status === "half_day";
  // HH:MM compares as text; the server refuses the same (upsertManual).
  const outBeforeIn = hasTimes && !!checkIn && !!checkOut && checkOut <= checkIn;

  async function save() {
    setSaving(true);
    try {
      await upsert({
        employeeId,
        date,
        status,
        checkInAt: hasTimes ? timeOnDate(date, checkIn) : undefined,
        checkOutAt: hasTimes ? timeOnDate(date, checkOut) : undefined,
        note: note.trim() || undefined,
      });
      toast.success("Attendance updated.");
      close();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Update failed.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <ToolboxSeparator />
      {EDITABLE_STATUSES.map((value) => (
        <ToolboxItem
          key={value}
          label={
            <span className="flex items-center gap-2">
              <span
                className={cn("size-2 rounded-full", LEGEND_SWATCH[value])}
                aria-hidden
              />
              {STATUS_LABEL[value]}
            </span>
          }
          active={status === value}
          closeOnSelect={false}
          onSelect={() => setStatus(value)}
        />
      ))}
      <ToolboxSeparator />
      <ToolboxBody>
        {hasTimes && (
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <Label htmlFor={`in-${date}`} className="text-xs">
                In (IST)
              </Label>
              <Input
                id={`in-${date}`}
                type="time"
                value={checkIn}
                onChange={(e) => setCheckIn(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`out-${date}`} className="text-xs">
                Out (IST)
              </Label>
              <Input
                id={`out-${date}`}
                type="time"
                value={checkOut}
                onChange={(e) => setCheckOut(e.target.value)}
                aria-invalid={outBeforeIn || undefined}
              />
            </div>
          </div>
        )}
        {outBeforeIn && (
          <p className="text-xs text-danger-ink" role="alert">
            Check-out must be after check-in.
          </p>
        )}
        <div className="space-y-1">
          <Label htmlFor={`note-${date}`} className="text-xs">
            Note
          </Label>
          <Input
            id={`note-${date}`}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Optional"
          />
        </div>
      </ToolboxBody>
      <ToolboxFooter>
        <Button variant="ghost" size="sm" onClick={close}>
          Cancel
        </Button>
        <Button size="sm" onClick={save} disabled={saving || outBeforeIn}>
          {saving && <Loader2 className="animate-spin" aria-hidden />}
          Save
        </Button>
      </ToolboxFooter>
    </>
  );
}
