import { canAccessPettyCash } from "./pettyCash";
import {
  LayoutGrid,
  ListTodo,
  Briefcase,
  BarChart3,
  Tag,
  MessageCircle,
  MessageSquare,
  CalendarRange,
  FileCheck,
  ClipboardList,
  Users,
  UserCog,
  Archive,
  NotebookPen,
  UserCircle,
  Inbox,
  LifeBuoy,
  Send,
  UserSearch,
  BookOpen,
  Wallet,
  CalendarDays,
  AudioLines,
  Receipt,
  Clock,
  type LucideIcon,
} from "lucide-react";
import { RECRUIT_SECTIONS, forEveryone } from "./recruitNav";

type CommandUser = {
  role?: string;
  email?: string;
  isSuperAdmin?: boolean;
  isHR?: boolean;
  recruitJobs?: number[];
  isAccountant?: boolean;
};

export interface NavCommand {
  label: string;
  href: string;
  icon: LucideIcon;
  /** Extra search terms — lowercase. Lets "people" find Users & Teams. */
  keywords: string[];
  hint?: string;
  visible: (user: CommandUser) => boolean;
}

const isAdmin = (u: CommandUser) => (u.role ?? "employee") === "admin";
const isEmployee = (u: CommandUser) => (u.role ?? "employee") !== "admin";
const isHR = (u: CommandUser) => u.isHR === true;
/** Recruitment: HR and super admins, as on the server. */
const canRecruit = (u: CommandUser) => isHR(u) || u.isSuperAdmin === true || !!u.recruitJobs?.length;
/** HR and super admins: the rest of Recruitment, beyond one's own positions. */
const runsRecruitment = (u: CommandUser) => isHR(u) || u.isSuperAdmin === true;
// HR's view is deliberately stripped of brand work — mirror the route guard in
// (dashboard)/layout.tsx so the palette can't offer a page that bounces them.
const adminNotHR = (u: CommandUser) => isAdmin(u) && !isHR(u);

/** Other words people use for Recruitment's screens. */
const RECRUIT_WORDS: Record<string, string[]> = {
  "/recruitment/overview": ["dashboard", "today"],
  "/recruitment/applicants": ["positions", "jobs", "openings", "roles", "hire"],
  "/recruitment/candidates": ["cv", "resume", "applicants", "talent", "pool"],
  "/recruitment/setup": ["settings", "configure", "pipeline", "positions"],
  "/recruitment/t/pipeline": ["shortlist", "hiring round", "pipeline"],
  "/recruitment/t/interviews": ["interview", "schedule"],
  "/recruitment/t/assignments": ["test", "task"],
  "/recruitment/mine": ["review", "assignment", "interview", "feedback", "mine"],
  "/recruitment/t/offers": ["offer letter", "joining", "ctc", "salary"],
  "/recruitment/t/onboarding": ["joining", "documents", "new joiner"],
  "/recruitment/meetings": ["echo", "notes"],
  "/recruitment/templates": ["email", "mail", "outreach", "campaign"],
  "/recruitment/activity": ["sent", "emails", "log"],
  "/recruitment/bank/jd": ["job description", "jd"],
  "/recruitment/bank/assignments": ["test", "task"],
  "/recruitment/t/projects": ["projects", "todo"],
  "/recruitment/t/log": ["journal", "daily"],
  "/recruitment/t/campus": ["college", "institute", "university"],
  "/recruitment/access": ["permissions", "delegate", "give access", "settings"],
};

