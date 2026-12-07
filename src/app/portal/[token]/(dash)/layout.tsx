"use client";

import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { useParams, usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { api } from "@/convex/_generated/api";
import { useAuthActions } from "@convex-dev/auth/react";
import { Inbox, Menu } from "lucide-react";
import Link from "next/link";
import { PortalSidebar, currentPortalTab, portalTabLabel } from "@/components/portal/PortalSidebar";
import { PortalButton } from "@/components/portal/ui";
import "../../portal-theme.css";

export default function PortalLayout({ children }: { children: React.ReactNode }) {
  const params = useParams();
  const urlToken = params.token as string;
  const user = useQuery(api.users.getCurrentUser);
  const session = useQuery(
    api.clientPortal.getPortalSession,
    user?.role === "client" ? {} : "skip"
  );
  const logEvent = useMutation(api.clientPortal.logPortalEvent);
  const { signOut } = useAuthActions();
  const router = useRouter();
  const pathname = usePathname();
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const { isLoading: authLoading, isAuthenticated } = useConvexAuth();

  // Logged out: back to this brand's login, remembering the page asked for.
  // Trust the auth state, not getCurrentUser: on a cold load or deep link that
  // query answers null before the token attaches. Internal users: dashboard.
  useEffect(() => {
    if (!authLoading && !isAuthenticated) {
      router.replace(`/portal/${urlToken}?next=${encodeURIComponent(pathname)}`);
    } else if (user && user.role !== "client") {
      router.replace("/dashboard");
    }
  }, [authLoading, isAuthenticated, user, urlToken, pathname, router]);

  // Canonical URL: the signed-in client's own brand slug. Visiting another
  // brand's slug (or a stale one) lands them on their own portal.
  useEffect(() => {
    if (!session?.portalToken || session.portalToken === urlToken) return;
    const tab = currentPortalTab(pathname) ?? "jsr";
    router.replace(`/portal/${session.portalToken}/${tab}`);
  }, [session, urlToken, pathname, router]);

  // Record the login once the authenticated session is up (deduped server-side).
  const loginLogged = useRef(false);
  useEffect(() => {
    if (!session?.portalActive || loginLogged.current) return;
    loginLogged.current = true;
    void logEvent({ action: "login" }).catch(() => {});
  }, [session, logEvent]);

  // Track tab views (deduped server-side)
  useEffect(() => {
    if (user?.role !== "client") return;
    const tab = currentPortalTab(pathname);
    if (tab) {
      void logEvent({ action: "view_tab", details: tab }).catch(() => {});
    }
  }, [pathname, user, logEvent]);

  // Close the drawer on navigation (state adjusted during render, not in an effect).
  const [navPath, setNavPath] = useState(pathname);
  if (navPath !== pathname) {
    setNavPath(pathname);
    setSidebarOpen(false);
  }

  // Hidden tab guard: bounce to JSR Track if the admin hid the current tab
  useEffect(() => {
    if (!session?.portalToken) return;
    const tab = currentPortalTab(pathname);
    if (tab && tab !== "jsr" && session.hiddenTabs.includes(tab)) {
      router.replace(`/portal/${session.portalToken}/jsr`);
    }
  }, [session, pathname, router]);

  if (user === undefined || (user?.role === "client" && session === undefined)) {
    return (
      <div className="portal-root min-h-screen flex items-center justify-center">
        <div className="w-full max-w-md px-6 space-y-3">
          <div className="p-shimmer h-4 w-40 mx-auto" />
          <div className="p-shimmer h-9 w-full" />
          <div className="p-shimmer h-9 w-full" />
        </div>
      </div>
    );
  }

  if (user === null || user.role !== "client" || !session) {
    return null;
  }

  // Portal deactivated by the team: block access without deleting the account
  if (!session.portalActive) {
    return (
      <div className="portal-root min-h-screen flex items-center justify-center">
        <div className="text-center max-w-sm mx-auto p-8">
          <div className="w-14 h-14 rounded-[var(--p-radius-md)] bg-[var(--p-danger-soft)] flex items-center justify-center mx-auto mb-4">
            <Inbox className="h-7 w-7 text-[var(--p-danger)]" />
          </div>
          <h1 className="p-title mb-2">Portal deactivated</h1>
          <p className="p-body text-[var(--p-text-2)] mb-5">
            The {session.brand.name} portal is currently deactivated. Contact your account
            manager for access.
          </p>
          <PortalButton onClick={() => void signOut()}>Sign out</PortalButton>
        </div>
      </div>
    );
  }

  const bc = session.brand.color;
  const portalToken = session.portalToken ?? urlToken;
  const tab = currentPortalTab(pathname);
  const waiting = session.pendingCounts.clientPending;
  const waitingTabShown = !session.hiddenTabs.includes("pending-client");

  return (
    <div
      className="portal-root min-h-screen overflow-x-clip md:h-screen md:overflow-hidden md:!bg-[var(--p-frame)]"
      style={{ "--p-brand": bc } as React.CSSProperties}
    >
      <PortalSidebar
        token={portalToken}
        brand={session.brand}
        userName={session.user.name ?? session.user.email ?? "Client"}
        hiddenTabs={session.hiddenTabs}
        pendingCount={session.pendingCounts.clientPending}
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
      />
      <div className="md:ml-60 flex flex-col min-h-screen md:h-screen">
        {/* Mobile top bar */}
        <header className="md:hidden sticky top-0 z-20 bg-[var(--p-surface)] border-b border-[var(--p-border)]">
          <div className="flex items-center gap-2 px-2 py-1.5">
            <button
              onClick={() => setSidebarOpen(true)}
              aria-label="Open menu"
              aria-expanded={sidebarOpen}
              className="w-[44px] h-[44px] shrink-0 flex items-center justify-center rounded-[var(--p-radius-sm)] hover:bg-[var(--p-surface-2)] text-[var(--p-text-2)]"
            >
              <Menu className="h-5 w-5" />
            </button>
            {/* Where you are: brand, then the page you are on. */}
            <div className="flex-1 min-w-0">
              <p className="text-[11px] font-medium text-[var(--p-text-3)] truncate">{session.brand.name}</p>
              <p className="font-semibold text-[15px] leading-tight text-[var(--p-text)] truncate">
                {tab ? portalTabLabel(tab) : "Client portal"}
              </p>
            </div>
            {/* One tap back to what is waiting, from anywhere. */}
            {waitingTabShown && tab !== "pending-client" && (
              <Link
                href={`/portal/${portalToken}/pending-client`}
                aria-label={`Waiting for you: ${waiting}`}
                className="shrink-0 inline-flex items-center gap-1.5 h-[44px] px-3 rounded-[var(--p-radius-sm)] text-[12.5px] font-semibold"
                style={
                  waiting > 0
                    ? { backgroundColor: "var(--p-ink)", color: "white" }
                    : { backgroundColor: "var(--p-surface-2)", color: "var(--p-text-2)" }
                }
              >
                <Inbox className="h-4 w-4" />
                <span aria-hidden="true">{waiting}</span>
              </Link>
            )}
          </div>
        </header>
        {/* On a wide screen the page is a panel set into the frame, and scrolls inside it, as on the dashboard. */}
        <main className="flex-1 min-h-0 flex flex-col md:overflow-auto md:my-2 md:mr-2 md:rounded-xl md:border md:border-[var(--p-border)] md:bg-[var(--p-bg)]">
          <div className="flex-1">{children}</div>
          {/* Messages fills the panel; a footer under it would make the panel scroll. */}
          <footer className={`text-center py-6 ${tab === "messages" ? "hidden" : ""}`}>
            <p className="text-[11px] text-[var(--p-text-3)]">Powered by Ecultify</p>
          </footer>
        </main>
      </div>
    </div>
  );
}
