"use client";

import { useMutation, useQuery } from "convex/react";
import { FunctionReturnType } from "convex/server";
import { Loader2, Pencil, Plus } from "lucide-react";
import { ReactNode, useState } from "react";

import { PageHeader } from "@/components/hrms/page-header";
import { usePayrollPage } from "@/components/hrms/payroll/access";
import { PayPage, PayPageLoading } from "@/components/hrms/payroll/shared";
import { Button } from "@/components/hrms/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/hrms/ui/card";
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
import { Switch } from "@/components/hrms/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/hrms/ui/table";
import { Textarea } from "@/components/hrms/ui/textarea";
import { ActionButton, perform } from "@/components/hrms/workflows/shared";
import { api } from "@/convex/_generated/api";
import { Doc } from "@/convex/_generated/dataModel";
import { formatMoney } from "@/lib/hrms/payroll";

type Settings = FunctionReturnType<typeof api.hrPayroll.settings>;
type Basis = Settings["payDaysBasis"];

const BASES: { value: Basis; label: string; line: string }[] = [
  { value: "calendar", label: "Actual days in the month", line: "A 30-day month pays over 30 days, a 31-day month over 31." },
  { value: "working", label: "Working days", line: "The days of the person's shift in the month, less holidays." },
  { value: "fixed26", label: "Fixed 26 days", line: "Every month counts as 26 days. Sundays do not count." },
  { value: "fixed30", label: "Fixed 30 days", line: "Every month counts as 30 days." },
];

const TEXT = ["legalName", "address", "pan", "tan", "pfNumber", "esiNumber", "ptNumber", "payslipFooter"] as const;
const NUMBERS = ["payDay", "pfRate", "pfWageCeiling", "esiEmployeeRate", "esiEmployerRate", "esiCeiling"] as const;
const DATES = ["declarationOpensOn", "declarationClosesOn", "proofOpensOn", "proofClosesOn"] as const;
type SwitchKey = "pfEnabled" | "esiEnabled" | "ptEnabled" | "tdsFromDeclarations";

type Form = Record<(typeof TEXT)[number] | (typeof NUMBERS)[number] | (typeof DATES)[number], string> &
  Record<SwitchKey, boolean> & { payDaysBasis: Basis };

function toForm(s: Settings): Form {
  const text = (v: string | number | undefined) => (v === undefined ? "" : String(v));
  return {
    ...(Object.fromEntries([...TEXT, ...NUMBERS, ...DATES].map((k) => [k, text(s[k])])) as Record<string, string>),
    pfEnabled: s.pfEnabled,
    esiEnabled: s.esiEnabled,
    ptEnabled: s.ptEnabled,
    tdsFromDeclarations: s.tdsFromDeclarations,
    payDaysBasis: s.payDaysBasis,
  } as Form;
}

export default function PayrollSettingsPage() {
  const access = usePayrollPage();
  const settings = useQuery(api.hrPayroll.settings, access ? {} : "skip");
  if (!access || settings === undefined) return <PayPageLoading />;
  return (
    <PayPage>
      <PageHeader
        description={
          access.settings
            ? "How pay is worked out. The whole form is saved at once. Changes apply to runs generated after you save."
            : "How pay is worked out. Super admins and HR change these; you can see them."
        }
      />
      <SettingsForm key={JSON.stringify(settings)} settings={settings} canSave={access.settings} />
      <Templates canEdit={access.settings} />
    </PayPage>
  );
}