export const NAV_COMMANDS: NavCommand[] = [
  {
    label: "Dashboard",
    href: "/dashboard",
    icon: LayoutGrid,
    keywords: ["home", "overview", "queue", "today"],
    visible: () => true,
  },
  {
    label: "My Tasks",
    href: "/my-tasks",
    icon: ListTodo,
    keywords: ["todo", "assigned", "mine"],
    visible: isAdmin,
  },
  {
    label: "Briefs",
    href: "/briefs",
    icon: Briefcase,
    keywords: ["campaign", "projects", "work"],
    visible: isAdmin,
  },
  {
    label: "My Requests",
    href: "/my-requests",
    icon: Send,
    keywords: ["hr", "appraisal", "letter", "reimbursement", "comp off", "leave", "holiday", "time off", "attendance", "regularization", "salary", "pay", "appointment"],
    hint: "Ask HR",
    visible: (u) => !isHR(u),
  },
  {
    label: "Requests",
    href: "/hr-requests",
    icon: LifeBuoy,
    keywords: ["hr", "appraisal", "staff", "triage", "leave", "attendance", "regularization", "salary", "reimbursement", "comp off"],
    hint: "HR inbox",
    visible: isHR,
  },
  {
    label: "Petty Cash",
    href: "/petty-cash",
    icon: Wallet,
    keywords: ["cash", "money", "expense", "disbursement", "reimbursement", "spend"],
    hint: "Finance",
    visible: canAccessPettyCash,
  },
  {
    label: "Recruitment",
    href: "/recruitment",
    icon: UserSearch,
    keywords: ["hiring", "hire", "recruit", "candidates", "applicants", "jobs", "cv", "resume"],
    hint: "Hiring",
    visible: canRecruit,
  },
  {
    label: "History",
    href: "/history",
    icon: BookOpen,
    keywords: ["past", "completed", "archive"],
    visible: isEmployee,
  },
  {
    label: "Content Calendar",
    href: "/content-calendar",
    icon: CalendarRange,
    keywords: ["schedule", "posts", "social", "planner"],
    visible: (u) => !isHR(u),
  },
  {
    label: "Brands Overview",
    href: "/brands-overview",
    icon: BarChart3,
    keywords: ["clients", "accounts"],
    visible: adminNotHR,
  },
  {
    label: "Brands",
    href: "/my-brands",
    icon: Tag,
    keywords: ["clients", "accounts"],
    visible: isEmployee,
  },
  {
    label: "Client Requests",
    href: "/client-requests",
    icon: Inbox,
    keywords: ["intake", "jsr", "incoming"],
    visible: adminNotHR,
  },
  {
    label: "Deliverables",
    href: "/deliverables",
    icon: FileCheck,
    keywords: ["approvals", "review", "submissions"],
    visible: () => true,
  },
  {
    label: "Work Log",
    href: "/worklog",
    icon: ClipboardList,
    keywords: ["oversight", "activity", "timesheet"],
    visible: isAdmin,
  },
  {
    label: "Users & Teams",
    href: "/users",
    icon: Users,
    keywords: ["people", "staff", "roles", "invite", "employees", "designation"],
    visible: isAdmin,
  },
  {
    label: "Teams",
    href: "/users?tab=teams",
    icon: Users,
    keywords: ["team", "lead", "members", "department"],
    hint: "Users & Teams",
    visible: isAdmin,
  },
  {
    label: "Freelancers",
    href: "/freelancers",
    icon: UserCog,
    keywords: ["contractors", "external"],
    visible: isAdmin,
  },
  {
    label: "Discussions",
    href: "/discussions",
    icon: MessageCircle,
    keywords: ["comments", "threads"],
    visible: (u) => !isHR(u),
  },
  {
    label: "Messages",
    href: "/messages",
    icon: MessageSquare,
    keywords: ["dm", "chat", "inbox"],
    visible: (u) => !isHR(u),
  },
  {
    label: "Archive",
    href: "/archive",
    icon: Archive,
    keywords: ["old", "closed"],
    visible: (u) => isAdmin(u) && !isHR(u),
  },
  {
    label: "My Notebook",
    href: "/notebook",
    icon: NotebookPen,
    keywords: ["notes", "personal", "scratch"],
    visible: isAdmin,
  },
  {
    label: "Profile",
    href: "/profile",
    icon: UserCircle,
    keywords: ["account", "settings", "password", "avatar", "preferences", "google calendar", "connect"],
    visible: () => true,
  },
  {
    label: "Calendar",
    href: "/calendar",
    icon: CalendarDays,
    keywords: ["schedule", "week", "events", "interviews", "agenda"],
    visible: () => true,
  },
  {
    label: "Meetings",
    href: "/meetings",
    icon: AudioLines,
    keywords: ["echo", "notes", "minutes", "recording", "transcript", "call", "mom"],
    visible: () => true,
  },
  {
    label: "Interview slots",
    href: "/interview-slots",
    icon: Clock,
    keywords: ["availability", "booking", "free times", "slots", "settings"],
    hint: "Settings",
    visible: () => true,
  },
  {
    label: "Invoices",
    href: "/invoices",
    icon: Receipt,
    keywords: ["invoice", "billing", "quotation", "quote", "gst", "payment", "finance"],
    hint: "Finance",
    visible: (u) => u.isSuperAdmin === true,
  },
  // Recruitment's sections and their tabs, for whoever may open them (recruitment/layout.tsx).
  ...RECRUIT_SECTIONS.flatMap((s) =>
    (s.tabs ?? [s]).map((t) => ({
      label: t.label === s.label ? `Recruitment › ${s.label}` : `Recruitment › ${s.label} › ${t.label}`,
      href: t.href,
      icon: UserSearch,
      keywords: ["recruitment", "hiring", ...(RECRUIT_WORDS[t.href] ?? [])],
      hint: "Recruitment",
      visible: (u: CommandUser) => (runsRecruitment(u) ? !t.notFull : canRecruit(u) && forEveryone(t.href)),
    }))
  ),
];
