"use client";

import { useMutation, useQuery } from "convex/react";
import { Trash2 } from "lucide-react";
import { useState } from "react";

import { PersonSelect } from "@/components/hrms/payroll/shared";
import { Button } from "@/components/hrms/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/hrms/ui/card";
import { Input } from "@/components/hrms/ui/input";
import { Label } from "@/components/hrms/ui/label";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import { perform, SelectField } from "@/components/hrms/workflows/shared";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { formatMoney, periodLabel } from "@/lib/hrms/payroll";

/**
 * One-off earnings and deductions for a month, brought across from the HRMS
 * app's payroll extras. Locked once that month's run is approved. Nobody
 * adjusts their own pay. A change to a draft month marks its run to be
 * generated again.
 */
export function Adjustments({
  periodKey,
  onPeriodChange,
  me,
}: {
  periodKey: string;
  /** Given, the month can be picked here; without it the month is fixed. */
  onPeriodChange?: (periodKey: string) => void;
  me: Id<"employees">;
}) {
  const data = useQuery(api.hrPayroll.adjustmentsForPeriod, { periodKey });
  const add = useMutation(api.hrPayroll.addAdjustment);
  const remove = useMutation(api.hrPayroll.removeAdjustment);
  const [employeeId, setEmployeeId] = useState("");
  const [kind, setKind] = useState<"earning" | "deduction">("earning");
  const [label, setLabel] = useState("");
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const locked = data?.locked === true;

  return (
    <Card id="adjustments">
      <CardHeader>
        <CardTitle>Adjustments for {periodLabel(periodKey)}</CardTitle>
        <CardDescription>
          {locked
            ? `This month's pay run is ${data?.runStatus}, so its adjustments are locked. Add new ones to a later month.`
            : "A bonus, arrears or a one-off deduction. Add them before you generate the month. If the run is already made, generate it again after."}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid items-start gap-6 lg:grid-cols-[1fr_300px]">
        <div className="space-y-3">
          {onPeriodChange && (
            <div className="max-w-48 space-y-2">
              <Label htmlFor="adjustment-month">Month</Label>
              <Input
                id="adjustment-month"
                type="month"
                value={periodKey}
                onChange={(e) => e.target.value && onPeriodChange(e.target.value)}
              />
            </div>
          )}
          {data === undefined ? (
            <Skeleton className="h-24 w-full" />
          ) : data.rows.length === 0 ? (
            <p className="py-4 text-sm text-muted-foreground">No adjustments for this month.</p>
          ) : (
            data.rows.map((row) => (
              <div key={row._id} className="flex items-start justify-between gap-3 rounded-lg border p-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium">
                    {row.employeeName}: {row.label}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {row.kind === "earning" ? "Earning" : "Deduction"}, {formatMoney(row.amount)}. Added by {row.createdByName}.
                  </p>
                  {row.note && <p className="mt-1 text-xs text-muted-foreground">{row.note}</p>}
                </div>
                {!locked && row.employeeId !== me && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Remove ${row.label} for ${row.employeeName}`}
                    disabled={removing === row._id}
                    onClick={async () => {
                      setRemoving(row._id);
                      await perform(() => remove({ id: row._id }), "Adjustment removed.");
                      setRemoving(null);
                    }}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                )}
              </div>
            ))
          )}
        </div>

        <form
          className="space-y-4 rounded-lg border p-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            const ok = await perform(
              () =>
                add({
                  employeeId: employeeId as Id<"employees">,
                  periodKey,
                  kind,
                  label: label.trim(),
                  amount: Number(amount),
                }),
              "Adjustment added.",
            );
            if (ok) {
              setLabel("");
              setAmount("");
            }
            setBusy(false);
          }}
        >
          <p className="text-sm font-medium">Add an adjustment</p>
          <div className="space-y-2">
            <Label htmlFor="adjustment-person">Person</Label>
            <PersonSelect id="adjustment-person" value={employeeId} onChange={setEmployeeId} exclude={me} />
          </div>
          <SelectField
            label="Kind"
            value={kind}
            onChange={(v) => setKind(v as typeof kind)}
            options={[
              { value: "earning", label: "Earning (bonus, arrears)" },
              { value: "deduction", label: "Deduction" },
            ]}
          />
          <div className="space-y-2">
            <Label htmlFor="adjustment-label">Label</Label>
            <Input id="adjustment-label" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Diwali bonus" required />
          </div>
          <div className="space-y-2">
            <Label htmlFor="adjustment-amount">Amount (₹)</Label>
            <Input
              id="adjustment-amount"
              type="number"
              min="0.01"
              step="0.01"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              required
            />
          </div>
          <Button type="submit" className="w-full" disabled={busy || locked || !employeeId}>
            Add adjustment
          </Button>
          {locked && <p className="text-xs text-muted-foreground">Locked: this month is {data?.runStatus}.</p>}
        </form>
      </CardContent>
    </Card>
  );
}
