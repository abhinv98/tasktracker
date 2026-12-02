"use client";

import { useMutation, useQuery } from "convex/react";
import { FunctionReturnType } from "convex/server";
import { Loader2, Pencil } from "lucide-react";
import { FormEvent, ReactNode, useState } from "react";
import { toast } from "sonner";

import { AppSelect } from "@/components/hrms/app-select";
import { CopyButton } from "@/components/hrms/copy-button";
import { CardTray } from "@/components/hrms/toolbox";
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
import {
  EMPLOYMENT_TYPES,
  EmploymentType,
  WORKING_STATUSES,
  isLeaving,
} from "@/lib/hrms/employee-options";
import { formatDate, titleCase } from "@/lib/hrms/format";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { errorText } from "@/lib/hrms/utils";

export type Employee = NonNullable<
  FunctionReturnType<typeof api.hrEmployees.get>
>;

/**
 * One fact on a profile card. A value that is missing because this viewer may
 * not see it hides the whole row; someone who sees everything (`full`) gets a
 * dash for a value that is simply not set yet.
 */
export function Detail({
  label,
  value,
  full,
  className,
  copy,
}: {
  label: string;
  value: string | number | null | undefined;
  full: boolean;
  className?: string;
  copy?: boolean;
}) {
  const text = value === null || value === undefined ? "" : String(value);
  if (!text && !full) return null;
  return (
    <div className={className}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 flex items-center gap-1 text-sm">
        <span className="min-w-0 break-words">{text || "-"}</span>
        {copy && text && <CopyButton value={text} label={label.toLowerCase()} />}
      </dd>
    </div>
  );
}

function Field({
  label,
  htmlFor,
  children,
  className,
}: {
  label: string;
  htmlFor: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={className}>
      <Label htmlFor={htmlFor} className="text-xs">
        {label}
      </Label>
      <div className="mt-1.5">{children}</div>
    </div>
  );
}

/** Save/cancel strip shared by the editable cards. */
function EditTray({
  editing,
  saving,
  dirty,
  onEdit,
  onCancel,
}: {
  editing: boolean;
  saving: boolean;
  dirty: boolean;
  onEdit: () => void;
  onCancel: () => void;
}) {
  return (
    <CardTray>
      {editing ? (
        <>
          <span className="px-1 text-xs text-muted-foreground">Editing</span>
          <div className="flex-1" />
          <Button type="button" variant="ghost" size="xs" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" size="xs" disabled={!dirty || saving}>
            {saving && <Loader2 className="animate-spin" aria-hidden />}
            Save
          </Button>
        </>
      ) : (
        <Button type="button" variant="ghost" size="xs" onClick={onEdit}>
          <Pencil aria-hidden />
          Edit
        </Button>
      )}
    </CardTray>
  );
}

/**
 * A text field's value for the patch: undefined when unchanged (the server
 * leaves it alone), the trimmed text otherwise. An emptied field goes as ""
 * so it is cleared.
 */
function changedText(now: string, was: string | null | undefined) {
  const next = now.trim();
  return next === (was ?? "") ? undefined : next;
}

/** Same for a date or a choice, which the server cannot clear: empty means "leave it". */
function changedValue(now: string, was: string | null | undefined) {
  return now && now !== (was ?? "") ? now : undefined;
}

function fail(error: unknown) {
  toast.error(errorText(error, "Could not save."));
}

/**
 * Employment details. HR edits them (`canEdit`); a reporting manager sees
 * their report's; other staff see only the directory basics, so the rows
 * they may not see are not drawn at all.
 */
