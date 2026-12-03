"use client";

import { useMutation, useQuery } from "convex/react";
import { Plus } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";

import { EmptyState, PageHeader } from "@/components/hrms/page-header";
import { uploadToStorage } from "@/components/hrms/documents/upload";
import { usePayAccess } from "@/components/hrms/payroll/access";
import { ClaimQueue, ClaimText } from "@/components/hrms/payroll/claim-queue";
import { PayPage, PayPageLoading } from "@/components/hrms/payroll/shared";
import { StatusBadge } from "@/components/hrms/status-badge";
import { Button } from "@/components/hrms/ui/button";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/hrms/ui/tabs";
import { ActionButton, Editor, Field, perform, SelectField } from "@/components/hrms/workflows/shared";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { todayKey } from "@/lib/hrms/format";
import { CLAIM_CATEGORIES, formatMoney } from "@/lib/hrms/payroll";

const MAX_RECEIPT_BYTES = 10 * 1024 * 1024;

export default function ExpensesPage() {
  return (
    <Suspense fallback={<PayPageLoading />}>
      <Expenses />
    </Suspense>
  );
}

/**
 * Expense claims, brought across from the HRMS app. Anyone claims with a
 * receipt; the reporting manager or a payroll person approves; the money comes
 * with the next salary. Deciders get a second tab with what waits for them.
 */
function Expenses() {
  const access = usePayAccess();
  const urlTab = useSearchParams().get("tab");
  const [tab, setTab] = useState(urlTab ?? "mine");
  const [seenUrlTab, setSeenUrlTab] = useState(urlTab);
  if (urlTab !== seenUrlTab) {
    setSeenUrlTab(urlTab);
    if (urlTab) setTab(urlTab);
  }
  const [open, setOpen] = useState(false);
  const decides = !!access && (access.manager || access.payroll);
  const waiting = useQuery(api.hrReimbursements.pending, decides ? {} : "skip");

  if (!access) return <PayPageLoading />;
  const shown = tab === "waiting" && !decides ? "mine" : tab;

  return (
    <PayPage>
      <PageHeader
        description="Claim money you spent for work. Attach the receipt. Once approved, it is paid with your next salary."
        actions={
          <Button onClick={() => setOpen(true)}>
            <Plus className="size-4" />
            New claim
          </Button>
        }
      />
      {decides ? (
        <Tabs value={shown} onValueChange={(v) => setTab(String(v))}>
          <TabsList className="flex h-auto flex-wrap">
            <TabsTrigger value="mine">My claims</TabsTrigger>
            <TabsTrigger value="waiting">Waiting for me{waiting?.length ? ` (${waiting.length})` : ""}</TabsTrigger>
          </TabsList>
          <TabsContent value="mine" className="mt-6">
            <MyClaims onNew={() => setOpen(true)} />
          </TabsContent>
          <TabsContent value="waiting" className="mt-6">
            <ClaimQueue />
          </TabsContent>
        </Tabs>
      ) : (
        <MyClaims onNew={() => setOpen(true)} />
      )}
      <NewClaim open={open} onOpenChange={setOpen} />
    </PayPage>
  );
}

function MyClaims({ onNew }: { onNew: () => void }) {
  const claims = useQuery(api.hrReimbursements.mine);
  const cancel = useMutation(api.hrReimbursements.cancel);
  if (claims === undefined) return <Skeleton className="h-48 w-full" />;
  if (claims.length === 0) {
    return (
      <EmptyState
        illustration="inbox"
        title="No expense claims"
        description="Travel, meals, software and equipment claims start here."
        action={<Button onClick={onNew}>New claim</Button>}
      />
    );
  }
  return (
    <div className="space-y-3">
      {claims.map((c) => (
        <div key={c._id} className="flex flex-wrap items-start justify-between gap-4 rounded-lg border bg-card p-4">
          <ClaimText claim={c} />
          <div className="flex items-center gap-3">
            <span className="font-medium tabular-nums">{formatMoney(c.amount)}</span>
            <StatusBadge status={c.status} />
            {c.status === "pending" && (
              <ActionButton action={() => cancel({ id: c._id })} message="Claim withdrawn.">
                Withdraw
              </ActionButton>
            )}
          </div>
          {c.status === "approved" && (
            <p className="w-full text-xs text-muted-foreground">Approved. It comes with your next salary.</p>
          )}
        </div>
      ))}
    </div>
  );
}

function NewClaim({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const create = useMutation(api.hrReimbursements.create);
  const uploadUrl = useMutation(api.hrReimbursements.generateReceiptUploadUrl);
  const [category, setCategory] = useState("travel");
  const [amount, setAmount] = useState("");
  const [spentOn, setSpentOn] = useState(todayKey());
  const [description, setDescription] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <Editor
      title="New expense claim"
      description="Your reporting manager or payroll decides it. Attach a clear photo or PDF of the receipt."
      open={open}
      onOpenChange={onOpenChange}
    >
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          const ok = await perform(async () => {
            let receiptStorageId: Id<"_storage"> | undefined;
            if (file) {
              if (file.size > MAX_RECEIPT_BYTES) throw new Error("Keep the receipt under 10 MB.");
              receiptStorageId = await uploadToStorage(await uploadUrl({}), file);
            }
            await create({ category, amount: Number(amount), spentOn, description: description.trim(), receiptStorageId });
          }, "Claim sent for approval.");
          setBusy(false);
          if (ok) {
            onOpenChange(false);
            setDescription("");
            setAmount("");
            setFile(null);
          }
        }}
      >
        <SelectField label="Category" value={category} onChange={setCategory} options={CLAIM_CATEGORIES} />
        <Field label="Amount (₹)" type="number" min="0.01" step="0.01" value={amount} onChange={setAmount} required />
        <Field label="Spent on" type="date" max={todayKey()} value={spentOn} onChange={setSpentOn} required />
        <Field label="What it was for" value={description} onChange={setDescription} required />
        <label className="grid gap-2 text-sm font-medium">
          Receipt (PDF or image)
          <input
            type="file"
            accept="application/pdf,image/*"
            className="text-sm font-normal file:mr-3 file:rounded-md file:border file:border-border file:bg-card file:px-2.5 file:py-1 file:text-sm"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
        </label>
        <Button type="submit" disabled={busy} className="w-full">
          {busy ? "Sending..." : "Send claim"}
        </Button>
      </form>
    </Editor>
  );
}
