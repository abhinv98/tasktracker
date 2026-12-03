"use client";

import { useMutation, useQuery } from "convex/react";
import { Loader2 } from "lucide-react";
import { ReactElement, useState } from "react";
import { toast } from "sonner";

import { AppSelect } from "@/components/hrms/app-select";
import { Button } from "@/components/hrms/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/hrms/ui/dialog";
import { Input } from "@/components/hrms/ui/input";
import { Label } from "@/components/hrms/ui/label";
import { Textarea } from "@/components/hrms/ui/textarea";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { todayKey } from "@/lib/hrms/format";
import { formatMoney } from "@/lib/hrms/payroll";
import { errorText } from "@/lib/hrms/utils";

type Parts = {
  basic: number;
  hra: number;
  conveyance: number;
  specialAllowance: number;
  pfEmployee: number;
  pfEmployer?: number;
  professionalTax: number;
  incomeTax: number;
};

export type Structure = Parts & { effectiveFrom: string; currency: string; ctcAnnual: number };

/** Only the parts, so a stored row's other fields never ride into a save. A missing employer PF reads as the employee's, as on the server. */
const partsOf = (s: Parts): Parts => ({
  basic: s.basic,
  hra: s.hra,
  conveyance: s.conveyance,
  specialAllowance: s.specialAllowance,
  pfEmployee: s.pfEmployee,
  pfEmployer: s.pfEmployer ?? s.pfEmployee,
  professionalTax: s.professionalTax,
  incomeTax: s.incomeTax,
});

const FIELDS: { key: keyof Parts; label: string }[] = [
  { key: "basic", label: "Basic" },
  { key: "hra", label: "HRA" },
  { key: "conveyance", label: "Conveyance" },
  { key: "specialAllowance", label: "Special allowance" },
  { key: "pfEmployee", label: "PF (employee)" },
  { key: "pfEmployer", label: "PF (employer, not deducted)" },
  { key: "professionalTax", label: "Professional tax" },
  { key: "incomeTax", label: "TDS" },
];

/**
 * A first salary, or a proposed change to one. "first" saves it now
 * (hrPayroll.setStructure); "revise" sends it to a super admin
 * (hrSalaryRevisions.propose). The split comes from the server's
 * suggestBreakdown for the CTC and the template; any part can be changed.
 */
export function SalaryDialog({
  mode,
  employeeId,
  employeeName,
  current,
  trigger,
}: {
  mode: "first" | "revise";
  employeeId: Id<"employees">;
  employeeName: string;
  current?: Structure | null;
  trigger: ReactElement;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={trigger} />
      {open && (
        <SalaryForm
          mode={mode}
          employeeId={employeeId}
          employeeName={employeeName}
          current={current ?? null}
          onDone={() => setOpen(false)}
        />
      )}
    </Dialog>
  );
}

function SalaryForm({
  mode,
  employeeId,
  employeeName,
  current,
  onDone,
}: {
  mode: "first" | "revise";
  employeeId: Id<"employees">;
  employeeName: string;
  current: Structure | null;
  onDone: () => void;
}) {
  const templates = useQuery(api.hrPayroll.listTemplates);
  const setStructure = useMutation(api.hrPayroll.setStructure);
  const propose = useMutation(api.hrSalaryRevisions.propose);

  const [templateId, setTemplateId] = useState("");
  const [ctc, setCtc] = useState(current ? String(current.ctcAnnual) : "");
  const [effectiveFrom, setEffectiveFrom] = useState(todayKey());
  const [reason, setReason] = useState("");
  // Null follows the server's suggestion; typing in a part takes it over.
  const [parts, setParts] = useState<Parts | null>(current && partsOf(current));
  const [saving, setSaving] = useState(false);

  const ctcAnnual = Number(ctc);
  const suggestion = useQuery(
    api.hrPayroll.suggestBreakdown,
    ctcAnnual > 0 ? { ctcAnnual, templateId: (templateId || undefined) as Id<"hrSalaryTemplates"> | undefined } : "skip",
  );
  const shown = parts ?? (suggestion ? partsOf(suggestion) : null);

  const gross = shown ? shown.basic + shown.hra + shown.conveyance + shown.specialAllowance : 0;
  const deductions = shown ? shown.pfEmployee + shown.professionalTax + shown.incomeTax : 0;

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!shown) return;
    setSaving(true);
    try {
      const salary = { ...shown, ctcAnnual, effectiveFrom };
      if (mode === "first") {
        await setStructure({ employeeId, currency: "INR", ...salary });
        toast.success(`Salary saved for ${employeeName}.`);
      } else {
        await propose({ employeeId, ...salary, reason: reason.trim() });
        toast.success("Revision sent to a super admin for approval.");
      }
      onDone();
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>
          {mode === "first" ? `Salary for ${employeeName}` : `Propose a new salary for ${employeeName}`}
        </DialogTitle>
        <DialogDescription>
          {mode === "first"
            ? "Enter the yearly CTC and pick a template. The parts below are a month each and can be changed."
            : "A super admin approves it before it applies. If the date is in a month already paid, the difference is paid as arrears."}
        </DialogDescription>
      </DialogHeader>

      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="salary-template">Template</Label>
          <AppSelect
            id="salary-template"
            placeholder="Standard split (basic 40%, HRA 50% of basic)"
            value={templateId}
            onChange={(v) => {
              setTemplateId(v);
              setParts(null);
            }}
            options={[
              { value: "", label: "Standard split (basic 40%, HRA 50% of basic)" },
              ...(templates ?? []).map((t) => ({
                value: t._id,
                label: `${t.name} (basic ${t.basicPercent}%, HRA ${t.hraPercent}% of basic)`,
              })),
            ]}
          />
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label htmlFor="salary-ctc">Yearly CTC (₹)</Label>
            <Input
              id="salary-ctc"
              type="number"
              min={1}
              value={ctc}
              onChange={(e) => {
                setCtc(e.target.value);
                setParts(null);
              }}
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="salary-from">Starts on</Label>
            <Input
              id="salary-from"
              type="date"
              value={effectiveFrom}
              onChange={(e) => setEffectiveFrom(e.target.value)}
              required
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4">
          {FIELDS.map(({ key, label }) => (
            <div className="space-y-2" key={key}>
              <Label htmlFor={`salary-${key}`}>{label}</Label>
              <Input
                id={`salary-${key}`}
                type="number"
                min={0}
                step="0.01"
                disabled={!shown}
                value={shown ? String(shown[key] ?? 0) : ""}
                onChange={(e) => shown && setParts({ ...shown, [key]: Number(e.target.value) || 0 })}
              />
            </div>
          ))}
        </div>

        <div className="rounded-lg border bg-muted/40 p-3 text-sm">
          <div className="flex justify-between">
            <span className="text-muted-foreground">Gross a month</span>
            <span className="tabular-nums">{formatMoney(gross)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted-foreground">Deductions a month</span>
            <span className="tabular-nums">{formatMoney(deductions)}</span>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">ESI and loans are worked out in the pay run.</p>
        </div>

        {mode === "revise" && (
          <div className="space-y-2">
            <Label htmlFor="salary-reason">Why it is changing</Label>
            <Textarea
              id="salary-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Yearly review, promotion, correction"
              required
            />
          </div>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onDone}>
            Cancel
          </Button>
          <Button type="submit" disabled={saving || !shown || (mode === "revise" && reason.trim().length < 3)}>
            {saving && <Loader2 className="size-4 animate-spin" />}
            {mode === "first" ? "Save salary" : "Send for approval"}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
