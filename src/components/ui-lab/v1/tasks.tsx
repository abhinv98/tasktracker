"use client";

import { useState, useEffect, useRef } from "react";
import { ChevronDown, ChevronRight, LayoutGrid, List as ListIcon, Play } from "lucide-react";
import { Badge, Button, Card, EmptyState, SegmentedTabs, StatusBadge, useCelebrate } from "@/components/ui";
import { isTaskOverdue, TASK_STATUS_META, taskStatusMeta } from "@/lib/status";

// The employee's Kanban and tabbed list, as the current Dashboard has them
// (components/dashboard/current/Dashboard.tsx keeps them private), with the
// Kanban's four columns laid on version 1's 12-column lines.

type EmployeeTask = {
  _id: string;
  title: string;
  briefName?: string;
  description?: string;
  status: string;
  deadline?: number;
};

// Same labels and dot colours as My Tasks, the calendar and every other page.
const EMPLOYEE_STATUSES = (["pending", "in-progress", "review", "done"] as const).map((key) => ({
  key,
  label: TASK_STATUS_META[key].label,
  dot: TASK_STATUS_META[key].dot,
}));

const VIEW_STORAGE_KEY = "employeeQueueView";
const TAB_STORAGE_KEY = "employeeQueueTab";

function EmployeeTaskCard({
  task,
  onSelect,
  onStart,
  isStarting,
  compact = false,
}: {
  task: EmployeeTask;
  onSelect: (id: string) => void;
  onStart: (id: string) => void;
  isStarting: boolean;
  /** Inside a status column: tighter, and the status is not repeated. */
  compact?: boolean;
}) {
  const meta = taskStatusMeta(task.status);
  const t = task as EmployeeTask & {
    parentTaskId?: string;
    isHelper?: boolean;
    parentTaskTitle?: string | null;
    brandName?: string | null;
    brandColor?: string | null;
    deadlineExtended?: boolean;
    briefStatus?: string;
    briefDescription?: string;
  };
  // A task inside an on-hold brief is frozen — the server rejects starting it.
  const isOnHold = t.briefStatus === "on_hold";
  const overdue = isTaskOverdue(task);
  const creatives: number = (task as { creativesRequired?: number }).creativesRequired ?? 0;

  return (
    <Card className={task.status === "done" ? "opacity-60" : ""} onClick={() => onSelect(task._id)}>
      <div className={compact ? "flex flex-col gap-2" : "flex justify-between items-start gap-3"}>
        <div className="min-w-0 flex-1">
          <h3 className="font-medium text-[14px] leading-snug text-[var(--text-primary)]">{task.title}</h3>
          {/* Sub-tasks are meaningless without their master task — name it. */}
          {t.parentTaskTitle && (
            <p className="text-[12px] text-[var(--text-muted)] mt-0.5 truncate">
              ↳ {t.parentTaskTitle}
            </p>
          )}
          <p className="text-[12px] text-[var(--text-secondary)] mt-1 flex items-center gap-1.5 flex-wrap">
            {t.brandName && (
              <span className="inline-flex items-center gap-1 font-medium text-[var(--text-primary)]">
                <span
                  className="w-1.5 h-1.5 rounded-full shrink-0"
                  style={{ backgroundColor: t.brandColor ?? "var(--text-disabled)" }}
                />
                {t.brandName}
              </span>
            )}
            <span>
              {t.brandName && task.briefName ? "· " : ""}
              {task.briefName}
              {task.deadline
                ? ` · Due ${new Date(task.deadline).toLocaleDateString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })}`
                : ""}
            </span>
          </p>
          {(overdue || t.isHelper || t.deadlineExtended || isOnHold || creatives > 0) && (
            <div className="mt-1.5 flex items-center gap-1 flex-wrap">
              {overdue && <Badge variant="danger">Overdue</Badge>}
              {isOnHold && <Badge>On hold</Badge>}
              {!!t.isHelper && <Badge>Helper</Badge>}
              {t.deadlineExtended && <Badge>Extended</Badge>}
              {creatives > 0 && (
                <span title={`${creatives} creative deliverables required`}>
                  <Badge>
                    {creatives} creative{creatives !== 1 ? "s" : ""} required
                  </Badge>
                </span>
              )}
            </div>
          )}
          {(task.description || t.briefDescription) && (
            <p className="text-[12px] text-[var(--text-muted)] mt-1.5 line-clamp-2">
              {task.description || t.briefDescription}
            </p>
          )}
        </div>
        {task.status === "pending" && !isOnHold ? (
          <Button
            variant="secondary"
            onClick={(e) => {
              e.stopPropagation();
              onStart(task._id);
            }}
            disabled={isStarting}
            className={compact ? "self-start" : "shrink-0"}
          >
            <Play className="h-3 w-3" />
            Start
          </Button>
        ) : (
          !compact && <StatusBadge color={meta.dot} label={meta.label} className="shrink-0" />
        )}
      </div>
    </Card>
  );
}

