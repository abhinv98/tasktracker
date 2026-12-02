"use client";

import { useMutation } from "convex/react";
import { FunctionReturnType } from "convex/server";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  Columns3,
  Copy,
  ExternalLink,
  Layers,
  Lock,
  MoreHorizontal,
  RotateCcw,
  Rows3,
  Rows4,
  SquarePen,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Fragment, MouseEvent, useMemo, useState } from "react";
import { toast } from "sonner";

import { StatusBadge } from "@/components/hrms/status-badge";
import {
  Toolbox,
  ToolboxItem,
  ToolboxSection,
  ToolboxSeparator,
} from "@/components/hrms/toolbox";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@/components/hrms/ui/avatar";
import { Button } from "@/components/hrms/ui/button";
import { Checkbox } from "@/components/hrms/ui/checkbox";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/hrms/ui/table";
import { useStoredState } from "@/components/hrms/hooks/use-stored-state";
import { downloadCsv } from "@/lib/hrms/csv";
import { tenureLabel } from "@/lib/hrms/dates";
import { formatDate, initials, titleCase, todayKey } from "@/lib/hrms/format";
import { cn, errorText } from "@/lib/hrms/utils";
import { getDisplayRole } from "@/lib/roles";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { BulkBar } from "./bulk-bar";
import { EmployeeRowTray } from "./employee-row-tray";

type EmployeeRow = FunctionReturnType<typeof api.hrEmployees.list>[number];
/** What HR also gets per person: their account, who may be picked, and whether this row is theirs to change. */
export type HrRow = NonNullable<
  FunctionReturnType<typeof api.hrms.people>
>[number];
/** A directory row. `hr` is there for HR and super admins only. */
export type DirectoryRow = EmployeeRow & { hr?: HrRow };
export type DepartmentOption = { _id: Id<"hrDepartments">; name: string };

type ColumnKey =
  | "code"
  | "department"
  | "manager"
  | "type"
  | "email"
  | "joined"
  | "tenure"
  | "status"
  | "account";
type SortKey = "name" | "department" | "joined" | "status";
type GroupBy = "none" | "department" | "status";
type Density = "comfortable" | "compact";

type ViewPrefs = {
  columns: ColumnKey[];
  density: Density;
  sort: { key: SortKey; dir: "asc" | "desc" };
  groupBy: GroupBy;
};

/**
 * `hr` columns hold what only HR and super admins see of everyone (the
 * server sends other staff nothing for them), so they are not offered to
 * anyone else.
 */
const COLUMNS: {
  key: ColumnKey;
  label: string;
  sort?: SortKey;
  hr?: boolean;
}[] = [
  { key: "code", label: "Code" },
  { key: "department", label: "Department", sort: "department" },
  { key: "manager", label: "Reports to" },
  { key: "type", label: "Type", hr: true },
  { key: "email", label: "Email" },
  { key: "joined", label: "Joined", sort: "joined", hr: true },
  { key: "tenure", label: "Tenure", sort: "joined", hr: true },
  { key: "status", label: "Status", sort: "status", hr: true },
  { key: "account", label: "Account", hr: true },
];

const DEFAULT_VIEW: ViewPrefs = {
  columns: ["department", "manager", "joined", "status", "account"],
  density: "comfortable",
  sort: { key: "name", dir: "asc" },
  groupBy: "none",
};

/** Other staff start with what they are sent: department, reporting manager and work email. */
const STAFF_VIEW: ViewPrefs = {
  ...DEFAULT_VIEW,
  columns: ["department", "manager", "email"],
};

/** Kept apart, so HR's column choices never follow someone to a role that sees less. */
const VIEW_KEY = "hrms.people.view";
const STAFF_VIEW_KEY = "hrms.people.view.staff";

/** Lifecycle order, so "sort by status" reads as a journey rather than alphabetically. */
const STATUS_ORDER = [
  "active",
  "probation",
  "notice_period",
  "resigned",
  "terminated",
];

