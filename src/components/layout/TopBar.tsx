"use client";

import { useAuthActions } from "@convex-dev/auth/react";
import { useQuery, useMutation } from "convex/react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, useEffect, useRef } from "react";
import { Bell, ChevronDown, LogOut, Menu, X, Search, Square, UserCircle } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { Doc } from "@/convex/_generated/dataModel";
import { TaskDetailModal, useToast } from "@/components/ui";
import { formatMinutes } from "@/components/ui/TaskTimeSection";
import { getDisplayRole } from "@/lib/roles";
import { TaskNavigator } from "@/components/TaskNavigator";
import { forgetRecentSearches } from "./CommandPalette";

interface TopBarProps {
  user: Doc<"users">;
  onMenuToggle: () => void;
  onSearchClick?: () => void;
}

const PATH_TO_TITLE: Record<string, string> = {
  "/dashboard": "Dashboard",
  "/my-tasks": "My Tasks",
  "/briefs": "Briefs",
  "/brief": "Brief Details",
  "/users": "Users & Teams",
  "/teams": "Users & Teams",
  "/archive": "Archive",
  "/profile": "Profile",
  "/meetings": "Meetings",
  "/deliverables": "Deliverables",
  "/brands-overview": "Brands Overview",
  "/brands": "Brands",
  "/overview": "Brands Overview",
  "/analytics": "Brands Overview",
  "/oversight": "Oversight",
  "/notebook": "My Notebook",
  "/worklog": "Work Log",
  "/client-requests": "Client Requests",
  "/hr-requests": "HR Requests",
  "/recruitment": "Recruitment",
  "/recruitment/candidates": "All Applicants",
  "/recruitment/setup": "Recruitment Setup",
  "/recruitment/templates": "Templates",
  "/recruitment/activity": "Email Activity",
  "/recruitment/mine": "Interviews & Assignments",
  "/my-requests": "My Requests",
  "/petty-cash": "Petty Cash",
  "/content-calendar": "Content Calendar",
  "/planner": "Planner",
  "/discussions": "Discussions",
  "/messages": "Messages",
  "/freelancers": "Freelancers",
  "/invoices": "Invoices",
  "/approved-work": "Approved Work",
  "/history": "History",
  "/my-brands": "My Brands",
  "/reports": "Reports",
};

// Notification kinds that also pop up when one arrives while the app is open,
// with what the pop-up says. Another kind is one more line here.
const POP_UP: Partial<Record<Doc<"notifications">["type"], (n: Doc<"notifications">) => string>> = {
  // Says who asked for changes, on which task, and what they wrote.
  deliverable_rejected: (n) => n.message,
};

/** A pop-up shows the start of a long note; the task holds all of it. */
function clip(text: string) {
  return text.length > 240 ? `${text.slice(0, 239)}…` : text;
}

function getPageTitle(pathname: string): string {
  // Longest matching prefix wins, so /recruitment/candidates beats /recruitment.
  let best = "";
  for (const path of Object.keys(PATH_TO_TITLE)) {
    if ((pathname === path || pathname.startsWith(path + "/")) && path.length > best.length) {
      best = path;
    }
  }
  return best ? PATH_TO_TITLE[best] : "";
}

