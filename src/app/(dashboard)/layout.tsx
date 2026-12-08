"use client";

import { useConvexAuth, useQuery } from "convex/react";
import { useRouter, usePathname } from "next/navigation";
import { useEffect, useState, useCallback } from "react";
import { api } from "@/convex/_generated/api";
import type { Doc } from "@/convex/_generated/dataModel";
import { Sidebar, useSidebarRail } from "@/components/layout/Sidebar";
import { TopBar } from "@/components/layout/TopBar";
import { CommandPalette } from "@/components/layout/CommandPalette";
import { NavProgress } from "@/components/layout/NavProgress";
import { useNavDepthTracker } from "@/lib/useSmartBack";
import { canAccessPettyCash } from "@/lib/pettyCash";
import { isReviewerRoute } from "@/lib/reviewer";

// Note: /oversight is gated server-side by oversight access (super-admins,
// oversight admins, brand managers, and team leads). Don't list it here or
// employee team leads get bounced.
const ADMIN_ONLY_ROUTES = ["/users", "/worklog", "/reports", "/notebook", "/my-tasks", "/freelancers", "/client-requests"];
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

/** Where someone is sent from a page that is not theirs, or null when it is. */
function redirectFor(user: Doc<"users">, pathname: string): string | null {
  const role = user.role ?? "employee";
  // Portal client accounts never see the internal dashboard
  if (role === "client") return "/portal";
  // An outside reviewer's account sees its dashboard, meetings and profile only.
  if (user.isReviewer === true) return isReviewerRoute(pathname) ? null : "/dashboard";
  if (role !== "admin" && ADMIN_ONLY_ROUTES.some((r) => pathname.startsWith(r))) return "/dashboard";
  if (role === "employee" && MANAGER_OR_ADMIN_ROUTES.some((r) => pathname.startsWith(r))) return "/dashboard";
  if (user.isSuperAdmin !== true && SUPERADMIN_ONLY_ROUTES.some((r) => pathname.startsWith(r))) return "/dashboard";
  if (user.isHR !== true && pathname.startsWith("/hr-requests")) return "/dashboard";
  // Petty cash is the company's money. Super admins and HR only — a nav item
  // alone would still leave the URL open.
  if (!canAccessPettyCash(user) && pathname.startsWith("/petty-cash")) return "/dashboard";
  // Recruitment holds candidate PII — salaries, phone numbers, CVs. HR,
  // super-admins, and anyone they have given positions to. Interviews & assignments is anyone's: it shows only
  // what they are named on (recruitReview.mine).
  if (
    user.isHR !== true &&
    user.isSuperAdmin !== true &&
    !user.recruitJobs?.length &&
    pathname.startsWith("/recruitment") &&
    pathname !== "/recruitment/mine"
  ) {
    return "/dashboard";
  }
  // HR's view is deliberately stripped of brand work.
  if (user.isHR === true && HR_HIDDEN_ROUTES.some((r) => pathname.startsWith(r))) return "/dashboard";
  return null;
}

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = useQuery(api.users.getCurrentUser);
  const { isLoading: authLoading, isAuthenticated } = useConvexAuth();
  const router = useRouter();
  const pathname = usePathname();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  // The sidebar folded to a rail of icons: the page takes the width it gives up.
  const rail = useSidebarRail();
  const [searchOpen, setSearchOpen] = useState(false);

  // Close sidebar on route change (mobile)
  useEffect(() => {
    setSidebarOpen(false);
  }, [pathname]);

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

  // Role-based route protection. Worked out while rendering, so a page that is not theirs is never drawn,
  // not even for the moment before the redirect lands.
  const redirectTo = user ? redirectFor(user, pathname) : null;
  const hidePage = redirectTo !== null;
  useEffect(() => {
    if (redirectTo) router.replace(redirectTo);
  }, [redirectTo, router]);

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

  // While the account loads, the frame alone, laid out as below: the sidebar's width in the frame colour,
  // the top bar's 50px (white on a phone), and the empty page panel. Nothing moves when it arrives.
  if (user === undefined) {
    return (
      <div className="min-h-screen flex bg-[var(--bg-primary)] md:h-screen md:overflow-hidden md:bg-[var(--bg-frame)]">
        <span role="status" className="sr-only">Loading</span>
        <div className={`hidden shrink-0 md:block ${rail ? "w-14" : "w-60"}`} />
        <div className="flex-1 flex flex-col min-w-0">
          <div className="h-14 shrink-0 border-b border-[var(--border)] bg-white md:border-0 md:bg-transparent" />
          <div className="flex-1 min-h-0 md:mb-2 md:mr-2 md:rounded-xl md:border md:border-[var(--border)] md:bg-[var(--bg-primary)]" />
        </div>
      </div>
    );
  }

  if (user === null || user.role === "client") {
    return null;
  }

  return (
    <div className="min-h-screen flex bg-[var(--bg-primary)] md:h-screen md:overflow-hidden md:bg-[var(--bg-frame)]">
      <Sidebar
        user={user}
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
      />
      <div className={`flex-1 flex flex-col min-w-0 ml-0 ${rail ? "md:ml-14" : "md:ml-60"}`}>

        <TopBar
          user={user}
          onMenuToggle={() => setSidebarOpen(!sidebarOpen)}
          onSearchClick={() => setSearchOpen(true)}
        />
        {/* On a wide screen the page is a panel set into the frame, and scrolls inside it. */}
        <main className="flex-1 overflow-auto min-h-0 md:mb-2 md:mr-2 md:rounded-xl md:border md:border-[var(--border)] md:bg-[var(--bg-primary)]"><NavProgress />{hidePage ? null : children}</main>
      </div>

      {/* Command Palette */}
      <CommandPalette isOpen={searchOpen} onClose={() => setSearchOpen(false)} />

    </div>
  );
}
