"use client";

import { useMutation, useQuery } from "convex/react";
import { FunctionReturnType } from "convex/server";
import { CheckCircle2, Loader2, Paperclip } from "lucide-react";
import { useState } from "react";

import { uploadToStorage } from "@/components/hrms/documents/upload";
import { StatusBadge } from "@/components/hrms/status-badge";
import { Button } from "@/components/hrms/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/hrms/ui/card";
import { Input } from "@/components/hrms/ui/input";
import { Label } from "@/components/hrms/ui/label";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import { perform, SelectField } from "@/components/hrms/workflows/shared";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { formatDate } from "@/lib/hrms/format";
import { formatMoney } from "@/lib/hrms/payroll";

type Mine = FunctionReturnType<typeof api.hrTaxDeclarations.mine>;

const MAX_PROOF_BYTES = 10 * 1024 * 1024;

/** "Open until 31 Jan 2027", "Opens on 1 Apr 2026", "Closed on ...", or always open. */
function windowLine(what: string, open: boolean, opensOn: string | null, closesOn: string | null) {
  if (open) return closesOn ? `${what} open until ${formatDate(closesOn)}.` : `${what} open.`;
  if (opensOn && !closesOn) return `${what} open on ${formatDate(opensOn)}.`;
  if (closesOn) return `${what} closed on ${formatDate(closesOn)}.`;
  return `${what} closed.`;
}

/**
 * My investment declaration for this financial year, brought across from the
 * HRMS app: amounts per section, a proof for each, then submit for payroll to
 * verify. Amounts change only while the declaration window is open, proofs
 * only while the proof window is; a verified one is locked until payroll
 * reopens it.
 */
export function TaxDeclaration() {
  const data = useQuery(api.hrTaxDeclarations.mine, {});
  if (data === undefined) return <Skeleton className="h-96 w-full" />;
  // Keyed on what was saved, so the form starts again from the server after each save.
  return <TaxForm key={`${data.financialYear}:${data.declaration?.updatedAt ?? 0}`} data={data} />;
}