function SettingsForm({ settings, canSave }: { settings: Settings; canSave: boolean }) {
  const save = useMutation(api.hrPayroll.saveSettings);
  const [form, setForm] = useState(() => toForm(settings));
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((prev) => ({ ...prev, [key]: value }));

  const text = (key: (typeof TEXT)[number] | (typeof NUMBERS)[number] | (typeof DATES)[number], label: string, props: React.ComponentProps<"input"> = {}) => (
    <div className="space-y-2">
      <Label htmlFor={`ps-${key}`}>{label}</Label>
      <Input id={`ps-${key}`} value={form[key]} onChange={(e) => set(key, e.target.value)} {...props} />
    </div>
  );
  const toggle = (key: SwitchKey, label: string) => (
    <div className="flex items-center gap-3">
      <Switch id={`ps-${key}`} checked={form[key]} onCheckedChange={(v) => set(key, Boolean(v))} disabled={!canSave} />
      <Label htmlFor={`ps-${key}`} className="font-normal">
        {label}
      </Label>
    </div>
  );

  return (
    <form
      className="space-y-6"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const number = (v: string) => (v.trim() === "" ? undefined : Number(v));
        const words = Object.fromEntries(TEXT.map((k) => [k, form[k].trim() || undefined]));
        const dates = Object.fromEntries(DATES.map((k) => [k, form[k] || undefined]));
        const numbers = Object.fromEntries(NUMBERS.map((k) => [k, number(form[k])]));
        await perform(
          () =>
            save({
              ...words,
              ...dates,
              ...numbers,
              payDaysBasis: form.payDaysBasis,
              pfEnabled: form.pfEnabled,
              esiEnabled: form.esiEnabled,
              ptEnabled: form.ptEnabled,
              tdsFromDeclarations: form.tdsFromDeclarations,
            }),
          "Payroll settings saved.",
        );
        setBusy(false);
      }}
    >
      <fieldset disabled={!canSave || busy} className="space-y-6">
        <Section title="Organisation" description="Shown at the top of every payslip.">
          <div className="grid gap-4 sm:grid-cols-2">
            {text("legalName", "Legal name")}
            {text("pan", "PAN")}
            {text("tan", "TAN")}
            {text("pfNumber", "PF registration number")}
            {text("esiNumber", "ESI registration number")}
            {text("ptNumber", "Professional tax number")}
          </div>
          <div className="mt-4 space-y-2">
            <Label htmlFor="ps-address">Address</Label>
            <Textarea id="ps-address" value={form.address} onChange={(e) => set("address", e.target.value)} />
          </div>
        </Section>

        <Section title="Pay day and pay per day" description="When salaries go out, and how a part month or a day off without pay is counted.">
          <div className="max-w-48">{text("payDay", "Pay day (day of the month)", { type: "number", min: 1, max: 31, placeholder: "Not set" })}</div>
          <p className="mt-1 text-xs text-muted-foreground">In a shorter month, pay goes out on its last day.</p>
          <div role="radiogroup" aria-label="Pay per day" className="mt-4 grid gap-2 sm:grid-cols-2">
            {BASES.map((b) => (
              <label
                key={b.value}
                className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 has-checked:border-[var(--border-strong)] has-checked:bg-muted/50"
              >
                <input
                  type="radio"
                  name="payDaysBasis"
                  className="mt-0.5"
                  checked={form.payDaysBasis === b.value}
                  onChange={() => set("payDaysBasis", b.value)}
                />
                <span>
                  <span className="block text-sm font-medium">{b.label}</span>
                  <span className="block text-xs text-muted-foreground">{b.line}</span>
                </span>
              </label>
            ))}
          </div>
        </Section>

        <Section title="Statutory deductions" description="Rates are percentages. The employer's share is shown on the payslip but not taken from pay.">
          <div className="space-y-5">
            <div className="space-y-3">
              {toggle("pfEnabled", "Provident fund (PF)")}
              {form.pfEnabled && (
                <div className="grid gap-4 sm:grid-cols-2">
                  {text("pfRate", "PF rate on basic (%)", { type: "number", min: 0, max: 100, step: "0.01" })}
                  {text("pfWageCeiling", "PF counts basic up to (₹ a month)", { type: "number", min: 0 })}
                </div>
              )}
            </div>
            <div className="space-y-3">
              {toggle("esiEnabled", "ESI")}
              {form.esiEnabled && (
                <div className="grid gap-4 sm:grid-cols-3">
                  {text("esiEmployeeRate", "Employee rate (%)", { type: "number", min: 0, max: 100, step: "0.01" })}
                  {text("esiEmployerRate", "Employer rate (%)", { type: "number", min: 0, max: 100, step: "0.01" })}
                  {text("esiCeiling", "Applies up to gross of (₹ a month)", { type: "number", min: 0 })}
                </div>
              )}
            </div>
            {toggle("ptEnabled", "Professional tax (the amount is on each person's salary)")}
            {toggle("tdsFromDeclarations", "Work out TDS from verified investment declarations")}
          </div>
        </Section>

        <Section title="Investment declarations" description="Leave both dates empty to keep a window always open.">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {text("declarationOpensOn", "Declarations open", { type: "date" })}
            {text("declarationClosesOn", "Declarations close", { type: "date" })}
            {text("proofOpensOn", "Proofs open", { type: "date" })}
            {text("proofClosesOn", "Proofs close", { type: "date" })}
          </div>
        </Section>

        <Section title="Payslip footer" description="A line at the bottom of every payslip.">
          <Textarea
            aria-label="Payslip footer"
            value={form.payslipFooter}
            onChange={(e) => set("payslipFooter", e.target.value)}
            placeholder="This is a computer generated payslip and needs no signature."
          />
        </Section>
      </fieldset>
      {canSave && (
        <Button type="submit" disabled={busy}>
          {busy && <Loader2 className="size-4 animate-spin" />}
          Save settings
        </Button>
      )}
    </form>
  );
}

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

