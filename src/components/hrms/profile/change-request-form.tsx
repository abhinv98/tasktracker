"use client";

import { useMutation, useQuery } from "convex/react";
import { useState } from "react";

import { DiffTable } from "@/components/hrms/diff-table";
import { StatusBadge } from "@/components/hrms/status-badge";
import { Button } from "@/components/hrms/ui/button";
import {
  ActionButton,
  Field,
  perform,
} from "@/components/hrms/workflows/shared";
import { formatDateTime } from "@/lib/hrms/format";
import { api } from "@/convex/_generated/api";
import { ChangePatch, FIELD_LABEL } from "@/convex/lib/hrCatalogs";

/**
 * What a person asks HR to change. Phone, address and emergency contact are
 * theirs to edit directly (the personal details card), so this form holds the
 * rest of what they may ask for: bank and PAN.
 */
const REQUEST_FIELDS = [
  "bankName",
  "bankAccountNumber",
  "ifscCode",
  "panNumber",
] as const;

export function ChangeRequestForm({
  employee,
}: {
  employee: Partial<Record<(typeof REQUEST_FIELDS)[number], string>>;
}) {
  const requests = useQuery(api.hrChangeRequests.mine);
  const create = useMutation(api.hrChangeRequests.create);
  const cancel = useMutation(api.hrChangeRequests.cancel);
  const [patch, setPatch] = useState<ChangePatch>({});
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = requests?.pending;
  return (
    <div className="space-y-4">
      {pending && (
        <div className="rounded-md border bg-muted/40 p-3">
          <p className="text-sm font-medium">Waiting for HR to approve</p>
          <p className="text-xs text-muted-foreground">
            Sent {formatDateTime(pending.createdAt)}
            {pending.reason ? `. Reason: ${pending.reason}` : ""}
          </p>
          <DiffTable
            before={Object.fromEntries(
              pending.fields.map((f) => [f.key, f.before]),
            )}
            after={Object.fromEntries(
              pending.fields.map((f) => [f.key, f.after]),
            )}
            labels={FIELD_LABEL}
          />
          <div className="mt-3">
            <ActionButton
              action={() => cancel({ requestId: pending._id })}
              message="Request withdrawn."
            >
              Withdraw request
            </ActionButton>
          </div>
        </div>
      )}
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          if (
            await perform(
              () => create({ patch, reason: reason.trim() || undefined }),
              "Sent to HR.",
            )
          ) {
            setPatch({});
            setReason("");
          }
          setBusy(false);
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          {REQUEST_FIELDS.map((key) => (
            <Field
              key={key}
              label={FIELD_LABEL[key]}
              value={patch[key] ?? employee[key] ?? ""}
              onChange={(v) => setPatch((p) => ({ ...p, [key]: v }))}
            />
          ))}
        </div>
        <Field label="Reason for the change" value={reason} onChange={setReason} />
        <Button type="submit" disabled={busy || !Object.keys(patch).length}>
          {pending ? "Add to my request" : "Ask HR to change"}
        </Button>
      </form>
      {requests && requests.history.length > 0 && (
        <div className="border-t pt-3">
          <p className="text-xs font-medium text-muted-foreground">
            Earlier requests
          </p>
          <ul className="mt-2 space-y-2">
            {requests.history.slice(0, 5).map((r) => (
              <li
                key={r._id}
                className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground"
              >
                <StatusBadge status={r.status} />
                <span>{r.fields.map((f) => f.label).join(", ")}</span>
                <span>{formatDateTime(r.decidedAt ?? r.createdAt)}</span>
                {r.decisionNote && <span>HR said: {r.decisionNote}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
