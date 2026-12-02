"use client";

import { useMutation } from "convex/react";
import { FormEvent, useState } from "react";

import { AppSelect } from "@/components/hrms/app-select";
import { Button } from "@/components/hrms/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/hrms/ui/dialog";
import { Input } from "@/components/hrms/ui/input";
import { Label } from "@/components/hrms/ui/label";
import { Textarea } from "@/components/hrms/ui/textarea";
import { perform } from "@/components/hrms/workflows/shared";
import { isLeaving } from "@/lib/hrms/employee-options";
import { formatDate, todayKey } from "@/lib/hrms/format";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";

type ExitStatus = "notice_period" | "resigned" | "terminated";

const EXIT_OPTIONS: { value: ExitStatus; label: string }[] = [
  { value: "notice_period", label: "On notice period" },
  { value: "resigned", label: "Resigned" },
  { value: "terminated", label: "Terminated" },
];

/**
 * What the server accepts for a last working day: one still to come is a
 * notice period, and resigned or terminated mean the person has gone.
 */
function allowed(exitDate: string, today: string): ExitStatus[] {
  if (!exitDate || exitDate > today) return ["notice_period"];
  if (exitDate === today) return ["notice_period", "resigned", "terminated"];
  return ["resigned", "terminated"];
}

type Person = {
  _id: Id<"employees">;
  name: string;
  status?: string | null;
  exitDate?: string | null;
  exitReason?: string | null;
};

/**
 * Someone is leaving: how, their last working day and why. The only way a
 * leaving status is set. Open it again on someone already marked to correct
 * the day or the reason.
 */
export function MarkExitDialog({
  person,
  open,
  onOpenChange,
}: {
  person: Person;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const markExit = useMutation(api.hrEmployees.markExit);
  const marked = isLeaving(person.status);
  const [picked, setStatus] = useState<ExitStatus>(
    marked ? (person.status as ExitStatus) : "notice_period",
  );
  const [exitDate, setExitDate] = useState(person.exitDate ?? "");
  const [reason, setReason] = useState(person.exitReason ?? "");
  const [busy, setBusy] = useState(false);

  const today = todayKey();
  const passed = !!exitDate && exitDate < today;
  const future = !!exitDate && exitDate > today;
  // The day decides which statuses fit, so the choice follows the day.
  const options = allowed(exitDate, today);
  const status = options.includes(picked) ? picked : options[0];

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    const ok = await perform(
      () =>
        markExit({
          employeeId: person._id,
          status,
          exitDate,
          exitReason: reason.trim() || undefined,
        }),
      `${person.name}'s last working day is ${formatDate(exitDate)}.`,
    );
    setBusy(false);
    if (ok) onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {marked ? "Change exit details" : "Mark exit"}: {person.name}
          </DialogTitle>
          <DialogDescription>
            {marked
              ? "Correct the last working day or the reason. The login follows the new day."
              : "This starts the offboarding checklist. The login stays on until the last working day has passed."}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="exit-date" className="text-xs">
              Last working day
            </Label>
            <Input
              id="exit-date"
              type="date"
              value={exitDate}
              onChange={(e) => setExitDate(e.target.value)}
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="exit-status" className="text-xs">
              Leaving as
            </Label>
            <AppSelect
              id="exit-status"
              value={status}
              onChange={(v) => setStatus(v as ExitStatus)}
              options={EXIT_OPTIONS.filter((o) => options.includes(o.value))}
            />
            {future && (
              <p className="text-xs text-muted-foreground">
                The last working day is still to come, so they are on notice
                period. They become resigned once that day has passed.
              </p>
            )}
            {passed && (
              <p className="text-xs text-warning-ink">
                This day has passed, so the login is switched off as soon as
                you save.
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="exit-reason" className="text-xs">
              Reason{" "}
              <span className="font-normal text-muted-foreground">
                (optional, seen by HR and the person)
              </span>
            </Label>
            <Textarea
              id="exit-reason"
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !exitDate}>
              {busy ? "Saving…" : marked ? "Save" : "Mark exit"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Someone who left is back, or was marked by mistake. */
export function ReinstateDialog({
  person,
  onClose,
}: {
  /** null keeps the dialog closed. */
  person: { _id: Id<"employees">; name: string } | null;
  onClose: () => void;
}) {
  const reinstate = useMutation(api.hrEmployees.reinstate);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={!!person} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Reinstate {person?.name}?</DialogTitle>
          <DialogDescription>
            They become an active employee again and their login is switched
            back on. Their last working day and reason are cleared.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={busy}
            onClick={async () => {
              if (!person) return;
              setBusy(true);
              const ok = await perform(
                () => reinstate({ employeeId: person._id }),
                `${person.name} is reinstated.`,
              );
              setBusy(false);
              if (ok) onClose();
            }}
          >
            {busy ? "Saving…" : "Reinstate"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
