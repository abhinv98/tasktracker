"use client";

import { useMutation, useQuery } from "convex/react";
import { Banknote, Loader2, Play } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { AppSelect } from "@/components/hrms/app-select";
import { EmptyState, PageHeader } from "@/components/hrms/page-header";
import { Adjustments } from "@/components/hrms/payroll/adjustments";
import { usePayrollPage } from "@/components/hrms/payroll/access";
import { PayPage, PayPageLoading } from "@/components/hrms/payroll/shared";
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
  DialogTrigger,
} from "@/components/hrms/ui/dialog";
import { Label } from "@/components/hrms/ui/label";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/hrms/ui/table";
import { api } from "@/convex/_generated/api";
import { monthLabel } from "@/lib/hrms/format";
import { formatMoney, periodLabel } from "@/lib/hrms/payroll";
import { errorText } from "@/lib/hrms/utils";

/** Pay runs, brought across from the HRMS app: generate a month, open it, and the month's adjustments. */
export default function PayRunsPage() {
  const access = usePayrollPage();
  const runs = useQuery(api.hrPayroll.listRuns, access ? {} : "skip");
  const upcoming = useQuery(api.hrPayroll.upcomingPeriod, access ? {} : "skip");
  const [period, setPeriod] = useState<string | null>(null);

  if (!access || upcoming === undefined) return <PayPageLoading />;

  return (
    <PayPage>
      <PageHeader
        description="Generate a month to make its draft payslips. A draft can be made again as often as needed. Another payroll person approves it, which locks it, and a super admin marks it paid."
        actions={<GenerateRunDialog defaultPeriod={upcoming} />}
      />

      {runs === undefined ? (
        <Skeleton className="h-48 w-full" />
      ) : runs.length === 0 ? (
        <EmptyState
          icon={<Banknote className="size-5" />}
          title="No pay runs yet"
          description={`Generate ${periodLabel(upcoming)} to make the first draft payslips.`}
        />
      ) : (
        <Card className="overflow-hidden py-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Month</TableHead>
                <TableHead className="text-right">People</TableHead>
                <TableHead className="text-right">Gross</TableHead>
                <TableHead className="text-right">Deductions</TableHead>
                <TableHead className="text-right">Net pay</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {runs.map((run) => (
                <TableRow key={run._id}>
                  <TableCell className="font-medium">
                    <Link href={`/hrms/payroll/runs/${run._id}`} className="underline-offset-4 hover:underline">
                      {monthLabel(run.year, run.month)}
                    </Link>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{run.employeeCount}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(run.totalGross)}</TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">{formatMoney(run.totalDeductions)}</TableCell>
                  <TableCell className="text-right font-medium tabular-nums">{formatMoney(run.totalNet)}</TableCell>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <StatusBadge status={run.status} />
                      {run.stale && <span className="text-xs text-warning-ink">Generate again</span>}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}

      <div className="mt-6">
        <Adjustments periodKey={period ?? upcoming} onPeriodChange={setPeriod} me={access.employeeId} />
      </div>
    </PayPage>
  );
}

function GenerateRunDialog({ defaultPeriod }: { defaultPeriod: string }) {
  const [open, setOpen] = useState(false);
  const [year, setYear] = useState(defaultPeriod.slice(0, 4));
  const [month, setMonth] = useState(String(Number(defaultPeriod.slice(5, 7))));
  const [running, setRunning] = useState(false);
  const generate = useMutation(api.hrPayroll.generateRun);
  const router = useRouter();

  const base = Number(defaultPeriod.slice(0, 4));
  const months = Array.from({ length: 12 }, (_, i) => ({
    value: String(i + 1),
    label: monthLabel(Number(year), i + 1).split(" ")[0],
  }));
  const years = [base + 1, base, base - 1].map((y) => ({ value: String(y), label: String(y) }));

  async function run() {
    setRunning(true);
    try {
      const runId = await generate({ year: Number(year), month: Number(month) });
      toast.success(`Draft payslips made for ${monthLabel(Number(year), Number(month))}.`);
      setOpen(false);
      router.push(`/hrms/payroll/runs/${runId}`);
    } catch (error) {
      toast.error(errorText(error, "The pay run could not be made."));
    } finally {
      setRunning(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <Button>
            <Play className="size-4" />
            Generate a month
          </Button>
        }
      />
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Generate a pay run</DialogTitle>
          <DialogDescription>
            Makes draft payslips for everyone with a salary, from their attendance, unpaid leave, adjustments, approved
            expense claims and loans. Doing it again for a draft month replaces its payslips.
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label htmlFor="run-month">Month</Label>
            <AppSelect id="run-month" value={month} onChange={setMonth} options={months} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="run-year">Year</Label>
            <AppSelect id="run-year" value={year} onChange={setYear} options={years} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button onClick={run} disabled={running}>
            {running && <Loader2 className="size-4 animate-spin" />}
            Generate
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
