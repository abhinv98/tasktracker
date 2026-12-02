"use client";

import { useMutation } from "convex/react";
import {
  CalendarDays,
  ExternalLink,
  Loader2,
  Mail,
  MapPin,
  Phone,
  UserRound,
} from "lucide-react";
import Link from "next/link";
import { FormEvent, useState } from "react";
import { toast } from "sonner";

import { AppSelect } from "@/components/hrms/app-select";
import { CopyButton } from "@/components/hrms/copy-button";
import { Button } from "@/components/hrms/ui/button";
import { Input } from "@/components/hrms/ui/input";
import { Label } from "@/components/hrms/ui/label";
import { tenureLabel } from "@/lib/hrms/dates";
import {
  EMPLOYMENT_TYPES,
  EmploymentType,
  WORKING_STATUSES,
  isLeaving,
} from "@/lib/hrms/employee-options";
import { formatDate, titleCase, todayKey } from "@/lib/hrms/format";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import type { DepartmentOption, DirectoryRow } from "./employee-table";
import { errorText } from "@/lib/hrms/utils";

/**
 * The tray that opens beneath a directory row. Left: the facts people look
 * up most (and copy), as far as this viewer may see them. Right, for HR: the
 * fields that change most, editable in place so a designation fix never needs
 * the full profile page.
 */
export function EmployeeRowTray({
  employee,
  departments,
  canEdit,
  onClose,
}: {
  employee: DirectoryRow;
  departments: DepartmentOption[];
  canEdit: boolean;
  onClose: () => void;
}) {
  const today = todayKey();
  return (
    <div className="grid gap-5 py-3 pr-3 pl-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)] lg:pl-14">
      <div>
        <h4 className="text-xs font-medium text-muted-foreground">Contact</h4>
        <dl className="mt-2 space-y-1.5 text-sm">
          {employee.email && (
            <Fact icon={Mail} label="Email">
              <span className="truncate">{employee.email}</span>
              <CopyButton value={employee.email} label="email" />
            </Fact>
          )}
          {employee.phone && (
            <Fact icon={Phone} label="Phone">
              <span>{employee.phone}</span>
              <CopyButton value={employee.phone} label="phone" />
            </Fact>
          )}
          {employee.workLocation && (
            <Fact icon={MapPin} label="Location">
              {employee.workLocation}
            </Fact>
          )}
          {employee.joiningDate && (
            <Fact icon={CalendarDays} label="Joined">
              Joined {formatDate(employee.joiningDate)}
              <span className="text-muted-foreground">
                ({tenureLabel(employee.joiningDate, employee.exitDate ?? today)})
              </span>
            </Fact>
          )}
          <Fact icon={UserRound} label="Reports to">
            {employee.managerName ? (
              <>Reports to {employee.managerName}</>
            ) : (
              <span className="text-muted-foreground">
                No reporting manager set
              </span>
            )}
          </Fact>
        </dl>
        <div className="mt-3">
          <Button
            variant="outline"
            size="sm"
            nativeButton={false}
            render={<Link href={`/hrms/people/${employee._id}`} />}
          >
            <ExternalLink aria-hidden />
            Open profile
          </Button>
        </div>
      </div>

      {canEdit && (
        <QuickEdit
          employee={employee}
          departments={departments}
          onClose={onClose}
        />
      )}
    </div>
  );
}

function Fact({
  icon: Icon,
  label,
  children,
}: {
  icon: typeof Mail;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-2">
      <dt className="sr-only">{label}</dt>
      <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <dd className="flex min-w-0 items-center gap-1">{children}</dd>
    </div>
  );
}

function QuickEdit({
  employee,
  departments,
  onClose,
}: {
  employee: DirectoryRow;
  departments: DepartmentOption[];
  onClose: () => void;
}) {
  const update = useMutation(api.hrEmployees.update);
  const [saving, setSaving] = useState(false);
  const base = {
    designation: employee.designation,
    departmentId: (employee.departmentId ?? "") as string,
    employmentType: (employee.employmentType ?? "") as string,
    status: (employee.status ?? "active") as string,
    workLocation: employee.workLocation ?? "",
  };
  const [form, setForm] = useState(base);

  // A leaving status is Mark exit's and Reinstate's, on the profile.
  const leaving = isLeaving(employee.status);
  const dirty = (Object.keys(base) as (keyof typeof base)[]).some(
    (k) => form[k] !== base[k],
  );

  const set = (key: keyof typeof form) => (value: string) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  async function save(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      const changed = <T extends string>(now: string, was: string) =>
        now && now !== was ? (now as T) : undefined;
      await update({
        employeeId: employee._id,
        patch: {
          designation:
            form.designation.trim() === base.designation
              ? undefined
              : form.designation.trim(),
          departmentId: changed<Id<"hrDepartments">>(
            form.departmentId,
            base.departmentId,
          ),
          employmentType: changed<EmploymentType>(
            form.employmentType,
            base.employmentType,
          ),
          status: leaving
            ? undefined
            : changed<"active" | "probation">(form.status, base.status),
          workLocation:
            form.workLocation.trim() === base.workLocation
              ? undefined
              : form.workLocation.trim(),
        },
      });
      toast.success(`${employee.name} updated.`);
      onClose();
    } catch (error) {
      toast.error(errorText(error, "Could not save."));
    } finally {
      setSaving(false);
    }
  }

  const id = (field: string) => `tray-${employee._id}-${field}`;

  return (
    <form onSubmit={save} className="grid gap-3 sm:grid-cols-2">
      <h4 className="text-xs font-medium text-muted-foreground sm:col-span-2">
        Quick edit
      </h4>
      <div className="space-y-1.5">
        <Label htmlFor={id("designation")} className="text-xs">
          Designation
        </Label>
        <Input
          id={id("designation")}
          value={form.designation}
          onChange={(e) => set("designation")(e.target.value)}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={id("department")} className="text-xs">
          Department
        </Label>
        <AppSelect
          id={id("department")}
          value={form.departmentId}
          onChange={set("departmentId")}
          placeholder="No department"
          options={departments.map((d) => ({ value: d._id, label: d.name }))}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={id("type")} className="text-xs">
          Employment type
        </Label>
        <AppSelect
          id={id("type")}
          value={form.employmentType}
          onChange={set("employmentType")}
          placeholder="Not set"
          options={EMPLOYMENT_TYPES}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={id("status")} className="text-xs">
          Status
        </Label>
        {leaving ? (
          <p id={id("status")} className="pt-1.5 text-sm text-muted-foreground">
            {titleCase(form.status)}. Change it on the profile, with Mark exit
            or Reinstate.
          </p>
        ) : (
          <AppSelect
            id={id("status")}
            value={form.status}
            onChange={set("status")}
            options={WORKING_STATUSES}
          />
        )}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={id("location")} className="text-xs">
          Work location
        </Label>
        <Input
          id={id("location")}
          value={form.workLocation}
          onChange={(e) => set("workLocation")(e.target.value)}
          placeholder="Mumbai"
        />
      </div>
      <div className="flex items-center justify-end gap-1.5 sm:col-span-2">
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={!dirty || saving}>
          {saving && <Loader2 className="animate-spin" aria-hidden />}
          Save
        </Button>
      </div>
    </form>
  );
}
