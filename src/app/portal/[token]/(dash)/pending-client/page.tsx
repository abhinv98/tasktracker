"use client";

import { useQuery } from "convex/react";
import { useParams } from "next/navigation";
import { api } from "@/convex/_generated/api";
import { PortalPageHeader, PortalSkeleton } from "@/components/portal/ui";
import { WaitingForYou } from "@/components/portal/WaitingForYou";

export default function PortalPendingClientPage() {
  const params = useParams();
  const token = params.token as string;
  const session = useQuery(api.clientPortal.getPortalSession);

  if (!session) {
    return (
      <div className="p-4 sm:p-6 lg:p-8 space-y-4">
        <div className="p-shimmer h-6 w-56" />
        <PortalSkeleton rows={4} />
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-5">
      <PortalPageHeader
        title="Your pending work"
        description="Approve work, ask for changes, or answer the team. Each item can be done right here."
      />
      <WaitingForYou token={token} hiddenTabs={session.hiddenTabs} title="Waiting for you" />
    </div>
  );
}
