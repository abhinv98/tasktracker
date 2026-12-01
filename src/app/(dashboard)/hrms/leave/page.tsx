"use client";
import { useIntentParam } from "@/lib/hrms/url-state";

import { useMutation, useQuery } from "convex/react";
import { FunctionReturnType } from "convex/server";
import { CalendarPlus, Check, Loader2, Undo2, X } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { AppSelect } from "@/components/hrms/app-select";
import { EmptyState, PageHeader } from "@/components/hrms/page-header";
import { StatusBadge } from "@/components/hrms/status-badge";
import { Avatar, AvatarFallback } from "@/components/hrms/ui/avatar";
import { Button } from "@/components/hrms/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/hrms/ui/card";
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
import { Progress } from "@/components/hrms/ui/progress";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/hrms/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/hrms/ui/tabs";
import { Textarea } from "@/components/hrms/ui/textarea";
import { formatDate, initials, todayKey } from "@/lib/hrms/format";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";

import {
  CompOff,
  HolidayElections,
  LeaveCalendar,
} from "@/components/hrms/leaves/leave-extras";
import { SelectField } from "@/components/hrms/workflows/shared";
import { toastUndo } from "@/lib/hrms/toast-undo";

type MyRow = FunctionReturnType<typeof api.hrLeaves.myRequests>[number];
type TeamRow = FunctionReturnType<typeof api.hrLeaves.teamRequests>[number];

/** Where a pending request stands, in plain words. */
function stageLine(r: { stage: "manager" | "hr"; managerApprovedName: string | null }) {
  if (r.stage === "manager") return "With the reporting manager";
  return r.managerApprovedName
    ? `With HR, approved by ${r.managerApprovedName}`
    : "With HR";
}