function compare(a: DirectoryRow, b: DirectoryRow, key: SortKey) {
  switch (key) {
    case "name":
      return a.name.localeCompare(b.name);
    case "department":
      // No department sorts last in both directions.
      return (a.departmentName ?? "￿").localeCompare(
        b.departmentName ?? "￿",
      );
    case "joined":
      return (a.joiningDate ?? "").localeCompare(b.joiningDate ?? "");
    case "status":
      return (
        STATUS_ORDER.indexOf(a.status ?? "active") -
        STATUS_ORDER.indexOf(b.status ?? "active")
      );
  }
}

function groupRows(rows: DirectoryRow[], groupBy: GroupBy) {
  if (groupBy === "none") return [{ key: "all", label: null, rows }];
  const map = new Map<string, DirectoryRow[]>();
  for (const row of rows) {
    const label =
      groupBy === "department"
        ? (row.departmentName ?? "No department")
        : titleCase(row.status ?? "active");
    const bucket = map.get(label);
    if (bucket) bucket.push(row);
    else map.set(label, [row]);
  }
  const entries = [...map.entries()];
  if (groupBy === "status") {
    entries.sort(
      (a, b) =>
        STATUS_ORDER.indexOf(a[1][0].status ?? "active") -
        STATUS_ORDER.indexOf(b[1][0].status ?? "active"),
    );
  } else {
    entries.sort(
      (a, b) =>
        Number(a[0] === "No department") - Number(b[0] === "No department") ||
        a[0].localeCompare(b[0]),
    );
  }
  return entries.map(([label, rows]) => ({ key: label, label, rows }));
}

/** HR's export of what is on screen. */
export function exportEmployeesCsv(rows: DirectoryRow[]) {
  downloadCsv(
    `people-${todayKey()}.csv`,
    [
      "Name",
      "Employee code",
      "Email",
      "Phone",
      "Designation",
      "Department",
      "Reports to",
      "Employment type",
      "Status",
      "Account",
      "Joined",
      "Last working day",
    ],
    rows.map((e) => [
      e.name,
      e.employeeCode,
      e.email,
      e.phone,
      e.designation,
      e.departmentName,
      e.managerName,
      e.employmentType ? titleCase(e.employmentType) : "",
      e.status ? titleCase(e.status) : "",
      e.hr ? getDisplayRole(e.hr.account) : "",
      e.joiningDate,
      e.exitDate,
    ]),
  );
}