export function EmployeeTaskViews({
  tasks,
  onSelectTask,
  onStartTask,
  startingTaskId,
}: {
  tasks: EmployeeTask[];
  onSelectTask: (id: string) => void;
  onStartTask: (id: string) => void;
  startingTaskId: string | null;
}) {
  type ViewState = {
    viewMode: "kanban" | "list";
    activeTab: string;
    hydrated: boolean;
  };
  // The saved preferences are read as the state starts. This view is never
  // rendered on the server (the dashboard layout shows "Loading..." until the
  // user is known), so reading localStorage here cannot mismatch hydration.
  const [state, setState] = useState<ViewState>(() => {
    let nextView: ViewState["viewMode"] = "kanban";
    let nextTab = "in-progress";
    try {
      const savedView = localStorage.getItem(VIEW_STORAGE_KEY);
      if (savedView === "kanban" || savedView === "list") nextView = savedView;
      const savedTab = localStorage.getItem(TAB_STORAGE_KEY);
      if (savedTab && EMPLOYEE_STATUSES.some((s) => s.key === savedTab)) nextTab = savedTab;
    } catch {
      // localStorage may be unavailable (private mode). Ignore.
    }
    return { viewMode: nextView, activeTab: nextTab, hydrated: true };
  });
  const { viewMode, activeTab, hydrated } = state;

  const setViewMode = (next: ViewState["viewMode"]) => {
    setState((prev) => ({ ...prev, viewMode: next }));
    try {
      localStorage.setItem(VIEW_STORAGE_KEY, next);
    } catch {}
  };
  const setActiveTab = (next: string) => {
    setState((prev) => ({ ...prev, activeTab: next }));
    try {
      localStorage.setItem(TAB_STORAGE_KEY, next);
    } catch {}
  };
  void hydrated; // hydrated is reserved for future SSR flicker suppression if needed

  const [showOnHold, setShowOnHold] = useState(false);

  // Tasks whose brief is on hold are parked: they must not sit in the working
  // columns inviting someone to start them (the server rejects it anyway).
  const onHoldTasks = tasks.filter(
    (t) => (t as EmployeeTask & { briefStatus?: string }).briefStatus === "on_hold"
  );
  const activeTasks = tasks.filter(
    (t) => (t as EmployeeTask & { briefStatus?: string }).briefStatus !== "on_hold"
  );

  // Queue-to-zero: the third earned moment. Fires on the TRANSITION to empty,
  // never on arriving at an already-empty queue — otherwise it greets you every
  // morning and stops meaning anything. The ref starts null so the first render
  // (whatever the count) can't trigger it.
  const { celebrate } = useCelebrate();
  const prevOpenCount = useRef<number | null>(null);
  const openCount = activeTasks.filter((t) => t.status !== "done").length;
  useEffect(() => {
    const prev = prevOpenCount.current;
    if (prev !== null && prev > 0 && openCount === 0) {
      celebrate("Queue clear", "Nothing left on your plate. Well done.");
    }
    prevOpenCount.current = openCount;
  }, [openCount, celebrate]);

  // Group tasks by status
  const grouped: Record<string, EmployeeTask[]> = {
    pending: [],
    "in-progress": [],
    review: [],
    done: [],
  };
  for (const task of activeTasks) {
    if (grouped[task.status]) grouped[task.status].push(task);
    else grouped.pending.push(task);
  }

  // Sort each column newest-first. Falls back gracefully when a date field
  // is missing so brand-new tasks (no assignedAt yet) still rank near the top.
  const dateKey = (t: EmployeeTask) => {
    const tt = t as EmployeeTask & {
      completedAt?: number;
      submittedForReviewAt?: number;
      assignedAt?: number;
      _creationTime?: number;
    };
    return (
      tt.completedAt ??
      tt.submittedForReviewAt ??
      tt.assignedAt ??
      t.deadline ??
      tt._creationTime ??
      0
    );
  };
  for (const status of Object.keys(grouped)) {
    grouped[status].sort((a, b) => dateKey(b) - dateKey(a));
  }

  if (tasks.length === 0) {
    return (
      <EmptyState
        icon={ListIcon}
        title="No tasks assigned to you yet"
        description="New tasks appear here as soon as someone assigns them to you."
      />
    );
  }

  const onHoldSection =
    onHoldTasks.length === 0 ? null : (
      <div className="rounded-lg border border-[var(--border)] bg-white overflow-hidden">
        <button
          onClick={() => setShowOnHold((v) => !v)}
          aria-expanded={showOnHold}
          className="w-full flex items-center gap-2 px-3 py-2.5 text-left hover:bg-[var(--bg-hover)] transition-colors"
        >
          {showOnHold ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          )}
          <span className="font-medium text-[13px] text-[var(--text-primary)]">On hold</span>
          <span className="text-[13px] tabular-nums text-[var(--text-muted)]">{onHoldTasks.length}</span>
          <span className="ml-auto text-[12px] text-[var(--text-muted)]">Brief paused, no action needed</span>
        </button>
        {showOnHold && (
          <div className="flex flex-col gap-2 p-2 border-t border-[var(--border-subtle)] bg-[var(--bg-hover)]">
            {onHoldTasks.map((task) => (
              <EmployeeTaskCard
                key={task._id}
                task={task}
                onSelect={onSelectTask}
                onStart={onStartTask}
                isStarting={startingTaskId === task._id}
              />
            ))}
          </div>
        )}
      </div>
    );

  return (
    <div className="flex flex-col gap-4">
      {/* View Toggle */}
      <div className="flex items-center justify-between gap-3">
        <div className="text-[12px] text-[var(--text-muted)] tabular-nums">
          {activeTasks.length} task{activeTasks.length !== 1 ? "s" : ""}
        </div>
        <SegmentedTabs
          value={viewMode}
          onChange={setViewMode}
          options={[
            { value: "kanban", label: "Kanban", icon: LayoutGrid },
            { value: "list", label: "List", icon: ListIcon },
          ]}
        />
      </div>

      {viewMode === "kanban" ? (
        <div className="v1-kanban">
          {EMPLOYEE_STATUSES.map((col) => {
            const colTasks = grouped[col.key] ?? [];
            return (
              <div
                key={col.key}
                className="v1-col"
              >
                <div className="flex items-center gap-2 px-3 pt-2.5 pb-1">
                  <span className="w-2 h-2 rounded-full" style={{ backgroundColor: col.dot }} aria-hidden />
                  <span className="font-medium text-[13px] text-[var(--text-primary)]">{col.label}</span>
                  <span className="text-[13px] tabular-nums text-[var(--text-muted)]">{colTasks.length}</span>
                </div>
                <div className="flex flex-col gap-2 p-2 min-h-[80px] max-h-[70vh] overflow-y-auto">
                  {colTasks.length === 0 ? (
                    <p className="text-[12px] text-[var(--text-muted)] px-1 py-4">Nothing here.</p>
                  ) : (
                    colTasks.map((task) => (
                      <EmployeeTaskCard
                        key={task._id}
                        task={task}
                        onSelect={onSelectTask}
                        onStart={onStartTask}
                        isStarting={startingTaskId === task._id}
                        compact
                      />
                    ))
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {/* Tabs */}
          <div className="flex items-center gap-1 border-b border-[var(--border)] overflow-x-auto">
            {EMPLOYEE_STATUSES.map((tab) => {
              const count = (grouped[tab.key] ?? []).length;
              const isActive = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  onClick={() => setActiveTab(tab.key)}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 text-[13px] font-medium border-b-2 transition-colors whitespace-nowrap ${
                    isActive
                      ? "border-[var(--text-primary)] text-[var(--text-primary)]"
                      : "border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <span
                    className="w-1.5 h-1.5 rounded-full"
                    style={{ backgroundColor: tab.dot }}
                  />
                  {tab.label}
                  <span className="text-[12px] font-normal tabular-nums text-[var(--text-muted)]">{count}</span>
                </button>
              );
            })}
          </div>

          {/* Tab Panel */}
          <div className="flex flex-col gap-3">
            {(grouped[activeTab] ?? []).length === 0 ? (
              <Card>
                <p className="text-[13px] text-[var(--text-muted)] text-center py-4">
                  No {EMPLOYEE_STATUSES.find((s) => s.key === activeTab)?.label.toLowerCase()} tasks.
                </p>
              </Card>
            ) : (
              (grouped[activeTab] ?? []).map((task) => (
                <EmployeeTaskCard
                  key={task._id}
                  task={task}
                  onSelect={onSelectTask}
                  onStart={onStartTask}
                  isStarting={startingTaskId === task._id}
                />
              ))
            )}
          </div>
        </div>
      )}

      {onHoldSection}
    </div>
  );
}
