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
      <div className="max-w-7xl mx-auto px-4 sm:px-6 md:px-10 py-6 sm:py-8 space-y-4">
        <div className="p-shimmer h-6 w-56" />
        <PortalSkeleton rows={4} />
      </div>
    );
  }

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 md:px-10 py-6 sm:py-8 space-y-5">
      <PortalPageHeader
        title="Your pending work"
        description="Approve work, ask for changes, or answer the team. Each item can be done right here."
      />
      <WaitingForYou token={token} hiddenTabs={session.hiddenTabs} title="Waiting for you" />
    </div>
  );
}
