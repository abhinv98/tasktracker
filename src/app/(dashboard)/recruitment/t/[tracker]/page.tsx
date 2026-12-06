"use client";

import { Suspense } from "react";
import { useParams } from "next/navigation";
import { EmptyState } from "@/components/ui";
import { TrackerView } from "@/components/recruitment/TrackerView";
import { DailyLog } from "@/components/recruitment/DailyLog";
import { isTracker } from "@/convex/lib/hrTrackers";

/** /recruitment/t/<tracker>: any one of the HR trackers. */
export default function TrackerPage() {
  const key = String(useParams().tracker ?? "");
  if (!isTracker(key)) {
    return (
      <div className="p-4 sm:p-6 lg:p-8">
        <EmptyState title="No such tracker" description="Pick one from the menu on the left." />
      </div>
    );
  }
  return (
    <Suspense>
      {/* The daily log is written one day at a time, not one row at a time. */}
      {key === "log" ? <DailyLog /> : <TrackerView key={key} tracker={key} />}
    </Suspense>
  );
}
