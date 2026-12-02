"use client";

import { useQuery } from "convex/react";
import { ChevronDown, Download, Search, Settings2, Users, X } from "lucide-react";
import Link from "next/link";
import { Suspense, useDeferredValue, useMemo } from "react";

import { ChangeRequests } from "@/components/hrms/employees/change-requests";
import {
  DirectoryRow,
  EmployeeTable,
  exportEmployeesCsv,
} from "@/components/hrms/employees/employee-table";
import { EmptyState, PageHeader } from "@/components/hrms/page-header";
import { Segmented } from "@/components/hrms/segmented";
import { TONE_DOT, toneFor } from "@/components/hrms/status-badge";
import { Toolbox, ToolboxItem } from "@/components/hrms/toolbox";
import { Button } from "@/components/hrms/ui/button";
import { Input } from "@/components/hrms/ui/input";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import {
  EMPLOYEE_STATUSES,
  EMPLOYMENT_TYPES,
} from "@/lib/hrms/employee-options";
import { useUrlState } from "@/lib/hrms/url-state";
import { cn } from "@/lib/hrms/utils";
import { api } from "@/convex/_generated/api";
import { atLeast } from "@/convex/lib/hrmsRole";

const FILTER_DEFAULTS = {
  view: "",
  q: "",
  dept: [] as string[],
  status: [] as string[],
  type: [] as string[],
};

const NO_DEPARTMENT = "none";
const NONE: string[] = [];

/** The summary strip doubles as the status filter: a count you can click. */
const SUMMARY: { key: string; label: string; statuses: string[] }[] = [
  { key: "all", label: "Everyone", statuses: [] },
  { key: "active", label: "Active", statuses: ["active"] },
  { key: "probation", label: "Probation", statuses: ["probation"] },
  {
    key: "leaving",
    label: "Leaving",
    statuses: ["notice_period", "resigned", "terminated"],
  },
];

function sameSet(a: string[], b: string[]) {
  return a.length === b.length && a.every((v) => b.includes(v));
}

function toggleValue(list: string[], value: string) {
  return list.includes(value)
    ? list.filter((v) => v !== value)
    : [...list, value];
}

export default function PeoplePage() {
  // useUrlState reads the search params, which needs a Suspense boundary to prerender.
  return (
    <Suspense fallback={null}>
      <People />
    </Suspense>
  );
}

/**
 * The directory. Everyone on staff can browse it; the server cuts each
 * person down to what the viewer may see. HR and super admins also get the
 * HR columns, quick edit, bulk changes, who reports to whom, and the profile
 * changes waiting for them (`?view=requests`).
 */
