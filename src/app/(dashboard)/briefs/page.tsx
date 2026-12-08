"use client";

import { useMutation, useQuery } from "convex/react";
import { TaskNavigator } from "@/components/TaskNavigator";
import React, { useState, useMemo, useEffect, useCallback } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { Badge, Button, ConfirmModal, DatePicker, EmptyState, Input, Modal, PageHeader, SegmentedTabs, StatusBadge, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Textarea, SkeletonRows, useToast } from "@/components/ui";

// The date filters store YYYY-MM-DD (they always have; the filtering below
// parses that). DatePicker speaks timestamps. Convert at the boundary rather
// than migrating the filter format.
function ymdToTs(ymd: string): number | undefined {
  return ymd ? new Date(ymd + "T00:00:00").getTime() : undefined;
}
function tsToYmd(ts: number | undefined): string {
  if (!ts) return "";
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function fmtYmd(ymd: string): string {
  const ts = ymdToTs(ymd);
  return ts
    ? new Date(ts).toLocaleDateString("en-US", { month: "short", day: "numeric" })
    : "";
}

import { Trash2, Calendar, ChevronDown, ChevronRight, Plus, List, FolderClosed, Briefcase, X, Eye, ExternalLink } from "lucide-react";
import { BRIEF_STATUS_COLORS, BRIEF_STATUS_LABELS } from "@/lib/statusColors";
import { taskStatusMeta } from "@/lib/status";
import { BRIEF_TYPE_LABELS, briefTypeLabel } from "@/lib/briefTypes";
import { fieldClass } from "@/components/ui/classes";
import { FilterTray, SearchField, StatChips, Tray } from "@/components/ui/Tray";
import { MoveAllSuggested, MoveToBrandControls, useMoveToBrand } from "@/components/MoveBriefToBrand";
import { isFinished } from "@/convex/lib/taskDone";

/** Designing / copywriting only. */
function showCreativesRequiredField(
  briefMode: "master" | "individual",
  briefType: string
): boolean {
  return briefType === "designing" || briefType === "copywriting";
}

type IndividualTaskTeam = {
  teamId: string;
  assigneeId: string;
  deadline?: number;
};

// One look for every hand-rolled field in the Create Brief dialog: the same
// box the shared Input / Select draw.
const FIELD_CLASS = `w-full ${fieldClass}`;
const FIELD_LABEL_CLASS = "block mb-1.5 font-medium text-[13px] text-[var(--text-secondary)]";
// Icon-only buttons inside table rows; the negative margin keeps the row height.
const ICON_BUTTON_CLASS =
  "inline-flex items-center justify-center h-control w-control -my-1 rounded-control text-[var(--text-muted)] transition-colors";
// On a folder's table: no divider between a brief's row and the Move line under it (moveRow), so the two read as one.
const MOVE_ROW_JOIN = "[&_tr:has(+tr[data-move-row])]:border-b-0";

const STORAGE_BRIEF_DRAFT = "tasktracker_briefDraft";
const STORAGE_BRIEFS_UI = "tasktracker_briefsUi";

function formatDate(ts: number): string {
  return new Date(ts).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function isOverdue(deadline: number): boolean {
  return deadline < Date.now();
}

function daysUntil(deadline: number): number {
  return Math.ceil((deadline - Date.now()) / (1000 * 60 * 60 * 24));
}

type ReviewTask = { _id: string; title: string; assigneeName: string | null };

/** Under a brief in the Review tab: each task waiting for review, opening
 *  straight to that task (a content calendar's brief page doesn't show it). */
function ReviewTaskRows({
  tasks,
  colSpan,
  onOpen,
}: {
  tasks: ReviewTask[] | undefined;
  colSpan: number;
  onOpen: (taskId: string) => void;
}) {
  if (!tasks || tasks.length === 0) return null;
  return (
    <tr>
      <td colSpan={colSpan} className="px-3 pb-2 pt-0">
        <div className="flex flex-col gap-0.5 pl-8">
          {tasks.map((t) => (
            <button
              key={t._id}
              onClick={() => onOpen(t._id)}
              className="group flex items-center gap-2 rounded-md px-2 py-1 text-left text-[12px] hover:bg-[var(--bg-hover)] transition-colors"
            >
              <Eye className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              <span className="text-[var(--text-primary)] truncate">{t.title}</span>
              {t.assigneeName && (
                <span className="text-[var(--text-muted)] shrink-0">· {t.assigneeName}</span>
              )}
              <span className="ml-auto shrink-0 font-medium text-[var(--accent-admin-text)] opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100">
                Open task
              </span>
            </button>
          ))}
        </div>
      </td>
    </tr>
  );
}

export default function BriefsPage() {
  const router = useRouter();
  const user = useQuery(api.users.getCurrentUser);
  const brands = useQuery(api.brands.listBrands, {});
  const managers = useQuery(api.users.listManagers);

  const [filterManagerId, setFilterManagerId] = useState<string>("");
  const managerArg = filterManagerId ? { managerId: filterManagerId as Id<"users"> } : {};
  const openBriefs = useQuery(api.briefs.listBriefs, managerArg);

  const createBrief = useMutation(api.briefs.createBrief);
  const createIndividualTaskBrief = useMutation(api.briefs.createIndividualTaskBrief);
  const deleteBrief = useMutation(api.briefs.deleteBrief);
  const [showModal, setShowModal] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [brandId, setBrandId] = useState<string>("");
  const [managerId, setManagerId] = useState<string>("");
  const brandManagerIds = useQuery(
    api.brands.getManagersForBrand,
    brandId ? { brandId: brandId as Id<"brands"> } : "skip"
  );
  const [deadline, setDeadline] = useState<number | undefined>(undefined);
  const [briefType, setBriefType] = useState<string>("");
  const [hiringRoundId, setHiringRoundId] = useState("");
  const [briefMode, setBriefMode] = useState<"master" | "individual">("master");

  const [clientFacing, setClientFacing] = useState(false);
  const [creativesRequired, setCreativesRequired] = useState<number | string>(1);

  const allTeams = useQuery(api.teams.listTeams, {});
  // Briefs routed to this team get their own folder instead of a brand's.
  const hrTeam = (allTeams ?? []).find((t: any) => t.name === "HR");

  // ─── Individual Task unified flow state ───
  // One or more team blocks; first one is the primary assignee. When 2+ blocks
  // are present, tasks are chained sequentially (Copy → Design) via
  // handoffTargetTeamId, and the "Add to content calendar" toggle is shown.
  const [itTeams, setItTeams] = useState<IndividualTaskTeam[]>([
    { teamId: "", assigneeId: "", deadline: undefined },
  ]);
  const [itOverallDeadline, setItOverallDeadline] = useState<number | undefined>(undefined);
  const [itAddToCalendar, setItAddToCalendar] = useState(false);
  const [itCalMonth, setItCalMonth] = useState("");
  const [itCalGoLiveDate, setItCalGoLiveDate] = useState("");

  const [deletingBriefId, setDeletingBriefId] = useState<Id<"briefs"> | null>(null);
  // A task picked from the Review tab; TaskNavigator opens it where it lives.
  const [navTaskId, setNavTaskId] = useState<string | null>(null);
  const { toast } = useToast();
  const isAdmin = user?.role === "admin";
  // Recruitment briefs are for people who may work in recruitment; the server checks the same.
  const canRecruit = user?.isHR === true || user?.isSuperAdmin === true || !!user?.recruitJobs?.length;
  const forHiring = briefMode === "master" && briefType === "recruitment";
  const recruitment = useQuery(api.hrOps.all, forHiring && canRecruit ? {} : "skip");
  const hiringRounds = recruitment?.rows
    .filter((r) => r.tracker === "rounds" && !String(r.fields.hiringStatus ?? "").startsWith("Closed"))
    .map((r) => ({ _id: r._id as string, code: r.code, role: String(r.fields.role ?? "") }));

  const [viewMode, setViewMode] = useState<"folders" | "all">("folders");
  const [expandedBrands, setExpandedBrands] = useState<Set<string>>(() => new Set());
  const [expandedBriefs, setExpandedBriefs] = useState<Set<string>>(() => new Set());
  // Giving the No Brand folder's briefs a brand: asked for only while that folder is open. The server says which
  // briefs this person may move, into which brands, and the brand each one most likely belongs to.
  const noBrandOpen = viewMode === "all" || expandedBrands.has("__no_brand__");
  const brandMoves = useQuery(api.briefs.brandSuggestions, isAdmin && noBrandOpen ? {} : "skip");
  const movable = useMemo(
    () => new Map((brandMoves?.briefs ?? []).map((b) => [b.briefId as string, b.suggestion])),
    [brandMoves]
  );
  const mover = useMoveToBrand();
  // A line of its own under the brief's row, as the Review tab's tasks are: inside the title cell the controls
  // widened the table past a phone's screen. The divider goes under this line, not between it and its brief
  // (MOVE_ROW_JOIN), so it cannot be read as the next brief's.
  function moveRow(brief: { _id: Id<"briefs">; title: string }, colSpan: number) {
    if (!brandMoves || !movable.has(brief._id)) return null;
    return (
      <tr data-move-row className="border-b border-[var(--border-subtle)]">
        <td colSpan={colSpan} className="px-3 pt-0 pb-2.5">
          <MoveToBrandControls
            className="pl-8"
            briefId={brief._id}
            title={brief.title}
            suggestion={movable.get(brief._id) ?? null}
            brands={brandMoves.brands}
            mover={mover}
          />
        </td>
      </tr>
    );
  }
  function moveAllBar(folder: { brandId: string; briefs: { _id: Id<"briefs">; title: string }[] }) {
    if (folder.brandId !== "__no_brand__") return null;
    const items = folder.briefs.flatMap((b) => {
      const suggestion = movable.get(b._id);
      return suggestion ? [{ briefId: b._id, title: b.title, suggestion }] : [];
    });
    return <MoveAllSuggested items={items} mover={mover} />;
  }
  const [briefsTab, setBriefsTab] = useState<"active" | "completed" | "review">("active");
  // Completed briefs are most of the table, so they load only once the tab
  // has been opened (and stay loaded after that).
  const [completedWanted, setCompletedWanted] = useState(false);
  useEffect(() => {
    if (briefsTab === "completed") setCompletedWanted(true);
  }, [briefsTab]);
  const completedList = useQuery(
    api.briefs.listBriefs,
    completedWanted ? { ...managerArg, scope: "completed" as const } : "skip"
  );
  const briefs = useMemo(
    () => (openBriefs ? [...openBriefs, ...(completedList ?? [])] : undefined),
    [openBriefs, completedList]
  );
  const completedLoading = briefsTab === "completed" && completedList === undefined;
  const [filterBriefType, setFilterBriefType] = useState<string>("");
  const [filterDateStart, setFilterDateStart] = useState<string>("");
  const [filterDateEnd, setFilterDateEnd] = useState<string>("");
  const [filterTeamId, setFilterTeamId] = useState<string>("");
  const [search, setSearch] = useState("");

  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(STORAGE_BRIEFS_UI);
      if (!raw) return;
      const o = JSON.parse(raw) as {
        briefsTab?: string;
        filterManagerId?: string;
        viewMode?: string;
        expandedBrandIds?: string[];
        filterBriefType?: string;
        filterDateStart?: string;
        filterDateEnd?: string;
        filterTeamId?: string;
      };
      if (o.briefsTab === "active" || o.briefsTab === "completed" || o.briefsTab === "review") setBriefsTab(o.briefsTab);
      if (typeof o.filterManagerId === "string") setFilterManagerId(o.filterManagerId);
      if (o.viewMode === "folders" || o.viewMode === "all") setViewMode(o.viewMode);
      if (Array.isArray(o.expandedBrandIds)) setExpandedBrands(new Set(o.expandedBrandIds));
      if (typeof o.filterBriefType === "string") setFilterBriefType(o.filterBriefType);
      if (typeof o.filterDateStart === "string") setFilterDateStart(o.filterDateStart);
      if (typeof o.filterDateEnd === "string") setFilterDateEnd(o.filterDateEnd);
      if (typeof o.filterTeamId === "string") setFilterTeamId(o.filterTeamId);
    } catch {
      /* ignore */
    }
  }, []);

  // A link can ask for one type, over whatever was kept: /briefs?type=recruitment from the Recruitment Overview.
  useEffect(() => {
    const asked = new URLSearchParams(window.location.search).get("type");
    if (asked) setFilterBriefType(asked);
  }, []);

  useEffect(() => {
    try {
      sessionStorage.setItem(
        STORAGE_BRIEFS_UI,
        JSON.stringify({
          briefsTab,
          filterManagerId,
          viewMode,
          expandedBrandIds: [...expandedBrands],
          filterBriefType,
          filterDateStart,
          filterDateEnd,
          filterTeamId,
        })
      );
    } catch {
      /* ignore */
    }
  }, [briefsTab, filterManagerId, viewMode, expandedBrands, filterBriefType, filterDateStart, filterDateEnd, filterTeamId]);

  const persistBriefDraft = useCallback(() => {
    try {
      sessionStorage.setItem(
        STORAGE_BRIEF_DRAFT,
        JSON.stringify({
          title,
          description,
          brandId,
          managerId,
          deadline,
          briefType,
          briefMode,
          clientFacing,
          creativesRequired,
          itTeams,
          itOverallDeadline,
          itAddToCalendar,
          itCalMonth,
          itCalGoLiveDate,
        })
      );
    } catch {
      /* ignore */
    }
  }, [
    title,
    description,
    brandId,
    managerId,
    deadline,
    briefType,
    briefMode,
    clientFacing,
    creativesRequired,
    itTeams,
    itOverallDeadline,
    itAddToCalendar,
    itCalMonth,
    itCalGoLiveDate,
  ]);

  useEffect(() => {
    if (!showModal) return;
    persistBriefDraft();
  }, [showModal, persistBriefDraft]);

  useEffect(() => {
    if (!showModal) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        persistBriefDraft();
        setShowModal(false);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showModal, persistBriefDraft]);

  function toggleBrand(id: string) {
    setExpandedBrands((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }

  function toggleBriefExpand(id: string) {
    setExpandedBriefs((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }

  function buildFolders(briefsList: typeof briefs) {
    if (!briefsList || briefsList.length === 0) return [];
    // Newest brief first inside each brand folder — the latest work is what
    // people come here for, and it shouldn't be at the bottom of the scroll.
    const sorted = [...briefsList].sort(
      (a, b) => b._creationTime - a._creationTime
    );
    const grouped = new Map<string, typeof sorted>();

    for (const brief of sorted) {
      // Work routed to the HR team belongs to HR, not to whichever brand it
      // was raised from — otherwise requests to HR scatter across every brand
      // folder and nobody can see HR's queue in one place.
      const key =
        hrTeam && (brief as any).teamIds?.includes(hrTeam._id)
          ? "__hr__"
          : (brief as any).brandId ?? "__no_brand__";
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key)!.push(brief);
    }

    const folders: { brandId: string; brandName: string; brandColor: string; briefs: typeof sorted }[] = [];

    for (const [key, folderBriefs] of grouped) {
      if (key === "__no_brand__" || key === "__hr__") continue;
      // The brief carries its brand's name too: an employee's list of brands is empty.
      const brand = (brands ?? []).find((b: any) => b._id === key);
      const first = folderBriefs[0] as { brandName?: string | null; brandColor?: string | null };
      folders.push({
        brandId: key,
        brandName: brand?.name ?? first.brandName ?? "Unknown Brand",
        brandColor: (brand as any)?.color ?? first.brandColor ?? "#6b7280",
        briefs: folderBriefs,
      });
    }

    folders.sort((a, b) => a.brandName.localeCompare(b.brandName));

    // Ordering is settled in sortedBrandFolders; this just adds the folder.
    const hr = grouped.get("__hr__");
    if (hr && hr.length > 0) {
      folders.push({
        brandId: "__hr__",
        brandName: "HR",
        brandColor: hrTeam?.color ?? "#788c5d",
        briefs: hr,
      });
    }

    const noBrand = grouped.get("__no_brand__");
    if (noBrand && noBrand.length > 0) {
      folders.push({
        brandId: "__no_brand__",
        brandName: "No Brand",
        brandColor: "#9ca3af",
        briefs: noBrand,
      });
    }

    return folders;
  }

  // Apply type + date range + team filters first, then split by tab
  const filteredBriefs = useMemo(() => {
    let list = briefs ?? [];
    if (filterBriefType) {
      list = list.filter((b) => (b as any).briefType === filterBriefType);
    }
    if (filterTeamId) {
      list = list.filter((b) => (b as any).teamIds?.includes(filterTeamId));
    }
    if (filterDateStart) {
      const startTs = new Date(filterDateStart).getTime();
      list = list.filter((b) => b.deadline && b.deadline >= startTs);
    }
    if (filterDateEnd) {
      const endTs = new Date(filterDateEnd + "T23:59:59").getTime();
      list = list.filter((b) => b.deadline && b.deadline <= endTs);
    }
    const q = search.trim().toLowerCase();
    if (q) {
      const brandName = new Map((brands ?? []).map((b: any) => [b._id, (b.name ?? "").toLowerCase()]));
      list = list.filter(
        (b) =>
          b.title.toLowerCase().includes(q) ||
          (brandName.get((b as any).brandId) ?? (b as { brandName?: string | null }).brandName?.toLowerCase() ?? "").includes(q)
      );
    }
    return list;
  }, [briefs, brands, filterBriefType, filterTeamId, filterDateStart, filterDateEnd, search]);

  // Overdue drives the ordering, so the page answers "where do I go now"
  // instead of listing brands alphabetically. Ties fall back to the name so
  // the order stays stable between renders.
  function folderCounts(list: { status: string; deadline?: number }[]) {
    let open = 0, overdue = 0, done = 0;
    const now = Date.now();
    for (const b of list) {
      if (b.status === "completed") { done++; continue; }
      if (b.status === "archived") continue;
      open++;
      if (b.deadline && b.deadline < now) overdue++;
    }
    return { open, overdue, done };
  }

  function clearAllFilters() {
    setFilterManagerId("");
    setFilterBriefType(""); 
    setFilterTeamId("");
    setFilterDateStart("");
    setFilterDateEnd("");
    setSearch("");
  }

  const filtersActive =
    !!filterManagerId || !!filterBriefType || !!filterTeamId || !!filterDateStart || !!filterDateEnd || !!search.trim();

  const activeBriefs = useMemo(() => filteredBriefs.filter((b) => b.status !== "completed" && b.status !== "review"), [filteredBriefs]);
  const completedBriefs = useMemo(() => filteredBriefs.filter((b) => b.status === "completed"), [filteredBriefs]);
  const reviewBriefs = useMemo(() => filteredBriefs.filter((b) => b.status === "review"), [filteredBriefs]);
  // One-line digest in the header: what's open, what's late, what's next.
  const briefsDigest = (() => {
    const now = Date.now();
    const open = activeBriefs.length + reviewBriefs.length;
    const late = [...activeBriefs, ...reviewBriefs].filter((b) => b.deadline && b.deadline < now).length;
    const soon = [...activeBriefs, ...reviewBriefs].filter(
      (b) => b.deadline && b.deadline >= now && b.deadline <= now + 7 * 86_400_000
    ).length;
    return [`${open} open`, late ? `${late} past deadline` : null, soon ? `${soon} due this week` : null]
      .filter(Boolean)
      .join(" · ");
  })();
  const activeFolders = useMemo(() => buildFolders(activeBriefs), [activeBriefs, brands, hrTeam]);
  const completedFolders = useMemo(() => buildFolders(completedBriefs), [completedBriefs, brands, hrTeam]);
  const reviewFolders = useMemo(() => buildFolders(reviewBriefs), [reviewBriefs, brands, hrTeam]);
  const brandFolders = briefsTab === "active" ? activeFolders : briefsTab === "review" ? reviewFolders : completedFolders;
  const displayedBriefs = briefsTab === "active" ? activeBriefs : briefsTab === "review" ? reviewBriefs : completedBriefs;
  const tabCountLabel =
    briefsTab === "active" ? "active" : briefsTab === "review" ? "in review" : "completed";

  const sortedBrandFolders = useMemo(() => {
    return [...brandFolders].sort((a, b) => {
      const ao = folderCounts(a.briefs as any).overdue;
      const bo = folderCounts(b.briefs as any).overdue;
      if (ao !== bo) return bo - ao;
      // "HR" is a standing internal destination rather than a client, and
      // people come to it by name — keep it first among equals.
      if (a.brandId === "__hr__") return -1;
      if (b.brandId === "__hr__") return 1;
      // "No Brand" is a catch-all, not a client — keep it last.
      if (a.brandId === "__no_brand__") return 1;
      if (b.brandId === "__no_brand__") return -1;
      return a.brandName.localeCompare(b.brandName);
    });
  }, [brandFolders]);



  function parseDuration(str: string): number {
    const m = str.match(/^(\d+)(m|h|d)$/i);
    if (!m) return 0;
    const val = parseInt(m[1], 10);
    const unit = m[2].toLowerCase();
    if (unit === "m") return val;
    if (unit === "h") return val * 60;
    if (unit === "d") return val * 60 * 8;
    return 0;
  }

  function resetFormToDefaults(forBrandId?: string) {
    setBrandId(forBrandId ?? "");
    setManagerId("");
    setTitle("");
    setDescription("");
    setDeadline(undefined);
    setHiringRoundId("");
    setBriefType("");
    setBriefMode("master");
    setClientFacing(false);
    setCreativesRequired(1);
    setItTeams([{ teamId: "", assigneeId: "", deadline: undefined }]);
    setItOverallDeadline(undefined);
    setItAddToCalendar(false);
    setItCalMonth("");
    setItCalGoLiveDate("");
  }

  function openCreateModalForBrand(forBrandId?: string) {
    try {
      const raw = sessionStorage.getItem(STORAGE_BRIEF_DRAFT);
      if (raw) {
        const d = JSON.parse(raw) as Record<string, unknown>;
        setTitle(typeof d.title === "string" ? d.title : "");
        setDescription(typeof d.description === "string" ? d.description : "");
        setBrandId(
          forBrandId ??
            (typeof d.brandId === "string" ? d.brandId : "")
        );
        setManagerId(typeof d.managerId === "string" ? d.managerId : "");
        setDeadline(typeof d.deadline === "number" ? d.deadline : undefined);
        setBriefType(typeof d.briefType === "string" ? d.briefType : "");
        if (d.briefMode === "master" || d.briefMode === "individual") {
          setBriefMode(d.briefMode);
        } else {
          setBriefMode("master");
        }
        setClientFacing(d.clientFacing === true);
        const cr = d.creativesRequired;
        setCreativesRequired(
          typeof cr === "number" && cr >= 1 && cr <= 99 ? Math.floor(cr) : 1
        );
        // Individual task flow state
        if (Array.isArray(d.itTeams) && d.itTeams.length > 0) {
          const cleaned: IndividualTaskTeam[] = (d.itTeams as any[])
            .filter((t) => t && typeof t === "object")
            .map((t: any) => ({
              teamId: typeof t.teamId === "string" ? t.teamId : "",
              assigneeId: typeof t.assigneeId === "string" ? t.assigneeId : "",
              deadline: typeof t.deadline === "number" ? t.deadline : undefined,
            }));
          setItTeams(
            cleaned.length > 0
              ? cleaned
              : [{ teamId: "", assigneeId: "", deadline: undefined }]
          );
        } else {
          setItTeams([{ teamId: "", assigneeId: "", deadline: undefined }]);
        }
        setItOverallDeadline(
          typeof d.itOverallDeadline === "number" ? d.itOverallDeadline : undefined
        );
        setItAddToCalendar(d.itAddToCalendar === true);
        setItCalMonth(typeof d.itCalMonth === "string" ? d.itCalMonth : "");
        setItCalGoLiveDate(
          typeof d.itCalGoLiveDate === "string" ? d.itCalGoLiveDate : ""
        );
      } else {
        resetFormToDefaults(forBrandId);
      }
    } catch {
      resetFormToDefaults(forBrandId);
    }
    setShowModal(true);
  }

  function closeCreateModal() {
    persistBriefDraft();
    setShowModal(false);
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      const isIndividual = briefMode === "individual";
      type BriefType = "developmental" | "designing" | "video_editing" | "production" | "copywriting";

      const includeCreatives = showCreativesRequiredField(briefMode, briefType);
      const crNum =
        typeof creativesRequired === "number"
          ? creativesRequired
          : parseInt(String(creativesRequired), 10) || 1;
      const cr =
        includeCreatives && crNum >= 1 && crNum <= 99
          ? Math.floor(crNum)
          : undefined;

      if (isIndividual) {
        // Validate: at least one team + assignee
        const filledTeams = itTeams.filter((t) => t.teamId && t.assigneeId);
        if (filledTeams.length === 0) {
          toast("error", "Select a team and assignee");
          return;
        }
        const isMultiTeam = filledTeams.length > 1;
        const useCalendar = isMultiTeam && itAddToCalendar;

        if (useCalendar && !brandId) {
          toast("error", "Brand is required to add this task to a content calendar");
          return;
        }

        const overallDeadline = isMultiTeam ? itOverallDeadline : deadline;

        await createIndividualTaskBrief({
          title,
          description: description || undefined,
          ...(brandId ? { brandId: brandId as Id<"brands"> } : {}),
          ...(managerId ? { assignedManagerId: managerId as Id<"users"> } : {}),
          ...(overallDeadline !== undefined ? { overallDeadline } : {}),
          ...(clientFacing ? { clientFacing: true } : {}),
          ...(briefType
            ? { briefType: briefType as BriefType }
            : {}),
          ...(cr !== undefined ? { creativesRequired: cr } : {}),
          teams: filledTeams.map((t) => ({
            teamId: t.teamId as Id<"teams">,
            assigneeId: t.assigneeId as Id<"users">,
            ...(t.deadline !== undefined ? { deadline: t.deadline } : {}),
          })),
          ...(useCalendar
            ? {
                contentCalendar: {
                  ...(itCalMonth ? { month: itCalMonth } : {}),
                  ...(itCalGoLiveDate
                    ? { goLiveDate: itCalGoLiveDate }
                    : itCalMonth
                    ? { goLiveDate: `${itCalMonth}-01` }
                    : {}),
                },
              }
            : {}),
        });

        try { sessionStorage.removeItem(STORAGE_BRIEF_DRAFT); } catch { /* ignore */ }
        setShowModal(false);
        resetFormToDefaults();
        toast(
          "success",
          useCalendar
            ? "Calendar entry created"
            : isMultiTeam
            ? "Multi-team task brief created"
            : "Individual task brief created"
        );
        return;
      }

      // ─── Master Brief ───
      // Content calendar briefs do not carry a top-level deadline (the
      // backend strips it too — this just keeps the payload tidy).
      const includeDeadline =
        deadline !== undefined && briefType !== "content_calendar";
      const newBriefId = await createBrief({
        title,
        description,
        ...(brandId && !forHiring ? { brandId: brandId as Id<"brands"> } : {}),
        ...(forHiring && hiringRoundId ? { hiringRoundId: hiringRoundId as Id<"hrRecords"> } : {}),
        ...(managerId ? { assignedManagerId: managerId as Id<"users"> } : {}),
        ...(includeDeadline ? { deadline } : {}),
        briefType: (briefType || undefined) as any,
        ...(cr !== undefined ? { creativesRequired: cr } : {}),
      });
      try { sessionStorage.removeItem(STORAGE_BRIEF_DRAFT); } catch { /* ignore */ }
      setShowModal(false);
      resetFormToDefaults();
      toast("success", "Brief created");
      // Its tasks are the point of it: straight there to assign them.
      if (forHiring && newBriefId) router.push(`/brief/${newBriefId}`);
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "Failed to create brief");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8">
      <PageHeader
        title="Briefs"
        subtitle={briefs === undefined ? "Pulling up briefs…" : briefsDigest}
        actions={
          isAdmin && (
            <Button variant="primary" onClick={() => openCreateModalForBrand()}>
              <Plus className="h-3.5 w-3.5" />
              Create Brief
            </Button>
          )
        }
      />

      {/* The counts double as the tab bar: click a number to see its briefs. */}
      <StatChips
        className="mb-4 sm:max-w-2xl"
        label="Filter briefs by stage"
        value={briefsTab}
        onChange={setBriefsTab}
        options={[
          { value: "active", label: "Active", count: briefs && activeBriefs.length, dot: BRIEF_STATUS_COLORS.active },
          { value: "review", label: "Review", count: briefs && reviewBriefs.length, dot: BRIEF_STATUS_COLORS.review },
          { value: "completed", label: "Completed", count: completedList ? completedBriefs.length : undefined, dot: BRIEF_STATUS_COLORS.completed },
        ]}
      />

      {/* Filter row: search, then one small tray per filter. A filter that is
          set says so on its own button, so nothing hides behind a closed tray. */}
      <div className="flex flex-wrap items-center gap-2 mb-4">
        <SearchField value={search} onChange={setSearch} placeholder="Search brief or brand…" label="Search briefs" />
        <FilterTray
          label="Manager"
          allLabel="All managers"
          value={filterManagerId}
          onChange={setFilterManagerId}
          options={(managers ?? []).map((m: any) => ({ value: m._id, label: m.name ?? m.email }))}
        />
        <FilterTray
          label="Type"
          allLabel="All types"
          value={filterBriefType}
          onChange={setFilterBriefType}
          options={Object.entries(BRIEF_TYPE_LABELS).map(([value, label]) => ({ value, label }))}
        />
        <FilterTray
          label="Team"
          allLabel="All teams"
          value={filterTeamId}
          onChange={setFilterTeamId}
          options={(allTeams ?? []).map((t: any) => ({ value: t._id, label: t.name }))}
        />
        <Tray
          title="Due date"
          width="w-[340px]"
          active={!!filterDateStart || !!filterDateEnd}
          label={
            filterDateStart || filterDateEnd ? (
              <>
                <span className="font-normal text-[var(--text-muted)]">Due:</span>
                {filterDateStart ? fmtYmd(filterDateStart) : "any"} – {filterDateEnd ? fmtYmd(filterDateEnd) : "any"}
              </>
            ) : (
              "Due"
            )
          }
        >
          {/* The app's own DatePicker speaks timestamps; the filters store
              YYYY-MM-DD, so convert here and leave the filtering untouched. */}
          <div className="grid grid-cols-2 gap-2 px-3 pb-3">
            <div className="flex flex-col gap-1.5">
              <label className="font-medium text-[13px] text-[var(--text-secondary)]">From</label>
              <DatePicker
                value={ymdToTs(filterDateStart)}
                onChange={(ts) => setFilterDateStart(tsToYmd(ts))}
                placeholder="Any"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="font-medium text-[13px] text-[var(--text-secondary)]">To</label>
              <DatePicker
                value={ymdToTs(filterDateEnd)}
                onChange={(ts) => setFilterDateEnd(tsToYmd(ts))}
                placeholder="Any"
              />
            </div>
          </div>
        </Tray>
        {filtersActive && (
          <Button variant="ghost" onClick={clearAllFilters}>
            <X className="h-3.5 w-3.5" />
            Clear
          </Button>
        )}

        <SegmentedTabs
          className="ml-auto"
          value={viewMode}
          onChange={setViewMode}
          options={[
            { value: "folders", label: "Folders", icon: FolderClosed },
            { value: "all", label: "Show All", icon: List },
          ]}
        />
        <span className="text-[12px] text-[var(--text-muted)] tabular-nums">
          {briefs === undefined
            ? "Loading briefs…"
            : completedLoading
            ? "Loading completed briefs…"
            : `${displayedBriefs.length} brief${displayedBriefs.length !== 1 ? "s" : ""}`}
        </span>
      </div>

      {/* Until the briefs come: rows shaped like the folder list. */}
      {briefs === undefined && (
        <div className="rounded-lg border border-[var(--border)] bg-white overflow-hidden">
          <SkeletonRows rows={7} what="briefs" />
        </div>
      )}

      {/* Brand Folders View — one bordered container of divided rows rather
          than a stack of Cards with 16px gutters. Each brand was taking ~108px
          of height to show a name and a stat, so five brands filled a 1080p
          screen; this fits three times as many and the page becomes scannable.
          Cards also can't nest cleanly around the table that expands below. */}
      {viewMode === "folders" && (
        <div className="flex flex-col gap-4">
          {sortedBrandFolders.length > 0 && (
          <div className="rounded-lg border border-[var(--border)] bg-white overflow-hidden divide-y divide-[var(--border-subtle)]">
          {sortedBrandFolders.map((folder) => {
            const isExpanded = expandedBrands.has(folder.brandId);
            // Only overdue is rendered now; open/done were for the removed bar.
            const { overdue: overdueCount } = folderCounts(folder.briefs);

            return (
              <div key={folder.brandId}>
                {/* Folder Header */}
                <div
                  className="flex items-center gap-2.5 px-4 py-2.5 cursor-pointer hover:bg-[var(--bg-hover)] transition-colors group"
                  onClick={() => toggleBrand(folder.brandId)}
                >
                  {isExpanded ? (
                    <ChevronDown className="h-4 w-4 text-[var(--text-muted)] shrink-0" />
                  ) : (
                    <ChevronRight className="h-4 w-4 text-[var(--text-muted)] shrink-0" />
                  )}
                  {/* Brand identity moves from a 4px left stripe to a dot —
                      same colour, same recognition, no accent bar. */}
                  <span
                    className="h-2.5 w-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: folder.brandColor }}
                    aria-hidden
                  />
                  <span className="font-medium text-[14px] text-[var(--text-primary)] truncate">
                    {folder.brandName}
                  </span>

                  {/* Just the count for the tab you're in — an all-tabs
                      completion ratio next to a tab-scoped list was two
                      different denominators sitting side by side, which read
                      as confusing rather than informative. The word makes the
                      number unambiguous without a second figure. */}
                  <span className="text-[12px] text-[var(--text-muted)] tabular-nums shrink-0">
                    {folder.briefs.length} {tabCountLabel}
                  </span>

                  <div className="ml-auto flex items-center gap-2 shrink-0">
                    {overdueCount > 0 && (
                      <Badge variant="danger" className="tabular-nums">
                        {overdueCount} overdue
                      </Badge>
                    )}
                    {isAdmin && (
                      <Button
                        variant="secondary"
                        onClick={(e) => {
                          e.stopPropagation();
                          openCreateModalForBrand(folder.brandId.startsWith("__") ? undefined : folder.brandId);
                        }}
                        // Hidden until the row is hovered or focused: it's on
                        // every row, and 15 identical buttons compete with the
                        // brand names people are actually scanning for.
                        className="opacity-0 group-hover:opacity-100 focus:opacity-100"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        New Brief
                      </Button>
                    )}
                  </div>
                </div>
                {/* Folder Body - Briefs Table */}
                {isExpanded && (
                  <div className={`border-t border-[var(--border-subtle)] overflow-x-auto [&_tbody>tr:last-child]:border-b-0 ${MOVE_ROW_JOIN}`}>
                    {moveAllBar(folder)}
                    <Table>
                      <TableHeader>
                        <TableHead>S.No</TableHead>
                        <TableHead>Title</TableHead>
                        <TableHead className="hidden md:table-cell">Manager</TableHead>
                        <TableHead className="hidden lg:table-cell">Teams</TableHead>
                        <TableHead className="hidden xl:table-cell">Type</TableHead>
                        <TableHead>Deadline</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead className="hidden sm:table-cell">Progress</TableHead>
                        {isAdmin && <TableHead className="w-10"></TableHead>}
                      </TableHeader>
                      <TableBody>
                        {folder.briefs.map((brief, index) => {
                          const dl = brief.deadline;
                          const overdue = dl && brief.status !== "completed" && brief.status !== "archived" && isOverdue(dl);
                          const daysLeft = dl ? daysUntil(dl) : null;

                          return (
                            <React.Fragment key={brief._id}>
                            <TableRow
                              onClick={() => router.push(`/brief/${brief._id}`)}
                            >
                              <TableCell className="tabular-nums text-[var(--text-muted)]">
                                {index + 1}
                              </TableCell>
                              <TableCell className="font-medium">
                                {brief.title}
                              </TableCell>
                              <TableCell className="hidden md:table-cell">
                                {(brief as { managerName?: string }).managerName ? (
                                  <Badge variant="manager">
                                    {(brief as { managerName?: string }).managerName}
                                  </Badge>
                                ) : (
                                  "-"
                                )}
                              </TableCell>
                              <TableCell className="hidden lg:table-cell">
                                <div className="flex gap-1 flex-wrap">
                                  {Array.from(
                                    new Set(
                                      (brief as { teamNames?: string[] }).teamNames ?? []
                                    )
                                  ).map((name) => (
                                    <Badge key={name} variant="neutral">
                                      {name}
                                    </Badge>
                                  ))}
                                  {!((brief as { teamNames?: string[] }).teamNames?.length) && "-"}
                                </div>
                              </TableCell>
                              <TableCell className="hidden xl:table-cell">
                                {(brief as any).briefType ? (
                                  <Badge variant="neutral">
                                    {briefTypeLabel((brief as any).briefType)}
                                  </Badge>
                                ) : "-"}
                              </TableCell>
                              <TableCell>
                                {dl ? (
                                  <div className="flex items-center gap-1.5">
                                    <Calendar className={`h-3.5 w-3.5 ${overdue ? "text-[var(--danger)]" : "text-[var(--text-muted)]"}`} />
                                    <span className={`text-[12px] font-medium whitespace-nowrap ${overdue ? "text-[var(--danger)]" : "text-[var(--text-secondary)]"}`}>
                                      {formatDate(dl)}
                                    </span>
                                    {daysLeft !== null && brief.status !== "completed" && brief.status !== "archived" && (
                                      <span className={`text-[11px] ${overdue ? "text-[var(--danger)]" : daysLeft <= 3 ? "text-[var(--warning)]" : "text-[var(--text-muted)]"}`}>
                                        {overdue ? `${Math.abs(daysLeft)}d late` : `${daysLeft}d`}
                                      </span>
                                    )}
                                  </div>
                                ) : (
                                  <span className="text-[var(--text-disabled)] text-[12px]">-</span>
                                )}
                              </TableCell>
                              <TableCell>
                                <StatusBadge
                                  color={BRIEF_STATUS_COLORS[brief.status] ?? BRIEF_STATUS_COLORS.draft}
                                  label={BRIEF_STATUS_LABELS[brief.status] ?? brief.status}
                                />
                              </TableCell>
                              <TableCell className="hidden sm:table-cell">
                                {(() => {
                                  const b = brief as { progress?: number; taskCount?: number; doneCount?: number };
                                  const total = b.taskCount ?? 0;
                                  const done = b.doneCount ?? 0;
                                  const pct = b.progress ?? 0;
                                  return (
                                    <div className="flex items-center gap-2 min-w-[120px]">
                                      <div className="w-20 h-1.5 rounded-full bg-[var(--border-subtle)] overflow-hidden">
                                        <div
                                          className="h-full rounded-full bg-[var(--accent-employee)]"
                                          style={{ width: `${pct}%` }}
                                        />
                                      </div>
                                      <span className="text-[11px] text-[var(--text-secondary)] tabular-nums whitespace-nowrap">
                                        {done}/{total}
                                      </span>
                                    </div>
                                  );
                                })()}
                              </TableCell>
                              {isAdmin && (
                                <TableCell>
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setDeletingBriefId(brief._id);
                                    }}
                                    className={`${ICON_BUTTON_CLASS} hover:text-[var(--danger)] hover:bg-[var(--danger-dim)]`}
                                    title="Delete brief"
                                    aria-label="Delete brief"
                                  >
                                    <Trash2 className="h-4 w-4" />
                                  </button>
                                </TableCell>
                              )}
                            </TableRow>
                            {moveRow(brief, isAdmin ? 9 : 8)}
                            {briefsTab === "review" && (
                              <ReviewTaskRows
                                tasks={(brief as { reviewTasks?: ReviewTask[] }).reviewTasks}
                                colSpan={isAdmin ? 9 : 8}
                                onOpen={setNavTaskId}
                              />
                            )}
                            </React.Fragment>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </div>
            );
          })}
          </div>
          )}

          {brandFolders.length === 0 && briefs !== undefined && !completedLoading && (
            <EmptyState
              icon={Briefcase}
              title={filterManagerId ? "No briefs for this manager" : "No briefs yet"}
              description={filterManagerId ? "Try another manager or clear the filter." : "Create a brief to get started."}
            />
          )}

        </div>
      )}

      {/* Show All View */}
      {viewMode === "all" && (
        <div className="flex flex-col gap-4">
          {brandFolders.map((folder) => {
            let globalIndex = 0;
            return (
              <section key={folder.brandId} className="rounded-lg border border-[var(--border)] bg-white overflow-hidden">
                <div className="flex items-center gap-2 h-11 px-4 border-b border-[var(--border-subtle)]">
                  {/* Brand dot, matching the folders view — the 3px left stripe
                      that used to sit here is the same accent-bar tell. */}
                  <span
                    className="h-2.5 w-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: folder.brandColor }}
                    aria-hidden
                  />
                  {/* "__"-prefixed ids are synthetic folders (No Brand, HR) —
                      there's no brand page to link to. */}
                  {!folder.brandId.startsWith("__") ? (
                    <Link
                      href={`/brands/${folder.brandId}?returnTo=${encodeURIComponent("/briefs")}`}
                      className="group inline-flex items-center gap-1 font-semibold text-[15px] text-[var(--text-primary)] hover:text-[var(--accent-admin-text)] hover:underline transition-colors"
                      title={`Open ${folder.brandName}`}
                    >
                      {folder.brandName}
                      <ExternalLink className="h-3.5 w-3.5 opacity-0 group-hover:opacity-100 transition-opacity" />
                    </Link>
                  ) : (
                    <span className="font-semibold text-[15px] text-[var(--text-primary)]">
                      {folder.brandName}
                    </span>
                  )}
                  <span className="text-[12px] text-[var(--text-muted)] tabular-nums">
                    {folder.briefs.length} brief{folder.briefs.length !== 1 ? "s" : ""}
                  </span>
                </div>
                {moveAllBar(folder)}
                <div className={`overflow-x-auto [&_tbody>tr:last-child]:border-b-0 ${MOVE_ROW_JOIN}`}>
                  <Table>
                    <TableHeader>
                      <TableHead className="w-8"></TableHead>
                      <TableHead>S.No</TableHead>
                      <TableHead>Title</TableHead>
                      <TableHead className="hidden md:table-cell">Manager</TableHead>
                      <TableHead className="hidden lg:table-cell">Teams</TableHead>
                      <TableHead className="hidden xl:table-cell">Type</TableHead>
                      <TableHead>Deadline</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="hidden sm:table-cell">Progress</TableHead>
                      {isAdmin && <TableHead className="w-10"></TableHead>}
                    </TableHeader>
                    <TableBody>
                      {folder.briefs.map((brief) => {
                        globalIndex++;
                        const dl = brief.deadline;
                        const overdue = dl && brief.status !== "completed" && brief.status !== "archived" && isOverdue(dl);
                        const daysLeft = dl ? daysUntil(dl) : null;
                        const isExpanded = expandedBriefs.has(brief._id);
                        const bType = (brief as any).briefType;
                        // Only show expand-affordance for briefs that have interesting children
                        const expandable = bType !== "single_task";

                        return (
                          <React.Fragment key={brief._id}>
                          <TableRow
                            onClick={() => router.push(`/brief/${brief._id}`)}
                          >
                            <TableCell>
                              {expandable ? (
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    toggleBriefExpand(brief._id);
                                  }}
                                  className={`${ICON_BUTTON_CLASS} hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]`}
                                  title={isExpanded ? "Collapse" : "Expand"}
                                  aria-label={isExpanded ? "Collapse" : "Expand"}
                                  aria-expanded={isExpanded}
                                >
                                  {isExpanded ? (
                                    <ChevronDown className="h-3.5 w-3.5" />
                                  ) : (
                                    <ChevronRight className="h-3.5 w-3.5" />
                                  )}
                                </button>
                              ) : null}
                            </TableCell>
                            <TableCell className="tabular-nums text-[var(--text-muted)]">{globalIndex}</TableCell>
                            <TableCell className="font-medium">{brief.title}</TableCell>
                            <TableCell className="hidden md:table-cell">
                              {(brief as { managerName?: string }).managerName ? (
                                <Badge variant="manager">
                                  {(brief as { managerName?: string }).managerName}
                                </Badge>
                              ) : "-"}
                            </TableCell>
                            <TableCell className="hidden lg:table-cell">
                              <div className="flex gap-1 flex-wrap">
                                {Array.from(
                                  new Set(
                                    (brief as { teamNames?: string[] }).teamNames ?? []
                                  )
                                ).map((name) => (
                                  <Badge key={name} variant="neutral">{name}</Badge>
                                ))}
                                {!((brief as { teamNames?: string[] }).teamNames?.length) && "-"}
                              </div>
                            </TableCell>
                            <TableCell className="hidden xl:table-cell">
                              {(brief as any).briefType ? (
                                <Badge variant="neutral">
                                  {briefTypeLabel((brief as any).briefType)}
                                </Badge>
                              ) : "-"}
                            </TableCell>
                            <TableCell>
                              {dl ? (
                                <div className="flex items-center gap-1.5">
                                  <Calendar className={`h-3.5 w-3.5 ${overdue ? "text-[var(--danger)]" : "text-[var(--text-muted)]"}`} />
                                  <span className={`text-[12px] font-medium whitespace-nowrap ${overdue ? "text-[var(--danger)]" : "text-[var(--text-secondary)]"}`}>
                                    {formatDate(dl)}
                                  </span>
                                  {daysLeft !== null && brief.status !== "completed" && brief.status !== "archived" && (
                                    <span className={`text-[11px] ${overdue ? "text-[var(--danger)]" : daysLeft <= 3 ? "text-[var(--warning)]" : "text-[var(--text-muted)]"}`}>
                                      {overdue ? `${Math.abs(daysLeft)}d late` : `${daysLeft}d`}
                                    </span>
                                  )}
                                </div>
                              ) : (
                                <span className="text-[var(--text-disabled)] text-[12px]">-</span>
                              )}
                            </TableCell>
                            <TableCell>
                              <StatusBadge
                                color={BRIEF_STATUS_COLORS[brief.status] ?? BRIEF_STATUS_COLORS.draft}
                                label={BRIEF_STATUS_LABELS[brief.status] ?? brief.status}
                              />
                            </TableCell>
                            <TableCell className="hidden sm:table-cell">
                              {(() => {
                                const b = brief as { progress?: number; taskCount?: number; doneCount?: number };
                                const total = b.taskCount ?? 0;
                                const done = b.doneCount ?? 0;
                                const pct = b.progress ?? 0;
                                return (
                                  <div className="flex items-center gap-2 min-w-[120px]">
                                    <div className="w-20 h-1.5 rounded-full bg-[var(--border-subtle)] overflow-hidden">
                                      <div
                                        className="h-full rounded-full bg-[var(--accent-employee)]"
                                        style={{ width: `${pct}%` }}
                                      />
                                    </div>
                                    <span className="text-[11px] text-[var(--text-secondary)] tabular-nums whitespace-nowrap">
                                      {done}/{total}
                                    </span>
                                  </div>
                                );
                              })()}
                            </TableCell>
                            {isAdmin && (
                              <TableCell>
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setDeletingBriefId(brief._id);
                                  }}
                                  className={`${ICON_BUTTON_CLASS} hover:text-[var(--danger)] hover:bg-[var(--danger-dim)]`}
                                  title="Delete brief"
                                  aria-label="Delete brief"
                                >
                                  <Trash2 className="h-4 w-4" />
                                </button>
                              </TableCell>
                            )}
                          </TableRow>
                          {moveRow(brief, isAdmin ? 10 : 9)}
                          {isExpanded && (
                            <tr>
                              <td colSpan={isAdmin ? 10 : 9} className="p-0">
                                <BriefSubRowsPanel
                                  briefId={brief._id}
                                  briefType={bType}
                                  onOpen={setNavTaskId}
                                />
                              </td>
                            </tr>
                          )}
                          {briefsTab === "review" && (
                            <ReviewTaskRows
                              tasks={(brief as { reviewTasks?: ReviewTask[] }).reviewTasks}
                              colSpan={isAdmin ? 10 : 9}
                              onOpen={setNavTaskId}
                            />
                          )}
                          </React.Fragment>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              </section>
            );
          })}

          {brandFolders.length === 0 && briefs !== undefined && !completedLoading && (
            <EmptyState
              icon={Briefcase}
              title={filterManagerId ? "No briefs for this manager" : "No briefs yet"}
              description={filterManagerId ? "Try another manager or clear the filter." : "Create a brief to get started."}
            />
          )}
        </div>
      )}

      <TaskNavigator taskId={navTaskId} onClose={() => setNavTaskId(null)} />

      {/* Create Brief Modal */}
      {/* Native <dialog> via Modal: focus trap, inert page behind, Escape. */}
      <Modal open={showModal} onClose={closeCreateModal} title="Create Brief" size="sm">
            <form onSubmit={handleCreate} className="flex flex-col gap-4">
              {/* Brief Mode Toggle */}
              <div>
                <label className={FIELD_LABEL_CLASS}>Brief mode</label>
                <SegmentedTabs
                  className="w-full [&>button]:flex-1 [&>button]:justify-center"
                  value={briefMode}
                  onChange={setBriefMode}
                  options={[
                    { value: "master", label: "Master Brief" },
                    { value: "individual", label: "Individual Task" },
                  ]}
                />
              </div>

              <Input
                label="Title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Brief title"
                required
              />
              <Textarea
                label="Description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Brief description"
              />

              {briefMode === "master" && (
                <div>
                  <label className={FIELD_LABEL_CLASS}>Brief type (optional)</label>
                  <select
                    value={briefType}
                    onChange={(e) => setBriefType(e.target.value)}
                    className={FIELD_CLASS}
                  >
                    <option value="">No specific type</option>
                    <option value="developmental">Developmental</option>
                    <option value="designing">Designing</option>
                    <option value="video_editing">Video Editing</option>
              <option value="production">Production</option>
                    <option value="copywriting">Copywriting</option>
                    {canRecruit && <option value="recruitment">Recruitment</option>}
                  </select>
                </div>
              )}
              {forHiring && (
                <div>
                  <label className={FIELD_LABEL_CLASS}>Hiring round (optional)</label>
                  <select
                    value={hiringRoundId}
                    onChange={(e) => {
                      setHiringRoundId(e.target.value);
                      const round = hiringRounds?.find((r) => r._id === e.target.value);
                      if (round && !title.trim()) setTitle(`Hiring: ${round.role}`);
                    }}
                    className={FIELD_CLASS}
                  >
                    <option value="">Not for one position</option>
                    {(hiringRounds ?? []).map((r) => (
                      <option key={r._id} value={r._id}>
                        {r.code} · {r.role}
                      </option>
                    ))}
                  </select>
                  <p className="text-[12px] text-[var(--text-muted)] mt-1">
                    Once it is made, assign tasks inside it: what, about which candidate, and who does it. Only HR, super admins and people given a task can see it.
                  </p>
                </div>
              )}

              {briefMode === "individual" && (
                <IndividualTaskFields
                  allTeams={allTeams ?? []}
                  itTeams={itTeams}
                  setItTeams={setItTeams}
                  itOverallDeadline={itOverallDeadline}
                  setItOverallDeadline={setItOverallDeadline}
                  itAddToCalendar={itAddToCalendar}
                  setItAddToCalendar={setItAddToCalendar}
                  itCalMonth={itCalMonth}
                  setItCalMonth={setItCalMonth}
                  itCalGoLiveDate={itCalGoLiveDate}
                  setItCalGoLiveDate={setItCalGoLiveDate}
                  briefType={briefType}
                  setBriefType={setBriefType}
                  singleTaskDeadline={deadline}
                  setSingleTaskDeadline={setDeadline}
                />
              )}
              {/* Shared fields: deadline (master-only), brand, manager.
                  Content calendar briefs are evergreen (rolling month sheets)
                  and do not carry a top-level deadline. Every entry inside
                  has its own. */}
              {briefMode === "master" && briefType !== "content_calendar" && (
                <div>
                  <label className={FIELD_LABEL_CLASS}>
                    Deadline (optional)
                  </label>
                  <DatePicker value={deadline} onChange={setDeadline} placeholder="Set deadline" />
                </div>
              )}
              {briefMode === "master" && briefType === "content_calendar" && (
                <p className="rounded-md bg-[var(--bg-primary)] px-3 py-2 text-[12px] text-[var(--text-secondary)]">
                  Content Calendar briefs run month after month. Deadlines live on the individual entries inside, not on the brief itself.
                </p>
              )}
              {!forHiring && (
              <div>
                <label className={FIELD_LABEL_CLASS}>
                  Brand{briefMode === "individual" && itAddToCalendar ? " *" : ""}
                </label>
                <select
                  value={brandId}
                  onChange={(e) => { setBrandId(e.target.value); setManagerId(""); }}
                  required={briefMode === "individual" && itAddToCalendar}
                  className={FIELD_CLASS}
                >
                  <option value="">No brand</option>
                  {(brands ?? []).map((b: any) => (
                    <option key={b._id} value={b._id}>{b.name}</option>
                  ))}
                </select>
              </div>
              )}
              {/* Whoever manages a recruitment brief sees all of it: HR and super admins choose. */}
              {isAdmin && !(forHiring && user?.isHR !== true && user?.isSuperAdmin !== true) && (
                <div>
                  <label className={FIELD_LABEL_CLASS}>
                    {briefMode === "individual" ? "Assignor / manager (optional)" : "Assign manager (optional)"}
                  </label>
                  <select
                    value={managerId}
                    onChange={(e) => setManagerId(e.target.value)}
                    className={FIELD_CLASS}
                  >
                    <option value="">No manager</option>
                    {(managers ?? [])
                      .filter((m: any) => !brandId || !brandManagerIds || brandManagerIds.includes(m._id))
                      .map((m: any) => (
                        <option key={m._id} value={m._id}>{m.name ?? m.email}</option>
                      ))}
                  </select>
                  {brandId && brandManagerIds && brandManagerIds.length === 0 && (
                    <p className="text-[12px] text-[var(--text-muted)] mt-1">No managers assigned to this brand yet.</p>
                  )}
                </div>
              )}
              {/* Master briefs set client review per task, on the brief page. */}
              {briefMode === "individual" && (
              <label className="flex items-center gap-2.5 cursor-pointer select-none py-1">
                <input
                  type="checkbox"
                  checked={clientFacing}
                  onChange={(e) => setClientFacing(e.target.checked)}
                  className="h-4 w-4 rounded border-[var(--border)] accent-[var(--accent-admin)]"
                />
                <div>
                  <span className="font-medium text-[13px] text-[var(--text-primary)]">Client review required</span>
                  <p className="text-[12px] text-[var(--text-muted)]">Tasks will require client approval before marking complete</p>
                </div>
              </label>
              )}
              {showCreativesRequiredField(briefMode, briefType) && (
                <div>
                  <label className={FIELD_LABEL_CLASS}>
                    Creatives required
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={99}
                    value={creativesRequired}
                    onChange={(e) => {
                      const raw = e.target.value;
                      if (raw === "") { setCreativesRequired(""); return; }
                      const v = parseInt(raw, 10);
                      if (!Number.isNaN(v)) setCreativesRequired(Math.min(99, Math.max(1, v)));
                    }}
                    onBlur={() => {
                      if (creativesRequired === "" || Number.isNaN(Number(creativesRequired))) {
                        setCreativesRequired(1);
                      }
                    }}
                    className={FIELD_CLASS}
                  />
                  <p className="text-[12px] text-[var(--text-muted)] mt-1">
                    Designer sees separate deliverable slots (e.g. 4 creatives = 4). Shown for Designing and Copywriting only.
                  </p>
                </div>
              )}
              <div className="flex gap-2">
                <Button type="submit" variant="primary" disabled={isSubmitting}>
                  {isSubmitting ? "Creating…" : "Create"}
                </Button>
                <Button type="button" variant="ghost" onClick={closeCreateModal}>Cancel</Button>
              </div>
            </form>
      </Modal>

      {/* Delete Brief Confirmation */}
      <ConfirmModal
        open={!!deletingBriefId}
        title="Delete Brief"
        message="Are you sure you want to permanently delete this brief? This will also delete all its tasks, deliverables, and logs. This cannot be undone."
        confirmLabel="Delete"
        confirmingLabel="Deleting..."
        variant="danger"
        onConfirm={async () => {
          if (!deletingBriefId) return;
          try {
            await deleteBrief({ briefId: deletingBriefId });
            toast("success", "Brief deleted");
          } catch (err) {
            toast("error", err instanceof Error ? err.message : "Failed to delete brief");
          }
          setDeletingBriefId(null);
        }}
        onCancel={() => setDeletingBriefId(null)}
      />

    </div>
  );
}

// ─── Brief Sub-Rows Panel ────────────────────────────────
// Shown inline when the user expands a brief in "Show All" view.
// - For content_calendar briefs: lists each calendar entry (parent task,
//   i.e. `parentTaskId === undefined`) grouped & sorted by month (postDate).
// - For other briefs (master/developmental/etc.): lists the top-level tasks
//   (parentTaskId === undefined) with assignee, status, and deadline.
function BriefSubRowsPanel({
  briefId,
  briefType,
  onOpen,
}: {
  briefId: Id<"briefs">;
  briefType: string | undefined;
  /** Opens the clicked task where it lives (TaskNavigator), not the whole brief. */
  onOpen: (taskId: string) => void;
}) {
  const data = useQuery(api.tasks.listTasksForBrief, { briefId });

  if (!data) {
    return (
      <div className="px-6 py-3 bg-[var(--bg-primary)] text-[12px] text-[var(--text-muted)]">
        Loading…
      </div>
    );
  }

  const users = data.users;
  // Parent tasks only (calendar entries OR top-level tasks of a brief)
  const rootTasks = data.tasks.filter((t: any) => !t.parentTaskId);

  if (rootTasks.length === 0) {
    return (
      <div className="px-6 py-3 bg-[var(--bg-primary)] text-[12px] text-[var(--text-muted)]">
        No {briefType === "content_calendar" ? "entries" : "tasks"} yet.
      </div>
    );
  }

  // For content_calendar → group by YYYY-MM (from postDate), sorted ascending.
  // For other briefs → single bucket, sorted by deadline then title.
  type Bucket = { key: string; label: string; tasks: typeof rootTasks };
  const buckets: Bucket[] = [];

  if (briefType === "content_calendar") {
    const byMonth = new Map<string, typeof rootTasks>();
    for (const t of rootTasks) {
      const pd = (t as any).postDate as string | undefined;
      const ym = pd ? pd.slice(0, 7) : "__no_date__";
      if (!byMonth.has(ym)) byMonth.set(ym, []);
      byMonth.get(ym)!.push(t);
    }
    const keys = Array.from(byMonth.keys()).sort((a, b) => {
      if (a === "__no_date__") return 1;
      if (b === "__no_date__") return -1;
      return a.localeCompare(b);
    });
    for (const k of keys) {
      const tasksInMonth = byMonth.get(k)!.slice().sort((a: any, b: any) => {
        const pa = a.postDate ?? "";
        const pb = b.postDate ?? "";
        return pa.localeCompare(pb);
      });
      let label = "No date";
      if (k !== "__no_date__") {
        const [y, m] = k.split("-").map(Number);
        label = new Date(y, m - 1).toLocaleDateString("en-US", {
          month: "long",
          year: "numeric",
        });
      }
      buckets.push({ key: k, label, tasks: tasksInMonth });
    }
  } else {
    const sorted = rootTasks.slice().sort((a: any, b: any) => {
      const da = a.deadline ?? Number.MAX_SAFE_INTEGER;
      const db = b.deadline ?? Number.MAX_SAFE_INTEGER;
      if (da !== db) return da - db;
      return (a.title ?? "").localeCompare(b.title ?? "");
    });
    buckets.push({ key: "__all__", label: "", tasks: sorted });
  }

  return (
    <div className="bg-[var(--bg-primary)]">
      {buckets.map((bucket) => (
        <div key={bucket.key}>
          {bucket.label && (
            <div className="px-6 py-1.5 bg-[var(--bg-hover)] border-y border-[var(--border-subtle)]">
              <span className="text-[12px] font-medium text-[var(--text-muted)]">
                {bucket.label}
              </span>
              <span className="text-[12px] text-[var(--text-muted)] ml-2 tabular-nums">
                {bucket.tasks.length}
              </span>
            </div>
          )}
          <div className="divide-y divide-[var(--border-subtle)]">
            {bucket.tasks.map((t: any) => {
              const assignee = users.find((u: any) => u._id === t.assigneeId);
              const assigneeName = assignee?.name ?? assignee?.email ?? "Unassigned";
              const dl = t.deadline;
              const taskOverdue =
                dl && !isFinished(t.status) && dl < Date.now();
              const statusMeta = taskStatusMeta(t.status);
              return (
                <div
                  key={t._id}
                  onClick={() => onOpen(t._id)}
                  className="flex items-center gap-3 px-6 py-2 hover:bg-[var(--bg-hover)] cursor-pointer text-[12px]"
                >
                  <span className="flex-1 font-medium text-[var(--text-primary)] truncate">
                    {t.title}
                  </span>
                  {briefType === "content_calendar" && t.postDate && (
                    <span className="text-[12px] text-[var(--text-muted)] tabular-nums">
                      {new Date(t.postDate + "T00:00:00").toLocaleDateString(
                        "en-US",
                        { month: "short", day: "numeric" }
                      )}
                    </span>
                  )}
                  <span className="text-[12px] text-[var(--text-secondary)] truncate max-w-[160px]">
                    {assigneeName}
                  </span>
                  {/* A finished calendar entry reads "Completed"; every other
                      label and dot colour comes from the lib. */}
                  <StatusBadge
                    className="w-[96px] shrink-0"
                    color={statusMeta.dot}
                    label={
                      t.status === "done" && briefType === "content_calendar"
                        ? "Completed"
                        : statusMeta.label
                    }
                  />
                  <span
                    className={`text-[12px] tabular-nums w-[80px] text-right ${
                      taskOverdue ? "text-[var(--danger)]" : "text-[var(--text-muted)]"
                    }`}
                  >
                    {dl
                      ? new Date(dl).toLocaleDateString("en-US", {
                          month: "short",
                          day: "numeric",
                        })
                      : "-"}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

// ─── Individual Task Fields (unified flow) ────────────────
// Renders the new Individual Task brief creation UI:
//   - Optional brief-type dropdown
//   - Repeatable team blocks (team + member + per-team deadline)
//   - "+ Add another team" / "Remove" controls
//   - For single-team: one top-level "Task deadline"
//   - For multi-team: "Combined/Overall deadline" + "Add to content calendar"
//                     toggle, revealing month/go-live date fields
function IndividualTaskFields({
  allTeams,
  itTeams,
  setItTeams,
  itOverallDeadline,
  setItOverallDeadline,
  itAddToCalendar,
  setItAddToCalendar,
  itCalMonth,
  setItCalMonth,
  itCalGoLiveDate,
  setItCalGoLiveDate,
  briefType,
  setBriefType,
  singleTaskDeadline,
  setSingleTaskDeadline,
}: {
  allTeams: Array<{ _id: string; name: string; color?: string }>;
  itTeams: IndividualTaskTeam[];
  setItTeams: React.Dispatch<React.SetStateAction<IndividualTaskTeam[]>>;
  itOverallDeadline: number | undefined;
  setItOverallDeadline: React.Dispatch<React.SetStateAction<number | undefined>>;
  itAddToCalendar: boolean;
  setItAddToCalendar: React.Dispatch<React.SetStateAction<boolean>>;
  itCalMonth: string;
  setItCalMonth: React.Dispatch<React.SetStateAction<string>>;
  itCalGoLiveDate: string;
  setItCalGoLiveDate: React.Dispatch<React.SetStateAction<string>>;
  briefType: string;
  setBriefType: React.Dispatch<React.SetStateAction<string>>;
  singleTaskDeadline: number | undefined;
  setSingleTaskDeadline: React.Dispatch<React.SetStateAction<number | undefined>>;
}) {
  const isMultiTeam = itTeams.length > 1;

  const updateTeamBlock = (index: number, patch: Partial<IndividualTaskTeam>) => {
    setItTeams((prev) => {
      const next = [...prev];
      next[index] = { ...next[index], ...patch };
      return next;
    });
  };

  const addTeamBlock = () => {
    setItTeams((prev) => [
      ...prev,
      { teamId: "", assigneeId: "", deadline: undefined },
    ]);
  };

  const removeTeamBlock = (index: number) => {
    setItTeams((prev) => {
      if (prev.length <= 1) return prev;
      const next = prev.filter((_, i) => i !== index);
      return next.length === 0
        ? [{ teamId: "", assigneeId: "", deadline: undefined }]
        : next;
    });
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Brief Type (optional) */}
      <div>
        <label className={FIELD_LABEL_CLASS}>
          Task type (optional)
        </label>
        <select
          value={briefType}
          onChange={(e) => setBriefType(e.target.value)}
          className={FIELD_CLASS}
        >
          <option value="">No specific type</option>
          <option value="developmental">Developmental</option>
          <option value="designing">Designing</option>
          <option value="video_editing">Video Editing</option>
              <option value="production">Production</option>
          <option value="copywriting">Copywriting</option>
        </select>
      </div>

      {/* Team Blocks */}
      <div className="flex flex-col gap-3">
        <label className="font-medium text-[13px] text-[var(--text-secondary)] block">
          Team assignment{isMultiTeam ? "s" : ""}
          {isMultiTeam && (
            <span className="ml-2 text-[12px] font-normal text-[var(--text-muted)]">
              (Sequential handoff: first team → next team)
            </span>
          )}
        </label>

        {itTeams.map((block, idx) => (
          <TeamBlockRow
            key={idx}
            index={idx}
            block={block}
            allTeams={allTeams}
            isMultiTeam={isMultiTeam}
            onChange={(patch) => updateTeamBlock(idx, patch)}
            onRemove={itTeams.length > 1 ? () => removeTeamBlock(idx) : undefined}
          />
        ))}

        <Button type="button" variant="secondary" onClick={addTeamBlock} className="self-start">
          <Plus className="h-3.5 w-3.5" />
          Add another team
        </Button>
      </div>

      {/* Single-team deadline */}
      {!isMultiTeam && (
        <div>
          <label className={FIELD_LABEL_CLASS}>
            Task deadline (optional)
          </label>
          <DatePicker
            value={singleTaskDeadline}
            onChange={setSingleTaskDeadline}
            placeholder="Set task deadline"
          />
          <p className="text-[12px] text-[var(--text-muted)] mt-1">
            If you set a per-team deadline above, it takes priority over this.
          </p>
        </div>
      )}

      {/* Multi-team controls */}
      {isMultiTeam && (
        <>
          <div>
            <label className={FIELD_LABEL_CLASS}>
              Combined / overall deadline (optional)
            </label>
            <DatePicker
              value={itOverallDeadline}
              onChange={setItOverallDeadline}
              placeholder="Overall deadline for the full task"
            />
            <p className="text-[12px] text-[var(--text-muted)] mt-1">
              Used as fallback for any team block without its own deadline.
            </p>
          </div>

          <label className="flex items-center gap-2.5 cursor-pointer select-none py-1">
            <input
              type="checkbox"
              checked={itAddToCalendar}
              onChange={(e) => setItAddToCalendar(e.target.checked)}
              className="h-4 w-4 rounded border-[var(--border)] accent-[var(--accent-admin)]"
            />
            <div>
              <span className="font-medium text-[13px] text-[var(--text-primary)]">
                Add to content calendar
              </span>
              <p className="text-[12px] text-[var(--text-muted)]">
                Adds this task as a calendar entry under the brand&apos;s Content Calendar brief.
              </p>
            </div>
          </label>

          {itAddToCalendar && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 rounded-lg bg-[var(--bg-primary)]">
              <div>
                <label className={FIELD_LABEL_CLASS}>
                  Month
                </label>
                <DatePicker
                  month
                  value={itCalMonth}
                  onChange={setItCalMonth}
                  className="w-full"
                />
              </div>
              <div>
                <label className={FIELD_LABEL_CLASS}>
                  Go-live date
                </label>
                <DatePicker
                  value={itCalGoLiveDate}
                  onChange={setItCalGoLiveDate}
                  className="w-full"
                />
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ─── Team Block Row ──────────────────────────────────────
// Renders a single team/member/deadline row. Owns its own useQuery hook
// for the member list (hooks cannot be called in a loop in the parent).
function TeamBlockRow({
  index,
  block,
  allTeams,
  isMultiTeam,
  onChange,
  onRemove,
}: {
  index: number;
  block: IndividualTaskTeam;
  allTeams: Array<{ _id: string; name: string; color?: string }>;
  isMultiTeam: boolean;
  onChange: (patch: Partial<IndividualTaskTeam>) => void;
  onRemove?: () => void;
}) {
  const members = useQuery(
    api.teams.getTeamMembers,
    block.teamId ? { teamId: block.teamId as Id<"teams"> } : "skip"
  );

  return (
    <div className="p-3 rounded-lg border border-[var(--border)] bg-white flex flex-col gap-2.5">
      <div className="flex items-center justify-between min-h-8">
        <span className="text-[12px] font-medium text-[var(--text-muted)]">
          {isMultiTeam ? `Step ${index + 1}` : "Team"}
        </span>
        {onRemove && (
          <button
            type="button"
            onClick={onRemove}
            className="inline-flex items-center justify-center h-control w-control rounded-control text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--danger-dim)] transition-colors"
            title="Remove team block"
            aria-label="Remove team block"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      <div>
        <label className={FIELD_LABEL_CLASS}>
          Team
        </label>
        <select
          value={block.teamId}
          onChange={(e) => {
            // Clear assignee when team changes
            onChange({ teamId: e.target.value, assigneeId: "" });
          }}
          className={FIELD_CLASS}
        >
          <option value="">Select team</option>
          {allTeams.map((t) => (
            <option key={t._id} value={t._id}>
              {t.name}
            </option>
          ))}
        </select>
      </div>

      <div>
        <label className={FIELD_LABEL_CLASS}>
          Assignee
        </label>
        <select
          value={block.assigneeId}
          onChange={(e) => onChange({ assigneeId: e.target.value })}
          disabled={!block.teamId}
          className={`${FIELD_CLASS} disabled:opacity-60 disabled:cursor-not-allowed`}
        >
          <option value="">
            {!block.teamId
              ? "Pick a team first"
              : members === undefined
                ? "Loading members…"
                : (members ?? []).length === 0
                  ? "No members in this team"
                  : "Select member"}
          </option>
          {(members ?? []).map((m: any) => (
            <option key={m._id} value={m._id}>
              {m.name ?? m.email}{m.isFreelancer ? " (Freelancer)" : ""}
            </option>
          ))}
        </select>
      </div>

      <div>
        <label className={FIELD_LABEL_CLASS}>
          Deadline {isMultiTeam && <span className="text-[var(--text-muted)] font-normal">(for this step)</span>}
        </label>
        <DatePicker
          value={block.deadline}
          onChange={(v) => onChange({ deadline: v })}
          placeholder={isMultiTeam ? "Per-step deadline (optional)" : "Task deadline (optional)"}
        />
      </div>
    </div>
  );
}
