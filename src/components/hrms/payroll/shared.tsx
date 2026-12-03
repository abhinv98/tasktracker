"use client";

import { useQuery } from "convex/react";
import { Download, Loader2 } from "lucide-react";
import { ReactNode, useState } from "react";

import { AppSelect } from "@/components/hrms/app-select";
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
import { Label } from "@/components/hrms/ui/label";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/hrms/ui/table";
import { Textarea } from "@/components/hrms/ui/textarea";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { downloadCsv } from "@/lib/hrms/csv";
import { cn } from "@/lib/hrms/utils";

type Cell = string | number;

/** The wrapper every pay screen sits in: the HRMS look and its padding. */
export function PayPage({ children }: { children: ReactNode }) {
  return (
    <div data-hrms="" className="p-4 sm:p-6 lg:p-8">
      {children}
    </div>
  );
}

export function PayPageLoading() {
  return (
    <PayPage>
      <Skeleton className="mb-5 h-8 w-72" />
      <Skeleton className="h-80 w-full rounded-xl" />
    </PayPage>
  );
}

/** A number in a report cell: Indian digit grouping, and paise as two digits when there are any (2,350.50, not 2,350.5). */
export const showNumber = (n: number) =>
  n.toLocaleString("en-IN", { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 });

/**
 * A report from the server (header, rows, totals) as a table with Download
 * CSV. Text reads left, numbers right. The CSV is exactly what the server sent.
 */
export function ReportTable({
  title,
  description,
  report,
  empty,
}: {
  title: string;
  description?: ReactNode;
  report: { filename: string; header: string[]; rows: Cell[][]; totals?: Cell[] } | undefined;
  empty: string;
}) {
  const numeric = report?.header.map((_, i) => report.rows.some((row) => typeof row[i] === "number")) ?? [];
  const cell = (value: Cell, i: number) =>
    typeof value === "number" ? showNumber(value) : value === "" ? (numeric[i] ? "" : "-") : value;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
        <CardAction>
          <Button
            variant="outline"
            size="sm"
            disabled={!report || report.rows.length === 0}
            onClick={() =>
              report && downloadCsv(report.filename, report.header, report.totals ? [...report.rows, report.totals] : report.rows)
            }
          >
            <Download aria-hidden />
            Download CSV
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        {report === undefined ? (
          <Skeleton className="h-40 w-full" />
        ) : report.rows.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{empty}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                {report.header.map((column, i) => (
                  <TableHead key={`${column}-${i}`} className={cn(numeric[i] && "text-right")}>
                    {column}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {report.rows.map((row, r) => (
                <TableRow key={r}>
                  {row.map((value, i) => (
                    <TableCell key={i} className={cn(numeric[i] && "text-right tabular-nums")}>
                      {cell(value, i)}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
            {report.totals && (
              <TableFooter>
                <TableRow>
                  {report.totals.map((value, i) => (
                    <TableCell key={i} className={cn(numeric[i] && "text-right tabular-nums")}>
                      {typeof value === "number" ? showNumber(value) : value}
                    </TableCell>
                  ))}
                </TableRow>
              </TableFooter>
            )}
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

/** Pick a staff member. `exclude` leaves someone out, usually the viewer, whose own pay they cannot set. */
export function PersonSelect({
  id,
  value,
  onChange,
  exclude,
  placeholder = "Choose a person",
  className,
}: {
  id?: string;
  value: string;
  onChange: (id: Id<"employees">) => void;
  exclude?: Id<"employees">;
  placeholder?: string;
  className?: string;
}) {
  const people = useQuery(api.hrEmployees.options);
  return (
    <AppSelect
      id={id}
      className={className}
      value={value}
      onChange={(v) => onChange(v as Id<"employees">)}
      placeholder={people === undefined ? "Loading..." : placeholder}
      options={(people ?? [])
        .filter((p) => p._id !== exclude)
        .map((p) => ({ value: p._id, label: p.designation ? `${p.name}, ${p.designation}` : p.name }))}
    />
  );
}

/**
 * Ask for a short note before a refusal: the server wants one so the person
 * knows why. `onConfirm` returns true when it went through.
 */
export function NoteDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  onConfirm,
  required = true,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
  onConfirm: (note: string) => Promise<boolean>;
  required?: boolean;
}) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) setNote("");
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            const ok = await onConfirm(note.trim());
            setBusy(false);
            if (ok) {
              setNote("");
              onOpenChange(false);
            }
          }}
        >
          <div className="space-y-2">
            <Label htmlFor="decision-note">Note{required ? "" : " (optional)"}</Label>
            <Textarea
              id="decision-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              required={required}
              placeholder="A short reason"
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || (required && !note.trim())}>
              {busy && <Loader2 className="size-4 animate-spin" />}
              {confirmLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A plain label and value pair for detail cards. */
export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-sm font-medium">{children}</dd>
    </div>
  );
}