type Template = Doc<"hrSalaryTemplates">;

/** How a yearly CTC is split into parts when a salary is given. */
function Templates({ canEdit }: { canEdit: boolean }) {
  const templates = useQuery(api.hrPayroll.listTemplates);
  const archive = useMutation(api.hrPayroll.archiveTemplate);
  const [editing, setEditing] = useState<Template | "new" | null>(null);
  return (
    <Card className="mt-6">
      <CardHeader>
        <CardTitle>Salary templates</CardTitle>
        <CardDescription>
          How a yearly CTC is split. Basic is a share of the month, HRA a share of basic, conveyance up to a cap, and the rest
          is special allowance. Without a template the split is basic 40%, HRA 50% of basic, conveyance up to ₹1,600.
        </CardDescription>
        {canEdit && (
          <CardAction>
            <Button size="sm" variant="outline" onClick={() => setEditing("new")}>
              <Plus className="size-4" />
              New template
            </Button>
          </CardAction>
        )}
      </CardHeader>
      <CardContent>
        {templates === undefined ? (
          <Skeleton className="h-24 w-full" />
        ) : templates.length === 0 ? (
          <p className="py-4 text-sm text-muted-foreground">No templates yet.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead className="text-right">Basic (% of month)</TableHead>
                <TableHead className="text-right">HRA (% of basic)</TableHead>
                <TableHead className="text-right">Conveyance cap</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {templates.map((t) => (
                <TableRow key={t._id}>
                  <TableCell className="font-medium">{t.name}</TableCell>
                  <TableCell className="text-right tabular-nums">{t.basicPercent}%</TableCell>
                  <TableCell className="text-right tabular-nums">{t.hraPercent}%</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(t.conveyanceCap)}</TableCell>
                  <TableCell className="text-right">
                    {canEdit && (
                      <div className="flex justify-end gap-1">
                        <Button size="sm" variant="ghost" onClick={() => setEditing(t)}>
                          <Pencil className="size-3.5" />
                          Edit
                        </Button>
                        <ActionButton variant="ghost" action={() => archive({ id: t._id })} message="Template archived.">
                          Archive
                        </ActionButton>
                      </div>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
      {editing !== null && <TemplateDialog template={editing === "new" ? null : editing} onDone={() => setEditing(null)} />}
    </Card>
  );
}

function TemplateDialog({ template, onDone }: { template: Template | null; onDone: () => void }) {
  const create = useMutation(api.hrPayroll.createTemplate);
  const update = useMutation(api.hrPayroll.updateTemplate);
  const [name, setName] = useState(template?.name ?? "");
  const [basic, setBasic] = useState(String(template?.basicPercent ?? 40));
  const [hra, setHra] = useState(String(template?.hraPercent ?? 50));
  const [cap, setCap] = useState(String(template?.conveyanceCap ?? 1600));
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open onOpenChange={(open) => !open && onDone()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{template ? `Edit ${template.name}` : "New salary template"}</DialogTitle>
          <DialogDescription>Salaries already given keep their parts. A template only shapes new ones.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            const fields = { name: name.trim(), basicPercent: Number(basic), hraPercent: Number(hra), conveyanceCap: Number(cap) };
            const ok = await perform(
              () => (template ? update({ id: template._id, ...fields }) : create(fields)),
              template ? "Template saved." : "Template added.",
            );
            setBusy(false);
            if (ok) onDone();
          }}
        >
          <div className="space-y-2">
            <Label htmlFor="tpl-name">Name</Label>
            <Input id="tpl-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Senior staff" required />
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div className="space-y-2">
              <Label htmlFor="tpl-basic">Basic %</Label>
              <Input id="tpl-basic" type="number" min={0} max={100} step="0.01" value={basic} onChange={(e) => setBasic(e.target.value)} required />
            </div>
            <div className="space-y-2">
              <Label htmlFor="tpl-hra">HRA %</Label>
              <Input id="tpl-hra" type="number" min={0} max={100} step="0.01" value={hra} onChange={(e) => setHra(e.target.value)} required />
            </div>
            <div className="space-y-2">
              <Label htmlFor="tpl-cap">Conveyance ₹</Label>
              <Input id="tpl-cap" type="number" min={0} value={cap} onChange={(e) => setCap(e.target.value)} required />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onDone}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy && <Loader2 className="size-4 animate-spin" />}
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
