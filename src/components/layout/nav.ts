import { usePathname } from "next/navigation";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import {
  AudioLines,
  LayoutGrid,
  LayoutDashboard,
  Briefcase,
  Users,
  Archive,
  UserCircle,
  FileCheck,
  CheckCircle2,
  Tag,
  BarChart3,
  TrendingUp,
  MessageCircle,
  MessageSquare,
  CalendarDays,
  CalendarRange,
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
  IdCard,
  CalendarCheck,
  Settings,
  UserX,
  Network,
  ListChecks,
  Banknote,
  Contact,
  CalendarClock,
  Stamp,
  Landmark,
  HandCoins,
  SlidersHorizontal,
  FileSpreadsheet,
  type LucideIcon,
} from "lucide-react";
import { Doc } from "@/convex/_generated/dataModel";
import { canAccessPettyCash } from "@/lib/pettyCash";
import { RECRUIT_SECTIONS, inSection } from "@/lib/recruitNav";
import { atLeast, hrmsRoleOf } from "@/convex/lib/hrmsRole";
import { mayPayroll } from "@/lib/hrms/payroll";

// The app's navigation without its markup: what the Sidebar lists for the
// signed-in person on the current page. A UI lab version can draw the same
// destinations any way it likes (src/components/ui-lab/README.md).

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
  "/recruitment/t/pipeline": Users2,
  "/recruitment/templates": Megaphone,
  "/recruitment/t/projects": FileBarChart,
  "/my-requests": Send,
  "/petty-cash": Wallet,
  "/meetings": AudioLines,
  "/calendar": CalendarDays,
  "/hrms/dashboard": LayoutDashboard,
  "/hrms/reports": BarChart3,
  "/hrms/me": IdCard,
  "/hrms/attendance": CalendarCheck,
  "/hrms/leave": CalendarDays,
  "/hrms/announcements": Megaphone,
  "/hrms/people": Users,
  "/hrms/org": Network,
  "/hrms/checklists": ListChecks,
  "/hrms/former": UserX,
  "/hrms/settings": Settings,
  "/hrms/pay": Wallet,
  "/hrms/expenses": Receipt,
  "/hrms/payroll": Banknote,
  "/hrms/payroll/employees": Contact,
  "/hrms/payroll/runs": CalendarClock,
  "/hrms/payroll/approvals": Stamp,
  "/hrms/payroll/taxes": Landmark,
  "/hrms/payroll/loans": HandCoins,
  "/hrms/payroll/reports": FileSpreadsheet,
  "/hrms/payroll/settings": SlidersHorizontal,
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
    /** Staff with an HR side (not freelancers or reviewers). */
    hrmsOnly?: boolean;
    /** Inside HRMS: HR and super admins only. */
    hrmsFullOnly?: boolean;
    /** HR and above, or someone with a checklist of their own, of a report, or a step to do. */
    hrmsChecklistsOnly?: boolean;
    /** Payroll people: super admins, HR and the accountant (lib/hrms/payroll mayPayroll). */
    payrollOnly?: boolean;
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
      { href: "/hrms/me", label: "My HR", hrmsOnly: true },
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
      { href: "/hrms/me", label: "My HR", hrmsOnly: true },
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
    items: [
      { href: "/my-requests", label: "My Requests" },
      { href: "/hrms/me", label: "My HR", hrmsOnly: true },
    ],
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
      active: (path: string) => inSection(s, path),
    })),
  },
];

/** HRMS is a workspace of its own too, with the same way out at the top. */
const HRMS_NAV: NavCategory[] = [
  {
    category: "HRMS",
    items: [
      { href: "/hrms/dashboard", label: "Dashboard" },
      { href: "/hrms/me", label: "My HR" },
      // A payslip opened from My pay keeps My pay lit.
      { href: "/hrms/pay", label: "My pay", active: (path) => path === "/hrms/pay" || path.startsWith("/hrms/payslips/") },
      { href: "/hrms/attendance", label: "Attendance" },
      { href: "/hrms/leave", label: "Leave" },
      { href: "/hrms/expenses", label: "Expenses" },
      { href: "/hrms/announcements", label: "Announcements" },
      { href: "/hrms/people", label: "People" },
      { href: "/hrms/org", label: "Org chart" },
      { href: "/hrms/checklists", label: "Checklists", hrmsChecklistsOnly: true },
      { href: "/hrms/former", label: "Ex-employees", hrmsFullOnly: true },
      { href: "/hrms/reports", label: "Reports", hrmsFullOnly: true },
      { href: "/hrms/settings", label: "Settings", hrmsFullOnly: true },
    ],
  },
  {
    category: "Payroll",
    items: [
      { href: "/hrms/payroll", label: "Dashboard", payrollOnly: true, exact: true },
      { href: "/hrms/payroll/employees", label: "Employees", payrollOnly: true },
      { href: "/hrms/payroll/runs", label: "Pay Runs", payrollOnly: true },
      { href: "/hrms/payroll/approvals", label: "Approvals", payrollOnly: true },
      { href: "/hrms/payroll/taxes", label: "Taxes & Forms", payrollOnly: true },
      { href: "/hrms/payroll/loans", label: "Loans", payrollOnly: true },
      { href: "/hrms/payroll/reports", label: "Reports", payrollOnly: true },
      { href: "/hrms/payroll/settings", label: "Settings", payrollOnly: true },
    ],
  },
];