export function WorkCard({
  employee,
  full,
}: {
  employee: Employee;
  /** The viewer sees everything about this person: HR and above, or the person. */
  full: boolean;
}) {
  const update = useMutation(api.hrEmployees.update);
  const setManager = useMutation(api.hrms.setManager);
  const canEdit = employee.canEdit;
  const departments = useQuery(api.hrDepartments.list, canEdit ? {} : "skip");
  const people = useQuery(api.hrEmployees.options, canEdit ? {} : "skip");
  const shifts = useQuery(api.hrShifts.list);

  const leaving = isLeaving(employee.status);
  const initial = () => ({
    designation: employee.designation,
    departmentId: (employee.departmentId ?? "") as string,
    managerId: (employee.managerId ?? "") as string,
    employmentType: (employee.employmentType ?? "") as string,
    status: (employee.status ?? "active") as string,
    joiningDate: employee.joiningDate ?? "",
    probationEndDate: employee.probationEndDate ?? "",
    noticePeriodDays:
      employee.noticePeriodDays === undefined
        ? ""
        : String(employee.noticePeriodDays),
    internshipStart: employee.internshipStart ?? "",
    internshipEnd: employee.internshipEnd ?? "",
    workLocation: employee.workLocation ?? "",
    employeeCode: employee.employeeCode ?? "",
  });

  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState(initial);
  const set = (key: keyof ReturnType<typeof initial>) => (value: string) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  const base = initial();
  const dirty = (Object.keys(base) as (keyof typeof base)[]).some(
    (k) => form[k] !== base[k],
  );
  const intern = (editing ? form.employmentType : employee.employmentType) === "intern";

  async function save(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      const days = form.noticePeriodDays.trim();
      const patch = {
        designation: changedText(form.designation, base.designation),
        departmentId: changedValue(form.departmentId, base.departmentId) as
          | Id<"hrDepartments">
          | undefined,
        employmentType: changedValue(
          form.employmentType,
          base.employmentType,
        ) as EmploymentType | undefined,
        // A leaving status is Mark exit's and Reinstate's; never sent from here.
        status: leaving
          ? undefined
          : (changedValue(form.status, base.status) as
              | "active"
              | "probation"
              | undefined),
        joiningDate: changedValue(form.joiningDate, base.joiningDate),
        probationEndDate: changedValue(
          form.probationEndDate,
          base.probationEndDate,
        ),
        noticePeriodDays:
          days && days !== base.noticePeriodDays ? Number(days) : undefined,
        internshipStart: changedValue(
          form.internshipStart,
          base.internshipStart,
        ),
        internshipEnd: changedValue(form.internshipEnd, base.internshipEnd),
        workLocation: changedText(form.workLocation, base.workLocation),
        employeeCode: changedText(form.employeeCode, base.employeeCode),
      };
      if (Object.values(patch).some((v) => v !== undefined)) {
        await update({ employeeId: employee._id, patch });
      }
      // Who someone reports to has its own rules (no loops), so its own call.
      if (form.managerId !== base.managerId) {
        await setManager({
          employeeId: employee._id,
          managerId: (form.managerId || null) as Id<"employees"> | null,
        });
      }
      toast.success("Employment details updated.");
      setEditing(false);
    } catch (error) {
      fail(error);
    } finally {
      setSaving(false);
    }
  }

  const shift = employee.shiftId
    ? shifts?.find((s) => s._id === employee.shiftId)
    : shifts?.find((s) => s.isDefault);
  // A shift is a work detail: shown to those who see the employment type.
  const seesWork = full || employee.employmentType !== undefined;

  return (
    <Card>
      <form onSubmit={save} className="contents">
        <CardHeader>
          <CardTitle>Employment</CardTitle>
          {canEdit && leaving && (
            <CardDescription>
              Status and last working day change through Mark exit and
              Reinstate.
            </CardDescription>
          )}
        </CardHeader>
        <CardContent>
          {editing ? (
            <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
              <Field label="Designation" htmlFor="w-designation">
                <Input
                  id="w-designation"
                  value={form.designation}
                  onChange={(e) => set("designation")(e.target.value)}
                />
              </Field>
              <Field label="Employee code" htmlFor="w-code">
                <Input
                  id="w-code"
                  value={form.employeeCode}
                  onChange={(e) => set("employeeCode")(e.target.value)}
                  placeholder="ECU-014"
                />
              </Field>
              <Field label="Department" htmlFor="w-dept">
                <AppSelect
                  id="w-dept"
                  value={form.departmentId}
                  onChange={set("departmentId")}
                  placeholder="No department"
                  options={(departments ?? []).map((d) => ({
                    value: d._id,
                    label: d.name,
                  }))}
                />
              </Field>
              <Field label="Reports to" htmlFor="w-mgr">
                <AppSelect
                  id="w-mgr"
                  value={form.managerId}
                  onChange={set("managerId")}
                  placeholder="Not set"
                  options={[
                    { value: "", label: "Not set" },
                    ...(people ?? [])
                      .filter((p) => p._id !== employee._id)
                      .map((p) => ({ value: p._id, label: p.name })),
                  ]}
                />
              </Field>
              <Field label="Employment type" htmlFor="w-type">
                <AppSelect
                  id="w-type"
                  value={form.employmentType}
                  onChange={set("employmentType")}
                  placeholder="Not set"
                  options={EMPLOYMENT_TYPES}
                />
              </Field>
              {!leaving && (
                <Field label="Status" htmlFor="w-status">
                  <AppSelect
                    id="w-status"
                    value={form.status}
                    onChange={set("status")}
                    options={WORKING_STATUSES}
                  />
                </Field>
              )}
              <Field label="Joining date" htmlFor="w-joined">
                <Input
                  id="w-joined"
                  type="date"
                  value={form.joiningDate}
                  onChange={(e) => set("joiningDate")(e.target.value)}
                  required={!!base.joiningDate}
                />
              </Field>
              <Field label="Probation ends" htmlFor="w-probation">
                <Input
                  id="w-probation"
                  type="date"
                  value={form.probationEndDate}
                  onChange={(e) => set("probationEndDate")(e.target.value)}
                  // A date already on file can be changed but not emptied.
                  required={!!base.probationEndDate}
                />
              </Field>
              <Field label="Notice period (days)" htmlFor="w-notice">
                <Input
                  id="w-notice"
                  type="number"
                  min={0}
                  max={365}
                  step={1}
                  value={form.noticePeriodDays}
                  onChange={(e) => set("noticePeriodDays")(e.target.value)}
                  required={!!base.noticePeriodDays}
                />
              </Field>
              <Field label="Work location" htmlFor="w-location">
                <Input
                  id="w-location"
                  value={form.workLocation}
                  onChange={(e) => set("workLocation")(e.target.value)}
                  placeholder="Mumbai"
                />
              </Field>
              {(intern || base.internshipStart || base.internshipEnd) && (
                <>
                  <Field label="Internship starts" htmlFor="w-intern-start">
                    <Input
                      id="w-intern-start"
                      type="date"
                      value={form.internshipStart}
                      onChange={(e) => set("internshipStart")(e.target.value)}
                      required={!!base.internshipStart}
                    />
                  </Field>
                  <Field label="Internship ends" htmlFor="w-intern-end">
                    <Input
                      id="w-intern-end"
                      type="date"
                      value={form.internshipEnd}
                      min={form.internshipStart || undefined}
                      onChange={(e) => set("internshipEnd")(e.target.value)}
                      required={!!base.internshipEnd}
                    />
                  </Field>
                </>
              )}
            </div>
          ) : (
            <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
              <Detail label="Designation" value={employee.designation} full />
              <Detail
                label="Employee code"
                value={employee.employeeCode}
                full={full}
              />
              <Detail
                label="Department"
                value={employee.departmentName}
                full
              />
              <Detail label="Reports to" value={employee.managerName} full />
              <Detail
                label="Employment type"
                value={
                  employee.employmentType
                    ? titleCase(employee.employmentType)
                    : undefined
                }
                full={full}
              />
              <Detail
                label="Status"
                value={employee.status ? titleCase(employee.status) : undefined}
                full={full}
              />
              <Detail
                label="Joining date"
                value={
                  employee.joiningDate
                    ? formatDate(employee.joiningDate)
                    : // null: sent to this viewer, but HR has not set it.
                      employee.joiningDate === null
                      ? "Not set"
                      : undefined
                }
                full={full}
              />
              <Detail
                label="Probation ends"
                value={
                  employee.probationEndDate
                    ? formatDate(employee.probationEndDate)
                    : undefined
                }
                full={full}
              />
              <Detail
                label="Notice period"
                value={
                  employee.noticePeriodDays === undefined
                    ? undefined
                    : `${employee.noticePeriodDays} days`
                }
                full={full}
              />
              {(intern || employee.internshipStart) && (
                <Detail
                  label="Internship starts"
                  value={
                    employee.internshipStart
                      ? formatDate(employee.internshipStart)
                      : undefined
                  }
                  full={full}
                />
              )}
              {(intern || employee.internshipEnd) && (
                <Detail
                  label="Internship ends"
                  value={
                    employee.internshipEnd
                      ? formatDate(employee.internshipEnd)
                      : undefined
                  }
                  full={full}
                />
              )}
              <Detail
                label="Work location"
                value={employee.workLocation}
                full={full}
              />
              {seesWork && shift && (
                <Detail
                  label="Shift"
                  value={`${shift.name}, ${shift.startTime} to ${shift.endTime}`}
                  full
                />
              )}
              {employee.exitDate && (
                <Detail
                  label="Last working day"
                  value={formatDate(employee.exitDate)}
                  full
                />
              )}
              {employee.exitReason && (
                <Detail
                  label="Reason for leaving"
                  value={employee.exitReason}
                  full
                  className="sm:col-span-2"
                />
              )}
            </dl>
          )}
        </CardContent>
        {canEdit && (
          <EditTray
            editing={editing}
            saving={saving}
            dirty={dirty}
            onEdit={() => {
              setForm(initial());
              setEditing(true);
            }}
            onCancel={() => setEditing(false)}
          />
        )}
      </form>
    </Card>
  );
}

