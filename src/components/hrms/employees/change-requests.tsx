"use client";

import { useMutation, useQuery } from "convex/react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";

import { DiffTable } from "@/components/hrms/diff-table";
import { EmptyState } from "@/components/hrms/page-header";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@/components/hrms/ui/avatar";
import { Button } from "@/components/hrms/ui/button";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import { Textarea } from "@/components/hrms/ui/textarea";
import { Editor } from "@/components/hrms/workflows/shared";
import { formatDateTime, initials } from "@/lib/hrms/format";
import { toastUndo } from "@/lib/hrms/toast-undo";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { errorText } from "@/lib/hrms/utils";

/**
 * Profile changes people have asked for, waiting for HR. Approving writes the
 * new values to the person's record; either decision can be undone for a few
 * minutes. HR's own requests are not listed: someone else decides those.
 */
export function ChangeRequests() {
  const requests = useQuery(api.hrChangeRequests.pending);
  const decide = useMutation(api.hrChangeRequests.decide);
  const undo = useMutation(api.hrChangeRequests.undoDecision);
  const [declining, setDeclining] = useState<Id<"hrChangeRequests"> | null>(
    null,
  );
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  async function act(
    requestId: Id<"hrChangeRequests">,
    approve: boolean,
    reason?: string,
  ) {
    setBusy(true);
    try {
      await decide({ requestId, approve, note: reason });
      // One message, with the way back in it.
      toastUndo(
        approve ? "Approved. The profile is updated." : "Declined.",
        () => undo({ requestId }),
      );
      setDeclining(null);
      setNote("");
    } catch (error) {
      toast.error(errorText(error, "Could not save."));
    }
    setBusy(false);
  }

  if (requests === undefined) return <Skeleton className="h-64 w-full rounded-xl" />;
  if (requests.length === 0) {
    return (
      <EmptyState
        illustration="inbox"
        title="No changes waiting"
        description="When someone asks to change their bank, PAN or contact details, it shows here for you to approve."
      />
    );
  }

  return (
    <div className="space-y-3">
      {requests.map((r) => (
        <div key={r._id} className="rounded-xl bg-card p-4 ring-1 ring-border">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <Avatar className="size-8">
                {r.employeeAvatarUrl && (
                  <AvatarImage src={r.employeeAvatarUrl} alt="" />
                )}
                <AvatarFallback className="text-[11px]">
                  {initials(r.employeeName)}
                </AvatarFallback>
              </Avatar>
              <div className="min-w-0">
                <Link
                  href={`/hrms/people/${r.employeeId}`}
                  className="text-sm font-medium underline-offset-4 hover:underline"
                >
                  {r.employeeName}
                </Link>
                <p className="truncate text-xs text-muted-foreground">
                  {[r.designation, `Asked ${formatDateTime(r.createdAt)}`]
                    .filter(Boolean)
                    .join(", ")}
                </p>
              </div>
            </div>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setNote("");
                  setDeclining(r._id);
                }}
              >
                Decline
              </Button>
              <Button
                size="sm"
                disabled={busy}
                onClick={() => void act(r._id, true)}
              >
                Approve
              </Button>
            </div>
          </div>
          {r.reason && (
            <p className="mt-3 text-sm text-muted-foreground">
              Reason: {r.reason}
            </p>
          )}
          <DiffTable
            before={Object.fromEntries(r.fields.map((f) => [f.label, f.before]))}
            after={Object.fromEntries(r.fields.map((f) => [f.label, f.after]))}
            labels={Object.fromEntries(r.fields.map((f) => [f.label, f.label]))}
          />
        </div>
      ))}

      <Editor
        title="Decline this change"
        description="Tell the person why, so they know what to send instead."
        open={!!declining}
        onOpenChange={(open) => !open && setDeclining(null)}
      >
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (declining) void act(declining, false, note);
          }}
        >
          <label className="grid gap-2 text-sm">
            Reason
            <Textarea
              required
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          <Button disabled={busy} type="submit">
            Decline
          </Button>
        </form>
      </Editor>
    </div>
  );
}