export function EmployeeTable({
  rows,
  everyone,
  departments,
  canManage,
  viewerId,
}: {
  rows: DirectoryRow[];
  /** The whole directory, unfiltered: who "Reports to" can pick. */
  everyone: DirectoryRow[];
  departments: DepartmentOption[];
  /** HR and above: the HR columns, quick edit, bulk changes and "Reports to". */
  canManage: boolean;
  viewerId: Id<"employees"> | null;
}) {
  const router = useRouter();
  const defaults = canManage ? DEFAULT_VIEW : STAFF_VIEW;
  const [view, setView] = useStoredState<ViewPrefs>(
    canManage ? VIEW_KEY : STAFF_VIEW_KEY,
    defaults,
  );
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [expanded, setExpanded] = useState<string | null>(null);
  const setManager = useMutation(api.hrms.setManager);
  const today = todayKey();

  // Tolerate a stored shape from an older build.
  const columnSet = new Set<ColumnKey>(view.columns ?? defaults.columns);
  const offered = COLUMNS.filter((c) => canManage || !c.hr);
  const sort = view.sort ?? DEFAULT_VIEW.sort;
  const groupBy =
    !canManage && view.groupBy === "status"
      ? "none"
      : (view.groupBy ?? DEFAULT_VIEW.groupBy);
  const compact = view.density === "compact";
  const visibleColumns = offered.filter((c) => columnSet.has(c.key));

  const sorted = useMemo(() => {
    const copy = [...rows];
    const dir = sort.dir === "asc" ? 1 : -1;
    copy.sort(
      (a, b) => compare(a, b, sort.key) * dir || a.name.localeCompare(b.name),
    );
    return copy;
  }, [rows, sort.key, sort.dir]);

  const groups = useMemo(() => groupRows(sorted, groupBy), [sorted, groupBy]);

  // Selection is held by id; only ids still on screen count, so a filter
  // change can never act on rows the person is no longer looking at. Only
  // rows this viewer may change can be ticked: the server refuses a bulk
  // change that includes any other.
  const editableIds = rows.filter((r) => r.hr?.canEdit).map((r) => r._id);
  const selectedVisible = editableIds.filter((id) => selected.has(id));
  const allSelected =
    editableIds.length > 0 && selectedVisible.length === editableIds.length;
  const someSelected = selectedVisible.length > 0 && !allSelected;

  function toggleSort(key: SortKey) {
    setView((v) => ({
      ...v,
      sort:
        v.sort?.key === key
          ? { key, dir: v.sort.dir === "asc" ? "desc" : "asc" }
          : { key, dir: "asc" },
    }));
  }

  function toggleColumn(key: ColumnKey) {
    setView((v) => {
      const next = new Set<ColumnKey>(v.columns ?? defaults.columns);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return {
        ...v,
        columns: COLUMNS.filter((c) => next.has(c.key)).map((c) => c.key),
      };
    });
  }

  function toggleRow(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAll() {
    setSelected(allSelected ? new Set() : new Set(editableIds));
  }

  function onRowClick(event: MouseEvent<HTMLTableRowElement>, id: string) {
    const target = event.target as HTMLElement;
    if (
      target.closest(
        "a,button,input,select,[role=checkbox],[data-slot=checkbox]",
      )
    ) {
      return;
    }
    setExpanded((current) => (current === id ? null : id));
  }

  async function copyEmail(email: string) {
    try {
      await navigator.clipboard.writeText(email);
      toast.success("Email copied.");
    } catch {
      toast.error("Could not copy to the clipboard.");
    }
  }

  const saveManager = (
    employeeId: Id<"employees">,
    managerId: Id<"employees"> | null,
  ) =>
    setManager({ employeeId, managerId }).then(
      () => toast.success("Reporting manager saved."),
      (error) =>
        toast.error(errorText(error, "Could not save. Try again.")),
    );

  const colCount = visibleColumns.length + 2 + (canManage ? 1 : 0);

  return (
    <>
      <div className="overflow-hidden rounded-xl bg-card ring-1 ring-border">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
          <p className="text-sm text-muted-foreground" aria-live="polite">
            {rows.length} {rows.length === 1 ? "person" : "people"}
            {selectedVisible.length > 0 && (
              <>
                {", "}
                <span className="font-medium text-foreground tabular-nums">
                  {selectedVisible.length} selected
                </span>
              </>
            )}
          </p>
          <div className="flex items-center gap-1">
            <Toolbox
              title="Group rows"
              width="w-52"
              trigger={
                <Button variant="ghost" size="sm">
                  <Layers aria-hidden />
                  {groupBy === "none" ? "Group" : `By ${groupBy}`}
                  <ChevronDown className="text-muted-foreground" aria-hidden />
                </Button>
              }
            >
              <ToolboxItem
                label="No grouping"
                active={groupBy === "none"}
                onSelect={() => setView((v) => ({ ...v, groupBy: "none" }))}
              />
              <ToolboxItem
                label="Department"
                active={groupBy === "department"}
                onSelect={() =>
                  setView((v) => ({ ...v, groupBy: "department" }))
                }
              />
              {canManage && (
                <ToolboxItem
                  label="Status"
                  active={groupBy === "status"}
                  onSelect={() => setView((v) => ({ ...v, groupBy: "status" }))}
                />
              )}
            </Toolbox>

            <Toolbox
              title="Columns"
              width="w-56"
              trigger={
                <Button variant="ghost" size="sm">
                  <Columns3 aria-hidden />
                  Columns
                  <ChevronDown className="text-muted-foreground" aria-hidden />
                </Button>
              }
            >
              {offered.map((column) => (
                <ToolboxItem
                  key={column.key}
                  label={column.label}
                  checked={columnSet.has(column.key)}
                  closeOnSelect={false}
                  onSelect={() => toggleColumn(column.key)}
                />
              ))}
              <ToolboxSeparator />
              <ToolboxSection>Density</ToolboxSection>
              <ToolboxItem
                icon={Rows3}
                label="Comfortable"
                active={!compact}
                closeOnSelect={false}
                onSelect={() =>
                  setView((v) => ({ ...v, density: "comfortable" }))
                }
              />
              <ToolboxItem
                icon={Rows4}
                label="Compact"
                active={compact}
                closeOnSelect={false}
                onSelect={() => setView((v) => ({ ...v, density: "compact" }))}
              />
              <ToolboxSeparator />
              <ToolboxItem
                icon={RotateCcw}
                label="Reset view"
                onSelect={() => setView(defaults)}
              />
            </Toolbox>
          </div>
        </div>

        <Table className={cn(compact && "[&_td]:py-1 [&_th]:h-8")}>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              {canManage && (
                <TableHead className="w-8 pl-3">
                  <Checkbox
                    checked={allSelected}
                    indeterminate={someSelected}
                    onCheckedChange={toggleAll}
                    aria-label="Select all"
                  />
                </TableHead>
              )}
              <TableHead
                className={cn(!canManage && "pl-3")}
                aria-sort={ariaSort(sort, "name")}
              >
                <SortButton
                  label="Employee"
                  sortKey="name"
                  sort={sort}
                  onToggle={toggleSort}
                />
              </TableHead>
              {visibleColumns.map((column) => (
                <TableHead
                  key={column.key}
                  aria-sort={
                    column.sort ? ariaSort(sort, column.sort) : undefined
                  }
                >
                  {column.sort ? (
                    <SortButton
                      label={column.label}
                      sortKey={column.sort}
                      sort={sort}
                      onToggle={toggleSort}
                    />
                  ) : (
                    column.label
                  )}
                </TableHead>
              ))}
              <TableHead className="w-0">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {groups.map((group) => (
              <Fragment key={group.key}>
                {group.label !== null && (
                  <TableRow className="bg-muted/40 hover:bg-muted/40">
                    <TableCell
                      colSpan={colCount}
                      className="py-1.5 pl-3 text-xs"
                    >
                      <span className="font-medium">{group.label}</span>
                      <span className="ml-1.5 text-muted-foreground tabular-nums">
                        {group.rows.length}
                      </span>
                    </TableCell>
                  </TableRow>
                )}
                {group.rows.map((employee) => {
                  const isSelected = selected.has(employee._id);
                  const isExpanded = expanded === employee._id;
                  const isSelf = employee._id === viewerId;
                  const canEdit = employee.hr?.canEdit === true;
                  return (
                    <Fragment key={employee._id}>
                      <TableRow
                        data-state={isSelected ? "selected" : undefined}
                        aria-expanded={isExpanded}
                        onClick={(e) => onRowClick(e, employee._id)}
                        className={cn(
                          "group/row cursor-pointer",
                          isExpanded &&
                            "bg-muted/50 shadow-[inset_2px_0_0_var(--color-primary)]",
                        )}
                      >
                        {canManage && (
                          <TableCell className="pl-3">
                            {canEdit && (
                              <Checkbox
                                checked={isSelected}
                                onCheckedChange={() => toggleRow(employee._id)}
                                aria-label={`Select ${employee.name}`}
                              />
                            )}
                          </TableCell>
                        )}
                        <TableCell className={cn(!canManage && "pl-3")}>
                          <div className="flex items-center gap-3">
                            <Avatar className={compact ? "size-6" : "size-8"}>
                              {employee.avatarUrl && (
                                <AvatarImage src={employee.avatarUrl} alt="" />
                              )}
                              <AvatarFallback
                                className={
                                  compact ? "text-[10px]" : "text-[11px]"
                                }
                              >
                                {initials(employee.name)}
                              </AvatarFallback>
                            </Avatar>
                            <div className="min-w-0">
                              <Link
                                href={`/hrms/people/${employee._id}`}
                                className="font-medium underline-offset-4 hover:underline"
                              >
                                {employee.name}
                              </Link>
                              {isSelf && (
                                <span className="ml-2 rounded bg-muted px-1.5 py-px text-[10px] font-medium text-muted-foreground">
                                  You
                                </span>
                              )}
                              {compact ? (
                                <span className="ml-2 text-xs text-muted-foreground">
                                  {employee.designation}
                                </span>
                              ) : (
                                <div className="truncate text-xs text-muted-foreground">
                                  {employee.designation}
                                </div>
                              )}
                            </div>
                          </div>
                        </TableCell>
                        {visibleColumns.map((column) => (
                          <TableCell key={column.key} className="text-sm">
                            {column.key === "manager" && employee.hr ? (
                              <ReportsTo
                                row={employee}
                                hr={employee.hr}
                                isSelf={isSelf}
                                people={everyone}
                                onSave={saveManager}
                              />
                            ) : (
                              <Cell
                                column={column.key}
                                employee={employee}
                                today={today}
                              />
                            )}
                          </TableCell>
                        ))}
                        <TableCell className="pr-2">
                          <div className="flex items-center justify-end gap-0.5">
                            <Toolbox
                              align="end"
                              width="w-48"
                              trigger={
                                <Button
                                  variant="ghost"
                                  size="icon-xs"
                                  className="text-muted-foreground"
                                >
                                  <MoreHorizontal aria-hidden />
                                  <span className="sr-only">
                                    Actions for {employee.name}
                                  </span>
                                </Button>
                              }
                            >
                              <ToolboxItem
                                icon={ExternalLink}
                                label="Open profile"
                                onSelect={() =>
                                  router.push(`/hrms/people/${employee._id}`)
                                }
                              />
                              {employee.email && (
                                <ToolboxItem
                                  icon={Copy}
                                  label="Copy email"
                                  onSelect={() => copyEmail(employee.email!)}
                                />
                              )}
                              {canEdit && (
                                <>
                                  <ToolboxSeparator />
                                  <ToolboxItem
                                    icon={SquarePen}
                                    label="Quick edit"
                                    onSelect={() => setExpanded(employee._id)}
                                  />
                                </>
                              )}
                            </Toolbox>
                            <Button
                              variant="ghost"
                              size="icon-xs"
                              className="text-muted-foreground"
                              aria-expanded={isExpanded ? true : undefined}
                              onClick={() =>
                                setExpanded((cur) =>
                                  cur === employee._id ? null : employee._id,
                                )
                              }
                            >
                              <ChevronDown
                                className={cn(
                                  "transition-transform duration-150",
                                  isExpanded && "rotate-180",
                                )}
                                aria-hidden
                              />
                              <span className="sr-only">
                                {isExpanded ? "Collapse" : "Expand"}{" "}
                                {employee.name}
                              </span>
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                      {isExpanded && (
                        <TableRow className="bg-muted/30 shadow-[inset_2px_0_0_var(--color-primary)] hover:bg-muted/30">
                          <TableCell
                            colSpan={colCount}
                            className="p-0 whitespace-normal"
                          >
                            <EmployeeRowTray
                              employee={employee}
                              departments={departments}
                              canEdit={canEdit}
                              onClose={() => setExpanded(null)}
                            />
                          </TableCell>
                        </TableRow>
                      )}
                    </Fragment>
                  );
                })}
              </Fragment>
            ))}
          </TableBody>
        </Table>
      </div>

      {canManage && selectedVisible.length > 0 && (
        <BulkBar
          ids={selectedVisible as Id<"employees">[]}
          departments={departments}
          onExport={() =>
            exportEmployeesCsv(rows.filter((r) => selected.has(r._id)))
          }
          onClear={() => setSelected(new Set())}
        />
      )}
    </>
  );
}

/**
 * HR's "Reports to" for one person, set in place. Leave and other approvals
 * go up this line. A row the viewer may not change (a super admin's, or HR's
 * own) shows the name with a lock.
 */
function ReportsTo({
  row,
  hr,
  isSelf,
  people,
  onSave,
}: {
  row: DirectoryRow;
  hr: HrRow;
  isSelf: boolean;
  people: DirectoryRow[];
  onSave: (
    employeeId: Id<"employees">,
    managerId: Id<"employees"> | null,
  ) => void;
}) {
  if (!hr.canEdit) {
    return (
      <span
        className="inline-flex items-center gap-1.5 text-muted-foreground"
        title={
          isSelf
            ? "You cannot set your own reporting manager. A super admin does."
            : "Only a super admin can change this."
        }
      >
        {row.managerName ?? "Not set"}
        <Lock className="size-3" aria-label="Locked" />
      </span>
    );
  }
  const suggested = hr.suggestedManagerId
    ? people.find((p) => p._id === hr.suggestedManagerId)
    : undefined;
  return (
    <div className="flex items-center gap-2">
      <select
        aria-label={`Who ${row.name} reports to`}
        className={cn(
          "h-[1.75rem] w-44 rounded-md border border-input bg-[var(--bg-input)] px-2 text-sm text-foreground outline-none",
          !row.managerId && "text-muted-foreground",
        )}
        value={row.managerId ?? ""}
        onChange={(e) =>
          onSave(row._id, (e.target.value || null) as Id<"employees"> | null)
        }
      >
        <option value="">Not set</option>
        {people
          .filter((p) => p._id !== row._id)
          .map((p) => (
            <option key={p._id} value={p._id}>
              {p.name}
            </option>
          ))}
      </select>
      {suggested && (
        <button
          type="button"
          onClick={() => onSave(row._id, suggested._id)}
          className="text-xs font-medium whitespace-nowrap text-primary-ink hover:underline"
        >
          Use team lead: {suggested.name}
        </button>
      )}
    </div>
  );
}

function ariaSort(sort: ViewPrefs["sort"], key: SortKey) {
  if (sort.key !== key) return undefined;
  return sort.dir === "asc" ? ("ascending" as const) : ("descending" as const);
}

function SortButton({
  label,
  sortKey,
  sort,
  onToggle,
}: {
  label: string;
  sortKey: SortKey;
  sort: ViewPrefs["sort"];
  onToggle: (key: SortKey) => void;
}) {
  const active = sort.key === sortKey;
  const Icon = !active ? ArrowUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <button
      type="button"
      onClick={() => onToggle(sortKey)}
      className="-ml-2 inline-flex h-7 items-center gap-1 rounded-md px-2 text-sm font-medium transition-colors hover:bg-muted"
    >
      {label}
      <Icon
        className={cn(
          "size-3.5",
          active ? "text-foreground" : "text-muted-foreground/50",
        )}
        aria-hidden
      />
    </button>
  );
}