/** The bell and its list. `align` is the side of the bell the list opens from: left in the sidebar, right in the phone's bar. */
export function NotificationsBell({ align = "right" }: { align?: "left" | "right" }) {
  const unreadCount = useQuery(api.notifications.getUnreadCount);
  const notificationsData = useQuery(api.notifications.getNotifications, { limit: 20 });
  const markAsRead = useMutation(api.notifications.markAsRead);
  const markAllAsRead = useMutation(api.notifications.markAllAsRead);
  const [showNotifs, setShowNotifs] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const notifications = notificationsData?.notifications ?? [];
  const router = useRouter();
  const [openTaskId, setOpenTaskId] = useState<string | null>(null);

  // A notification opens what it is about: its task, else its brief, else the page it names (only one in
  // this app: "/x", never "//x" or "/\x"), else the chat it came from. Older ones with no page go by their kind.
  const pageOf = (n: Doc<"notifications">) =>
    n.link && /^\/(?![/\\])/.test(n.link) ? n.link : n.type === "interview" ? "/calendar" : n.type === "jsr_task_added" ? "/client-requests" : null;
  const hasTarget = (n: Doc<"notifications">) => !!(n.taskId || n.briefId || pageOf(n) || n.type === "direct_message");
  function openNotif(n: Doc<"notifications">) {
    if (!n.read) void markAsRead({ notificationId: n._id }).catch(() => {});
    setShowNotifs(false);
    const page = pageOf(n);
    if (n.taskId) setOpenTaskId(n.taskId);
    else if (n.briefId) router.push(`/brief/${n.briefId}`);
    else if (page) router.push(page);
    else router.push(`/messages?to=${n.triggeredBy}`);
  }

  // Close panel on outside click
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        setShowNotifs(false);
      }
    }
    if (showNotifs) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [showNotifs]);

  function formatTimeAgo(ts: number) {
    const diff = Date.now() - ts;
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    const days = Math.floor(hrs / 24);
    return `${days}d ago`;
  }

  return (
        <div className="relative" ref={panelRef}>
          <button
            onClick={() => setShowNotifs(!showNotifs)}
            aria-label="Notifications"
            aria-expanded={showNotifs}
            className={`relative flex items-center gap-2 h-control px-3 rounded-control text-[13px] font-medium transition-colors duration-150 ${
              showNotifs
                ? "bg-[var(--bg-hover)] text-[var(--text-primary)]"
                : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Bell className="h-4 w-4" />
            {(unreadCount ?? 0) > 0 && (
              <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] flex items-center justify-center rounded-full bg-[var(--accent-admin-strong)] text-[11px] font-semibold tabular-nums text-white">
                {(unreadCount ?? 0) > 99 ? "99+" : unreadCount}
              </span>
            )}
          </button>

          {/* Notifications Dropdown */}
          {showNotifs && (
            // Phones: pin to the viewport (the bell isn't at the right edge, so
            // anchoring to it pushed the panel off-screen).
            <div className={`fixed left-4 right-4 top-14 sm:absolute ${align === "left" ? "sm:left-0 sm:right-auto" : "sm:left-auto sm:right-0"} sm:top-full z-30 mt-2 sm:w-[24rem] bg-white rounded-xl border border-[var(--border)] shadow-lg overflow-hidden`}>
              <div className="flex items-center justify-between pl-4 pr-1 h-11 border-b border-[var(--border-subtle)]">
                <span className="font-semibold text-[14px] text-[var(--text-primary)]">
                  Notifications
                </span>
                <div className="flex items-center gap-2">
                  {(unreadCount ?? 0) > 0 && (
                    <button
                      onClick={() => markAllAsRead({})}
                      className="text-[12px] font-medium text-[var(--accent-admin-text)] hover:underline underline-offset-2"
                    >
                      Mark all read
                    </button>
                  )}
                  <button
                    onClick={() => setShowNotifs(false)}
                    aria-label="Close notifications"
                    className="inline-flex items-center justify-center h-control w-control rounded-control text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div className="max-h-80 overflow-y-auto">
                {notifications.length === 0 ? (
                  <div className="px-4 py-8 text-center">
                    <p className="text-[13px] text-[var(--text-muted)]">No notifications yet</p>
                  </div>
                ) : (
                  notifications.map((notif) => {
                    const go = hasTarget(notif);
                    const body = (
                      <>
                        <p className="font-medium text-[13px] text-[var(--text-primary)] truncate">
                          {notif.title}
                        </p>
                        <p className="text-[12px] text-[var(--text-secondary)] mt-0.5 line-clamp-2 whitespace-pre-wrap break-words">
                          {notif.message}
                        </p>
                        <p className="text-[12px] text-[var(--text-muted)] mt-1">
                          {formatTimeAgo(notif.createdAt)}
                        </p>
                      </>
                    );
                    // The row's text is the button; the unread dot beside it is its own button.
                    return (
                      <div
                        key={notif._id}
                        className={`flex items-start gap-2 pr-4 border-b border-[var(--border-subtle)] transition-colors duration-150 ${
                          notif.read
                            ? go ? "bg-white hover:bg-[var(--bg-hover)]" : "bg-white"
                            : "bg-[var(--bg-primary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        {go ? (
                          <button
                            type="button"
                            onClick={() => openNotif(notif)}
                            className="flex-1 min-w-0 pl-4 py-3 text-left focus-visible:outline-offset-[-2px]"
                          >
                            {body}
                          </button>
                        ) : (
                          <div className="flex-1 min-w-0 pl-4 py-3">{body}</div>
                        )}
                        {!notif.read && (
                          <button
                            onClick={() => markAsRead({ notificationId: notif._id })}
                            className="shrink-0 mt-4 w-2 h-2 rounded-full bg-[var(--accent-admin)] hover:bg-[var(--accent-admin)]/80"
                            title="Mark as read"
                            aria-label="Mark as read"
                          />
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
          <TaskNavigator taskId={openTaskId} onClose={() => setOpenTaskId(null)} />
        </div>
  );
}

/** Pop-ups for notifications that arrive while the app is open, and the task one of them opens. On the page once. */
function NotificationPopUps() {
  const notificationsData = useQuery(api.notifications.getNotifications, { limit: 20 });
  const markAsRead = useMutation(api.notifications.markAsRead);
  const { toast } = useToast();
  const [openTaskId, setOpenTaskId] = useState<string | null>(null);

  // New notifications of a POP_UP kind pop up once each. Whatever was already
  // there when the page loaded is only remembered, never shown, and so is an
  // older one that slides into the list later (when newer ones are deleted
  // with their brief): only one made after the newest seen at load pops up.
  // Both times come from the server, so the computer's clock does not matter.
  const seenNotifs = useRef<{ ids: Set<string>; since: number } | null>(null);
  useEffect(() => {
    const list = notificationsData?.notifications;
    if (!list) return;
    if (!seenNotifs.current) {
      seenNotifs.current = {
        ids: new Set(list.map((n) => n._id)),
        since: Math.max(0, ...list.map((n) => n.createdAt)),
      };
      return;
    }
    const seen = seenNotifs.current;
    for (const n of list) {
      if (seen.ids.has(n._id)) continue;
      seen.ids.add(n._id);
      const popUp = POP_UP[n.type];
      if (n.read || !popUp || n.createdAt <= seen.since) continue;
      const taskId = n.taskId;
      toast(
        "info",
        clip(popUp(n)),
        taskId
          ? {
              label: "Open task",
              onClick: () => {
                setOpenTaskId(taskId);
                void markAsRead({ notificationId: n._id }).catch(() => {});
              },
            }
          : undefined
      );
    }
  }, [notificationsData, toast, markAsRead]);

  return openTaskId ? <TaskDetailModal taskId={openTaskId} onClose={() => setOpenTaskId(null)} /> : null;
}

/** One key of a keyboard shortcut, drawn as a key. */
function Key({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded-[5px] border border-[var(--border)] bg-white px-1 font-sans text-[11px] font-medium leading-none text-[var(--text-secondary)]">
      {/* Trimmed to the letter's own height, so the cap centres the letter, not its line. */}
      <span className="block [text-box:trim-both_cap_alphabetic]">{children}</span>
    </kbd>
  );
}

/**
 * The bar across the top. On a wide screen it sits on the frame around the page, with no line under it:
 * search on the left, then a running timer, the bell and the account on the right. On a phone it is a
 * white bar with the menu and the page's name.
 */
export function TopBar({ user, onMenuToggle, onSearchClick }: TopBarProps) {
  const pathname = usePathname();
  const pageTitle = getPageTitle(pathname);
  return (
    <>
      <header className="sticky top-0 z-20 flex h-14 shrink-0 items-center justify-between gap-3 border-b border-[var(--border)] bg-white px-4 md:static md:border-0 md:bg-transparent md:pl-0 md:pr-2">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <button
          onClick={onMenuToggle}
          aria-label="Open menu"
          className="md:hidden -ml-1.5 inline-flex items-center justify-center h-control w-control rounded-control text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
        >
          <Menu className="h-4 w-4" />
        </button>
          <span className="truncate text-[15px] font-semibold text-[var(--text-primary)] md:hidden">{pageTitle}</span>
          {onSearchClick && (
            <button
              onClick={onSearchClick}
              className="hidden h-9 w-[22rem] max-w-full items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg-primary)] px-3 text-[13px] text-[var(--text-muted)] transition-colors hover:border-[var(--text-disabled)] hover:text-[var(--text-secondary)] md:flex"
            >
              <Search className="h-3.5 w-3.5 shrink-0" />
              <span className="flex-1 text-left">Search anything…</span>
              <span className="flex items-center gap-1" aria-hidden>
                <Key>⌘</Key>
                <Key>K</Key>
              </span>
            </button>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <RunningTimerPill />
          {onSearchClick && (
            <button
              onClick={onSearchClick}
              aria-label="Search"
              className="inline-flex h-control w-control items-center justify-center rounded-control text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] md:hidden"
            >
              <Search className="h-4 w-4" />
            </button>
          )}
          <NotificationsBell />
          <AccountMenu user={user} />
        </div>
      </header>
      <NotificationPopUps />
    </>
  );
}

/** Who is signed in, at the top right: their initials and name, opening onto their profile and the way out. */
function AccountMenu({ user }: { user: Doc<"users"> }) {
  const { signOut } = useAuthActions();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const name = user.name ?? user.email ?? "User";
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");

  // A click anywhere else, or Escape, closes it.
  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("keydown", key);
    };
  }, [open]);

  // Concentric corners: the button (10px) holds the tile 4px in, so the tile is 6px; the list (14px) holds its rows 4px in, so a row is 10px.
  const tile = "inline-flex h-7 min-w-7 shrink-0 items-center justify-center rounded-sm bg-[var(--accent-admin-dim)] px-1 text-[12px] font-semibold text-[var(--accent-admin-text)]";
  const item = "flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-[13px] text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-primary)]";
  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen(!open)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Account: ${name}`}
        className={`flex h-9 items-center gap-2 rounded-lg pl-1 pr-1 transition-colors hover:bg-black/[0.05] md:pr-2 ${open ? "bg-black/[0.05]" : ""}`}
      >
        <span className={tile}>{initials}</span>
        <span className="hidden max-w-[10rem] truncate text-[13px] font-medium text-[var(--text-primary)] md:inline">{name}</span>
        <ChevronDown className="hidden h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] md:block" aria-hidden />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 top-full z-30 mt-1.5 w-60 rounded-xl border border-[var(--border)] bg-white p-1 shadow-lg">
          <div className="flex items-center gap-2.5 p-1 pb-2">
            <span className={tile}>{initials}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-semibold leading-tight text-[var(--text-primary)]">{name}</span>
              <span className="block truncate text-[11px] leading-tight text-[var(--text-muted)]">{user.email ?? getDisplayRole(user)}</span>
            </span>
          </div>
          <p className="px-2 pb-1.5 text-[11px] capitalize text-[var(--text-muted)]">{getDisplayRole(user)}</p>
          <div className="border-t border-[var(--border)] pt-1">
            <Link href="/profile" role="menuitem" onClick={() => setOpen(false)} className={item}>
              <UserCircle className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
              Profile
            </Link>
            <button role="menuitem" onClick={() => { forgetRecentSearches(); void signOut(); }} className={item}>
              <LogOut className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
              Sign out
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** A running timer is easy to forget; keep it visible from every page. */
export function RunningTimerPill() {
  const active = useQuery(api.timeTracking.getActiveTimer);
  const stopTimer = useMutation(api.timeTracking.stopTimer);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, [active]);
  if (!active) return null;
  const mins = Math.max(0, Math.round((now - active.startedAt) / 60000));
  return (
    <button
      onClick={() => void stopTimer({ entryId: active._id })}
      title={`Stop timer on "${active.taskTitle ?? "task"}"`}
      className="inline-flex items-center gap-1.5 h-control px-3 rounded-control text-[13px] font-medium bg-[var(--accent-admin-dim)] text-[var(--accent-admin-text)] hover:opacity-90"
    >
      <Square className="h-3 w-3" />
      <span className="tabular-nums">{formatMinutes(mins)}</span>
      <span className="hidden md:inline max-w-[140px] truncate">{active.taskTitle}</span>
    </button>
  );
}
