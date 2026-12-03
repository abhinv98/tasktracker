"use client";

import { useMutation } from "convex/react";
import { Loader2 } from "lucide-react";
import { ReactElement, useState } from "react";

import { PersonSelect } from "@/components/hrms/payroll/shared";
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
import { perform, SelectField } from "@/components/hrms/workflows/shared";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { thisPeriod } from "@/lib/hrms/payroll";

/**
 * Ask for a loan or a salary advance (`me` absent), or set one up for someone
 * else (`me` given: the viewer is left out of the picker, since nobody sets up
 * their own). Either way a super admin approves it.
 */
export function LoanDialog({ trigger, me }: { trigger: ReactElement; me?: Id<"employees"> }) {
  const request = useMutation(api.hrLoans.request);
  const create = useMutation(api.hrLoans.create);
  const [open, setOpen] = useState(false);
  const [employeeId, setEmployeeId] = useState("");
  const [kind, setKind] = useState<"loan" | "advance">("advance");
  const [principal, setPrincipal] = useState("");
  const [instalment, setInstalment] = useState("");
  const [startPeriod, setStartPeriod] = useState(thisPeriod());
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const forSomeone = me !== undefined;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={trigger} />
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{forSomeone ? "Set up a loan or advance" : "Ask for a loan or advance"}</DialogTitle>
          <DialogDescription>
            A super admin approves it. Then the monthly amount comes off pay from the month you pick, until it is paid
            back. Whatever is left comes off the last month&apos;s pay if someone leaves.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            const fields = {
              kind,
              principal: Number(principal),
              instalment: Number(instalment),
              startPeriod,
              reason: reason.trim(),
            };
            const ok = await perform(
              () => (forSomeone ? create({ employeeId: employeeId as Id<"employees">, ...fields }) : request(fields)),
              "Sent to a super admin for approval.",
            );
            setBusy(false);
            if (ok) {
              setOpen(false);
              setPrincipal("");
              setInstalment("");
              setReason("");
            }
          }}
        >
          {forSomeone && (
            <div className="space-y-2">
              <Label htmlFor="loan-person">Person</Label>
              <PersonSelect id="loan-person" value={employeeId} onChange={setEmployeeId} exclude={me} />
            </div>
          )}
          <SelectField
            label="Kind"
            value={kind}
            onChange={(v) => setKind(v as typeof kind)}
            options={[
              { value: "advance", label: "Salary advance" },
              { value: "loan", label: "Loan" },
            ]}
          />
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="loan-amount">Amount (₹)</Label>
              <Input id="loan-amount" type="number" min="1" value={principal} onChange={(e) => setPrincipal(e.target.value)} required />
            </div>
            <div className="space-y-2">
              <Label htmlFor="loan-instalment">Paid back a month (₹)</Label>
              <Input
                id="loan-instalment"
                type="number"
                min="1"
                max={principal || undefined}
                value={instalment}
                onChange={(e) => setInstalment(e.target.value)}
                required
              />
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="loan-start">First month it comes off pay</Label>
            <Input id="loan-start" type="month" value={startPeriod} onChange={(e) => setStartPeriod(e.target.value)} required />
          </div>
          <div className="space-y-2">
            <Label htmlFor="loan-reason">What it is for</Label>
            <Textarea id="loan-reason" value={reason} onChange={(e) => setReason(e.target.value)} required />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || (forSomeone && !employeeId)}>
              {busy && <Loader2 className="size-4 animate-spin" />}
              Send for approval
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
