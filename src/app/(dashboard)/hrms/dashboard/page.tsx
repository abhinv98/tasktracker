"use client";

import { useQuery } from "convex/react";
import { FunctionReturnType } from "convex/server";
import { CalendarCheck, ClipboardList, Palmtree, UserCheck, Users } from "lucide-react";
import Link from "next/link";
import { ReactNode } from "react";

import { CheckInControl } from "@/components/hrms/attendance/check-in-control";
import { PageHeader } from "@/components/hrms/page-header";
import { StatCard } from "@/components/hrms/stat-card";
import { StatusBadge } from "@/components/hrms/status-badge";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/hrms/ui/avatar";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/hrms/ui/card";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import { api } from "@/convex/_generated/api";
import { dayLabel } from "@/lib/hrms/dates";
import { formatDate, formatDuration, formatTime, initials } from "@/lib/hrms/format";

type Overview = FunctionReturnType<typeof api.hrDashboard.overview>;
type Board = NonNullable<Overview["team"]>;
type BoardRow = Board["people"][number];

const linkClass = "text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline";

const days = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;

/** The viewer's own day in a few words, and the line under it. */
function myDay(me: Overview["me"]): { value: string; hint?: string } {
  if (!me) return { value: "Not started", hint: "Your first day is still ahead" };
  switch (me.state) {
    case "present":
      return {
        value: me.checkOutAt ? "Checked out" : me.checkInAt ? `In since ${formatTime(me.checkInAt)}` : "Present",
        hint: me.checkOutAt
          ? `Worked ${formatDuration(me.workedMinutes)}`
          : me.lateMinutes
            ? `Late by ${formatDuration(me.lateMinutes)}`
            : undefined,
      };
    case "on_leave":
      return { value: "On leave" };
    case "absent":
      return { value: "Marked absent", hint: "If you were working, ask for a fix in Attendance" };
    case "off":
      return { value: "Day off", hint: me.holidayName ?? undefined };
    case "not_checked_in":
      return { value: "Not checked in" };
  }
}