const isCurrent = (item: NavCategory["items"][number], path: string) =>
  item.active ? item.active(path) : path === item.href || (!item.exact && path.startsWith(item.href + "/"));

function getIconForRoute(href: string): LucideIcon {
  return ROUTE_ICONS[href] ?? LayoutGrid;
}

export type NavItem = {
  href: string;
  label: string;
  icon: LucideIcon;
  /** This is the page you are on (or one beneath it). */
  active: boolean;
  /** The red count beside it: unread messages, pending deliverables, HR requests, client requests. 0 shows none. */
  badge: number;
};

export type NavGroup = {
  category: string;
  items: NavItem[];
  /** One of its items is the current page. */
  hasActive: boolean;
};

export type Nav = {
  groups: NavGroup[];
  /** Inside Recruitment or HRMS: the way back to the rest of the app, shown first. */
  back: { href: string; label: string } | null;
};

/** What the Sidebar lists for this person on the current page. */
export function useNav(user: Doc<"users">): Nav {
  const pathname = usePathname();
  const role = user.role ?? "employee";
  const unreadDmCount = useQuery(api.dm.getUnreadTotal) ?? 0;
  const pendingDeliverableCount = useQuery(api.approvals.getPendingDeliverableCount) ?? 0;
  const pendingClientRequestCount = useQuery(api.jsr.countPendingClientRequests) ?? 0;
  const pendingHrRequestCount = useQuery(api.hr.countPending) ?? 0;

  const inRecruitment = pathname.startsWith("/recruitment");
  // HR and super admins see all of recruitment; anyone they gave positions to
  // (recruitJobs) sees those positions only. The backend checks the same.
  const recruitFull = user.isHR === true || user.isSuperAdmin === true;
  const canRecruit = recruitFull || !!user.recruitJobs?.length;
  // Whether they report to anyone or lead anyone does not change the menu, so
  // the account alone answers it here. The backend works out the full role.
  const hrmsRole = hrmsRoleOf(user, false);
  const hrmsFull = !!hrmsRole && atLeast(hrmsRole, "hr");
  const inHrms = pathname.startsWith("/hrms") && !!hrmsRole;
  const inArea = (inRecruitment && canRecruit) || inHrms;
  // Checklists show for HR and above, and for anyone who has one to look at:
  // their own, a report's, or a step that is theirs to do. Asked only inside
  // HRMS, and only once the person's HR record exists (the queries need it).
  const hrmsMe = useQuery(api.hrms.me, inHrms && !hrmsFull ? {} : "skip");
  const askChecklists = !!hrmsMe?.employeeId;
  const myChecklists = useQuery(api.hrChecklists.listOpen, askChecklists ? { includeDone: true } : "skip");
  const mySteps = useQuery(api.hrChecklists.myOpenItems, askChecklists ? {} : "skip");
  const hrmsChecklists = hrmsFull || !!myChecklists?.length || !!mySteps?.length;
  const payroll = mayPayroll(user);
  // Oversight lives as a tab inside Work Log (no standalone nav item).
  const baseNav: NavCategory[] =
    inRecruitment && canRecruit
      ? RECRUITMENT_NAV
      : inHrms
        ? HRMS_NAV
      : user.isReviewer === true
        ? REVIEWER_NAV
        : user.isHR === true ? HR_NAV : role === "admin" ? ADMIN_NAV : EMPLOYEE_NAV;
  const badges: Record<string, number> = {
    "/messages": unreadDmCount,
    "/deliverables": pendingDeliverableCount,
    "/hr-requests": pendingHrRequestCount,
    "/client-requests": pendingClientRequestCount,
  };
  const groups: NavGroup[] = baseNav
    .map((cat) => {
      const items = cat.items
        .filter(
          (i) =>
            (!i.superAdminOnly || user.isSuperAdmin === true) &&
            (!i.pettyCashOnly || canAccessPettyCash(user)) &&
            (!i.recruitOnly || canRecruit) &&
            (!i.recruitFullOnly || recruitFull) &&
            (!i.hrmsOnly || !!hrmsRole) &&
            (!i.hrmsFullOnly || hrmsFull) &&
            (!i.hrmsChecklistsOnly || hrmsChecklists) &&
            (!i.payrollOnly || payroll)
        )
        .map((i) => ({
          href: i.href,
          label: i.label,
          icon: getIconForRoute(i.href),
          active: isCurrent(i, pathname),
          badge: badges[i.href] ?? 0,
        }));
      return { category: cat.category, items, hasActive: items.some((i) => i.active) };
    })
    .filter((cat) => cat.items.length > 0);

  return { groups, back: inArea ? { href: "/dashboard", label: "Back to workspace" } : null };
}
