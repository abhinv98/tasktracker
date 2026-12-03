"use client";

import { useState } from "react";
import { useQuery, useMutation } from "convex/react";
import { AlertTriangle, CalendarOff, ClipboardCheck, Inbox, UserX, type LucideIcon } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { useToast } from "@/components/ui";
import { isTaskOverdue } from "@/lib/status";
import { useUpdateTaskStatus } from "@/lib/useUpdateTaskStatus";

// The Dashboard's data without its markup: every query the page makes, the
// numbers and lists worked out from them, and the actions it offers. The
// current dashboard and each UI lab version draw from these same hooks
// (src/components/ui-lab/README.md).

/** The time this render reads; the dashboard has always read the clock on each render. */
function readClock() {
  return Date.now();
}

export function getGreeting(now = readClock()) {
  const hour = new Date(now).getHours();
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

/** "Thursday 3 December": the date line under the greeting. */
function todayLineOf(now: number) {
  return new Date(now).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" });
}

/** Where a task or brief in an alert opens: its content calendar, or its brief. */
export function workHref(w: { briefType?: string | null; brandId?: string | null; briefId: string }) {
  return w.briefType === "content_calendar" && w.brandId ? `/content-calendar?brand=${w.brandId}` : `/brief/${w.briefId}`;
}

/** The badge an action-needed task carries. */
export function actionNeededLabel(category: string) {
  return category === "neither" ? "No assignee, no deadline" : category === "no_assignee" ? "No assignee" : "No deadline";
}

/** A date from the date picker with an optional "HH:MM" from the time box, as the Extend Deadline form sends it. */
export function combineDateTime(date: number, time: string) {
  if (!time) return date;
  const [hh, mm] = time.split(":").map(Number);
  const d = new Date(date);
  d.setHours(hh, mm, 0, 0);
  return d.getTime();
}

function isPresent<T>(v: T | null | undefined): v is T {
  return v != null;
}

function useDashboardBase() {
  const user = useQuery(api.users.getCurrentUser);
  const briefs = useQuery(api.briefs.listBriefs, {});
  const tasks = useQuery(api.tasks.listTasksForUser, user ? { userId: user._id } : "skip");
  const allUsers = useQuery(api.users.listAllUsers);
  const displayName = user?.name ?? user?.email?.split("@")[0] ?? "there";
  return { user, briefs, tasks, allUsers, firstName: displayName.split(" ")[0] };
}

/** One line of the admin's "Needs attention" list. */
export type AttentionRow = {
  key: string;
  kind: "my-overdue" | "review" | "overdue" | "action-needed" | "client-request";
  icon: LucideIcon;
  tone: "danger" | "muted";
  title: string;
  context: string;
  href: string;
  /** Your own overdue task whose manager has not been asked yet: offer "Contact <first name>". */
  contact?: { taskId: Id<"tasks">; managerName: string };
};

/** Everything the admin dashboard shows and does (role admin; super admins see every brand, other admins their own). */
export function useAdminDashboard() {
  const { user, briefs, tasks, allUsers, firstName } = useDashboardBase();
  const teams = useQuery(api.teams.listTeams);
  const teamLeadOverview = useQuery(api.teams.getTeamLeadBriefOverview);
  const pendingApprovalCount = useQuery(api.approvals.getTeamLeadPendingCount);
  const myBrandIds = useQuery(api.brands.getMyManagedBrandIds);
  const brands = useQuery(api.brands.listBrandNames);
  const clientApprovalCounts = useQuery(api.jsr.getClientApprovalCounts);
  const overdueTasksForManager = useQuery(api.tasks.listOverdueTasksForManager);
  const actionNeededTasks = useQuery(api.tasks.listActionNeededTasks);
  const pendingClientRequests = useQuery(api.jsr.listPendingClientRequests, {});
  const myOverdue = useQuery(api.tasks.getOverdueHaltStatus);
  const myWork = useQuery(api.tasks.listMyWork);
  const resumeOverdueTask = useMutation(api.tasks.resumeOverdueTask);
  const extendTaskDeadline = useMutation(api.tasks.extendTaskDeadline);
  const confirmOverdueContact = useMutation(api.tasks.confirmOverdueContact);
  const contactManagerForOverdue = useMutation(api.tasks.contactManagerForOverdue);
  const deleteTask = useMutation(api.tasks.deleteTask);
  const deleteBrief = useMutation(api.briefs.deleteBrief);
  const { toast } = useToast();
  const [contactedTasks, setContactedTasks] = useState<Set<string>>(new Set());

  const now = readClock();
  const employeeCount = (allUsers ?? []).filter((u) => u.role === "employee").length;
  const isSuperAdmin = user?.isSuperAdmin === true;
  const myBrandIdSet = new Set(myBrandIds ?? []);
  const scopedBriefs = isSuperAdmin
    ? (briefs ?? [])
    : (briefs ?? []).filter((b) => b.brandId && myBrandIdSet.has(b.brandId));
  const activeBriefs = scopedBriefs.filter((b) => !["archived", "completed"].includes(b.status)).length;
  const openTasks = scopedBriefs.reduce(
    (acc, b) => acc + ((b as { taskCount?: number }).taskCount ?? 0) - ((b as { doneCount?: number }).doneCount ?? 0),
    0
  );
  const myOpenTasks = (tasks ?? []).filter((t) => t.status !== "done");
  const weekAgo = now - 7 * 86_400_000;
  const newBriefsThisWeek = scopedBriefs.filter(
    (b) => b._creationTime > weekAgo && !["archived", "completed"].includes(b.status)
  ).length;

  const dayStart = new Date(now);
  dayStart.setHours(0, 0, 0, 0);
  const dayEnd = dayStart.getTime() + 24 * 60 * 60 * 1000;
  const dueTodayCount = myOpenTasks.filter(
    (t) => t.deadline && t.deadline >= dayStart.getTime() && t.deadline < dayEnd
  ).length;
  const overdueAlerts = overdueTasksForManager ?? [];
  const overdueCount = overdueAlerts.length;
  const pendingRequests = (pendingClientRequests ?? []).filter((r) => r.status === "pending_review");
  const heroLoaded = tasks !== undefined && overdueTasksForManager !== undefined && pendingClientRequests !== undefined;
  const digestSegments: { label: string; href: string }[] = [];
  if (dueTodayCount > 0)
    digestSegments.push({ label: `${dueTodayCount} task${dueTodayCount !== 1 ? "s" : ""} due today`, href: "/my-tasks" });
  if (overdueCount > 0) digestSegments.push({ label: `${overdueCount} overdue`, href: "/worklog" });
  if (pendingRequests.length > 0)
    digestSegments.push({
      label: `${pendingRequests.length} client request${pendingRequests.length !== 1 ? "s" : ""} waiting`,
      href: "/client-requests",
    });

  const attentionLoaded =
    myOverdue !== undefined &&
    overdueTasksForManager !== undefined &&
    actionNeededTasks !== undefined &&
    pendingClientRequests !== undefined;
  const needsReview = myWork?.counts.needsReview ?? 0;
  const actionNeeded = actionNeededTasks ?? [];
  const attentionRows: AttentionRow[] = [
    // Your own overdue work first: it needs you, not someone you manage.
    ...(myOverdue ?? []).map((ot): AttentionRow => {
      const contacted = ot.overdueContacted || contactedTasks.has(ot._id);
      return {
        key: `mine-${ot._id}`,
        kind: "my-overdue",
        icon: AlertTriangle,
        tone: "danger",
        title: ot.title,
        context: `Your task · ${ot.briefTitle} · was due ${new Date(ot.deadline).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}${contacted ? " · waiting on " + ot.managerName : ""}`,
        href: `/brief/${ot.briefId}`,
        contact: contacted ? undefined : { taskId: ot._id as Id<"tasks">, managerName: ot.managerName },
      };
    }),
    ...(needsReview > 0
      ? [
          {
            key: "review-queue",
            kind: "review",
            icon: ClipboardCheck,
            tone: "muted",
            title: `${needsReview} deliverable${needsReview !== 1 ? "s" : ""} waiting on your review`,
            context: "Approve or send back so work keeps moving",
            href: "/deliverables",
          } as AttentionRow,
        ]
      : []),
    // Then overdue work across your team, action-needed, and client requests
    ...overdueAlerts.map(
      (ot): AttentionRow => ({
        key: `overdue-${ot._id}`,
        kind: "overdue",
        icon: AlertTriangle,
        tone: "danger",
        title: ot.title,
        context: ot.alertType === "unassigned" ? "No one assigned · Overdue" : `${ot.briefTitle} · ${ot.assigneeName} · Overdue`,
        href: workHref(ot),
      })
    ),
    ...actionNeeded.map(
      (t): AttentionRow => ({
        key: `action-${t._id}`,
        kind: "action-needed",
        icon: t.category === "no_deadline" ? CalendarOff : UserX,
        tone: "muted",
        title: t.title,
        context: `${t.briefTitle} · ${t.brandName}`,
        href: workHref(t),
      })
    ),
    ...pendingRequests.map(
      (r): AttentionRow => ({
        key: `request-${r._id}`,
        kind: "client-request",
        icon: Inbox,
        tone: "muted",
        title: r.title,
        context: `${r.brandName} · Client request`,
        href: "/client-requests",
      })
    ),
  ];

  // Open briefs rolled up per brand and per status. scopedBriefs is already
  // limited to what this person may see, and listBriefs only returns open ones.
  const brandRows = (brands ?? [])
    .map((brand) => {
      const own = scopedBriefs.filter((b) => b.brandId === brand._id);
      // Upcoming only: a brief past its date is usually sitting in review, which
      // this app does not count as overdue (see isTaskOverdue).
      const deadlines = own.map((b) => b.deadline).filter((d): d is number => !!d && d >= dayStart.getTime());
      return {
        _id: brand._id,
        name: brand.name,
        color: brand.color,
        briefs: own.length,
        tasks: own.reduce((n, b) => n + b.taskCount, 0),
        done: own.reduce((n, b) => n + b.doneCount, 0),
        inReview: own.filter((b) => b.status === "review").length,
        nextDeadline: deadlines.length ? Math.min(...deadlines) : undefined,
      };
    })
    .filter((r) => r.briefs > 0)
    .sort((a, b) => b.tasks - b.done - (a.tasks - a.done));
  const statusRows = ["active", "in-progress", "review", "sent_to_client", "on_hold", "draft", "rejected"]
    .map((status) => ({ status, count: scopedBriefs.filter((b) => b.status === status).length }))
    .filter((r) => r.count > 0);
  const statusMax = Math.max(1, ...statusRows.map((r) => r.count));

  // The query already drops empty members and briefs; the filters only tell TypeScript so.
  const myTeams = (teamLeadOverview ?? []).map((teamData) => {
    const members = teamData.members.filter(isPresent).map((m) => {
      const briefs = m.briefs.filter(isPresent);
      return {
        ...m,
        briefs,
        done: briefs.reduce((a, b) => a + (b.doneCount ?? 0), 0),
        total: briefs.reduce((a, b) => a + (b.taskCount ?? 0), 0),
      };
    });
    const totalTasks = members.reduce((a, m) => a + m.total, 0);
    const doneTasks = members.reduce((a, m) => a + m.done, 0);
    return {
      ...teamData,
      members,
      totalTasks,
      doneTasks,
      progress: totalTasks > 0 ? Math.round((doneTasks / totalTasks) * 100) : 0,
    };
  });

  const mineOpen = myWork?.counts.assignedToMeOpen ?? 0;
  const supervisingOpen = myWork?.counts.supervisingOpen ?? 0;
  const clientApprovalTotal = clientApprovalCounts
    ? clientApprovalCounts.pendingClient +
      clientApprovalCounts.approved +
      clientApprovalCounts.changesRequested +
      clientApprovalCounts.denied
    : 0;

  async function contactManager(taskId: Id<"tasks">, managerName: string) {
    try {
      await contactManagerForOverdue({ taskId });
      setContactedTasks((prev) => new Set(prev).add(taskId));
      toast("success", `${managerName} has been asked to follow up`);
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "Couldn't contact the manager");
    }
  }

  return {
    user,
    now,
    greeting: getGreeting(now),
    firstName,
    todayLine: todayLineOf(now),
    heroLoaded,
    digestSegments,
    isSuperAdmin,
    hasManagedBrands: (myBrandIds ?? []).length > 0,
    myBrandCount: myBrandIdSet.size,
    teamCount: teams?.length ?? 0,
    employeeCount,
    activeBriefs,
    newBriefsThisWeek,
    openTasks,
    overdueCount,
    pendingRequests,
    attentionLoaded,
    attentionRows,
    tasks,
    clientApprovalCounts,
    clientApprovalTotal,
    overdueAlerts,
    actionNeeded,
    brandRows,
    statusRows,
    statusMax,
    mineOpen,
    supervisingOpen,
    needsReview,
    showMyTasks: mineOpen > 0 || supervisingOpen > 0,
    myTeams,
    pendingApprovalCount: pendingApprovalCount ?? 0,
    showTeams: myTeams.length > 0 || (pendingApprovalCount ?? 0) > 0,
    contactManager,
    resumeOverdueTask,
    extendTaskDeadline,
    confirmOverdueContact,
    deleteTask,
    deleteBrief,
  };
}

