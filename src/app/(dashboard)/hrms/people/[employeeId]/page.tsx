"use client";

import { useMutation, useQuery } from "convex/react";
import { ArrowLeft, ChevronDown } from "lucide-react";
import Link from "next/link";
import { use, useState } from "react";

import { AttendanceMonth } from "@/components/hrms/attendance/attendance-month";
import { ChecklistPanel } from "@/components/hrms/checklists/checklist-panel";
import { CopyButton } from "@/components/hrms/copy-button";
import { DocumentVault } from "@/components/hrms/documents/document-vault";
import {
  MarkExitDialog,
  ReinstateDialog,
} from "@/components/hrms/employees/exit-dialog";
import {
  Employee,
  PersonalCard,
  WorkCard,
} from "@/components/hrms/employees/profile-cards";
import { StatusPicker } from "@/components/hrms/employees/status-picker";
import { usePayAccess } from "@/components/hrms/payroll/access";
import { ShiftPicker } from "@/components/hrms/settings/shift-settings";
import { StatusBadge } from "@/components/hrms/status-badge";
import { Toolbox } from "@/components/hrms/toolbox";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@/components/hrms/ui/avatar";
import { Button } from "@/components/hrms/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/hrms/ui/card";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/hrms/ui/tabs";
import { perform } from "@/components/hrms/workflows/shared";
import { isLeaving } from "@/lib/hrms/employee-options";
import { formatDate, initials, titleCase } from "@/lib/hrms/format";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { atLeast } from "@/convex/lib/hrmsRole";

/**
 * One person's profile. The server decides what this viewer sees: HR and the
 * person see everything, a reporting manager their report's work details,
 * other staff the directory basics. HR and super admins can also open someone
 * who has left.
 */
export default function EmployeeDetailPage({
  params,
}: {
  params: Promise<{ employeeId: string }>;
}) {
  const { employeeId } = use(params);
  const id = employeeId as Id<"employees">;

  const employee = useQuery(api.hrEmployees.get, { employeeId: id });
  const me = useQuery(api.hrms.me);

  if (employee === undefined || !me) {
    return (
      <div data-hrms="" className="p-4 sm:p-6 lg:p-8">
        <Skeleton className="h-96 w-full rounded-xl" />
      </div>
    );
  }
  if (employee === null) {
    return (
      <div data-hrms="" className="p-4 sm:p-6 lg:p-8">
        <BackLink />
        <p className="py-16 text-center text-sm text-muted-foreground">
          This person is not on staff any more, or the link is wrong.
        </p>
      </div>
    );
  }
  return (
    <Profile
      employee={employee}
      viewer={{ role: me.role, employeeId: me.employeeId }}
    />
  );
}

function BackLink({ former = false }: { former?: boolean }) {
  return (
    <Button
      variant="ghost"
      size="sm"
      className="mb-4 -ml-2"
      nativeButton={false}
      render={<Link href={former ? "/hrms/former" : "/hrms/people"} />}
    >
      <ArrowLeft className="size-4" aria-hidden />
      {former ? "Ex-employees" : "People"}
    </Button>
  );
}

