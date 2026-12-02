"use client";

import { useQuery } from "convex/react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";

import { ChecklistPanel } from "@/components/hrms/checklists/checklist-panel";
import { DocumentVault } from "@/components/hrms/documents/document-vault";
import {
  PersonalCard,
  WorkCard,
} from "@/components/hrms/employees/profile-cards";
import { ChangeRequestForm } from "@/components/hrms/profile/change-request-form";
import { StatusBadge } from "@/components/hrms/status-badge";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@/components/hrms/ui/avatar";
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
import { Panel, PanelEmpty } from "@/components/ui";
import { formatDate, initials } from "@/lib/hrms/format";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";

type Person = {
  employeeId: Id<"employees">;
  name: string;
  designation?: string;
};

function PersonRow({ person }: { person: Person }) {
  return (
    <li className="flex items-baseline justify-between gap-3 px-4 py-2.5">
      <Link
        href={`/hrms/people/${person.employeeId}`}
        className="text-[13px] font-medium text-[var(--text-primary)] underline-offset-4 hover:underline"
      >
        {person.name}
      </Link>
      {person.designation && (
        <span className="text-[12px] text-[var(--text-muted)]">
          {person.designation}
        </span>
      )}
    </li>
  );
}

const TABS = ["details", "documents", "checklists"];

export default function MyHrPage() {
  return (
    <Suspense fallback={null}>
      <MyHr />
    </Suspense>
  );
}

/** My own HR page: who I report to, my details on file, my documents and my checklists. */
function MyHr() {
  // Notices link here with ?tab=documents. The link picks the tab when it
  // arrives; after that the tab is the person's own choice.
  const urlTab = useSearchParams().get("tab");
  const [tab, setTab] = useState(urlTab ?? "details");
  const [seenUrlTab, setSeenUrlTab] = useState(urlTab);
  if (urlTab !== seenUrlTab) {
    setSeenUrlTab(urlTab);
    if (urlTab) setTab(urlTab);
  }

  const me = useQuery(api.hrms.me);
  const employee = useQuery(
    api.hrEmployees.get,
    me?.employeeId ? { employeeId: me.employeeId } : "skip",
  );
  if (!me?.employeeId) return null;

  return (
    <div data-hrms="" className="p-4 sm:p-6 lg:p-8">
      {employee ? (
        <div className="mb-6 flex items-center gap-4">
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
            </h2>
            <p className="text-sm text-muted-foreground">
              {[employee.designation, employee.departmentName]
                .filter(Boolean)
                .join(", ")}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <StatusBadge status={employee.status} />
              {employee.employeeCode && (
                <span className="rounded bg-muted px-2 py-0.5 font-mono text-xs text-muted-foreground">
                  {employee.employeeCode}
                </span>
              )}
              {employee.exitDate && (
                <span className="text-xs text-muted-foreground">
                  Last working day {formatDate(employee.exitDate)}
                </span>
              )}
            </div>
          </div>
        </div>
      ) : (
        <Skeleton className="mb-6 h-16 w-72" />
      )}

      <Tabs value={TABS.includes(tab) ? tab : "details"} onValueChange={setTab}>
        <TabsList className="flex h-auto flex-wrap">
          <TabsTrigger value="details">Details</TabsTrigger>
          <TabsTrigger value="documents">Documents</TabsTrigger>
          <TabsTrigger value="checklists">Checklists</TabsTrigger>
        </TabsList>

        <TabsContent value="details" className="mt-6 space-y-6">
          <div className="grid gap-6 lg:grid-cols-2">
            <Panel title="You report to">
              {me.manager ? (
                <ul>
                  <PersonRow person={me.manager} />
                </ul>
              ) : (
                <PanelEmpty>Not set yet. HR sets this.</PanelEmpty>
              )}
            </Panel>
            {me.reports.length > 0 && (
              <Panel title="Report to you" count={me.reports.length}>
                <ul className="divide-y divide-[var(--border-subtle)]">
                  {me.reports.map((person) => (
                    <PersonRow key={person.employeeId} person={person} />
                  ))}
                </ul>
              </Panel>
            )}
          </div>

          {employee ? (
            <div className="grid gap-6 lg:grid-cols-2">
              <PersonalCard employee={employee} />
              <WorkCard employee={employee} full />
              {/* A super admin edits their own record directly, above. */}
              {!employee.canEdit && (
                <Card className="lg:col-span-2">
                  <CardHeader>
                    <CardTitle>Ask HR to change your bank or PAN</CardTitle>
                    <CardDescription>
                      HR checks the change and approves it. Until then your
                      record stays as it is. For anything else on this page,
                      ask HR.
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    <ChangeRequestForm employee={employee} />
                  </CardContent>
                </Card>
              )}
            </div>
          ) : (
            <Skeleton className="h-64 w-full rounded-xl" />
          )}
        </TabsContent>

        <TabsContent value="documents" className="mt-6">
          <DocumentVault employeeId={me.employeeId} />
        </TabsContent>
        <TabsContent value="checklists" className="mt-6">
          <ChecklistPanel employeeId={me.employeeId} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
