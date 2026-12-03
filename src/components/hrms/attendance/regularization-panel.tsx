"use client";
import { StatusBadge } from "@/components/hrms/status-badge";
import { Button } from "@/components/hrms/ui/button";
import { Textarea } from "@/components/hrms/ui/textarea";
import {
  ActionButton,
  Editor,
  Field,
  perform,
  SelectField,
} from "@/components/hrms/workflows/shared";
import { timeOnDate } from "@/lib/hrms/dates";
import { formatDate, formatTime, titleCase, todayKey } from "@/lib/hrms/format";
import { toastUndo } from "@/lib/hrms/toast-undo";
import { useIntentParam } from "@/lib/hrms/url-state";
import { useMutation, useQuery } from "convex/react";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";

/**
 * Fixing a day: my own requests, and for a reporting manager or HR the
 * requests waiting for them. Notices link here with ?view=requests, which
 * brings this panel into view.
 */
export function RegularizationPanel({ canDecide }: { canDecide: boolean }) {
  const rows = useQuery(api.hrRegularizations.mine);
  const request = useMutation(api.hrRegularizations.request);
  const cancel = useMutation(api.hrRegularizations.cancel);
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(todayKey());
  const [status, setStatus] = useState<"present" | "half_day" | "on_leave">("present");
  const [checkIn, setCheckIn] = useState("");
  const [checkOut, setCheckOut] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  useIntentParam("fix", () => setOpen(true));

  const section = useRef<HTMLElement>(null);
  const wantsRequests = useSearchParams().get("view") === "requests";
  useEffect(() => {
    if (wantsRequests) section.current?.scrollIntoView({ block: "start" });
  }, [wantsRequests]);

  return (
    <section
      ref={section}
      id="requests"
      className="mt-8 scroll-mt-4 rounded-lg border bg-card p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-medium">Attendance corrections</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Missed a check-in or check-out? Send the correct details for
            approval.
          </p>
        </div>
        <Button onClick={() => setOpen(true)}>Fix a day</Button>
      </div>
      {canDecide && <TeamRequests />}
      {canDecide && !!rows?.length && (
        <h3 className="mt-5 text-xs font-medium text-muted-foreground">
          Your requests
        </h3>
      )}
      {rows?.map((r) => (
        <div
          className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t pt-3"
          key={r._id}
        >
          <div>
            <p className="text-sm font-medium">{formatDate(r.date)}</p>
            <p className="text-xs text-muted-foreground">{r.reason}</p>
            {r.decisionNote && <p className="mt-1 text-xs">{r.decisionNote}</p>}
          </div>
          <div className="flex items-center gap-2">
            <StatusBadge status={r.status} />
            {r.status === "pending" && (
              <ActionButton
                action={() => cancel({ requestId: r._id })}
                message="Request withdrawn."
              >
                Withdraw
              </ActionButton>
            )}
          </div>
        </div>
      ))}
      <Editor
        title="Fix attendance"
        description="Times use India Standard Time. Your reporting manager or HR will review the request."
        open={open}
        onOpenChange={setOpen}
      >
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            const ok = await perform(
              () =>
                request({
                  date,
                  requestedStatus: status,
                  requestedCheckInAt: timeOnDate(date, checkIn),
                  requestedCheckOutAt: timeOnDate(date, checkOut),
                  reason,
                }),
              "Correction requested.",
            );
            if (ok) {
              setOpen(false);
              setReason("");
            }
            setBusy(false);
          }}
        >
          <Field
            label="Date"
            type="date"
            max={todayKey()}
            value={date}
            onChange={setDate}
            required
          />
          <SelectField
            label="Correct status"
            value={status}
            onChange={(v) => setStatus(v as typeof status)}
            options={[
              { value: "present", label: "Present" },
              { value: "half_day", label: "Half day" },
              // No leave balance is drawn; whoever approves it is recorded on the day.
              { value: "on_leave", label: "On leave" },
            ]}
          />
          <div className="grid grid-cols-2 gap-3">
            <Field
              label="Check-in (IST)"
              type="time"
              value={checkIn}
              onChange={setCheckIn}
            />
            <Field
              label="Check-out (IST)"
              type="time"
              value={checkOut}
              onChange={setCheckOut}
            />
          </div>
          <label className="grid gap-2 text-sm">
            What happened?
            <Textarea
              required
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <Button type="submit" disabled={busy}>
            Send request
          </Button>
        </form>
      </Editor>
    </section>
  );
}

/** Requests waiting for this reporting manager or HR. The server decides who sees what. */
function TeamRequests() {
  const pending = useQuery(api.hrRegularizations.pending);
  const decide = useMutation(api.hrRegularizations.decide);
  const undo = useMutation(api.hrRegularizations.undoDecision);
  const [busy, setBusy] = useState<string | null>(null);

  async function act(requestId: Id<"hrRegularizations">, approve: boolean) {
    setBusy(requestId);
    try {
      await decide({ requestId, approve });
      toastUndo(approve ? "Correction approved." : "Correction rejected.", () =>
        undo({ requestId }),
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Action failed.");
    } finally {
      setBusy(null);
    }
  }

  if (pending === undefined) return null;
  return (
    <>
      <h3 className="mt-5 text-xs font-medium text-muted-foreground">
        Waiting for you
      </h3>
      {pending.length === 0 && (
        <p className="mt-2 text-sm text-muted-foreground">
          Nothing is waiting.
        </p>
      )}
      {pending.map((r) => (
        <div
          className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t pt-3"
          key={r._id}
        >
          <div className="min-w-0">
            <p className="text-sm font-medium">
              {r.employeeName} · {formatDate(r.date)}
            </p>
            <p className="text-xs text-muted-foreground">
              {r.requestedStatus
                ? `Wants ${titleCase(r.requestedStatus)}`
                : "Wants the times changed"}
              {r.requestedCheckInAt || r.requestedCheckOutAt
                ? `, ${formatTime(r.requestedCheckInAt)} to ${formatTime(r.requestedCheckOutAt)}`
                : ""}
            </p>
            <p className="mt-1 text-xs">{r.reason}</p>
          </div>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={() => void act(r._id, false)}
            >
              Reject
            </Button>
            <Button
              size="sm"
              disabled={busy !== null}
              onClick={() => void act(r._id, true)}
            >
              Approve
            </Button>
          </div>
        </div>
      ))}
    </>
  );
}