function Profile({
  employee,
  viewer,
}: {
  employee: Employee;
  viewer: {
    role: "admin" | "hr" | "manager" | "employee";
    employeeId: Id<"employees"> | null;
  };
}) {
  const id = employee._id;
  const update = useMutation(api.hrEmployees.update);
  const [exitOpen, setExitOpen] = useState(false);
  const [reinstating, setReinstating] = useState(false);
  // Payroll people go from someone's profile to their pay.
  const pay = usePayAccess();
  const showPay = !!pay?.payroll && !employee.isSelf && !employee.hasLeft;

  const isHr = atLeast(viewer.role, "hr");
  // HR and above, and the person, see the whole record.
  const full = isHr || employee.isSelf;
  // Attendance and checklists also open to the person's reporting manager.
  const seesRecords =
    full || (!!viewer.employeeId && employee.managerId === viewer.employeeId);
  const leaving = isLeaving(employee.status);
  const gone =
    employee.hasLeft ||
    employee.status === "resigned" ||
    employee.status === "terminated";

  // Whether this viewer may reinstate someone who has left comes from the
  // ex-employee list, which asks the same rule the server enforces.
  const former = useQuery(
    api.hrEmployees.former,
    isHr && employee.hasLeft ? {} : "skip",
  );
  // Mark exit and Reinstate: HR and above, never on your own record.
  const managesExit = employee.hasLeft
    ? former?.find((p) => p._id === id)?.canReinstate === true
    : employee.canEdit && !employee.isSelf;

  const facts = [
    employee.designation,
    employee.departmentName,
    employee.joiningDate ? `joined ${formatDate(employee.joiningDate)}` : null,
  ].filter(Boolean);

  return (
    <div data-hrms="" className="p-4 sm:p-6 lg:p-8">
      <BackLink former={employee.hasLeft} />

      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-center gap-4">
          <Avatar className="size-14">
            {employee.avatarUrl && (
              <AvatarImage src={employee.avatarUrl} alt="" />
            )}
            <AvatarFallback className="text-base">
              {initials(employee.name)}
            </AvatarFallback>
          </Avatar>
          <div className="min-w-0">
            <h2 className="text-lg font-semibold tracking-tight">
              {employee.name}
              {employee.isSelf && (
                <span className="ml-2 rounded bg-muted px-1.5 py-px align-middle text-[10px] font-medium text-muted-foreground">
                  You
                </span>
              )}
            </h2>
            {facts.length > 0 && (
              <p className="text-sm text-muted-foreground">
                {facts.join(", ")}
              </p>
            )}
            {employee.email && (
              <p className="flex items-center gap-1 text-sm text-muted-foreground">
                <span className="truncate">{employee.email}</span>
                <CopyButton value={employee.email} label="email" />
              </p>
            )}
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {employee.status &&
                (employee.canEdit && !leaving ? (
                  <Toolbox
                    title="Employment status"
                    width="w-60"
                    nativeButton
                    trigger={
                      <button
                        type="button"
                        className="inline-flex items-center gap-0.5 rounded-full outline-none"
                        title="Change status"
                      >
                        <StatusBadge status={employee.status} />
                        <ChevronDown
                          className="size-3 text-muted-foreground"
                          aria-hidden
                        />
                      </button>
                    }
                  >
                    <StatusPicker
                      current={employee.status}
                      onPick={(status) =>
                        void perform(
                          () => update({ employeeId: id, patch: { status } }),
                          `Status set to ${titleCase(status).toLowerCase()}.`,
                        )
                      }
                    />
                  </Toolbox>
                ) : (
                  <StatusBadge status={employee.status} />
                ))}
              {employee.employeeCode && (
                <span className="rounded bg-muted px-2 py-0.5 font-mono text-xs text-muted-foreground">
                  {employee.employeeCode}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          {showPay && (
            <Button
              variant="outline"
              nativeButton={false}
              render={<Link href={`/hrms/payroll/employees?person=${id}`} />}
            >
              Pay
            </Button>
          )}
          {managesExit && !leaving && (
            <Button variant="outline" onClick={() => setExitOpen(true)}>
              Mark exit
            </Button>
          )}
        </div>
      </div>

      {leaving && employee.exitDate && (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-warning-surface px-4 py-3 ring-1 ring-border">
          <p className="text-sm">
            {gone
              ? `Left on ${formatDate(employee.exitDate)}, ${titleCase(employee.status ?? "resigned").toLowerCase()}. ${
                  employee.loginOff
                    ? "The login is switched off."
                    : "The login is switched off tonight."
                }`
              : `On notice period. Last working day ${formatDate(employee.exitDate)}. The login stays on until then.`}
          </p>
          {managesExit && (
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => setExitOpen(true)}
              >
                Change exit details
              </Button>
              <Button size="sm" onClick={() => setReinstating(true)}>
                Reinstate
              </Button>
            </div>
          )}
        </div>
      )}

      {managesExit && (
        <>
          {/* Keyed so the form starts from what is on file each time it opens. */}
          <MarkExitDialog
            key={`${exitOpen}-${employee.status}-${employee.exitDate}`}
            person={employee}
            open={exitOpen}
            onOpenChange={setExitOpen}
          />
          <ReinstateDialog
            person={reinstating ? { _id: id, name: employee.name } : null}
            onClose={() => setReinstating(false)}
          />
        </>
      )}

      <Tabs defaultValue="profile">
        <TabsList className="flex h-auto flex-wrap">
          <TabsTrigger value="profile">Profile</TabsTrigger>
          {seesRecords && (
            <TabsTrigger value="attendance">Attendance</TabsTrigger>
          )}
          {full && <TabsTrigger value="documents">Documents</TabsTrigger>}
          {seesRecords && (
            <TabsTrigger value="checklists">Checklists</TabsTrigger>
          )}
        </TabsList>

        <TabsContent value="profile" className="mt-6">
          {employee.canEdit && (
            <div className="mb-4 max-w-sm">
              <ShiftPicker employeeId={id} current={employee.shiftId} />
            </div>
          )}
          <div className="grid gap-6 lg:grid-cols-2">
            <WorkCard employee={employee} full={full} />
            {full && <PersonalCard employee={employee} />}

            {employee.reports.length > 0 && (
              <Card className="lg:col-span-2">
                <CardHeader>
                  <CardTitle>Reports to {employee.name}</CardTitle>
                  <CardDescription>
                    {employee.reports.length}{" "}
                    {employee.reports.length === 1 ? "person" : "people"}
                  </CardDescription>
                </CardHeader>
                <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {employee.reports.map((report) => (
                    <Link
                      key={report._id}
                      href={`/hrms/people/${report._id}`}
                      className="flex items-center gap-3 rounded-lg border p-3 transition-colors hover:bg-accent"
                    >
                      <Avatar className="size-8">
                        <AvatarFallback className="text-[11px]">
                          {initials(report.name)}
                        </AvatarFallback>
                      </Avatar>
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium">
                          {report.name}
                        </div>
                        <div className="truncate text-xs text-muted-foreground">
                          {report.designation}
                        </div>
                      </div>
                    </Link>
                  ))}
                </CardContent>
              </Card>
            )}
          </div>
        </TabsContent>

        {seesRecords && (
          <TabsContent value="attendance" className="mt-6">
            <AttendanceMonth employeeId={id} />
          </TabsContent>
        )}
        {full && (
          <TabsContent value="documents" className="mt-6">
            <DocumentVault employeeId={id} />
          </TabsContent>
        )}
        {seesRecords && (
          <TabsContent value="checklists" className="mt-6">
            <ChecklistPanel employeeId={id} />
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
}
