# UI lab

Three trial versions of the Dashboard and the frame around it (sidebar, top bar, canvas), built side by side on the staging copy. The live app never shows them: `useUiLab()` returns `"current"` unless `NEXT_PUBLIC_STAGING === "1"`.

## Who owns what

Version N (1, 2 or 3) owns only:

- `src/components/ui-lab/vN/**`
- `src/app/ui-lab/vN.css`
- its own entry in `LAB_NAMES` in `src/lib/uiLab.tsx` (the name shown on the switch's tooltip)

Nothing else. Do not edit `components/dashboard/data.ts`, `components/dashboard/current/**`, `components/layout/**`, the layouts or another version's files. If you need something those files do not give you, ask for it to be added there, for all three.

`vN.css` is already imported once (by `src/app/(dashboard)/layout.tsx`). Every rule in it must be scoped under `[data-ui-lab="vN"]`; that attribute sits on the dashboard layout's outermost element while version N is on, and on nothing otherwise. To use Tailwind's `@apply` there, add `@reference "../globals.css";` at the top.

Keep the app's system font, and take colours and sizes from the variables in `src/app/globals.css` (`--bg-*`, `--text-*`, `--border`, `--accent-*`, `--danger`, `--warning`, ...).

## Switching versions

- The switch above the "Staging copy" label at the bottom of every page: Current, 1, 2, 3. It is kept in `localStorage` under `ui-lab`.
- `?ui=v1` (or `v2`, `v3`, `current`) in the address sets it once, for screenshots.
- In code: `useUiLab()` and `setUiLab()` from `src/lib/uiLab.tsx`.

## Running it

From the worktree, against the staging backend, with the env given on the command line (never in a file):

```
NEXT_PUBLIC_CONVEX_URL=https://tt-staging-convex.ecultify.com NEXT_PUBLIC_STAGING=1 npx next dev -p 3480
```

Staging holds a copy of real company data. Do not click anything on the Dashboard that changes data (Remove, approve, dismiss) while trying a version.

## The two files each version fills

### `vN/Shell.tsx`: the frame around every page

```ts
export function Shell(props: ShellProps): React.ReactNode
// ShellProps, from src/components/layout/Frame.tsx:
type ShellProps = {
  user: Doc<"users">;       // the signed-in person; never a client, a switched-off login, or loading
  onSearch: () => void;     // opens the ⌘K search
  children: React.ReactNode; // the page
};
```

The stub renders `<Frame {...props} />`, the current sidebar + top bar + page. Everything else the layout does stays outside the Shell and cannot be lost: sign-in and role redirects, the "login is switched off" screen, the loading screen, the ⌘K / `/` keyboard shortcuts and the search palette itself, and the staging label with this switch. A Shell owns its own phone menu state if it has one.

### `vN/Dashboard.tsx`: the dashboards

Must export three components, picked by `src/app/(dashboard)/dashboard/page.tsx` exactly as the current ones are:

- `AdminDashboard()`: role admin (super admins see every brand, other admins their own).
- `EmployeeDashboard()`: everyone else (the Queue).
- `ReviewerDashboard({ firstName, email }: { firstName: string; email?: string })`: an outside reviewer's account. Greeting from `getGreeting()`; it shows `EchoNudge`, `EchoActionItems` and `TodayMeetings` only.

The stub re-exports the current ones.

## Navigation: `useNav(user)` from `src/components/layout/nav.ts`

The same destinations the Sidebar shows (the Sidebar draws from it too).

```ts
useNav(user: Doc<"users">): {
  groups: {
    category: string;   // "Work", "Communication", ... or "Recruitment" / "HRMS" / "Payroll" inside those areas
    hasActive: boolean; // one of its items is the current page
    items: {
      href: string;
      label: string;
      icon: LucideIcon;
      active: boolean;  // the current page, or a page beneath it
      badge: number;    // the red count (Messages, Deliverables, HR Requests, Client Requests); 0 = none
    }[];
  }[];
  back: { href: "/dashboard"; label: "Back to workspace" } | null; // set inside /recruitment and /hrms: show it first
}
```

Role filtering (petty cash, recruitment, HRMS, payroll, reviewer, HR) is already applied. The Sidebar also shows the person's name and role at its foot; take those from `useTopBar`.

## Top bar: `useTopBar(user)` and pieces from `src/components/layout/TopBar.tsx`

```ts
useTopBar(user: Doc<"users">): {
  title: string;                                   // the current page's name
  switchTo: { href: string; label: "HRMS" | "Workspace" } | null; // "Go to …", for HR and super admins only
  userName: string;
  roleLabel: string;                               // "Super Admin", "Brand Manager", "Employee", ...
  roleVariant: "admin" | "employee";               // the Badge variant the role is drawn in
  signOut: () => void;
  notifications: {
    unreadCount: number | undefined;               // undefined while loading
    items: Notification[];                         // the latest 20
    markAsRead: (id: Id<"notifications">) => Promise<…>; // marks one read on the server
    markAllAsRead: () => Promise<…>;               // marks all of yours read on the server
  };
}
```

Ready-made pieces you may place anywhere: `<NotificationsBell notifications={useTopBar(user).notifications} />` (the bell, its count and its panel) and `<RunningTimerPill />` (the running task timer; clicking it stops the timer). Search is `onSearch` from the Shell props; the current trigger is the "Search… ⌘K" button.

## Dashboard data: `src/components/dashboard/data.ts`

The hooks make exactly the queries the current Dashboard makes, with the same arguments. Types are inferred from Convex; use `AdminDashboardData` / `EmployeeDashboardData` for props.

The widgets in `src/components/dashboard/` (`TodayList`, `TodayMeetings`, `MyInterviews`, `EchoNudge`) plus `EchoActionItems`, `NewSelfTaskModal` and `TaskDetailModal` (from `@/components/ui`) fetch their own data. Reuse them as they are, or restyle them from your CSS; their queries are not in the hooks.

**Rule:** a version never adds a Convex query the current Dashboard does not make, unless it is for something the current Dashboard does not show.

### `useAdminDashboard()`

| Field | Type | Meaning |
|---|---|---|
| `user` | `Doc<"users"> \| null \| undefined` | The signed-in person. |
| `now` | `number` | The time this render reads; use it for every "overdue by", "this week" sum. |
| `greeting` | `string` | "Good morning / afternoon / evening". |
| `firstName` | `string` | First word of the name, or the email's local part, or "there". |
| `todayLine` | `string` | "Thursday 3 December". |
| `heroLoaded` | `boolean` | The digest's queries have answered (show "Pulling up your day…" until then). |
| `digestSegments` | `{ label, href }[]` | "2 tasks due today", "3 overdue", "1 client request waiting"; empty means "Nothing urgent today". |
| `isSuperAdmin` | `boolean` | Super admins see every brand; others only the brands they manage. |
| `hasManagedBrands` | `boolean` | Manages at least one brand (the "My Brands" button). |
| `myBrandCount` | `number` | Brands they manage. |
| `teamCount` | `number` | All teams (the super admin's fourth tile). |
| `employeeCount` | `number` | People with role employee. |
| `activeBriefs` | `number` | Open briefs in scope. |
| `newBriefsThisWeek` | `number` | Of those, created in the last 7 days. |
| `openTasks` | `number` | Tasks not done across briefs in scope. |
| `overdueCount` | `number` | Overdue alerts (= `overdueAlerts.length`). |
| `pendingRequests` | client request rows | Client requests waiting for review. |
| `attentionLoaded` | `boolean` | The "Needs attention" queries have answered. |
| `attentionRows` | `AttentionRow[]` | Needs attention, in order: your own overdue tasks, your review queue, overdue work you manage, action needed, client requests. The current view shows 6 and says how many more. |
| `tasks` | task rows `\| undefined` | Your own tasks (for `TodayList`). |
| `clientApprovalCounts` | `{ pendingClient, approved, changesRequested, denied } \| undefined` | Deliverables by client verdict. |
| `clientApprovalTotal` | `number` | Their sum; 0 hides the panel. |
| `overdueAlerts` | overdue rows | Overdue tasks on briefs you manage; `alertType` is `"overdue"` or `"unassigned"` (a brief nobody was assigned). |
| `actionNeeded` | task rows | Tasks with no assignee and/or no deadline; `category` is `"neither" \| "no_assignee" \| "no_deadline"`. |
| `brandRows` | `{ _id, name, color, briefs, tasks, done, inReview, nextDeadline? }[]` | Open work per brand, most open tasks first. The current view shows 8. |
| `statusRows` / `statusMax` | `{ status, count }[]` / `number` | Open briefs per status, and the largest count (for bar widths). |
| `mineOpen` / `supervisingOpen` / `needsReview` | `number` | Your open tasks, tasks you supervise, deliverables waiting on your review. |
| `showMyTasks` | `boolean` | `mineOpen` or `supervisingOpen` is above 0. |
| `myTeams` | team rows | Teams you lead, each with `members` (each with `done`, `total`, `briefs`), `totalTasks`, `doneTasks`, `progress` (0-100). |
| `pendingApprovalCount` | `number` | Team approvals pending. |
| `showTeams` | `boolean` | You lead a team or have approvals pending. |

`AttentionRow`: `{ key, kind: "my-overdue" \| "review" \| "overdue" \| "action-needed" \| "client-request", icon: LucideIcon, tone: "danger" \| "muted", title, context, href, contact?: { taskId, managerName } }`. When `contact` is set, offer "Contact <first name>" calling `contactManager`.

Actions (each changes data on the server):

| Handler | What it does |
|---|---|
| `contactManager(taskId, managerName)` | `tasks.contactManagerForOverdue`: asks your manager to follow up on your own overdue task; shows a toast, and the row then says "waiting on …". |
| `resumeOverdueTask({ taskId })` | `tasks.resumeOverdueTask`: marks the overdue task acknowledged (its alert stops) and tells the assignee. |
| `extendTaskDeadline({ taskId, newDeadline })` | `tasks.extendTaskDeadline`: moves the deadline, marks the task Extended, restarts its overdue tracking and tells the assignee. Build `newDeadline` with `combineDateTime(date, "HH:MM")`. |
| `confirmOverdueContact({ taskId, confirmed })` | `tasks.confirmOverdueContact`: answers "has the assignee met you about it?"; yes clears the request, no marks it denied; the assignee is told either way. |
| `deleteTask({ taskId })` | `tasks.deleteTask`: deletes the task (the "Is this task already done? Yes, Delete" step). |
| `deleteBrief({ briefId })` | `briefs.deleteBrief`: deletes the brief and all its data (for an "unassigned" alert). |

Helpers: `workHref(row)` (where an alert opens: its content calendar or its brief), `actionNeededLabel(category)`, `combineDateTime(date, time)`, `getGreeting(now?)`.

### `useEmployeeDashboard()`

| Field | Type | Meaning |
|---|---|---|
| `user`, `now`, `greeting`, `firstName`, `todayLine` | as above | |
| `tasks` | task rows `\| undefined` | All your tasks (for `TodayList` and the Kanban / list). |
| `openCount` | `number` | Not done, brief not archived. |
| `overdueCount` | `number` | Of those, overdue. |
| `dueThisWeek` | `number` | Of those, due in the next 7 days. |
| `doneThisWeek` | `number` | Completed in the last 7 days. |
| `inProgressCount` / `inReviewCount` | `number` | Open tasks in progress / in review. |
| `overdue` | rows with `contacted: boolean` | Your overdue tasks that halt your queue (`title`, `briefTitle`, `deadline`, `managerName`, `overdueContactDenied`, ...). |

| Handler | What it does |
|---|---|
| `contactManager(taskId)` | `tasks.contactManagerForOverdue`: tells your manager you need to talk about this overdue task; the row then shows "Contacted". Error toast only. |
| `startTask(taskId)` | `tasks.updateTaskStatus` to in-progress; shown at once, rolled back with an error toast if refused. |

The employee hook also asks for `briefs.listBriefs` and `users.listAllUsers`, as the current page always has, though it shows neither.
