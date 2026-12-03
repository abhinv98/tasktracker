"use client";
import { StatusBadge } from "@/components/hrms/status-badge";
import { Button } from "@/components/hrms/ui/button";
import { Textarea } from "@/components/hrms/ui/textarea";
import {
  ActionButton,
  Editor,
  Field,
  perform,
} from "@/components/hrms/workflows/shared";
import { formatDate, todayKey } from "@/lib/hrms/format";
import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { api } from "@/convex/_generated/api";

const span = (r: { startDate: string; endDate: string }) =>
  r.startDate === r.endDate
    ? formatDate(r.startDate)
    : `${formatDate(r.startDate)} to ${formatDate(r.endDate)}`;

/**
 * Asking to work from home, and the person's requests. HR and super admins
 * decide them here; a reporting manager sees their reports' and only reads.
 * The server decides who sees and does what (hrWorkFromHome).
 */
export function WorkFromHomePanel({ canSeeTeam }: { canSeeTeam: boolean }) {
  const rows = useQuery(api.hrWorkFromHome.mine);
  const request = useMutation(api.hrWorkFromHome.request);
  const cancel = useMutation(api.hrWorkFromHome.cancel);
  const [open, setOpen] = useState(false);
  const [startDate, setStartDate] = useState(todayKey());
  const [endDate, setEndDate] = useState(todayKey());
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  return (
    <section className="mt-4 rounded-lg border bg-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-medium">Working from home</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            HR approves it. On an approved day you check in from anywhere, on
            your usual shift.
          </p>
        </div>
        <Button
          onClick={() => {
            setStartDate(todayKey());
            setEndDate(todayKey());
            setOpen(true);
          }}
        >
          Ask to work from home
        </Button>
      </div>
      {canSeeTeam && <TeamRequests />}
      {canSeeTeam && !!rows?.length && (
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
            <p className="text-sm font-medium">{span(r)}</p>
            <p className="text-xs text-muted-foreground">{r.reason}</p>
            {r.decidedByName && r.status !== "pending" && (
              <p className="mt-1 text-xs">
                {r.status === "approved" ? "Approved" : "Rejected"} by{" "}
                {r.decidedByName}
                {r.decisionNote ? `: ${r.decisionNote}` : ""}
              </p>
            )}
          </div>
          <div className="flex items-center gap-2">
            <StatusBadge status={r.status} />
            {r.canCancel && (
              <ActionButton
                action={() => cancel({ requestId: r._id })}
                message="Cancelled."
              >
                Cancel
              </ActionButton>
            )}
          </div>
        </div>
      ))}
      <Editor
        title="Ask to work from home"
        description="India dates, today or later, up to 31 days. HR decides; your reporting manager is told."
        open={open}
        onOpenChange={setOpen}
      >
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            const ok = await perform(
              () => request({ startDate, endDate, reason }),
              "Request sent.",
            );
            if (ok) {
              setOpen(false);
              setReason("");
            }
            setBusy(false);
          }}
        >
          <div className="grid grid-cols-2 gap-3">
            <Field
              label="From"
              type="date"
              min={todayKey()}
              value={startDate}
              onChange={(v) => {
                setStartDate(v);
                if (endDate < v) setEndDate(v);
              }}
              required
            />
            <Field
              label="To"
              type="date"
              min={startDate}
              value={endDate}
              onChange={setEndDate}
              required
            />
          </div>
          <label className="grid gap-2 text-sm">
            Reason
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

/** Pending requests and approvals with days ahead, in the viewer's scope. */
function TeamRequests() {
  const rows = useQuery(api.hrWorkFromHome.team);
  const decide = useMutation(api.hrWorkFromHome.decide);
  const undo = useMutation(api.hrWorkFromHome.undoApproval);
  if (rows === undefined) return null;
  return (
    <>
      <h3 className="mt-5 text-xs font-medium text-muted-foreground">
        Your team
      </h3>
      {rows.length === 0 && (
        <p className="mt-2 text-sm text-muted-foreground">Nothing to show.</p>
      )}
      {rows.map((r) => (
        <div
          className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t pt-3"
          key={r._id}
        >
          <div className="min-w-0">
            <p className="text-sm font-medium">
              {r.employeeName} · {span(r)}
            </p>
            <p className="text-xs text-muted-foreground">{r.reason}</p>
            {r.status === "approved" && r.decidedByName && (
              <p className="mt-1 text-xs">Approved by {r.decidedByName}</p>
            )}
          </div>
          <div className="flex items-center gap-2">
            {r.canDecide ? (
              <>
                <ActionButton
                  action={() => decide({ requestId: r._id, approve: false })}
                  message="Rejected."
                >
                  Reject
                </ActionButton>
                <ActionButton
                  variant="default"
                  action={() => decide({ requestId: r._id, approve: true })}
                  message="Approved."
                >
                  Approve
                </ActionButton>
              </>
            ) : (
              <StatusBadge status={r.status} />
            )}
            {r.canUndo && (
              <ActionButton
                action={() => undo({ requestId: r._id })}
                message="Approval taken back for the days ahead."
              >
                Undo approval
              </ActionButton>
            )}
          </div>
        </div>
      ))}
    </>
  );
}
