"use client";

import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { PageHeader, Panel, PanelEmpty } from "@/components/ui";

type Person = { employeeId: string; name: string; designation?: string };

function PersonRow({ person }: { person: Person }) {
  return (
    <li className="flex items-baseline justify-between gap-3 px-4 py-2.5">
      <span className="text-[13px] font-medium text-[var(--text-primary)]">{person.name}</span>
      {person.designation && <span className="text-[12px] text-[var(--text-muted)]">{person.designation}</span>}
    </li>
  );
}

/** My own HR page. Attendance, leave, payslips and documents join it as they are built. */
export default function MyHrPage() {
  const me = useQuery(api.hrms.me);
  if (!me) return null;

  return (
    <div className="p-4 sm:p-6 lg:p-8">
      <PageHeader title="My HR" subtitle="Who you report to. Your leave and other requests will go to them first." />
      <div className="grid max-w-3xl gap-4 sm:grid-cols-2">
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
    </div>
  );
}