export type AdminDashboardData = ReturnType<typeof useAdminDashboard>;

/** Everything the employee dashboard (the Queue) shows and does. */
export function useEmployeeDashboard() {
  // briefs and allUsers are asked for, as they always were, though this view shows neither.
  const { user, tasks, firstName } = useDashboardBase();
  const overdueStatus = useQuery(api.tasks.getOverdueHaltStatus);
  const contactManagerForOverdue = useMutation(api.tasks.contactManagerForOverdue);
  const updateTaskStatus = useUpdateTaskStatus();
  const { toast } = useToast();
  const [contactedTasks, setContactedTasks] = useState<Set<string>>(new Set());

  const now = readClock();
  const myOpen = (tasks ?? []).filter((t) => t.status !== "done" && t.briefStatus !== "archived");
  const myOverdue = myOpen.filter((t) => isTaskOverdue(t, now)).length;
  const dueThisWeek = myOpen.filter((t) => t.deadline && t.deadline >= now && t.deadline <= now + 7 * 86_400_000).length;
  const doneThisWeek = (tasks ?? []).filter((t) => t.completedAt && t.completedAt > now - 7 * 86_400_000).length;
  const overdue = (overdueStatus ?? []).map((ot) => ({
    ...ot,
    contacted: ot.overdueContacted || contactedTasks.has(ot._id),
  }));

  async function contactManager(taskId: Id<"tasks">) {
    try {
      await contactManagerForOverdue({ taskId });
      setContactedTasks((prev) => new Set(prev).add(taskId));
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "Couldn't contact the manager");
    }
  }

  function startTask(taskId: string) {
    // Shown as started at once (useUpdateTaskStatus); rolled back on error.
    updateTaskStatus({ taskId: taskId as Id<"tasks">, newStatus: "in-progress" }).catch((err) =>
      toast("error", err instanceof Error ? err.message : "Couldn't start the task")
    );
  }

  return {
    user,
    now,
    greeting: getGreeting(now),
    firstName,
    todayLine: todayLineOf(now),
    tasks,
    openCount: myOpen.length,
    overdueCount: myOverdue,
    dueThisWeek,
    doneThisWeek,
    inProgressCount: myOpen.filter((t) => t.status === "in-progress").length,
    inReviewCount: myOpen.filter((t) => t.status === "review").length,
    overdue,
    contactManager,
    startTask,
  };
}

export type EmployeeDashboardData = ReturnType<typeof useEmployeeDashboard>;