function Cell({
  column,
  employee,
  today,
}: {
  column: ColumnKey;
  employee: DirectoryRow;
  today: string;
}) {
  const dash = <span className="text-muted-foreground">-</span>;
  switch (column) {
    case "code":
      return employee.employeeCode ? (
        <span className="font-mono text-xs text-muted-foreground">
          {employee.employeeCode}
        </span>
      ) : (
        dash
      );
    case "department":
      return employee.departmentName ?? dash;
    case "manager":
      return employee.managerName ?? dash;
    case "type":
      return employee.employmentType ? titleCase(employee.employmentType) : dash;
    case "email":
      return employee.email ? (
        <span className="text-muted-foreground">{employee.email}</span>
      ) : (
        dash
      );
    case "joined":
      return employee.joiningDate ? (
        <span className="whitespace-nowrap">
          {formatDate(employee.joiningDate)}
        </span>
      ) : (
        dash
      );
    case "tenure":
      return employee.joiningDate ? (
        <span className="tabular-nums">
          {tenureLabel(employee.joiningDate, employee.exitDate ?? today)}
        </span>
      ) : (
        dash
      );
    case "status":
      return <StatusBadge status={employee.status} />;
    case "account":
      return employee.hr ? (
        <span className="text-muted-foreground">
          {getDisplayRole(employee.hr.account)}
        </span>
      ) : (
        dash
      );
  }
}
