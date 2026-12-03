"use client";

import { useQuery } from "convex/react";
import { UserRound, Users } from "lucide-react";
import { useState } from "react";

import { AppSelect } from "@/components/hrms/app-select";
import { AttendanceMonth } from "@/components/hrms/attendance/attendance-month";
import { DayRoster } from "@/components/hrms/attendance/day-roster";
import { MonthTeam } from "@/components/hrms/attendance/month-team";
import { MyRange } from "@/components/hrms/attendance/my-range";
import { WeekMatrix } from "@/components/hrms/attendance/week-matrix";
import { DateNav } from "@/components/hrms/date-nav";
import { PageHeader } from "@/components/hrms/page-header";
import { Segmented } from "@/components/hrms/segmented";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import { useStoredState } from "@/components/hrms/hooks/use-stored-state";
import { monthRange, weekRange } from "@/lib/hrms/dates";
import { todayKey } from "@/lib/hrms/format";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";

import { CheckInControl } from "@/components/hrms/attendance/check-in-control";
import { RegularizationPanel } from "@/components/hrms/attendance/regularization-panel";
import { WorkFromHomePanel } from "@/components/hrms/attendance/work-from-home-panel";

type View = "day" | "week" | "month";
type Scope = "me" | "team";

export default function AttendancePage() {
  const viewer = useQuery(api.hrms.me);
  const departments = useQuery(api.hrDepartments.list);

  const [view, setView] = useStoredState<View>("hrms.attendance.view", "day");
  const [scopePref, setScope] = useStoredState<Scope>(
    "hrms.attendance.scope",
    "team",
  );
  const [date, setDate] = useState(todayKey());
  const [departmentId, setDepartmentId] = useState<Id<"hrDepartments"> | "">("");

  const role = viewer?.role ?? null;
  const me = viewer?.employeeId ?? null;
  const canSeeTeam = role === "manager" || role === "hr" || role === "admin";
  const canEdit = role === "hr" || role === "admin";
  // HR's own row is another HR person's or a super admin's to edit (the
  // server refuses it); a super admin may edit their own.
  const ownId = role === "admin" ? null : me;
  const scope: Scope = canSeeTeam ? scopePref : "me";

  const week = weekRange(date);
  const month = monthRange(date);

  let content: React.ReactNode;
  if (!me) {
    content = <Skeleton className="h-80 w-full rounded-xl" />;
  } else if (scope === "me") {
    content =
      view === "month" ? (
        <AttendanceMonth
          employeeId={me}
          year={month.year}
          month={month.month}
          hideNav
        />
      ) : (
        <MyRange
          employeeId={me}
          date={date}
          view={view}
          onDateChange={setDate}
        />
      );
  } else if (view === "day") {
    content = (
      <DayRoster
        date={date}
        departmentId={departmentId}
        canEdit={canEdit}
        ownId={ownId}
      />
    );
  } else if (view === "week") {
    content = (
      <WeekMatrix
        start={week.start}
        end={week.end}
        departmentId={departmentId}
        canEdit={canEdit}
        ownId={ownId}
      />
    );
  } else {
    content = (
      <MonthTeam
        start={month.start}
        end={month.end}
        year={month.year}
        month={month.month}
        departmentId={departmentId}
      />
    );
  }

  return (
    <div data-hrms="" className="p-4 sm:p-6 lg:p-8">
      <PageHeader
        description={
          scope === "me"
            ? "Your daily log, by day, week or month."
            : "Who is in across the team, and where the gaps are."
        }
        actions={<CheckInControl />}
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Segmented
          aria-label="View"
          value={view}
          onChange={setView}
          options={[
            { value: "day", label: "Day" },
            { value: "week", label: "Week" },
            { value: "month", label: "Month" },
          ]}
        />
        <DateNav date={date} unit={view} onChange={setDate} />
        <div className="flex-1" />
        {canSeeTeam && (
          <Segmented
            aria-label="Scope"
            value={scope}
            onChange={setScope}
            options={[
              { value: "me", label: "Me", icon: UserRound },
              { value: "team", label: "Team", icon: Users },
            ]}
          />
        )}
        {canSeeTeam && scope === "team" && (
          <div className="w-44">
            <AppSelect
              value={departmentId}
              onChange={(v) => setDepartmentId(v as Id<"hrDepartments"> | "")}
              placeholder="All departments"
              options={[
                { value: "", label: "All departments" },
                ...(departments ?? []).map((d) => ({
                  value: d._id,
                  label: d.name,
                })),
              ]}
            />
          </div>
        )}
      </div>

      {content}
      <RegularizationPanel canDecide={canSeeTeam} />
      <WorkFromHomePanel canSeeTeam={canSeeTeam} />
    </div>
  );
}
