"use client";

import { useQuery } from "convex/react";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { api } from "@/convex/_generated/api";
import { hrmsRoleOf } from "@/convex/lib/hrmsRole";

export default function HomePage() {
  const user = useQuery(api.users.getCurrentUser);
  const router = useRouter();

  useEffect(() => {
    if (user === null) {
      router.replace("/sign-in");
    } else if (user) {
      // One sign-in page for everyone; where they land depends on who they are.
      // HR lands in HRMS, a super admin where they last were, the rest in the workspace.
      const hrms = hrmsRoleOf(user, false);
      const toHrms = hrms === "hr" || (hrms === "admin" && localStorage.getItem(`area:${user._id}`) === "hrms");
      router.replace(user.role === "client" ? "/portal" : toHrms ? "/hrms" : "/dashboard");
    }
  }, [user, router]);

  if (user === undefined) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--bg-primary)]">
        <p className="text-[15px] text-[var(--text-secondary)]">
          Loading...
        </p>
      </div>
    );
  }

  if (user === null) {
    return null;
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-[var(--bg-primary)]">
      <p className="text-[15px] text-[var(--text-secondary)]">
        Redirecting...
      </p>
    </div>
  );
}
