"use client";

import { useMutation, useQuery } from "convex/react";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import {
  LocationSettings,
  OfficesPanel,
  PhonesPanel,
} from "@/components/hrms/settings/attendance-location";
import { DepartmentsPanel } from "@/components/hrms/settings/departments-panel";
import { LeaveRules } from "@/components/hrms/settings/leave-rules";
import { ShiftSettings } from "@/components/hrms/settings/shift-settings";
import { AppSelect } from "@/components/hrms/app-select";
import { Button } from "@/components/hrms/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/hrms/ui/card";
import { Input } from "@/components/hrms/ui/input";
import { Label } from "@/components/hrms/ui/label";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import { Switch } from "@/components/hrms/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/hrms/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/hrms/ui/tabs";
import { perform } from "@/components/hrms/workflows/shared";
import { formatDate, todayKey } from "@/lib/hrms/format";
import { api } from "@/convex/_generated/api";
import { atLeast } from "@/convex/lib/hrmsRole";

/** HRMS settings: leave, holidays, shifts, attendance and departments. HR and super admins only; the server refuses everyone else too. */
export default function HrmsSettingsPage() {
  const me = useQuery(api.hrms.me);
  const router = useRouter();
  const allowed = !!me && atLeast(me.role, "hr");
  useEffect(() => {
    if (me && !allowed) router.replace("/hrms/me");
  }, [me, allowed, router]);
  if (!allowed) return null;

  return (
    <div data-hrms="" className="p-4 sm:p-6 lg:p-8">
      <Tabs defaultValue="leave">
        <TabsList className="flex h-auto flex-wrap">
          <TabsTrigger value="leave">Leave</TabsTrigger>
          <TabsTrigger value="holidays">Holidays</TabsTrigger>
          <TabsTrigger value="shifts">Shifts</TabsTrigger>
          <TabsTrigger value="attendance">Attendance</TabsTrigger>
          <TabsTrigger value="departments">Departments</TabsTrigger>
        </TabsList>
        <TabsContent value="leave" className="mt-6">
          <ApprovalSteps />
          <LeaveTypesPanel />
          <LeaveRules />
        </TabsContent>
        <TabsContent value="holidays" className="mt-6">
          <HolidaysPanel />
        </TabsContent>
        <TabsContent value="shifts" className="mt-6">
          <ShiftSettings />
        </TabsContent>
        <TabsContent value="attendance" className="mt-6">
          <AttendanceStart />
          <LocationSettings />
          <OfficesPanel />
          <PhonesPanel />
        </TabsContent>
        <TabsContent value="departments" className="mt-6">
          <DepartmentsPanel />
        </TabsContent>
      </Tabs>
    </div>
  );
}

/** Who has to say yes to a leave request. */
function ApprovalSteps() {
  const approval = useQuery(api.hrLeaves.approval);
  const setSteps = useMutation(api.hrLeaves.setApprovalSteps);
  return (
    <Card className="mb-6">
      <CardHeader>
        <CardTitle className="text-base">Who approves leave</CardTitle>
        <CardDescription>
          A request goes to the person&apos;s reporting manager first, or to HR
          when they have none. HR can always approve or reject at any step.
          Requests already waiting stay where they are.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {approval === undefined ? (
          <Skeleton className="h-8 w-72" />
        ) : (
          <AppSelect
            className="sm:w-72"
            value={approval.steps === 1 ? "1" : "2"}
            onChange={(v) =>
              void perform(
                () => setSteps({ steps: v === "1" ? 1 : 2 }),
                v === "1"
                  ? "The reporting manager's approval is now final."
                  : "Leave now needs the reporting manager, then HR.",
              )
            }
            options={[
              { value: "1", label: "Reporting manager approves, HR and super admins are told" },
              { value: "2", label: "Reporting manager, then HR approves" },
            ]}
          />
        )}
      </CardContent>
    </Card>
  );
}

