"use client";

import { useMutation, useQuery } from "convex/react";
import { FunctionReturnType } from "convex/server";
import { Loader2, Plus } from "lucide-react";
import { useState } from "react";

import { EmptyState, PageHeader } from "@/components/hrms/page-header";
import { PayAccess, usePayrollPage } from "@/components/hrms/payroll/access";
import { LoanDialog } from "@/components/hrms/payroll/loan-dialog";
import { NoteDialog, PayPage, PayPageLoading } from "@/components/hrms/payroll/shared";
import { Segmented } from "@/components/hrms/segmented";
import { StatusBadge } from "@/components/hrms/status-badge";
import { Button } from "@/components/hrms/ui/button";
import { Card } from "@/components/hrms/ui/card";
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
import { Skeleton } from "@/components/hrms/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/hrms/ui/table";
import { Textarea } from "@/components/hrms/ui/textarea";
import { ActionButton, perform } from "@/components/hrms/workflows/shared";
import { api } from "@/convex/_generated/api";
import { formatMoney, LOAN_KIND, periodLabel } from "@/lib/hrms/payroll";

type Loan = FunctionReturnType<typeof api.hrLoans.all>[number];

/** Every loan and advance with what is still owed. A super admin approves; payroll pauses, resumes and closes. */
export default function LoansPage() {
  const access = usePayrollPage();
  const loans = useQuery(api.hrLoans.all, access ? {} : "skip");
  const [show, setShow] = useState<"open" | "all">("open");
  const [rejecting, setRejecting] = useState<Loan | null>(null);
  const [closing, setClosing] = useState<Loan | null>(null);
  const decide = useMutation(api.hrLoans.decide);

  if (!access) return <PayPageLoading />;
  const rows = (loans ?? []).filter((l) => show === "all" || l.status === "pending" || l.status === "active" || l.status === "paused");

  return (
    <PayPage>
      <PageHeader
        description="Loans and salary advances come back a month at a time through the pay run. Paying a run records what it took, and a loan with nothing left closes itself."
        actions={
          <LoanDialog
            me={access.employeeId}
            trigger={
              <Button>
                <Plus className="size-4" />
                Set one up
              </Button>
            }
          />
        }
      />
      <Segmented
        aria-label="Show"
        className="mb-4"
        value={show}
        onChange={setShow}
        options={[
          { value: "open", label: "Waiting and running" },
          { value: "all", label: "All" },
        ]}
      />

      {loans === undefined ? (
        <Skeleton className="h-48 w-full" />
      ) : rows.length === 0 ? (
        <EmptyState illustration="inbox" title="No loans" description="Loans and advances someone asks for, or you set up, show here." />
      ) : (
        <Card className="overflow-hidden py-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Person</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead className="text-right">A month</TableHead>
                <TableHead>From</TableHead>
                <TableHead className="text-right">Paid back</TableHead>
                <TableHead className="text-right">Still owed</TableHead>
                <TableHead>Status</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((loan) => (
                <TableRow key={loan._id}>
                  <TableCell>
                    <div className="font-medium">{loan.employeeName}</div>
                    <div className="max-w-64 truncate text-xs text-muted-foreground" title={loan.reason}>
                      {LOAN_KIND[loan.kind]}: {loan.reason}
                    </div>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(loan.principal)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(loan.instalment)}</TableCell>
                  <TableCell className="text-sm">{periodLabel(loan.startPeriod)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(loan.repaid)}</TableCell>
                  <TableCell className="text-right font-medium tabular-nums">{formatMoney(loan.outstanding)}</TableCell>
                  <TableCell>
                    <StatusBadge status={loan.status} />
                    {loan.settledAmount !== undefined && (
                      <div className="mt-1 text-xs text-muted-foreground">{formatMoney(loan.settledAmount)} settled by hand</div>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <LoanActions access={access} loan={loan} onReject={setRejecting} onClose={setClosing} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}

      <NoteDialog
        open={rejecting !== null}
        onOpenChange={(open) => !open && setRejecting(null)}
        title="Reject this request"
        description={rejecting ? `${rejecting.employeeName}, ${formatMoney(rejecting.principal)}. They will see your note.` : ""}
        confirmLabel="Reject"
        onConfirm={async (note) => {
          if (!rejecting) return false;
          const id = rejecting._id;
          return await perform(() => decide({ id, approve: false, note }), "Rejected.");
        }}
      />
      <CloseDialog loan={closing} superAdmin={access.superAdmin} onDone={() => setClosing(null)} />
    </PayPage>
  );
}

function LoanActions({
  access,
  loan,
  onReject,
  onClose,
}: {
  access: PayAccess;
  loan: Loan;
  onReject: (loan: Loan) => void;
  onClose: (loan: Loan) => void;
}) {
  const decide = useMutation(api.hrLoans.decide);
  const pause = useMutation(api.hrLoans.pause);
  const resume = useMutation(api.hrLoans.resume);
  if (loan.status === "closed" || loan.status === "rejected") return null;
  if (loan.employeeId === access.employeeId) return <span className="text-xs text-muted-foreground">Your own</span>;
  if (loan.status === "pending") {
    if (!access.superAdmin) return <span className="text-xs text-muted-foreground">A super admin decides</span>;
    return (
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="outline" onClick={() => onReject(loan)}>
          Reject
        </Button>
        <ActionButton
          variant="default"
          action={() => decide({ id: loan._id, approve: true })}
          message={`Approved. ${formatMoney(loan.instalment)} a month comes off pay from ${periodLabel(loan.startPeriod)}.`}
        >
          Approve
        </ActionButton>
      </div>
    );
  }
  return (
    <div className="flex justify-end gap-2">
      {loan.status === "active" ? (
        <ActionButton action={() => pause({ id: loan._id })} message="Paused. Nothing comes off pay until it is resumed.">
          Pause
        </ActionButton>
      ) : (
        <ActionButton action={() => resume({ id: loan._id })} message="Resumed.">
          Resume
        </ActionButton>
      )}
      <Button size="sm" variant="outline" onClick={() => onClose(loan)}>
        Close
      </Button>
    </div>
  );
}

/**
 * Close a running loan by hand: what was paid back outside payroll. Any
 * payroll person closes one paid back in full; writing off the rest is a
 * super admin's (hrLoans.close), so for anyone else the amount is all that is owed.
 */
function CloseDialog({ loan, superAdmin, onDone }: { loan: Loan | null; superAdmin: boolean; onDone: () => void }) {
  const close = useMutation(api.hrLoans.close);
  const [typed, setTyped] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const amount = superAdmin ? typed : String(loan?.outstanding ?? "");
  return (
    <Dialog
      open={loan !== null}
      onOpenChange={(open) => {
        if (!open) {
          onDone();
          setTyped("");
          setNote("");
        }
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Close this {loan?.kind === "advance" ? "advance" : "loan"}</DialogTitle>
          <DialogDescription>
            {loan
              ? superAdmin
                ? `${loan.employeeName} still owes ${formatMoney(loan.outstanding)}. Enter what they paid back outside payroll. Anything less is written off.`
                : `${loan.employeeName} still owes ${formatMoney(loan.outstanding)}. Close it once they have paid all of it back outside payroll. Only a super admin can close it for less.`
              : ""}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!loan) return;
            setBusy(true);
            const ok = await perform(
              () => close({ id: loan._id, settlementAmount: Number(amount), note: note.trim() || undefined }),
              "Closed.",
            );
            setBusy(false);
            if (ok) {
              onDone();
              setTyped("");
              setNote("");
            }
          }}
        >
          <div className="space-y-2">
            <Label htmlFor="settle-amount">Paid back outside payroll (₹)</Label>
            <Input
              id="settle-amount"
              type="number"
              min="0"
              max={loan?.outstanding}
              step="0.01"
              value={amount}
              onChange={(e) => setTyped(e.target.value)}
              readOnly={!superAdmin}
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="settle-note">Note (optional)</Label>
            <Textarea id="settle-note" value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onDone}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || amount === ""}>
              {busy && <Loader2 className="size-4 animate-spin" />}
              Close it
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
