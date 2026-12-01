"use client";

import { useMutation, useQuery } from "convex/react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Toaster } from "sonner";
import { api } from "@/convex/_generated/api";

/**
 * The HRMS area. Opening it makes the person's HR record if they have none
 * (hrms.enter), and the pages wait for that. An account with no HRMS (a
 * freelancer, a reviewer) goes back to the workspace; the server refuses
 * them whatever the page shows.
 */
export default function HrmsLayout({ children }: { children: React.ReactNode }) {
  const me = useQuery(api.hrms.me);
  const enter = useMutation(api.hrms.enter);
  const router = useRouter();
  const entered = useRef(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (me === null) router.replace("/dashboard");
    else if (me && !entered.current) {
      entered.current = true;
      enter().catch(() => setFailed(true));
    }
  }, [me, enter, router]);

  if (!me?.employeeId) {
    return (
      <p className="p-8 text-[13px] text-[var(--text-muted)]">
        {failed ? "HRMS could not open. Refresh the page." : "Loading..."}
      </p>
    );
  }
  return (
    <>
      {children}
      {/* Messages from the attendance, leave and settings screens. Mounted
          here so they exist in HRMS only. */}
      <Toaster
        theme="light"
        position="bottom-right"
        style={
          {
            "--normal-bg": "var(--bg-elevated)",
            "--normal-text": "var(--text-primary)",
            "--normal-border": "var(--border)",
            "--border-radius": "0.625rem",
            fontFamily: "var(--font-body)",
          } as React.CSSProperties
        }
      />
    </>
  );
}
