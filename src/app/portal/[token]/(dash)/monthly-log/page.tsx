"use client";

import { useQuery } from "convex/react";
import { useMemo, useState } from "react";
import { api } from "@/convex/_generated/api";
import { ClipboardList, Package } from "lucide-react";
import {
  MonthChips,
  PortalCard,
  PortalCardHeader,
  EmptyState,
  formatDate,
  monthLabel,
} from "@/components/portal/shared";
import { PortalListRow, PortalPageHeader, PortalSkeleton, PortalStatusChip } from "@/components/portal/ui";

export default function PortalMonthlyLogPage() {
  const session = useQuery(api.clientPortal.getPortalSession);
  const log = useQuery(api.clientPortal.getMonthlyLog);
  const [selectedMonth, setSelectedMonth] = useState("");

  const byMonth = useMemo(() => {
    if (!log) return {};
    const entries = selectedMonth ? log.entries.filter((e: any) => e.monthKey === selectedMonth) : log.entries;
    const map: Record<string, any[]> = {};
    for (const e of entries) {
      if (!map[e.monthKey]) map[e.monthKey] = [];
      map[e.monthKey].push(e);
    }
    return map;
  }, [log, selectedMonth]);

  if (!session || log === undefined) {
    return (
      <div className="p-4 sm:p-6 lg:p-8 space-y-4">
        <div className="p-shimmer h-6 w-48" />
        <PortalSkeleton rows={5} />
      </div>
    );
  }
  if (!log) return null;

  const months = Object.keys(byMonth).sort().reverse();

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-5">
      <PortalPageHeader
        title="Monthly log"
        description="Completed tasks that were requested through this portal, month by month."
      />

      {log.months.length > 1 && (
        <MonthChips months={log.months} selected={selectedMonth} onSelect={setSelectedMonth} />
      )}

      {months.length === 0 ? (
        <PortalCard>
          <EmptyState
            icon={<ClipboardList className="h-6 w-6" />}
            title="Nothing completed yet"
            hint="Completed tasks and their deliverables will be logged here."
          />
        </PortalCard>
      ) : (
        <div className="space-y-4">
          {months.map((month) => (
            <PortalCard key={month}>
              <PortalCardHeader title={monthLabel(month)} count={byMonth[month].length} />
              {byMonth[month].map((e: any) => (
                <PortalListRow
                  key={e._id}
                  icon={<span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: "var(--p-success)" }} />}
                  title={e.title}
                  meta={`${formatDate(e.completedAt)}${e.requestedBy ? ` · Requested by ${e.requestedBy}` : ""}${e.tag ? ` · ${e.tag}` : ""}`}
                  right={
                    <>
                      {e.deliverableCount > 0 && (
                        <span className="inline-flex items-center gap-1 text-[12px] font-medium tabular-nums text-[var(--p-text-2)]">
                          <Package className="h-3 w-3 text-[var(--p-text-3)]" />
                          {e.deliverableCount}
                        </span>
                      )}
                      <PortalStatusChip label="Completed" dotColor="var(--p-success)" />
                    </>
                  }
                />
              ))}
            </PortalCard>
          ))}
        </div>
      )}
    </div>
  );
}