export default function LeavesPage() {
  // Notices link here with ?tab=approvals or ?tab=compoff. The link picks the
  // tab when it arrives; after that the tab is the person's own choice.
  const urlTab = useSearchParams().get("tab");
  const [tab, setTab] = useState(urlTab ?? "mine");
  const [seenUrlTab, setSeenUrlTab] = useState(urlTab);
  if (urlTab !== seenUrlTab) {
    setSeenUrlTab(urlTab);
    if (urlTab) setTab(urlTab);
  }
  const viewer = useQuery(api.hrms.me);
  const balances = useQuery(api.hrLeaves.myBalances, {});
  const myRequests = useQuery(api.hrLeaves.myRequests);
  const teamRequests = useQuery(api.hrLeaves.teamRequests, {});

  const canApprove = !!viewer && viewer.role !== "employee";
  const pendingCount = teamRequests?.filter((r) => r.myTurn).length ?? 0;
  const shown = tab === "approvals" && !canApprove ? "mine" : tab;

  return (
    <div data-hrms="" className="p-4 sm:p-6 lg:p-8">
      <PageHeader
        description="Balances, requests and approvals."
        actions={<ApplyDialog />}
      />

      <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {balances === undefined
          ? Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-28" />
            ))
          : balances.map((balance) => (
              <Card key={balance.leaveTypeId}>
                <CardContent className="py-1">
                  <div className="flex items-baseline justify-between">
                    <span className="text-sm font-medium">{balance.name}</span>
                    <span className="text-xs text-muted-foreground">
                      {balance.paid ? "Paid" : "Unpaid"}
                    </span>
                  </div>
                  <div className="mt-2 flex items-baseline gap-1.5">
                    <span className="text-2xl font-semibold tabular-nums">
                      {balance.remaining}
                    </span>
                    <span className="text-sm text-muted-foreground">
                      of {balance.allocated} left
                    </span>
                  </div>
                  <Progress
                    className="mt-3"
                    value={
                      balance.allocated === 0
                        ? 0
                        : (balance.used / balance.allocated) * 100
                    }
                  />
                </CardContent>
              </Card>
            ))}
      </div>

      {/* Controlled: the pending count arrives after the first render, and an
          uncontrolled defaultValue can't change once mounted. */}
      <Tabs value={shown} onValueChange={(value) => setTab(String(value))}>
        <TabsList className="flex h-auto flex-wrap">
          <TabsTrigger value="mine">My requests</TabsTrigger>
          {canApprove && (
            <TabsTrigger value="approvals">
              Approvals{pendingCount > 0 ? ` (${pendingCount})` : ""}
            </TabsTrigger>
          )}
          <TabsTrigger value="calendar">Calendar</TabsTrigger>
          <TabsTrigger value="holidays">Holidays</TabsTrigger>
          <TabsTrigger value="compoff">Comp-off</TabsTrigger>
        </TabsList>

        <TabsContent value="mine" className="mt-6">
          <MyRequests requests={myRequests} />
        </TabsContent>

        {canApprove && (
          <TabsContent value="approvals" className="mt-6">
            <TeamRequests
              requests={teamRequests}
              isHR={viewer?.role === "hr" || viewer?.role === "admin"}
              myId={viewer?.employeeId ?? null}
            />
          </TabsContent>
        )}
        <TabsContent value="calendar" className="mt-6">
          <LeaveCalendar />
        </TabsContent>
        <TabsContent value="holidays" className="mt-6">
          <HolidayElections />
        </TabsContent>
        <TabsContent value="compoff" className="mt-6">
          <CompOff />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function ApplyDialog() {
  const [open, setOpen] = useState(false);
  useIntentParam("apply", () => setOpen(true));
  const [leaveTypeId, setLeaveTypeId] = useState("");
  const [startDate, setStartDate] = useState(todayKey());
  const [endDate, setEndDate] = useState(todayKey());
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);

  const types = useQuery(api.hrLeaves.listTypes);
  const apply = useMutation(api.hrLeaves.apply);
  const [halfDay, setHalfDay] = useState<"" | "first_half" | "second_half">("");
  const effectiveHalfDay = types?.find((t) => t._id === leaveTypeId)
    ?.allowHalfDay
    ? halfDay
    : "";
  const preview = useQuery(
    api.hrLeaves.previewRequest,
    leaveTypeId && startDate && endDate
      ? {
          leaveTypeId: leaveTypeId as Id<"hrLeaveTypes">,
          startDate,
          endDate: effectiveHalfDay ? startDate : endDate,
          halfDay: effectiveHalfDay || undefined,
        }
      : "skip",
  );

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!leaveTypeId) {
      toast.error("Pick a leave type.");
      return;
    }
    setSaving(true);
    try {
      await apply({
        leaveTypeId: leaveTypeId as Id<"hrLeaveTypes">,
        startDate,
        endDate: effectiveHalfDay ? startDate : endDate,
        halfDay: effectiveHalfDay || undefined,
        reason: reason.trim(),
      });
      toast.success("Request submitted for approval.");
      setOpen(false);
      setReason("");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Request failed.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <Button>
            <CalendarPlus className="size-4" />
            Apply for leave
          </Button>
        }
      />
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Apply for leave</DialogTitle>
          <DialogDescription>
            Weekends and company holidays are excluded automatically.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="leaveType">Leave type</Label>
            <AppSelect
              id="leaveType"
              value={leaveTypeId}
              onChange={setLeaveTypeId}
              placeholder="Choose a type"
              options={(types ?? []).map((t) => ({
                value: t._id,
                label: `${t.name} (${t.code})`,
              }))}
            />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="start">From</Label>
              <Input
                id="start"
                type="date"
                value={startDate}
                onChange={(e) => {
                  setStartDate(e.target.value);
                  if (e.target.value > endDate) setEndDate(e.target.value);
                }}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="end">To</Label>
              <Input
                id="end"
                type="date"
                value={endDate}
                min={startDate}
                onChange={(e) => setEndDate(e.target.value)}
                required
              />
            </div>
          </div>
          {types?.find((t) => t._id === leaveTypeId)?.allowHalfDay && (
            <SelectField
              label="Duration"
              value={halfDay}
              onChange={(v) => setHalfDay(v as typeof halfDay)}
              options={[
                { value: "", label: "Full day(s)" },
                { value: "first_half", label: "First half" },
                { value: "second_half", label: "Second half" },
              ]}
            />
          )}
          {preview && (
            <div className="rounded-md bg-muted/50 p-3 text-sm">
              <p className="font-medium">
                {preview.days} working days · {preview.after} left after this
              </p>
              {[...preview.errors, ...preview.warnings].map((w, i) => (
                <p className="mt-1 text-xs text-warning-ink" key={i}>
                  {w}
                </p>
              ))}
              {preview.teammates.length > 0 && (
                <p className="mt-2 text-xs text-muted-foreground">
                  {preview.teammates.map((t) => t.name).join(", ")} also have
                  leave in this period.
                </p>
              )}
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor="reason">Reason</Label>
            <Textarea
              id="reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="A short note for your reporting manager"
              required
            />
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={saving || !preview?.ok}>
              {saving && <Loader2 className="size-4 animate-spin" />}
              Submit
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function MyRequests({ requests }: { requests: MyRow[] | undefined }) {
  const cancel = useMutation(api.hrLeaves.cancel);

  if (requests === undefined) return <Skeleton className="h-64 w-full" />;
  if (requests.length === 0) {
    return (
      <EmptyState
        title="No leave requests yet"
        description="When you apply for time off it will show up here with its approval status."
      />
    );
  }

  return (
    <Card className="overflow-hidden py-0">
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Type</TableHead>
              <TableHead>Dates</TableHead>
              <TableHead className="text-right">Days</TableHead>
              <TableHead>Reason</TableHead>
              <TableHead>Status</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {requests.map((request) => (
              <TableRow key={request._id}>
                <TableCell className="font-medium">
                  {request.leaveTypeName}
                </TableCell>
                <TableCell className="text-sm whitespace-nowrap">
                  {formatDate(request.startDate)}
                  {request.startDate !== request.endDate &&
                    ` – ${formatDate(request.endDate)}`}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {request.days}
                </TableCell>
                <TableCell className="max-w-56 truncate text-sm text-muted-foreground">
                  {request.reason}
                </TableCell>
                <TableCell>
                  <StatusBadge status={request.status} />
                  {request.status === "pending" && (
                    <div className="mt-1 text-xs text-muted-foreground">
                      {stageLine(request)}
                    </div>
                  )}
                  {request.approverName && (
                    <div className="mt-1 text-xs text-muted-foreground">
                      by {request.approverName}
                    </div>
                  )}
                </TableCell>
                <TableCell className="text-right">
                  {(request.status === "pending" ||
                    request.status === "approved") && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={async () => {
                        try {
                          await cancel({ requestId: request._id });
                          toast.success("Request cancelled.");
                        } catch (error) {
                          toast.error(
                            error instanceof Error
                              ? error.message
                              : "Cancel failed.",
                          );
                        }
                      }}
                    >
                      Cancel
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </Card>
  );
}

function TeamRequests({
  requests,
  isHR,
  myId,
}: {
  requests: TeamRow[] | undefined;
  isHR: boolean;
  myId: string | null;
}) {
  const decide = useMutation(api.hrLeaves.decide);
  const undo = useMutation(api.hrLeaves.undoDecision);
  const approval = useQuery(api.hrLeaves.approval);
  const [busy, setBusy] = useState<string | null>(null);

  if (requests === undefined) return <Skeleton className="h-64 w-full" />;

  const pending = requests.filter((r) => r.status === "pending");
  const decided = requests.filter((r) => r.status !== "pending");
  const mine = pending.filter((r) => r.myTurn).length;

  async function handleDecide(request: TeamRow, approve: boolean) {
    setBusy(request._id);
    // A reporting manager's yes (not HR's) is final with one step and goes on
    // to HR with two. Until the setting has loaded, say only that it is approved.
    const managersYes = approve && !isHR && request.stage === "manager";
    const message = !approve
      ? "Leave rejected."
      : managersYes && approval === undefined
        ? "Approved."
        : managersYes && approval?.steps === 2
          ? "Sent to HR for the final approval."
          : request.viewerIsManager
            ? "Leave approved. HR and the super admins have been told."
            : "Leave approved.";
    try {
      await decide({ requestId: request._id, approve });
      toastUndo(message, () => undo({ requestId: request._id }));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Action failed.");
    } finally {
      setBusy(null);
    }
  }

  async function handleUndo(requestId: Id<"hrLeaveRequests">) {
    setBusy(requestId);
    try {
      await undo({ requestId });
      toast("Undone.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not undo.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Pending requests</CardTitle>
          <CardDescription>
            {pending.length === 0
              ? "Nothing is pending."
              : `${mine} waiting for you, ${pending.length - mine} with someone else`}
          </CardDescription>
        </CardHeader>
        {pending.length > 0 && (
          <CardContent className="space-y-3">
            {pending.map((request) => (
              <div
                key={request._id}
                className="flex flex-wrap items-center gap-4 rounded-lg border p-4"
              >
                <Avatar className="size-9">
                  <AvatarFallback className="text-xs">
                    {initials(request.employeeName)}
                  </AvatarFallback>
                </Avatar>
                <div className="min-w-48 flex-1">
                  <div className="text-sm font-medium">
                    {request.employeeName}
                  </div>
                  <div className="text-sm text-muted-foreground">
                    {request.leaveTypeName} · {formatDate(request.startDate)}
                    {request.startDate !== request.endDate &&
                      ` – ${formatDate(request.endDate)}`}{" "}
                    · {request.days} day{request.days === 1 ? "" : "s"}
                  </div>
                  <div className="mt-1 text-sm">{request.reason}</div>
                  <div className="mt-1 text-xs text-muted-foreground">
                    {stageLine(request)}
                  </div>
                </div>
                <div className="flex flex-col items-end gap-1.5">
                  <div className="flex gap-2">
                    {request.canUndo && (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy === request._id}
                        onClick={() => handleUndo(request._id)}
                      >
                        <Undo2 className="size-4" />
                        Undo
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!request.canDecide || busy === request._id}
                      onClick={() => handleDecide(request, false)}
                    >
                      <X className="size-4" />
                      Reject
                    </Button>
                    <Button
                      size="sm"
                      disabled={!request.canDecide || busy === request._id}
                      onClick={() => handleDecide(request, true)}
                    >
                      {busy === request._id ? (
                        <Loader2 className="size-4 animate-spin" />
                      ) : (
                        <Check className="size-4" />
                      )}
                      Approve
                    </Button>
                  </div>
                  {!request.canDecide && (
                    <p className="text-xs text-muted-foreground">
                      HR decides this now.
                    </p>
                  )}
                </div>
              </div>
            ))}
          </CardContent>
        )}
      </Card>

      {decided.length > 0 && (
        <Card className="overflow-hidden py-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Employee</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Dates</TableHead>
                  <TableHead className="text-right">Days</TableHead>
                  <TableHead>Outcome</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {decided.map((request) => (
                  <TableRow key={request._id}>
                    <TableCell className="font-medium">
                      {request.employeeName}
                    </TableCell>
                    <TableCell className="text-sm">
                      {request.leaveTypeName}
                    </TableCell>
                    <TableCell className="text-sm whitespace-nowrap">
                      {formatDate(request.startDate)}
                      {request.startDate !== request.endDate &&
                        ` – ${formatDate(request.endDate)}`}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {request.days}
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={request.status} />
                      {request.approverName && (
                        <div className="mt-1 text-xs text-muted-foreground">
                          by {request.approverName}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      {request.canUndo &&
                        (isHR || request.approverId === myId) && (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy === request._id}
                          onClick={() => handleUndo(request._id)}
                        >
                          <Undo2 className="size-4" />
                          Undo
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </Card>
      )}
    </div>
  );
}
