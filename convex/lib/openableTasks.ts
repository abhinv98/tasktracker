import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { canViewBrief, viewableBriefs, visibleTasks } from "./guards";

// Views of other people's work (Work Log, Reports, Planner, Analytics). HR and super admins see everyone's
// work there, as they always have. Anyone else sees only what canViewBrief and visibleTasks let them open:
// not HR's briefs, and in a recruitment brief only what is theirs to see.
const seesAllWork = (viewer: Doc<"users">) => viewer.isHR === true || viewer.isSuperAdmin === true;

/** The briefs among these the viewer may open. */
export async function openableBriefs(
  ctx: QueryCtx,
  viewer: Doc<"users">,
  briefs: Doc<"briefs">[]
): Promise<Doc<"briefs">[]> {
  return seesAllWork(viewer) ? briefs : viewableBriefs(ctx, viewer, briefs);
}

/** The same rule for one brief. */
export async function mayOpenBrief(ctx: QueryCtx, viewer: Doc<"users">, briefId: Id<"briefs">): Promise<boolean> {
  return seesAllWork(viewer) || (await canViewBrief(ctx, viewer, briefId));
}

/** The tasks among these the viewer may open, in the order given. A task whose brief is gone stays, as before. */
export async function openableTasks<T extends Doc<"tasks">>(
  ctx: QueryCtx,
  viewer: Doc<"users">,
  tasks: T[]
): Promise<T[]> {
  if (seesAllWork(viewer)) return tasks;
  const byBrief = new Map<Id<"briefs">, T[]>();
  for (const t of tasks) {
    const list = byBrief.get(t.briefId);
    if (list) list.push(t);
    else byBrief.set(t.briefId, [t]);
  }
  const keep = new Set<Id<"tasks">>();
  const briefs: Doc<"briefs">[] = [];
  for (const [briefId, list] of byBrief) {
    const brief = await ctx.db.get(briefId);
    if (brief) briefs.push(brief);
    else for (const t of list) keep.add(t._id);
  }
  for (const brief of await viewableBriefs(ctx, viewer, briefs)) {
    for (const t of await visibleTasks(ctx, viewer, brief, byBrief.get(brief._id)!)) keep.add(t._id);
  }
  return tasks.filter((t) => keep.has(t._id));
}