export default function HrmsDashboardPage() {
  const data = useQuery(api.hrDashboard.overview);

  if (data === undefined) {
    return (
      <div data-hrms="" className="p-4 sm:p-6 lg:p-8">
        <Skeleton className="mb-5 h-8 w-72" />
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-24 rounded-xl" />
          ))}
        </div>
        <div className="mt-6 grid gap-6 lg:grid-cols-3">
          <Skeleton className="h-72 rounded-xl lg:col-span-2" />
          <Skeleton className="h-72 rounded-xl" />
        </div>
      </div>
    );
  }

  const { company, team, waiting } = data;
  const mine = myDay(data.me);
  const waitingTotal = waiting
    ? waiting.leave + waiting.corrections + waiting.compOff + (company?.changeRequests ?? 0)
    : 0;

  // One row of figures, most useful first, topped up with leave balances.
  const tiles: ReactNode[] = [
    <Link key="day" href="/hrms/attendance">
      <StatCard
        className="h-full"
        label="Your day"
        value={mine.value}
        hint={mine.hint}
        icon={CalendarCheck}
        tone={data.me?.state === "present" ? "positive" : "default"}
      />
    </Link>,
  ];
  if (waiting) {
    tiles.push(
      <StatCard
        className="h-full"
        key="waiting"
        label="Waiting for you"
        value={waitingTotal}
        hint={waitingTotal === 0 ? "Nothing to approve" : "See the list below"}
        icon={ClipboardList}
        tone={waitingTotal > 0 ? "warning" : "default"}
      />,
    );
  }
  if (company) {
    tiles.push(
      <Link key="company" href="/hrms/attendance">
        <StatCard
          className="h-full"
          label="People"
          value={company.total}
          hint={`${company.present} in today, ${company.onLeave} on leave`}
          icon={Users}
        />
      </Link>,
    );
  }
  if (team) {
    tiles.push(
      <Link key="team" href="/hrms/attendance">
        <StatCard
          className="h-full"
          label="Your team in today"
          value={`${team.present} of ${team.total}`}
          hint={`${team.onLeave} on leave, ${team.notCheckedIn} not checked in`}
          icon={UserCheck}
        />
      </Link>,
    );
  }
  for (const balance of data.balances) {
    if (tiles.length >= 4) break;
    tiles.push(
      <Link key={balance.leaveTypeId} href="/hrms/leave">
        <StatCard
          className="h-full"
          // The type's own name ("Casual Leave"), so the word is never doubled.
          label={balance.name}
          value={balance.remaining}
          hint={`left of ${days(balance.allocated)}`}
          icon={Palmtree}
        />
      </Link>,
    );
  }

  return (
    <div data-hrms="" className="p-4 sm:p-6 lg:p-8">
      <PageHeader description={`${dayLabel(data.today)}. Hello, ${data.name}.`} actions={<CheckInControl />} />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{tiles}</div>

      <div className="mt-6 grid items-start gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {waiting && (
            <Panel title="Waiting for you" description="Requests only you can settle.">
              <CountRow label="Leave requests" count={waiting.leave} href="/hrms/leave?tab=approvals" />
              <CountRow
                label="Attendance corrections"
                count={waiting.corrections}
                href="/hrms/attendance?view=requests"
              />
              <CountRow label="Comp-off claims" count={waiting.compOff} href="/hrms/leave?tab=compoff" />
              {company && (
                <CountRow label="Profile changes" count={company.changeRequests} href="/hrms/people?view=requests" />
              )}
            </Panel>
          )}

          {company && <TodayBoard title="Everyone today" board={company} outOnly />}
          {team && <TodayBoard title="Your team today" board={team} />}

          {company && (
            <Panel
              title="Coming up"
              description="The next 30 days."
              action={
                <Link href="/hrms/checklists" className={linkClass}>
                  {company.openChecklists} open {company.openChecklists === 1 ? "checklist" : "checklists"}
                </Link>
              }
            >
              <DatedList
                title="Probation ending"
                empty="No probation ends soon."
                today={data.today}
                rows={company.probationsEnding.map((p) => ({ ...p, key: p.employeeId, label: p.name }))}
              />
              <DatedList
                title="Last working days"
                empty="Nobody is leaving soon."
                today={data.today}
                rows={company.exitsComing.map((p) => ({ ...p, key: p.employeeId, label: p.name }))}
              />
              <DatedList
                title="Documents expiring"
                empty="No document expires soon."
                today={data.today}
                rows={company.documentsExpiring.map((d) => ({
                  ...d,
                  key: d._id,
                  label: `${d.employeeName}: ${d.name}`,
                }))}
              />
            </Panel>
          )}

          <Panel
            title="Announcements"
            action={
              <Link href="/hrms/announcements" className={linkClass}>
                View all
              </Link>
            }
          >
            {data.announcements.length === 0 ? (
              <Empty>Nothing posted yet.</Empty>
            ) : (
              data.announcements.map((item) => (
                <div key={item._id} className="border-b pb-3 last:border-0 last:pb-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm font-medium">{item.title}</p>
                    {item.pinned && (
                      <span className="rounded bg-primary-subtle px-1.5 py-0.5 text-[10px] font-medium text-primary-ink">
                        Pinned
                      </span>
                    )}
                  </div>
                  <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{item.body}</p>
                  <p className="mt-1.5 text-xs text-muted-foreground">
                    {item.authorName}, {formatDate(new Date(item.publishedAt + 19_800_000).toISOString().slice(0, 10))}
                  </p>
                </div>
              ))
            )}
          </Panel>
        </div>

        <div className="space-y-6">
          <Panel
            title="Your leave"
            action={
              <Link href="/hrms/leave" className={linkClass}>
                Apply
              </Link>
            }
          >
            {data.balances.length === 0 ? (
              <Empty>No leave types are set up yet.</Empty>
            ) : (
              data.balances.map((balance) => (
                <div key={balance.leaveTypeId} className="flex items-baseline justify-between gap-3 text-sm">
                  <span>{balance.name}</span>
                  <span className="text-muted-foreground">
                    <span className="font-medium text-foreground tabular-nums">{balance.remaining}</span> of{" "}
                    {days(balance.allocated)} left
                  </span>
                </div>
              ))
            )}
          </Panel>

          <Panel
            title="Your checklist steps"
            action={
              <Link href="/hrms/checklists" className={linkClass}>
                All checklists
              </Link>
            }
          >
            {data.checklistItems.length === 0 ? (
              <Empty>Nothing for you to do.</Empty>
            ) : (
              data.checklistItems.map((item) => (
                <Link
                  key={item._id}
                  href={`/hrms/checklists?id=${item.checklistId}`}
                  className="-mx-2 block rounded-md px-2 py-1 transition-colors duration-150 hover:bg-muted"
                >
                  <p className="text-sm font-medium">{item.title}</p>
                  <p className={item.due === "overdue" ? "text-xs text-danger-ink" : "text-xs text-muted-foreground"}>
                    {item.kind === "onboarding" ? "Joining" : "Leaving"}: {item.employeeName}
                    {item.dueDate && `, due ${formatDate(item.dueDate)}`}
                    {item.due === "overdue" && " (overdue)"}
                  </p>
                </Link>
              ))
            )}
          </Panel>

          <Panel title="Upcoming holidays">
            {data.holidays.length === 0 ? (
              <Empty>No holidays are listed yet.</Empty>
            ) : (
              data.holidays.map((holiday) => (
                <div key={holiday._id} className="flex items-baseline justify-between gap-3 text-sm">
                  <span>
                    {holiday.name}
                    {holiday.optional && <span className="text-xs text-muted-foreground"> (optional)</span>}
                  </span>
                  <span className="text-xs whitespace-nowrap text-muted-foreground">{dayLabel(holiday.date)}</span>
                </div>
              ))
            )}
          </Panel>
        </div>
      </div>
    </div>
  );
}