function People() {
  const me = useQuery(api.hrms.me);
  const canManage = !!me && atLeast(me.role, "hr");
  const departments = useQuery(api.hrDepartments.list);
  // The whole directory once; every filter below is instant and local.
  const employees = useQuery(api.hrEmployees.list, {});
  // HR's side of each row: the account, the team lead suggestion, and whether the row is theirs to change.
  const hrRows = useQuery(api.hrms.people, canManage ? {} : "skip");
  const waiting = useQuery(
    api.hrChangeRequests.pending,
    canManage ? {} : "skip",
  );

  const [filters, setFilters] = useUrlState(FILTER_DEFAULTS);
  const search = filters.q;
  const setSearch = (q: string) => setFilters({ q });
  const query = useDeferredValue(search.trim().toLowerCase());
  const deptFilter = filters.dept;
  // The status and type filters are HR's: other staff are not sent those fields.
  const statusFilter = canManage ? filters.status : NONE;
  const typeFilter = canManage ? filters.type : NONE;
  const showRequests = canManage && filters.view === "requests";

  const rows = useMemo<DirectoryRow[] | undefined>(() => {
    if (!employees || (canManage && !hrRows)) return undefined;
    const hr = new Map((hrRows ?? []).map((r) => [r.employeeId, r]));
    return employees.map((e) => ({ ...e, hr: hr.get(e._id) }));
  }, [employees, hrRows, canManage]);

  const counts = useMemo(() => {
    const all = rows ?? [];
    const by = (statuses: string[]) =>
      statuses.length === 0
        ? all.length
        : all.filter((e) => statuses.includes(e.status ?? "active")).length;
    return Object.fromEntries(SUMMARY.map((s) => [s.key, by(s.statuses)]));
  }, [rows]);

  const filtered = useMemo<DirectoryRow[]>(() => {
    return (rows ?? []).filter((e) => {
      if (
        deptFilter.length > 0 &&
        !deptFilter.includes(e.departmentId ?? NO_DEPARTMENT)
      ) {
        return false;
      }
      if (
        statusFilter.length > 0 &&
        !statusFilter.includes(e.status ?? "active")
      ) {
        return false;
      }
      if (
        typeFilter.length > 0 &&
        !typeFilter.includes(e.employmentType ?? "")
      ) {
        return false;
      }
      if (!query) return true;
      return [
        e.name,
        e.email ?? "",
        e.employeeCode ?? "",
        e.designation,
        e.departmentName ?? "",
        e.managerName ?? "",
      ]
        .join(" ")
        .toLowerCase()
        .includes(query);
    });
  }, [rows, deptFilter, statusFilter, typeFilter, query]);

  const hasFilters =
    Boolean(search) ||
    deptFilter.length > 0 ||
    statusFilter.length > 0 ||
    typeFilter.length > 0;

  const clearFilters = () =>
    setFilters({ q: "", dept: [], status: [], type: [] });

  const departmentOptions = (departments ?? []).map((d) => ({
    _id: d._id,
    name: d.name,
  }));
  const unset = (rows ?? []).filter((r) => !r.managerId).length;

  return (
    <div data-hrms="" className="p-4 sm:p-6 lg:p-8">
      <PageHeader
        description={
          showRequests
            ? "Changes people have asked for on their own profile. Approving one updates their record."
            : canManage
            ? `Everyone on staff and who they report to. Leave and other approvals go up this line.${
                rows && unset
                  ? ` ${unset} of ${rows.length} have no reporting manager.`
                  : ""
              }`
            : "Everyone on staff and who they report to."
        }
        actions={
          canManage ? (
            <>
              <Segmented
                aria-label="View"
                value={showRequests ? "requests" : ""}
                onChange={(view) => setFilters({ view })}
                options={[
                  { value: "", label: "Directory" },
                  {
                    value: "requests",
                    label: waiting?.length
                      ? `Change requests (${waiting.length})`
                      : "Change requests",
                  },
                ]}
              />
              {!showRequests && (
                <Button
                  variant="outline"
                  onClick={() => exportEmployeesCsv(filtered)}
                >
                  <Download aria-hidden />
                  Export CSV
                </Button>
              )}
            </>
          ) : null
        }
      />

      {showRequests ? (
        <ChangeRequests />
      ) : (
        <>
          {canManage && (
            <div
              className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4"
              role="group"
              aria-label="Filter by status"
            >
              {SUMMARY.map((item) => {
                const pressed = sameSet(statusFilter, item.statuses);
                const tone =
                  item.statuses.length === 1 ? toneFor(item.statuses[0]) : null;
                return (
                  <button
                    key={item.key}
                    type="button"
                    aria-pressed={pressed}
                    onClick={() =>
                      setFilters({ status: pressed ? [] : item.statuses })
                    }
                    className={cn(
                      "flex items-center justify-between gap-2 rounded-lg border bg-card px-3 py-2 text-left transition-colors duration-150 hover:bg-accent",
                      pressed &&
                        "border-primary/40 bg-primary-subtle hover:bg-primary-subtle",
                    )}
                  >
                    <span className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                      {tone && (
                        <span
                          className={cn("size-2 rounded-full", TONE_DOT[tone])}
                          aria-hidden
                        />
                      )}
                      {item.label}
                    </span>
                    <span
                      className={cn(
                        "text-lg font-semibold tabular-nums",
                        pressed && "text-primary-ink",
                      )}
                    >
                      {rows === undefined ? "-" : counts[item.key]}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          <div className="mb-3 flex flex-wrap items-center gap-2">
            <div className="relative min-w-56 flex-1 sm:max-w-sm">
              <Search
                className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search name, email, code, designation"
                aria-label="Search people"
                className="pr-8 pl-8"
              />
              {search && (
                <Button
                  variant="ghost"
                  size="icon-xs"
                  onClick={() => setSearch("")}
                  className="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground"
                >
                  <X aria-hidden />
                  <span className="sr-only">Clear search</span>
                </Button>
              )}
            </div>

            <FilterToolbox
              label="Department"
              count={deptFilter.length}
              options={[
                ...departmentOptions.map((d) => ({
                  value: d._id as string,
                  label: d.name,
                })),
                { value: NO_DEPARTMENT, label: "No department" },
              ]}
              selected={deptFilter}
              onToggle={(v) =>
                setFilters((p) => ({ ...p, dept: toggleValue(p.dept, v) }))
              }
              onClear={() => setFilters({ dept: [] })}
            />
            {canManage && (
              <>
                <FilterToolbox
                  label="Status"
                  count={statusFilter.length}
                  options={EMPLOYEE_STATUSES.map((s) => ({
                    value: s.value,
                    label: s.label,
                  }))}
                  selected={statusFilter}
                  onToggle={(v) =>
                    setFilters((p) => ({
                      ...p,
                      status: toggleValue(p.status, v),
                    }))
                  }
                  onClear={() => setFilters({ status: [] })}
                />
                <FilterToolbox
                  label="Type"
                  count={typeFilter.length}
                  options={EMPLOYMENT_TYPES.map((t) => ({
                    value: t.value,
                    label: t.label,
                  }))}
                  selected={typeFilter}
                  onToggle={(v) =>
                    setFilters((p) => ({ ...p, type: toggleValue(p.type, v) }))
                  }
                  onClear={() => setFilters({ type: [] })}
                />
              </>
            )}

            {hasFilters && (
              <Button variant="ghost" size="sm" onClick={clearFilters}>
                <X aria-hidden />
                Clear
              </Button>
            )}
          </div>

          {rows === undefined ? (
            <Skeleton className="h-96 w-full rounded-xl" />
          ) : filtered.length === 0 ? (
            <EmptyState
              icon={<Users className="size-5" />}
              title={hasFilters ? "Nobody matches" : "Nobody here yet"}
              description={
                hasFilters
                  ? "Nothing matches the search and filters."
                  : "People show here once they have an account."
              }
              action={
                hasFilters ? (
                  <Button variant="outline" onClick={clearFilters}>
                    Clear filters
                  </Button>
                ) : null
              }
            />
          ) : (
            <EmployeeTable
              rows={filtered}
              everyone={rows}
              departments={departmentOptions}
              canManage={canManage}
              viewerId={me?.employeeId ?? null}
            />
          )}

          {canManage && (
            <p className="mt-3 text-xs text-muted-foreground">
              Click a row to open it, or tick rows to change several at once.
              People are added from{" "}
              <Link href="/users" className="underline underline-offset-4">
                Users &amp; Teams
              </Link>
              : invite someone there and they show here. Departments are in{" "}
              <Link
                href="/hrms/settings"
                className="underline underline-offset-4"
              >
                Settings
              </Link>
              .
            </p>
          )}
        </>
      )}
    </div>
  );
}

function FilterToolbox({
  label,
  count,
  options,
  selected,
  onToggle,
  onClear,
}: {
  label: string;
  count: number;
  options: { value: string; label: string }[];
  selected: string[];
  onToggle: (value: string) => void;
  onClear: () => void;
}) {
  return (
    <Toolbox
      title={label}
      width="w-56"
      trigger={
        <Button variant="outline" size="sm" aria-pressed={count > 0}>
          <Settings2 className="text-muted-foreground" aria-hidden />
          {label}
          {count > 0 && (
            <span className="rounded-full bg-primary-subtle px-1.5 text-[11px] font-medium text-primary-ink tabular-nums">
              {count}
            </span>
          )}
          <ChevronDown className="text-muted-foreground" aria-hidden />
        </Button>
      }
    >
      {options.map((option) => (
        <ToolboxItem
          key={option.value}
          label={option.label}
          checked={selected.includes(option.value)}
          closeOnSelect={false}
          onSelect={() => onToggle(option.value)}
        />
      ))}
      {count > 0 && (
        <>
          <div role="separator" className="my-1 h-px bg-border" />
          <ToolboxItem icon={X} label="Clear" onSelect={onClear} />
        </>
      )}
    </Toolbox>
  );
}
