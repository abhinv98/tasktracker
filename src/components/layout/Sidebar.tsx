"use client";

import { useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import {
  PanelLeft,
  AudioLines,
  LayoutGrid,
  Briefcase,
  Users,
  Shield,
  Archive,
  UserCircle,
  FileCheck,
  CheckCircle2,
  Tag,
  BarChart3,
  TrendingUp,
  X,
  MessageCircle,
  MessageSquare,
  CalendarDays,
  CalendarRange,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  BookOpen,
  FileBarChart,
  NotebookPen,
  Eye,
  ListTodo,
  UserCog,
  Receipt,
  Inbox,
  LifeBuoy,
  Send,
  UserSearch,
  Megaphone,
  Wallet,
  Users2,
  ClipboardCheck,
  type LucideIcon,
} from "lucide-react";
import { Doc } from "@/convex/_generated/dataModel";
import { getDisplayRole } from "@/lib/roles";
import { canAccessPettyCash } from "@/lib/pettyCash";
import { RECRUIT_SECTIONS, inSection } from "@/lib/recruitNav";
import { NavIcon } from "./NavIcon";
import { AreaSwitch } from "./AreaSwitch";

const RAIL_KEY = "sidebar-rail";
const railListen = (changed: () => void) => {
  window.addEventListener("storage", changed);
  window.addEventListener(RAIL_KEY, changed);
  return () => {
    window.removeEventListener("storage", changed);
    window.removeEventListener(RAIL_KEY, changed);
  };
};
/** Whether the sidebar is folded to a rail of icons. The page's frame reads it too, to give the width back. */
export const useSidebarRail = () =>
  useSyncExternalStore(railListen, () => localStorage.getItem(RAIL_KEY) === "1", () => false);
function setSidebarRail(on: boolean) {
  localStorage.setItem(RAIL_KEY, on ? "1" : "0");
  window.dispatchEvent(new Event(RAIL_KEY));
}

interface SidebarProps {
  user: Doc<"users">;
  open: boolean;
  onClose: () => void;
}

const ROUTE_ICONS: Record<string, LucideIcon> = {
  "/dashboard": LayoutGrid,
  "/my-tasks": ListTodo,
  "/briefs": Briefcase,
  "/brands-overview": BarChart3,
  "/brands": Tag,
  "/my-brands": Tag,
  "/overview": BarChart3,
  "/analytics": TrendingUp,
  "/discussions": MessageCircle,
  // "/planner": CalendarDays,
  "/messages": MessageSquare,
  "/teams": Users,
  "/users": Users,
  "/archive": Archive,
  "/profile": UserCircle,
  "/deliverables": FileCheck,
  "/approved-work": CheckCircle2,
  "/worklog": ClipboardList,
  "/content-calendar": CalendarRange,
  "/history": BookOpen,
  "/reports": FileBarChart,
  "/notebook": NotebookPen,
  "/oversight": Eye,
  "/freelancers": UserCog,
  "/client-requests": Inbox,
  "/invoices": Receipt,
  "/hr-requests": LifeBuoy,
  "/recruitment": UserSearch,
  "/recruitment/overview": BarChart3,
  "/recruitment/applicants": Inbox,
  "/recruitment/mine": ClipboardCheck,
  "/recruitment/t/pipeline": Users2,
  "/recruitment/templates": Megaphone,
  "/recruitment/t/projects": FileBarChart,
  "/my-requests": Send,
  "/petty-cash": Wallet,
  "/meetings": AudioLines,
  "/calendar": CalendarDays,
};

interface NavCategory {
  category: string;
  items: {
    href: string;
    label: string;
    superAdminOnly?: boolean;
    /** Money — shown only to the few who are allowed in the ledger. */
    pettyCashOnly?: boolean;
    /** Shown to anyone who may work in recruitment (HR, super admins, delegates). */
    recruitOnly?: boolean;
    /** Inside recruitment: HR and super admins only, not delegates. */
    recruitFullOnly?: boolean;
    /** Inside recruitment: everyone but HR and super admins. */
    recruitNotFull?: boolean;
    /** Is this the current place? For an item that stands for several pages (its tabs). */
    active?: (path: string) => boolean;
    /** Active on its own address only, not on the pages beneath it. */
    exact?: boolean;
  }[];
}

const ADMIN_NAV: NavCategory[] = [
  {
    category: "Work",
    items: [
      { href: "/dashboard", label: "Dashboard" },
      { href: "/my-tasks", label: "My Tasks" },
      { href: "/briefs", label: "Briefs" },
    ],
  },
  {
    category: "Communication",
    items: [
      { href: "/discussions", label: "Discussions" },
      { href: "/messages", label: "Messages" },
      { href: "/calendar", label: "Calendar" },
      { href: "/meetings", label: "Meetings" },
    ],
  },
  {
    category: "Planning",
    items: [{ href: "/content-calendar", label: "Content Calendar" }],
  },
  {
    category: "Organization",
    items: [{ href: "/brands-overview", label: "Brands Overview" }],
  },
  {
    category: "Management",
    items: [
      { href: "/client-requests", label: "Client Requests" },
      { href: "/deliverables", label: "Deliverables" },
      { href: "/worklog", label: "Work Log" },
      { href: "/petty-cash", label: "Petty Cash", pettyCashOnly: true },
      { href: "/users", label: "Users & Teams" },
      { href: "/recruitment", label: "Recruitment", recruitOnly: true },
      { href: "/freelancers", label: "Freelancers" },
      { href: "/archive", label: "Archive" },
    ],
  },
  {
    category: "Personal",
    items: [
      { href: "/notebook", label: "My Notebook" },
      { href: "/my-requests", label: "My Requests" },
    ],
  },
  {
    category: "Account",
    items: [{ href: "/profile", label: "Profile" }],
  },
];

// HR (role "admin" + isHR) — the brand-manager view stripped of brand work:
// no content calendar, no brands overview, no client requests.
const HR_NAV: NavCategory[] = [
  {
    category: "Work",
    items: [
      { href: "/dashboard", label: "Dashboard" },
      { href: "/my-tasks", label: "My Tasks" },
      { href: "/briefs", label: "Briefs" },
    ],
  },
  {
    category: "People",
    items: [
      { href: "/hr-requests", label: "Requests" },
      { href: "/recruitment", label: "Recruitment" },
    ],
  },
  {
    category: "Management",
    items: [
      { href: "/deliverables", label: "Deliverables" },
      { href: "/worklog", label: "Work Log" },
      { href: "/petty-cash", label: "Petty Cash", pettyCashOnly: true },
      { href: "/users", label: "Users & Teams" },
      { href: "/freelancers", label: "Freelancers" },
    ],
  },
  {
    category: "Personal",
    items: [
      { href: "/notebook", label: "My Notebook" },
      { href: "/calendar", label: "Calendar" },
      { href: "/meetings", label: "Meetings" },
    ],
  },
  {
    category: "Account",
    items: [{ href: "/profile", label: "Profile" }],
  },
];

const EMPLOYEE_NAV: NavCategory[] = [
  {
    category: "Work",
    items: [
      { href: "/dashboard", label: "Queue" },
      { href: "/history", label: "History" },
    ],
  },
  {
    category: "Communication",
    items: [
      { href: "/discussions", label: "Discussions" },
      { href: "/messages", label: "Messages" },
      { href: "/calendar", label: "Calendar" },
      { href: "/meetings", label: "Meetings" },
    ],
  },
  {
    category: "Planning",
    items: [{ href: "/content-calendar", label: "Content Calendar" }],
  },
  {
    category: "Organization",
    items: [{ href: "/my-brands", label: "Brands" }],
  },
  {
    category: "Management",
    items: [
      { href: "/deliverables", label: "Deliverables" },
      { href: "/recruitment", label: "Recruitment", recruitOnly: true },
    ],
  },
  {
    category: "Personal",
    items: [{ href: "/my-requests", label: "My Requests" }],
  },
  {
    category: "Account",
    items: [{ href: "/profile", label: "Profile" }],
  },
];

// An outside reviewer's account (users.isReviewer): only what works for them.
const REVIEWER_NAV: NavCategory[] = [
  { category: "Work", items: [{ href: "/dashboard", label: "Dashboard" }] },
  { category: "Communication", items: [{ href: "/meetings", label: "Meetings" }] },
  { category: "Account", items: [{ href: "/profile", label: "Profile" }] },
];

/**
 * Recruitment is its own workspace: once you're inside /recruitment the sidebar
 * becomes recruitment's navigation rather than the whole app's. It earns that
 * because it has destinations of its own — they were previously buttons in a
 * page header, which is not where people look for top-level navigation.
 *
 * The escape hatch at the top is not optional. A nested nav without an obvious
 * way out is how people get stranded.
 */
const RECRUITMENT_NAV: NavCategory[] = [
  {
    category: "Recruitment",
    items: RECRUIT_SECTIONS.map((s) => ({
      href: s.href,
      label: s.label,
      recruitFullOnly: s.fullOnly,
      recruitNotFull: s.notFull,
      active: (path: string) => inSection(s, path),
    })),
  },
];

const isCurrent = (item: NavCategory["items"][number], path: string) =>
  item.active ? item.active(path) : path === item.href || (!item.exact && path.startsWith(item.href + "/"));

function getIconForRoute(href: string): LucideIcon {
  return ROUTE_ICONS[href] ?? LayoutGrid;
}

export function Sidebar({ user, open, onClose }: SidebarProps) {
  const pathname = usePathname();
  const rail = useSidebarRail();
  const role = user.role ?? "employee";
  const unreadDmCount = useQuery(api.dm.getUnreadTotal) ?? 0;
  const pendingDeliverableCount = useQuery(api.approvals.getPendingDeliverableCount) ?? 0;
  const pendingClientRequestCount = useQuery(api.jsr.countPendingClientRequests) ?? 0;
  const pendingHrRequestCount = useQuery(api.hr.countPending) ?? 0;
  // Interviews they take and assignments they review: anyone named on one gets the way to them.
  const recruitWork = useQuery(api.recruitReview.myCount);

  const inRecruitment = pathname.startsWith("/recruitment");
  // HR and super admins see all of recruitment; anyone they gave positions to
  // (recruitJobs) sees those positions only. The backend checks the same.
  const recruitFull = user.isHR === true || user.isSuperAdmin === true;
  const canRecruit = recruitFull || !!user.recruitJobs?.length;
  // Oversight lives as a tab inside Work Log (no standalone nav item).
  const baseNav: NavCategory[] =
    inRecruitment && canRecruit
      ? RECRUITMENT_NAV
      : user.isReviewer === true
        ? REVIEWER_NAV
        : user.isHR === true ? HR_NAV : role === "admin" ? ADMIN_NAV : EMPLOYEE_NAV;
  const withWork: NavCategory[] =
    recruitWork?.any && !recruitFull && baseNav !== RECRUITMENT_NAV && baseNav !== REVIEWER_NAV
      ? baseNav.map((cat, i) => (i === 0 ? { ...cat, items: [...cat.items, { href: "/recruitment/mine", label: "Assigned to me" }] } : cat))
      : baseNav;
  const nav: NavCategory[] = withWork
    .map((cat) => ({
      ...cat,
      items: cat.items.filter(
        (i) =>
          (!i.superAdminOnly || user.isSuperAdmin === true) &&
          (!i.pettyCashOnly || canAccessPettyCash(user)) &&
          // Recruitment is reached from the switch above the list, not from a row in it.
          i.href !== "/recruitment" &&
          // The profile is under the account menu at the top right.
          i.href !== "/profile" &&
          (!i.recruitFullOnly || recruitFull) &&
          (!i.recruitNotFull || !recruitFull)
      ),
    }))
    .filter((cat) => cat.items.length > 0);

  // Track the collapsed categories, not the open ones, so those from a nav set
  // swapped in later (e.g. Recruitment) also start open.
  const [collapsedCategories, setCollapsedCategories] = useState<Set<string>>(new Set());

  function toggleCategory(cat: string) {
    setCollapsedCategories((prev) => {
      const next = new Set(prev);
      if (next.has(cat)) {
        next.delete(cat);
      } else {
        next.add(cat);
      }
      return next;
    });
  }

  return (
    <>
      {/* Mobile backdrop */}
      {open && (
        <div
          className="fixed inset-0 bg-black/40 z-30 md:hidden"
          onClick={onClose}
        />
      )}

      <aside
        className={`
          fixed left-0 top-0 z-40 flex h-full w-60 ${rail ? "md:w-14" : ""} flex-col border-r border-[var(--border)] bg-[var(--bg-frame)] md:border-r-0
          transition-transform duration-200 ease-in-out
          ${open ? "translate-x-0" : "-translate-x-full"}
          md:translate-x-0
        `}
      >
        {/* Logo, and the button that folds the sidebar to a rail of icons and opens it again. */}
        <div className={`flex h-14 shrink-0 items-center justify-between gap-2 pl-5 pr-2.5 ${rail ? "md:justify-center md:px-0" : ""}`}>
          <Link href="/dashboard" onClick={onClose} className={`flex min-w-0 flex-1 items-center ${rail ? "md:hidden" : ""}`}>
            <img src="/ecultify.png" alt="Ecultify" className="h-8 w-auto max-w-full object-contain" />
          </Link>
          <button
            onClick={() => setSidebarRail(!rail)}
            aria-label={rail ? "Open the sidebar" : "Fold the sidebar"}
            aria-pressed={rail}
            title={rail ? "Open the sidebar" : "Fold the sidebar"}
            // iconButtonClass's size and corners. Its grey hover is lighter than the frame and would not show
            // here, so this one keeps darkening as the rows do.
            className="hidden h-control w-control shrink-0 items-center justify-center rounded-control text-[var(--text-muted)] transition-colors hover:bg-black/[0.05] hover:text-[var(--text-primary)] md:inline-flex"
          >
            <PanelLeft className="h-4 w-4" />
          </button>
          <button
            onClick={onClose}
            aria-label="Close menu"
            className="md:hidden text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Nav with categories */}
        <nav className={`flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-2.5 py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${rail ? "md:px-2" : ""}`}>
          {nav.map((group, gi) => {
            const isOpen = !collapsedCategories.has(group.category);
            // The rail has no group names to fold by, so it shows every item.
            const showItems = isOpen || rail;
            const hasActiveItem = group.items.some(
              (item) => isCurrent(item, pathname)
            );

            return (
              <div key={group.category} className={`mb-1 ${gi > 0 ? "mt-2 border-t border-dashed border-[var(--border)]" : ""}`}>
                {/* Category header */}
                <button
                  onClick={() => toggleCategory(group.category)}
                  className={`
                    ${rail ? "md:hidden" : ""}
                    w-full flex items-center justify-between px-2.5 pt-3 pb-1 rounded-md
                    text-[12px] font-medium
                    transition-colors duration-150
                    ${hasActiveItem && !isOpen
                      ? "text-[var(--accent-admin-text)]"
                      : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                    }
                  `}
                >
                  <span>{group.category}</span>
                  {isOpen ? (
                    <ChevronDown className="h-3 w-3" />
                  ) : (
                    <ChevronRight className="h-3 w-3" />
                  )}
                </button>

                {/* Category items */}
                {showItems && (
                  <div className={`mt-0.5 space-y-0.5 ${rail ? "md:mt-2" : ""}`}>
                    {group.items.map((item) => {
                      const isActive = isCurrent(item, pathname);
                      const Icon = getIconForRoute(item.href);
                      const count =
                        item.href === "/messages" ? unreadDmCount
                        : item.href === "/deliverables" ? pendingDeliverableCount
                        : item.href === "/hr-requests" ? pendingHrRequestCount
                        : item.href === "/client-requests" ? pendingClientRequestCount
                        : item.href === "/recruitment/mine" ? (recruitWork?.open ?? 0)
                        : 0;
                      return (
                        <Link
                          key={item.href}
                          href={item.href}
                          onClick={onClose}
                          title={rail ? item.label : undefined}
                          className={`
                            ${rail ? "md:justify-center md:px-0" : ""}
                            nav-row group flex items-center gap-2.5 rounded-md h-8 px-2.5 relative
                            text-[13px] transition-colors duration-150
                            ${
                              isActive
                                ? "bg-white text-[var(--text-primary)] font-medium shadow-[0_0_0_1px_var(--border)]"
                                : "text-[var(--text-secondary)] hover:bg-black/[0.04] hover:text-[var(--text-primary)]"
                            }
                          `}
                        >
                          <NavIcon
                            href={item.href}
                            Icon={Icon}
                            className={`h-4 w-4 shrink-0 transition-colors duration-150 ${
                              isActive
                                ? "text-[var(--accent-admin)]"
                                : "text-[var(--text-muted)] group-hover:text-[var(--text-primary)]"
                            }`}
                          />
                          <span className={`flex-1 ${rail ? "md:hidden" : ""}`}>{item.label}</span>
                          {count > 0 && (
                            <span className={`min-w-[18px] h-[18px] flex items-center justify-center rounded-full bg-[var(--danger)] text-white text-[11px] font-semibold px-1 tabular-nums ${rail ? "md:absolute md:-right-0.5 md:-top-1 md:h-[15px] md:min-w-[15px] md:text-[10px]" : ""}`}>
                              {count}
                            </span>
                          )}
                        </Link>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </nav>

        {/* At the foot: which place you are in and who you are, with the way to another place for whoever has
            more than one. Anyone else sees who is signed in. */}
        {canRecruit ? (
          <AreaSwitch
            current={inRecruitment ? "recruitment" : "work"}
            who={user.name ?? user.email ?? "User"}
            role={getDisplayRole(user)}
            rail={rail}
            onNavigate={onClose}
          />
        ) : (
        // The same card as the workspace switch (AreaSwitch): 14px corners, its tile 8px in at 6px.
        <div title={rail ? (user.name ?? user.email ?? "User") : undefined} className={`m-2.5 flex shrink-0 items-center gap-2.5 rounded-xl border border-[var(--border)] bg-white px-2 py-2 ${rail ? "md:m-2 md:justify-center md:border-0 md:bg-transparent md:p-0 md:pb-1" : ""}`}>
          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-sm bg-[var(--accent-admin-dim)] text-[12px] font-semibold text-[var(--accent-admin-text)]" aria-hidden>
            {(user.name ?? user.email ?? "U").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("")}
          </span>
          <div className={`min-w-0 flex-1 ${rail ? "md:hidden" : ""}`}>
            <p className="truncate text-[13px] font-medium text-[var(--text-primary)]">{user.name ?? user.email ?? "User"}</p>
            <p className="truncate text-[12px] capitalize text-[var(--text-muted)]">{getDisplayRole(user)}</p>
          </div>
        </div>
        )}
      </aside>
    </>
  );
}