/** The day attendance begins. Until it is set, nobody is marked absent and no reminders go out. */
function AttendanceStart() {
  const current = useQuery(api.hrAttendance.startDate);
  const save = useMutation(api.hrAttendance.setStartDate);
  const [date, setDate] = useState<string | null>(null);
  const value = date ?? current?.startsOn ?? "";
  return (
    <Card className="mb-6">
      <CardHeader>
        <CardTitle className="text-base">Attendance starts on</CardTitle>
        <CardDescription>
          From this day, anyone who has not checked in on a working day is
          marked absent that night, and a missing check-out gets a reminder.
          {current && !current.startsOn ? " Not set, so nobody is marked absent yet." : ""}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {current === undefined ? (
          <Skeleton className="h-8 w-72" />
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="date"
              aria-label="Attendance starts on"
              className="w-44"
              value={value}
              onChange={(e) => setDate(e.target.value)}
            />
            <Button
              size="sm"
              disabled={!value || value === current.startsOn}
              onClick={() =>
                void perform(() => save({ startsOn: value }), `Attendance starts on ${formatDate(value)}.`).then(() => setDate(null))
              }
            >
              Save
            </Button>
            {current.startsOn && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => void perform(() => save({ startsOn: null }), "Attendance is switched off.").then(() => setDate(null))}
              >
                Switch off
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function LeaveTypesPanel() {
  const types = useQuery(api.hrLeaves.listTypes);
  const create = useMutation(api.hrLeaves.createType);
  const archive = useMutation(api.hrLeaves.archiveType);

  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [quota, setQuota] = useState("12");
  const [paid, setPaid] = useState(true);
  const [saving, setSaving] = useState(false);

  async function handleCreate(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      await create({
        name: name.trim(),
        code: code.trim(),
        annualQuota: Number(quota) || 0,
        paid,
      });
      toast.success("Leave type added.");
      setName("");
      setCode("");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Create failed.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <Card className="lg:col-span-2">
        <CardHeader>
          <CardTitle className="text-base">Leave types</CardTitle>
          <CardDescription>
            Quotas apply per calendar year and seed each employee&apos;s
            balance.
          </CardDescription>
        </CardHeader>
        <CardContent className="px-0">
          {types === undefined ? (
            <Skeleton className="mx-6 h-40" />
          ) : types.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              No leave types yet. Add the first one.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Code</TableHead>
                  <TableHead className="text-right">Annual quota</TableHead>
                  <TableHead>Paid</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {types.map((type) => (
                  <TableRow key={type._id}>
                    <TableCell className="font-medium">{type.name}</TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground">
                      {type.code}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {type.annualQuota}
                    </TableCell>
                    <TableCell className="text-sm">
                      {type.paid ? "Paid" : "Unpaid"}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={async () => {
                          try {
                            await archive({ leaveTypeId: type._id });
                            toast.success("Leave type archived.");
                          } catch (error) {
                            toast.error(
                              error instanceof Error
                                ? error.message
                                : "Archive failed.",
                            );
                          }
                        }}
                      >
                        Archive
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Add a leave type</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleCreate} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="ltname">Name</Label>
              <Input
                id="ltname"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Maternity leave"
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="ltcode">Code</Label>
              <Input
                id="ltcode"
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                placeholder="ML"
                maxLength={6}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="ltquota">Annual quota (days)</Label>
              <Input
                id="ltquota"
                type="number"
                min={0}
                value={quota}
                onChange={(e) => setQuota(e.target.value)}
              />
            </div>
            <div className="flex items-center gap-3">
              <Switch
                id="ltpaid"
                checked={paid}
                onCheckedChange={(checked) => setPaid(Boolean(checked))}
              />
              <Label htmlFor="ltpaid" className="font-normal">
                Paid leave
              </Label>
            </div>
            <Button type="submit" disabled={saving} className="w-full">
              {saving ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Plus className="size-4" />
              )}
              Add
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

function HolidaysPanel() {
  // This India year and the next, so next year's calendar can be set up in December.
  const year = Number(todayKey().slice(0, 4));
  const add = useMutation(api.hrLeaves.addHoliday);

  const [name, setName] = useState("");
  const [date, setDate] = useState(todayKey());
  const [optional, setOptional] = useState(false);
  const [saving, setSaving] = useState(false);

  async function handleAdd(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      await add({ name: name.trim(), date, optional });
      toast.success("Holiday added.");
      setName("");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not add.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <Card className="lg:col-span-2">
        <CardHeader>
          <CardTitle className="text-base">Holiday calendar</CardTitle>
          <CardDescription>
            Holidays are excluded from absence marking on the attendance grid.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6 px-0">
          <HolidayYear year={year} />
          <HolidayYear year={year + 1} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Add a holiday</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleAdd} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="hname">Name</Label>
              <Input
                id="hname"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Diwali"
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="hdate">Date</Label>
              <Input
                id="hdate"
                type="date"
                // Only the two years listed alongside, so a holiday never lands out of sight.
                min={`${year}-01-01`}
                max={`${year + 1}-12-31`}
                value={date}
                onChange={(e) => setDate(e.target.value)}
                required
              />
            </div>
            <div className="flex items-center gap-3">
              <Switch
                id="hoptional"
                checked={optional}
                onCheckedChange={(checked) => setOptional(Boolean(checked))}
              />
              <Label htmlFor="hoptional" className="font-normal">
                Optional holiday
              </Label>
            </div>
            <Button type="submit" disabled={saving} className="w-full">
              {saving ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Plus className="size-4" />
              )}
              Add
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

/** One year's holidays, with a way to remove each. */
function HolidayYear({ year }: { year: number }) {
  const holidays = useQuery(api.hrLeaves.listHolidays, { year });
  const remove = useMutation(api.hrLeaves.removeHoliday);
  return (
    <section>
      <h3 className="px-6 pb-2 text-sm font-medium">{year}</h3>
      {holidays === undefined ? (
        <Skeleton className="mx-6 h-24" />
      ) : holidays.length === 0 ? (
        <p className="px-6 text-sm text-muted-foreground">
          No holidays set for {year} yet.
        </p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Holiday</TableHead>
              <TableHead>Date</TableHead>
              <TableHead>Type</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {holidays.map((holiday) => (
              <TableRow key={holiday._id}>
                <TableCell className="font-medium">{holiday.name}</TableCell>
                <TableCell className="text-sm">
                  {formatDate(holiday.date)}
                </TableCell>
                <TableCell className="text-sm text-muted-foreground">
                  {holiday.optional ? "Optional" : "Public"}
                </TableCell>
                <TableCell className="text-right">
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Remove ${holiday.name}`}
                    onClick={() =>
                      void perform(
                        () => remove({ holidayId: holiday._id }),
                        "Holiday removed.",
                      )
                    }
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}