/**
 * Personal details: contact, date of birth, emergency contact, bank and PAN.
 * For HR and the person only. HR edits all of it; the person keeps their own
 * phone, address and emergency contact current and asks HR for the rest.
 */
export function PersonalCard({ employee }: { employee: Employee }) {
  const update = useMutation(api.hrEmployees.update);
  // HR edits everything here; a person may keep their own contact details current.
  const canEdit = employee.canEdit || employee.isSelf;
  const hr = employee.canEdit;

  const initial = () => ({
    name: employee.name,
    phone: employee.phone ?? "",
    dateOfBirth: employee.dateOfBirth ?? "",
    gender: employee.gender ?? "",
    address: employee.address ?? "",
    emergencyContactName: employee.emergencyContactName ?? "",
    emergencyContactPhone: employee.emergencyContactPhone ?? "",
    bankName: employee.bankName ?? "",
    bankAccountNumber: employee.bankAccountNumber ?? "",
    ifscCode: employee.ifscCode ?? "",
    panNumber: employee.panNumber ?? "",
  });

  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState(initial);
  const set = (key: keyof ReturnType<typeof initial>) => (value: string) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  const base = initial();
  const dirty = (Object.keys(base) as (keyof typeof base)[]).some(
    (k) => form[k] !== base[k],
  );

  async function save(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      await update({
        employeeId: employee._id,
        patch: {
          ...(hr
            ? {
                name: changedText(form.name, base.name),
                dateOfBirth: changedValue(form.dateOfBirth, base.dateOfBirth),
                gender: changedText(form.gender, base.gender),
                bankName: changedText(form.bankName, base.bankName),
                bankAccountNumber: changedText(
                  form.bankAccountNumber,
                  base.bankAccountNumber,
                ),
                ifscCode: changedText(form.ifscCode, base.ifscCode),
                panNumber: changedText(form.panNumber, base.panNumber),
              }
            : {}),
          phone: changedText(form.phone, base.phone),
          address: changedText(form.address, base.address),
          emergencyContactName: changedText(
            form.emergencyContactName,
            base.emergencyContactName,
          ),
          emergencyContactPhone: changedText(
            form.emergencyContactPhone,
            base.emergencyContactPhone,
          ),
        },
      });
      toast.success("Personal details updated.");
      setEditing(false);
    } catch (error) {
      fail(error);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <form onSubmit={save} className="contents">
        <CardHeader>
          <CardTitle>Personal details</CardTitle>
          <CardDescription>
            {hr
              ? "Seen by HR and the person only."
              : employee.isSelf
                ? "Seen by you and HR only. You can change your phone, address and emergency contact here."
                : "Seen by HR and the person only."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {editing ? (
            <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
              {hr && (
                <Field label="Name" htmlFor="c-name">
                  <Input
                    id="c-name"
                    value={form.name}
                    onChange={(e) => set("name")(e.target.value)}
                    required
                  />
                </Field>
              )}
              <Field label="Phone" htmlFor="c-phone">
                <Input
                  id="c-phone"
                  type="tel"
                  value={form.phone}
                  onChange={(e) => set("phone")(e.target.value)}
                />
              </Field>
              {hr && (
                <>
                  <Field label="Date of birth" htmlFor="c-dob">
                    <Input
                      id="c-dob"
                      type="date"
                      value={form.dateOfBirth}
                      onChange={(e) => set("dateOfBirth")(e.target.value)}
                      required={!!base.dateOfBirth}
                    />
                  </Field>
                  <Field label="Gender" htmlFor="c-gender">
                    <Input
                      id="c-gender"
                      value={form.gender}
                      onChange={(e) => set("gender")(e.target.value)}
                    />
                  </Field>
                </>
              )}
              <Field
                label="Address"
                htmlFor="c-address"
                className="sm:col-span-2"
              >
                <Input
                  id="c-address"
                  value={form.address}
                  onChange={(e) => set("address")(e.target.value)}
                />
              </Field>
              <Field label="Emergency contact" htmlFor="c-ec-name">
                <Input
                  id="c-ec-name"
                  value={form.emergencyContactName}
                  onChange={(e) => set("emergencyContactName")(e.target.value)}
                  placeholder="Name"
                />
              </Field>
              <Field label="Emergency phone" htmlFor="c-ec-phone">
                <Input
                  id="c-ec-phone"
                  type="tel"
                  value={form.emergencyContactPhone}
                  onChange={(e) => set("emergencyContactPhone")(e.target.value)}
                />
              </Field>
              {hr && (
                <>
                  <Field label="Bank" htmlFor="c-bank">
                    <Input
                      id="c-bank"
                      value={form.bankName}
                      onChange={(e) => set("bankName")(e.target.value)}
                    />
                  </Field>
                  <Field label="Account number" htmlFor="c-account">
                    <Input
                      id="c-account"
                      value={form.bankAccountNumber}
                      onChange={(e) =>
                        set("bankAccountNumber")(e.target.value)
                      }
                    />
                  </Field>
                  <Field label="IFSC" htmlFor="c-ifsc">
                    <Input
                      id="c-ifsc"
                      value={form.ifscCode}
                      onChange={(e) =>
                        set("ifscCode")(e.target.value.toUpperCase())
                      }
                    />
                  </Field>
                  <Field label="PAN" htmlFor="c-pan">
                    <Input
                      id="c-pan"
                      value={form.panNumber}
                      onChange={(e) =>
                        set("panNumber")(e.target.value.toUpperCase())
                      }
                    />
                  </Field>
                </>
              )}
            </div>
          ) : (
            <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
              <Detail label="Work email" value={employee.email} full copy />
              <Detail label="Phone" value={employee.phone} full copy />
              <Detail
                label="Date of birth"
                value={
                  employee.dateOfBirth
                    ? formatDate(employee.dateOfBirth)
                    : undefined
                }
                full
              />
              <Detail label="Gender" value={employee.gender} full />
              <Detail
                label="Address"
                value={employee.address}
                full
                className="sm:col-span-2"
              />
              <Detail
                label="Emergency contact"
                value={[
                  employee.emergencyContactName,
                  employee.emergencyContactPhone,
                ]
                  .filter(Boolean)
                  .join(", ")}
                full
                className="sm:col-span-2"
              />
              <Detail label="Bank" value={employee.bankName} full />
              <Detail
                label="Account number"
                value={employee.bankAccountNumber}
                full
              />
              <Detail label="IFSC" value={employee.ifscCode} full />
              <Detail label="PAN" value={employee.panNumber} full />
            </dl>
          )}
        </CardContent>
        {canEdit && (
          <EditTray
            editing={editing}
            saving={saving}
            dirty={dirty}
            onEdit={() => {
              setForm(initial());
              setEditing(true);
            }}
            onCancel={() => setEditing(false)}
          />
        )}
      </form>
    </Card>
  );
}
