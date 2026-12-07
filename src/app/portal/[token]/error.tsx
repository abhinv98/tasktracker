"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { AlertCircle } from "lucide-react";
import { PortalButton } from "@/components/portal/ui";
import "../portal-theme.css";

/** Any portal screen that fails to load lands here instead of a blank or crashed page. */
export default function PortalError({ reset }: { error: Error; reset: () => void }) {
  const params = useParams();
  const token = params.token as string;
  return (
    <div className="portal-root min-h-screen flex items-center justify-center px-4">
      <div role="alert" className="text-center max-w-sm">
        <div className="w-14 h-14 rounded-[var(--p-radius-md)] bg-[var(--p-danger-soft)] flex items-center justify-center mx-auto mb-4">
          <AlertCircle className="h-7 w-7 text-[var(--p-danger)]" />
        </div>
        <h1 className="p-title mb-2">This page did not load</h1>
        <p className="p-body text-[var(--p-text-2)] mb-5">
          Check your connection and try again. If it keeps happening, your link may have been
          turned off. Ask your account manager at Ecultify.
        </p>
        <div className="flex flex-col sm:flex-row gap-2 justify-center">
          <PortalButton onClick={() => reset()}>Try again</PortalButton>
          <Link
            href={`/portal/${token}/jsr`}
            className="inline-flex items-center justify-center h-[44px] sm:h-9 px-3.5 rounded-[var(--p-radius-sm)] border border-[var(--p-border-strong)] bg-[var(--p-surface)] text-[12.5px] font-semibold text-[var(--p-text)] hover:bg-[var(--p-surface-2)]"
          >
            Go to portal home
          </Link>
        </div>
      </div>
    </div>
  );
}
