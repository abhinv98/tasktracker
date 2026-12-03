"use client";

import { useConvexAuth, useQuery } from "convex/react";
import { useAuthActions } from "@convex-dev/auth/react";
import { useRouter, usePathname } from "next/navigation";
import { useEffect, useState, useCallback } from "react";
import { api } from "@/convex/_generated/api";
import { Frame } from "@/components/layout/Frame";
import { CommandPalette } from "@/components/layout/CommandPalette";
import { useNavDepthTracker } from "@/lib/useSmartBack";
import { canAccessPettyCash } from "@/lib/pettyCash";
import { isReviewerRoute } from "@/lib/reviewer";
import { useUiLab } from "@/lib/uiLab";
import { Shell as V1Shell } from "@/components/ui-lab/v1/Shell";
import { Shell as V2Shell } from "@/components/ui-lab/v2/Shell";
import { Shell as V3Shell } from "@/components/ui-lab/v3/Shell";
import "@/app/ui-lab/v1.css";
import "@/app/ui-lab/v2.css";
import "@/app/ui-lab/v3.css";

// The frame each UI lab version draws around the page (staging only, see lib/uiLab).
const SHELLS = { current: Frame, v1: V1Shell, v2: V2Shell, v3: V3Shell };

// Note: /oversight is gated server-side by oversight access (super-admins,
// oversight admins, brand managers, and team leads). Don't list it here or
// employee team leads get bounced.
const ADMIN_ONLY_ROUTES = ["/users", "/worklog", "/reports", "/notebook", "/my-tasks", "/freelancers"];
const MANAGER_OR_ADMIN_ROUTES = ["/teams", "/archive", "/analytics", "/brands-overview"];
const SUPERADMIN_ONLY_ROUTES = ["/invoices"];
const HR_HIDDEN_ROUTES = [
  "/content-calendar",
  "/brands-overview",
  "/client-requests",
  "/discussions",
  "/messages",
  "/archive",
];

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = useQuery(api.users.getCurrentUser);
  const { isLoading: authLoading, isAuthenticated } = useConvexAuth();
  const { signOut } = useAuthActions();
  const router = useRouter();
  const pathname = usePathname();
  const [searchOpen, setSearchOpen] = useState(false);
  const lab = useUiLab();

  // Which side they were last on, so a super admin signing in again lands
  // there (src/app/page.tsx). Kept per person, for a shared machine.
  const userId = user?._id;
  useEffect(() => {
    if (userId) localStorage.setItem(`area:${userId}`, pathname.startsWith("/hrms") ? "hrms" : "work");
  }, [userId, pathname]);

  // Track in-app navigation so back buttons know whether history holds one of
  // our pages (forward navs increment, back/forward traversals decrement,
  // full page load resets).
  useNavDepthTracker(pathname);

  // Redirect unauthenticated users to sign-in. getCurrentUser answers null
  // before the auth token is attached on a cold load, so trust the auth
  // state, not the query, or a refresh logs people out.
  useEffect(() => {
    if (!authLoading && !isAuthenticated) {
      router.replace("/sign-in");
    }
  }, [authLoading, isAuthenticated, router]);

  // Role-based route protection
  useEffect(() => {
    if (!user) return;
    const role = user.role ?? "employee";

    // Portal client accounts never see the internal dashboard
    if (role === "client") {
      router.replace("/portal");
      return;
    }

    // An outside reviewer's account sees its dashboard, meetings and profile only.
    if (user.isReviewer === true) {
      if (!isReviewerRoute(pathname)) router.replace("/dashboard");
      return;
    }

    if (
      role !== "admin" &&
      ADMIN_ONLY_ROUTES.some((r) => pathname.startsWith(r))
    ) {
      router.replace("/dashboard");
    }
    if (
      role === "employee" &&
      MANAGER_OR_ADMIN_ROUTES.some((r) => pathname.startsWith(r))
    ) {
      router.replace("/dashboard");
    }
    if (
      user.isSuperAdmin !== true &&
      SUPERADMIN_ONLY_ROUTES.some((r) => pathname.startsWith(r))
    ) {
      router.replace("/dashboard");
    }
    if (user.isHR !== true && pathname.startsWith("/hr-requests")) {
      router.replace("/dashboard");
    }
    // Petty cash is the company's money. Super admins and HR only — a nav item
    // alone would still leave the URL open.
    if (!canAccessPettyCash(user) && pathname.startsWith("/petty-cash")) {
      router.replace("/dashboard");
    }
    // Recruitment holds candidate PII — salaries, phone numbers, CVs. HR,
    // super-admins, and anyone they have given positions to.
    if (
      user.isHR !== true &&
      user.isSuperAdmin !== true &&
      !user.recruitJobs?.length &&
      pathname.startsWith("/recruitment")
    ) {
      router.replace("/dashboard");
    }
    // HR's view is deliberately stripped of brand work.
    if (
      user.isHR === true &&
      HR_HIDDEN_ROUTES.some((r) => pathname.startsWith(r))
    ) {
      router.replace("/dashboard");
    }
  }, [user, pathname, router]);

  // Keyboard shortcuts
  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      // Don't trigger in input fields
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      // Cmd+K or Ctrl+K = search
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setSearchOpen((prev) => !prev);
        return;
      }

      // Escape = close panels
      if (e.key === "Escape") {
        if (searchOpen) setSearchOpen(false);
        return;
      }

      // "/" = open search
      if (e.key === "/") {
        e.preventDefault();
        setSearchOpen(true);
        return;
      }
    },
    [searchOpen]
  );

  useEffect(() => {
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [handleKeyDown]);

  if (user === undefined) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--bg-primary)]">
        <p className="text-[15px] font-medium text-[var(--text-secondary)]">
          Loading...
        </p>
      </div>
    );
  }

  if (user === null || user.role === "client") {
    return null;
  }

  // Someone who left: the account is kept, the login is off (users.isDeactivated).
  if (user.isDeactivated === true) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-3 bg-[var(--bg-primary)] px-6 text-center">
        <p className="text-[15px] font-medium text-[var(--text-primary)]">This login is switched off.</p>
        <p className="text-[13px] text-[var(--text-secondary)]">If that looks wrong, talk to HR.</p>
        <button
          onClick={() => signOut()}
          className="h-control px-3 rounded-control text-[13px] font-medium border border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
        >
          Sign out
        </button>
      </div>
    );
  }

  const Shell = SHELLS[lab];
  // data-ui-lab lets a version's stylesheet scope its rules; "contents" keeps
  // this wrapper out of the layout so the current frame lays out as before.
  return (
    <div data-ui-lab={lab === "current" ? undefined : lab} className="contents">
      <Shell user={user} onSearch={() => setSearchOpen(true)}>
        {children}
      </Shell>

      {/* Command Palette */}
      <CommandPalette isOpen={searchOpen} onClose={() => setSearchOpen(false)} />
    </div>
  );
}
