"use client";

import { useMutation, useQuery } from "convex/react";
import { FunctionReturnType } from "convex/server";
import { Check, Undo2, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { EmptyState } from "@/components/hrms/page-header";
import { NoteDialog } from "@/components/hrms/payroll/shared";
import { StatusBadge } from "@/components/hrms/status-badge";
import { Button } from "@/components/hrms/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/hrms/ui/card";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import { perform } from "@/components/hrms/workflows/shared";
import { api } from "@/convex/_generated/api";
import { formatDate } from "@/lib/hrms/format";
import { categoryLabel, formatMoney } from "@/lib/hrms/payroll";
import { toastUndo } from "@/lib/hrms/toast-undo";
import { errorText } from "@/lib/hrms/utils";

type Claim = FunctionReturnType<typeof api.hrReimbursements.pending>[number];

/**
 * Expense claims waiting for the viewer: their reports' as a reporting
 * manager, everyone's as a payroll person, never their own. Approve, reject
 * with a note, and undo for 15 minutes. Show it only to a reporting manager
 * or a payroll person: the server refuses the list to anyone else.
 */
export function ClaimQueue() {
  const pending = useQuery(api.hrReimbursements.pending);
  const all = useQuery(api.hrReimbursements.list, {});
  const decide = useMutation(api.hrReimbursements.decide);
  const undo = useMutation(api.hrReimbursements.undoDecision);
  const [busy, setBusy] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<Claim | null>(null);

  if (pending === undefined) return <Skeleton className="h-48 w-full" />;
  const undoable = (all ?? []).filter((c) => c.canUndo);

  async function approve(claim: Claim) {
    setBusy(claim._id);
    try {
      await decide({ id: claim._id, approve: true });
      toastUndo(`Approved ${formatMoney(claim.amount)} for ${claim.employeeName}. It is paid with the next pay run.`, () =>
        undo({ id: claim._id }),
      );
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-6">
      {pending.length === 0 ? (
        <EmptyState illustration="inbox" title="Nothing waiting" description="Expense claims for you to decide show up here." />
      ) : (
        <div className="space-y-3">
          {pending.map((claim) => (
            <div key={claim._id} className="flex flex-wrap items-start justify-between gap-4 rounded-lg border bg-card p-4">
              <ClaimText claim={claim} who />
              <div className="flex items-center gap-2">
                <span className="font-medium tabular-nums">{formatMoney(claim.amount)}</span>
                <Button size="sm" variant="outline" disabled={busy === claim._id} onClick={() => setRejecting(claim)}>
                  <X className="size-4" />
                  Reject
                </Button>
                <Button size="sm" disabled={busy === claim._id} onClick={() => void approve(claim)}>
                  <Check className="size-4" />
                  Approve
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {undoable.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Just decided</CardTitle>
            <CardDescription>You can undo a decision for 15 minutes, until the claim is in an approved pay run.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {undoable.map((claim) => (
              <div key={claim._id} className="flex flex-wrap items-center justify-between gap-3 border-b pb-3 last:border-0 last:pb-0">
                <ClaimText claim={claim} who />
                <div className="flex items-center gap-2">
                  <StatusBadge status={claim.status} />
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy === claim._id}
                    onClick={async () => {
                      setBusy(claim._id);
                      await perform(() => undo({ id: claim._id }), "Undone. The claim is waiting again.");
                      setBusy(null);
                    }}
                  >
                    <Undo2 className="size-4" />
                    Undo
                  </Button>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <NoteDialog
        open={rejecting !== null}
        onOpenChange={(open) => !open && setRejecting(null)}
        title="Reject this claim"
        description={rejecting ? `${rejecting.employeeName}, ${formatMoney(rejecting.amount)}. They will see your note.` : ""}
        confirmLabel="Reject"
        onConfirm={async (note) => {
          if (!rejecting) return false;
          const claim = rejecting;
          const ok = await perform(() => decide({ id: claim._id, approve: false, note }), "Claim rejected.");
          return ok;
        }}
      />
    </div>
  );
}

/** What a claim is, who made it, and its receipt. */
export function ClaimText({
  claim,
  who = false,
}: {
  claim: Pick<Claim, "employeeName" | "description" | "category" | "spentOn" | "receiptUrl" | "decisionNote" | "deciderName">;
  who?: boolean;
}) {
  return (
    <div className="min-w-0 flex-1">
      <p className="text-sm font-medium">
        {who ? `${claim.employeeName}: ` : ""}
        {claim.description}
      </p>
      <p className="mt-1 text-xs text-muted-foreground">
        {categoryLabel(claim.category)}, spent on {formatDate(claim.spentOn)}
        {claim.receiptUrl ? (
          <>
            {". "}
            <a className="underline underline-offset-2 hover:text-foreground" href={claim.receiptUrl} target="_blank" rel="noreferrer">
              View receipt
            </a>
          </>
        ) : (
          ". No receipt."
        )}
      </p>
      {claim.decisionNote && (
        <p className="mt-1 text-xs text-muted-foreground">
          {claim.deciderName ? `${claim.deciderName}: ` : ""}
          {claim.decisionNote}
        </p>
      )}
    </div>
  );
}