function Panel({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
        {action && <CardAction>{action}</CardAction>}
      </CardHeader>
      <CardContent className="space-y-3">{children}</CardContent>
    </Card>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="text-sm text-muted-foreground">{children}</p>;
}

function CountRow({ label, count, href }: { label: string; count: number; href: string }) {
  return (
    <Link
      href={href}
      className="-mx-2 flex items-center justify-between gap-3 rounded-md px-2 py-1 text-sm transition-colors duration-150 hover:bg-muted"
    >
      <span className={count === 0 ? "text-muted-foreground" : undefined}>{label}</span>
      <span
        className={
          count === 0
            ? "text-muted-foreground tabular-nums"
            : "rounded-full bg-warning-surface px-2 py-0.5 text-xs font-medium text-warning-ink tabular-nums"
        }
      >
        {count}
      </span>
    </Link>
  );
}

function DatedList({
  title,
  empty,
  today,
  rows,
}: {
  title: string;
  empty: string;
  today: string;
  rows: { key: string; label: string; employeeId: string; date: string }[];
}) {
  return (
    <div>
      <p className="mb-1 text-xs font-medium text-muted-foreground">{title}</p>
      {rows.length === 0 ? (
        <Empty>{empty}</Empty>
      ) : (
        rows.map((row) => (
          <Link
            key={row.key}
            href={`/hrms/people/${row.employeeId}`}
            className="-mx-2 flex items-baseline justify-between gap-3 rounded-md px-2 py-1 text-sm transition-colors duration-150 hover:bg-muted"
          >
            <span className="min-w-0 truncate">{row.label}</span>
            <span className={row.date < today ? "text-xs whitespace-nowrap text-danger-ink" : "text-xs whitespace-nowrap text-muted-foreground"}>
              {formatDate(row.date)}
              {row.date < today && " (passed)"}
            </span>
          </Link>
        ))
      )}
    </div>
  );
}

/** Who is in and who is not. `outOnly` leaves out the people who are in or off, for the whole company. */
function TodayBoard({ title, board, outOnly = false }: { title: string; board: Board; outOnly?: boolean }) {
  const people = outOnly
    ? board.people.filter((p) => p.state !== "present" && p.state !== "off")
    : board.people;
  const counts: [string, number][] = [
    ["Present", board.present],
    ["On leave", board.onLeave],
    ["Absent", board.absent],
    ["Not checked in", board.notCheckedIn],
  ];
  return (
    <Panel
      title={title}
      description={board.off > 0 ? `${board.off} with the day off.` : undefined}
      action={
        <Link href="/hrms/attendance" className={linkClass}>
          Open attendance
        </Link>
      }
    >
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {counts.map(([label, count]) => (
          <div key={label} className="rounded-lg bg-muted px-3 py-2">
            <p className="text-xs text-muted-foreground">{label}</p>
            <p className="text-xl font-semibold tabular-nums">{count}</p>
          </div>
        ))}
      </div>
      {board.total === 0 ? (
        <Empty>Nobody to show today.</Empty>
      ) : people.length === 0 ? (
        <Empty>Everyone expected today is in.</Empty>
      ) : (
        <ul className="divide-y">
          {people.map((person) => (
            <PersonRow key={person.employeeId} person={person} />
          ))}
        </ul>
      )}
    </Panel>
  );
}

function PersonRow({ person }: { person: BoardRow }) {
  return (
    <li>
      <Link
        href={`/hrms/people/${person.employeeId}`}
        className="-mx-2 flex items-center gap-3 rounded-md px-2 py-1.5 transition-colors duration-150 hover:bg-muted"
      >
        <Avatar size="sm">
          {person.avatarUrl && <AvatarImage src={person.avatarUrl} alt="" />}
          <AvatarFallback>{initials(person.name)}</AvatarFallback>
        </Avatar>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{person.name}</p>
          {person.designation && <p className="truncate text-xs text-muted-foreground">{person.designation}</p>}
        </div>
        {person.state === "present" && person.checkInAt && (
          <span className="text-xs whitespace-nowrap text-muted-foreground">{formatTime(person.checkInAt)}</span>
        )}
        <StatusBadge status={person.state} />
      </Link>
    </li>
  );
}