function TaxForm({ data }: { data: Mine }) {
  const save = useMutation(api.hrTaxDeclarations.save);
  const submit = useMutation(api.hrTaxDeclarations.submit);
  const uploadUrl = useMutation(api.hrTaxDeclarations.generateProofUploadUrl);
  const { windows, declaration } = data;
  const saved = new Map((declaration?.sections ?? []).map((s) => [s.code, s]));

  const [regime, setRegime] = useState<"old" | "new">(declaration?.regime ?? "new");
  const [sections, setSections] = useState(
    data.sections.map((s) => ({
      code: s.code,
      declared: String(saved.get(s.code)?.declared ?? ""),
      proofStorageId: saved.get(s.code)?.proofStorageId as Id<"_storage"> | undefined,
      proofName: null as string | null,
    })),
  );
  const [busy, setBusy] = useState(false);

  const verified = declaration?.status === "verified";
  // A first save is a declaration, so it needs that window even with no amounts.
  const amountsOpen = windows.declarationOpen && !verified;
  const proofsOpen = windows.proofOpen && !verified;
  const canSave = !verified && (windows.declarationOpen || (!!declaration && windows.proofOpen));

  const payload = () => ({
    financialYear: data.financialYear,
    regime,
    sections: sections.map((s) => ({ code: s.code, declared: Number(s.declared) || 0, proofStorageId: s.proofStorageId })),
  });

  async function attach(index: number, file: File) {
    setBusy(true);
    await perform(async () => {
      if (file.size > MAX_PROOF_BYTES) throw new Error("Keep each proof under 10 MB.");
      const id = await uploadToStorage(await uploadUrl({}), file);
      setSections((prev) => prev.map((s, i) => (i === index ? { ...s, proofStorageId: id, proofName: file.name } : s)));
    }, "Proof attached. Save or submit to keep it.");
    setBusy(false);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Tax declaration, {data.financialYear}</CardTitle>
        <CardDescription>
          {windowLine("Declarations are", windows.declarationOpen, windows.declarationOpensOn, windows.declarationClosesOn)}{" "}
          {windowLine("Proofs are", windows.proofOpen, windows.proofOpensOn, windows.proofClosesOn)} Once payroll verifies it,
          your TDS each month is worked out from it.
        </CardDescription>
        <CardAction>
          <StatusBadge status={declaration?.status ?? "not_started"} />
        </CardAction>
      </CardHeader>
      <CardContent>
        {verified && (
          <p className="mb-4 rounded-lg bg-success-surface px-3 py-2 text-sm text-success-ink">
            Verified by payroll. To change anything, ask payroll to reopen it.
          </p>
        )}
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            await perform(async () => {
              await save(payload());
              await submit({ financialYear: data.financialYear });
            }, "Declaration sent to payroll.");
            setBusy(false);
          }}
        >
          <fieldset disabled={busy || !amountsOpen} className="max-w-xs">
            <SelectField
              label="Tax regime"
              value={regime}
              onChange={(v) => setRegime(v as typeof regime)}
              options={[
                { value: "new", label: "New regime" },
                { value: "old", label: "Old regime (counts the sections below)" },
              ]}
            />
          </fieldset>
          <fieldset disabled={busy || verified} className="grid gap-3 md:grid-cols-2">
            {data.sections.map((section, i) => {
              const row = sections[i];
              const stored = saved.get(section.code);
              return (
                <div key={section.code} className="space-y-2 rounded-lg border p-3">
                  <div className="flex items-start justify-between gap-2">
                    <Label htmlFor={`tax-${section.code}`} className="leading-snug">
                      {section.label}
                    </Label>
                    {stored?.verified && (
                      <span className="inline-flex shrink-0 items-center gap-1 text-xs text-success-ink">
                        <CheckCircle2 className="size-3.5" aria-hidden />
                        Verified
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">{section.hint}</p>
                  <Input
                    id={`tax-${section.code}`}
                    type="number"
                    min={0}
                    placeholder="0"
                    value={row.declared}
                    disabled={!amountsOpen}
                    onChange={(e) =>
                      setSections((prev) => prev.map((s, j) => (j === i ? { ...s, declared: e.target.value } : s)))
                    }
                  />
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    {row.proofStorageId ? (
                      row.proofName ? (
                        <span>{row.proofName} attached</span>
                      ) : stored?.proofUrl ? (
                        <a className="underline underline-offset-2 hover:text-foreground" href={stored.proofUrl} target="_blank" rel="noreferrer">
                          View proof
                        </a>
                      ) : (
                        <span>Proof attached</span>
                      )
                    ) : (
                      <span>No proof yet</span>
                    )}
                    {proofsOpen && (
                      <label className="inline-flex cursor-pointer items-center gap-1 font-medium text-foreground underline-offset-2 hover:underline">
                        <Paperclip className="size-3.5" aria-hidden />
                        {row.proofStorageId ? "Replace" : "Attach proof"}
                        <input
                          type="file"
                          className="sr-only"
                          accept="application/pdf,image/*"
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            e.target.value = "";
                            if (file) void attach(i, file);
                          }}
                        />
                      </label>
                    )}
                  </div>
                </div>
              );
            })}
          </fieldset>
          {declaration && (
            <p className="text-sm text-muted-foreground">
              Declared so far: {formatMoney(declaration.sections.reduce((s, x) => s + x.declared, 0))}
            </p>
          )}
          {!verified && (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={busy || !canSave}
                onClick={async () => {
                  setBusy(true);
                  await perform(() => save(payload()), "Saved. Submit it when it is ready for payroll.");
                  setBusy(false);
                }}
              >
                Save
              </Button>
              <Button type="submit" disabled={busy || !canSave}>
                {busy && <Loader2 className="size-4 animate-spin" />}
                {declaration?.status === "submitted" ? "Send again" : "Submit to payroll"}
              </Button>
              {!canSave && <p className="text-xs text-muted-foreground">The window is closed, so nothing can be changed now.</p>}
            </div>
          )}
        </form>
      </CardContent>
    </Card>
  );
}
