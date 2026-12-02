import { v } from "convex/values";
import { mutation, query, MutationCtx, QueryCtx } from "./_generated/server";
import { Doc, Id } from "./_generated/dataModel";
import {
  canViewEmployee,
  displayPerson,
  joiningDateOf,
  logAudit,
  nameOf,
  requireCanViewEmployee,
  requireRole,
  requireViewer,
  staffLine,
  staffOne,
  visibleEmployeeIds,
  type StaffRow,
  type Viewer,
} from "./lib/hrms";
import { atLeast, hrmsRoleOf } from "./lib/hrmsRole";
import { notify, notifyMany } from "./lib/hrNotify";
import { addDays, indiaDate } from "./lib/hrDates";
import {
  checklistKindValidator,
  checklistOwnerValidator,
} from "./lib/hrValidators";

type Kind = Doc<"hrChecklists">["kind"];
type Owner = Doc<"hrChecklistItems">["owner"];
type Ctx = QueryCtx | MutationCtx;

/** Today's date key in the working timezone. */
export const todayIst = () => indiaDate();

const templateItemValidator = v.object({
  title: v.string(),
  description: v.optional(v.string()),
  owner: checklistOwnerValidator,
  dueOffsetDays: v.number(),
});

// -------------------------------------------------------------- defaults

const DEFAULT_TEMPLATES: {
  name: string;
  kind: Kind;
  items: {
    title: string;
    description?: string;
    owner: Owner;
    dueOffsetDays: number;
  }[];
}[] = [
  {
    name: "Standard onboarding",
    kind: "onboarding",
    items: [
      {
        title: "Offer accepted",
        description: "Signed offer letter on file.",
        owner: "hr",
        dueOffsetDays: -14,
      },
      {
        title: "Documents collected",
        description:
          "ID proof, PAN, bank details, previous employment letters.",
        owner: "hr",
        dueOffsetDays: -7,
      },
      {
        title: "Laptop assigned",
        description: "Register the asset and hand it over on day one.",
        owner: "it",
        dueOffsetDays: -1,
      },
      {
        title: "Accounts created",
        description: "Email, task tracker, Slack, drive access.",
        owner: "it",
        dueOffsetDays: 0,
      },
      {
        title: "Welcome announcement",
        description: "Introduce them to the company.",
        owner: "hr",
        dueOffsetDays: 0,
      },
      {
        title: "Buddy assigned",
        description: "Someone on the team to shadow for the first fortnight.",
        owner: "manager",
        dueOffsetDays: 1,
      },
      {
        title: "30-day check-in",
        description: "How is it going? Anything blocking?",
        owner: "manager",
        dueOffsetDays: 30,
      },
      {
        title: "Probation review scheduled",
        description: "Book the review before probation ends.",
        owner: "manager",
        dueOffsetDays: 75,
      },
    ],
  },
  {
    name: "Standard offboarding",
    kind: "offboarding",
    items: [
      {
        title: "Resignation acknowledged",
        description: "Acceptance sent, last working day agreed.",
        owner: "hr",
        dueOffsetDays: -30,
      },
      {
        title: "Knowledge transfer plan",
        description: "Owners named for every brand and project.",
        owner: "manager",
        dueOffsetDays: -21,
      },
      {
        title: "Access revoked",
        description: "Email, task tracker, drive, shared passwords.",
        owner: "it",
        dueOffsetDays: 0,
      },
      {
        title: "Assets returned",
        description: "Laptop, phone and anything else the company lent them.",
        owner: "it",
        dueOffsetDays: 0,
      },
      {
        title: "Experience letter",
        description: "Relieving and experience letters issued.",
        owner: "hr",
        dueOffsetDays: 7,
      },
      {
        title: "Final settlement",
        description: "Pending salary, leave encashment, deductions.",
        owner: "finance",
        dueOffsetDays: 30,
      },
    ],
  },
];

async function seedDefaultTemplates(ctx: MutationCtx) {
  let created = 0;
  for (const template of DEFAULT_TEMPLATES) {
    const existing = await ctx.db
      .query("hrChecklistTemplates")
      .withIndex("by_kind", (q) => q.eq("kind", template.kind))
      .first();
    if (existing) continue;
    await ctx.db.insert("hrChecklistTemplates", {
      ...template,
      active: true,
      updatedAt: Date.now(),
    });
    created += 1;
  }
  return created;
}

// -------------------------------------------------------------- helpers

function fullName(e: { user: StaffRow["user"] } | null | undefined) {
  return e ? nameOf(e.user) : "Unknown";
}

/** Everyone on staff, by HR record. Names of people who left come through displayPerson. */
async function peopleMap(ctx: Ctx) {
  const all = await staffLine(ctx);
  return new Map(all.map((e) => [e._id, e]));
}

const GONE = new Set<Doc<"employees">["status"]>(["resigned", "terminated"]);

/** Who does an owner role resolve to for this employee? */
function resolveAssignee(
  owner: Owner,
  employee: StaffRow,
  people: Map<Id<"employees">, StaffRow>,
): Id<"employees"> | undefined {
  const staff = Array.from(people.values()).filter((e) => !GONE.has(e.status));
  const firstHr =
    staff.find((e) => hrmsRoleOf(e.user, false) === "hr") ??
    staff.find((e) => hrmsRoleOf(e.user, false) === "admin");
  const firstAdmin =
    staff.find((e) => hrmsRoleOf(e.user, false) === "admin") ?? firstHr;
  switch (owner) {
    case "employee":
      return employee._id;
    case "manager":
      return employee.managerId ?? firstHr?._id;
    case "hr":
      return firstHr?._id;
    case "it":
    case "finance":
      return firstAdmin?._id;
  }
}

export function dueStatus(dueDate: string | undefined, today: string) {
  if (!dueDate) return "none" as const;
  if (dueDate < today) return "overdue" as const;
  if (dueDate === today) return "today" as const;
  return "upcoming" as const;
}

/**
 * Create a checklist (and its items) for an employee from a template. Plain
 * helper so `hrEmployees.update` and `hrEmployees.markExit` can call it
 * from inside their own mutation. Idempotent per (employee, kind): an open
 * checklist of the same kind is returned instead of duplicated.
 */
export async function startChecklistFor(
  ctx: MutationCtx,
  actor: Viewer | null,
  employeeId: Id<"employees">,
  kind: Kind,
  options: { templateId?: Id<"hrChecklistTemplates">; anchorDate?: string } = {},
): Promise<Id<"hrChecklists">> {
  const people = await peopleMap(ctx);
  const employee = people.get(employeeId);
  if (!employee) throw new Error("Employee not found.");

  const open = await ctx.db
    .query("hrChecklists")
    .withIndex("by_employee", (q) => q.eq("employeeId", employeeId))
    .collect();
  const existing = open.find((c) => c.kind === kind && c.status === "open");
  if (existing) return existing._id;

  let template = options.templateId
    ? await ctx.db.get(options.templateId)
    : null;
  if (!template) {
    const candidates = await ctx.db
      .query("hrChecklistTemplates")
      .withIndex("by_kind", (q) => q.eq("kind", kind))
      .collect();
    template =
      candidates.find(
        (t) => t.active && t.departmentId === employee.departmentId,
      ) ??
      candidates.find((t) => t.active && !t.departmentId) ??
      candidates.find((t) => t.active) ??
      null;
    if (!template) {
      await seedDefaultTemplates(ctx);
      template = await ctx.db
        .query("hrChecklistTemplates")
        .withIndex("by_kind", (q) => q.eq("kind", kind))
        .first();
    }
  }
  if (!template) throw new Error(`No ${kind} template is set up.`);

  const anchorDate =
    options.anchorDate ??
    (kind === "onboarding"
      ? joiningDateOf(employee)
      : (employee.exitDate ?? todayIst()));

  const checklistId = await ctx.db.insert("hrChecklists", {
    employeeId,
    templateId: template._id,
    kind,
    name: template.name,
    anchorDate,
    status: "open",
    createdBy: actor?._id,
    createdAt: Date.now(),
  });

  const assignees = new Set<Id<"employees">>();
  for (let index = 0; index < template.items.length; index++) {
    const item = template.items[index];
    const assigneeId = resolveAssignee(item.owner, employee, people);
    if (assigneeId) assignees.add(assigneeId);
    await ctx.db.insert("hrChecklistItems", {
      checklistId,
      employeeId,
      title: item.title,
      description: item.description,
      owner: item.owner,
      assigneeId,
      dueDate: addDays(anchorDate, item.dueOffsetDays),
      order: index,
      done: false,
    });
  }

  const name = fullName(employee);
  await notifyMany(ctx, Array.from(assignees), {
    kind: "checklist.assigned",
    title: `${kind === "onboarding" ? "Onboarding" : "Offboarding"} steps for ${name}`,
    body: `You own some steps on ${name}'s ${template.name.toLowerCase()} checklist.`,
    href: `/hrms/checklists?id=${checklistId}`,
    actorId: actor?._id,
  });
  await logAudit(ctx, actor, {
    action: "checklist.started",
    entityTable: "hrChecklists",
    entityId: checklistId,
    employeeId,
    summary: `Started ${kind} checklist "${template.name}" for ${name}`,
  });
  return checklistId;
}

async function mayOpenChecklist(
  ctx: Ctx,
  viewer: Viewer,
  checklist: Doc<"hrChecklists">,
) {
  if (await canViewEmployee(ctx, viewer, checklist.employeeId)) return true;
  // Assignees of any step may open the checklist they are part of.
  const items = await ctx.db
    .query("hrChecklistItems")
    .withIndex("by_checklist", (q) => q.eq("checklistId", checklist._id))
    .collect();
  return items.some((i) => i.assigneeId === viewer._id);
}

/** HR, the employee's manager, or the step's assignee may change a step. */
async function requireItemAccess(
  ctx: Ctx,
  viewer: Viewer,
  item: Doc<"hrChecklistItems">,
) {
  if (atLeast(viewer.role, "hr")) return;
  if (item.assigneeId === viewer._id) return;
  if (viewer.role === "manager") {
    const target = await staffOne(ctx, item.employeeId);
    if (target?.managerId === viewer._id) return;
  }
  throw new Error(
    "Only the assignee, their manager or HR can change this step.",
  );
}

async function requireManageAccess(
  ctx: Ctx,
  viewer: Viewer,
  employeeId: Id<"employees">,
) {
  if (atLeast(viewer.role, "hr")) return;
  if (viewer.role === "manager") {
    const target = await staffOne(ctx, employeeId);
    if (target?.managerId === viewer._id) return;
  }
  throw new Error("Only HR or the person's manager can edit this checklist.");
}

/** Flip the checklist to done when every step is, and back to open otherwise. */
async function syncChecklistStatus(
  ctx: MutationCtx,
  actor: Viewer,
  checklistId: Id<"hrChecklists">,
) {
  const checklist = await ctx.db.get(checklistId);
  if (!checklist) return;
  const items = await ctx.db
    .query("hrChecklistItems")
    .withIndex("by_checklist", (q) => q.eq("checklistId", checklistId))
    .collect();
  const allDone = items.length > 0 && items.every((i) => i.done);
  if (allDone && checklist.status === "open") {
    await ctx.db.patch(checklistId, {
      status: "done",
      completedAt: Date.now(),
    });
    const employee = await displayPerson(ctx, await peopleMap(ctx), checklist.employeeId);
    await logAudit(ctx, actor, {
      action: "checklist.completed",
      entityTable: "hrChecklists",
      entityId: checklistId,
      employeeId: checklist.employeeId,
      summary: `Completed ${checklist.kind} checklist for ${employee.name}`,
    });
  } else if (!allDone && checklist.status === "done") {
    await ctx.db.patch(checklistId, { status: "open", completedAt: undefined });
  }
}

async function decorateItems(ctx: Ctx, items: Doc<"hrChecklistItems">[]) {
  const people = await peopleMap(ctx);
  const today = todayIst();
  return await Promise.all(
    items
      .sort((a, b) => a.order - b.order)
      .map(async (item) => {
        const assignee = item.assigneeId
          ? await displayPerson(ctx, people, item.assigneeId)
          : null;
        return {
          ...item,
          assigneeName: assignee?.name ?? null,
          assigneeAvatarUrl: assignee?.avatarUrl ?? null,
          due: item.done ? ("none" as const) : dueStatus(item.dueDate, today),
        };
      }),
  );
}

// ------------------------------------------------------------- templates

export const templates = query({
  args: { kind: v.optional(checklistKindValidator) },
  handler: async (ctx, args) => {
    await requireViewer(ctx);
    const rows = args.kind
      ? await ctx.db
          .query("hrChecklistTemplates")
          .withIndex("by_kind", (q) => q.eq("kind", args.kind!))
          .collect()
      : await ctx.db.query("hrChecklistTemplates").collect();
    const departments = await ctx.db.query("hrDepartments").collect();
    const deptName = new Map(departments.map((d) => [d._id, d.name]));
    return rows
      .map((t) => ({
        ...t,
        departmentName: t.departmentId
          ? (deptName.get(t.departmentId) ?? null)
          : null,
      }))
      .sort(
        (a, b) =>
          Number(b.active) - Number(a.active) ||
          a.kind.localeCompare(b.kind) ||
          a.name.localeCompare(b.name),
      );
  },
});

export const seedDefaults = mutation({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireRole(ctx, "hr");
    const created = await seedDefaultTemplates(ctx);
    if (created > 0) {
      await logAudit(ctx, viewer, {
        action: "checklistTemplate.seeded",
        entityTable: "hrChecklistTemplates",
        entityId: "defaults",
        summary: `Seeded ${created} default checklist template${created === 1 ? "" : "s"}`,
      });
    }
    return { created };
  },
});

export const createTemplate = mutation({
  args: {
    name: v.string(),
    kind: checklistKindValidator,
    departmentId: v.optional(v.id("hrDepartments")),
    items: v.array(templateItemValidator),
  },
  handler: async (ctx, args) => {
    const viewer = await requireRole(ctx, "hr");
    const name = args.name.trim();
    if (!name) throw new Error("Give the template a name.");
    const id = await ctx.db.insert("hrChecklistTemplates", {
      name,
      kind: args.kind,
      departmentId: args.departmentId,
      items: args.items,
      active: true,
      updatedAt: Date.now(),
    });
    await logAudit(ctx, viewer, {
      action: "checklistTemplate.created",
      entityTable: "hrChecklistTemplates",
      entityId: id,
      summary: `Created ${args.kind} template "${name}" (${args.items.length} steps)`,
    });
    return id;
  },
});

export const updateTemplate = mutation({
  args: {
    templateId: v.id("hrChecklistTemplates"),
    patch: v.object({
      name: v.optional(v.string()),
      departmentId: v.optional(v.union(v.id("hrDepartments"), v.null())),
      items: v.optional(v.array(templateItemValidator)),
      active: v.optional(v.boolean()),
    }),
  },
  handler: async (ctx, args) => {
    const viewer = await requireRole(ctx, "hr");
    const template = await ctx.db.get(args.templateId);
    if (!template) throw new Error("Template not found.");
    const patch: Partial<Doc<"hrChecklistTemplates">> = { updatedAt: Date.now() };
    if (args.patch.name !== undefined) patch.name = args.patch.name.trim();
    if (args.patch.items !== undefined) patch.items = args.patch.items;
    if (args.patch.active !== undefined) patch.active = args.patch.active;
    if (args.patch.departmentId !== undefined)
      patch.departmentId = args.patch.departmentId ?? undefined;
    await ctx.db.patch(args.templateId, patch);
    await logAudit(ctx, viewer, {
      action: "checklistTemplate.updated",
      entityTable: "hrChecklistTemplates",
      entityId: args.templateId,
      summary: `Updated template "${patch.name ?? template.name}"`,
      before: { items: template.items.length, active: template.active },
      after: {
        items: (patch.items ?? template.items).length,
        active: patch.active ?? template.active,
      },
    });
  },
});

export const removeTemplate = mutation({
  args: { templateId: v.id("hrChecklistTemplates") },
  handler: async (ctx, args) => {
    const viewer = await requireRole(ctx, "hr");
    const template = await ctx.db.get(args.templateId);
    if (!template) return;
    await ctx.db.delete(args.templateId);
    await logAudit(ctx, viewer, {
      action: "checklistTemplate.deleted",
      entityTable: "hrChecklistTemplates",
      entityId: args.templateId,
      summary: `Deleted template "${template.name}"`,
      before: {
        name: template.name,
        kind: template.kind,
        items: template.items,
      },
    });
  },
});

// ------------------------------------------------------------ checklists

export const startFor = mutation({
  args: {
    employeeId: v.id("employees"),
    kind: checklistKindValidator,
    templateId: v.optional(v.id("hrChecklistTemplates")),
    anchorDate: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const viewer = await requireRole(ctx, "hr");
    return await startChecklistFor(ctx, viewer, args.employeeId, args.kind, {
      templateId: args.templateId,
      anchorDate: args.anchorDate,
    });
  },
});

/** Checklists the viewer can see: HR all, managers their reports, everyone themselves. */
export const listOpen = query({
  args: { includeDone: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const scope = await visibleEmployeeIds(ctx, viewer);
    const rows = args.includeDone
      ? await ctx.db.query("hrChecklists").collect()
      : await ctx.db
          .query("hrChecklists")
          .withIndex("by_status", (q) => q.eq("status", "open"))
          .collect();
    const visible =
      scope === "all" ? rows : rows.filter((c) => scope.includes(c.employeeId));

    const people = await peopleMap(ctx);
    const today = todayIst();
    const out = [];
    for (const checklist of visible) {
      const items = await ctx.db
        .query("hrChecklistItems")
        .withIndex("by_checklist", (q) => q.eq("checklistId", checklist._id))
        .collect();
      const employee = await displayPerson(ctx, people, checklist.employeeId);
      const done = items.filter((i) => i.done).length;
      const overdue = items.filter(
        (i) => !i.done && i.dueDate && i.dueDate < today,
      ).length;
      const mine = items.filter(
        (i) => !i.done && i.assigneeId === viewer._id,
      ).length;
      out.push({
        ...checklist,
        employeeName: employee.name,
        employeeAvatarUrl: employee.avatarUrl,
        designation: people.get(checklist.employeeId)?.user.designation ?? "",
        total: items.length,
        done,
        overdue,
        mine,
      });
    }
    return out.sort(
      (a, b) =>
        Number(a.status === "done") - Number(b.status === "done") ||
        b.overdue - a.overdue ||
        a.anchorDate.localeCompare(b.anchorDate),
    );
  },
});

export const get = query({
  args: { checklistId: v.id("hrChecklists") },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const checklist = await ctx.db.get(args.checklistId);
    // Gone, or not theirs to open (an old link, a step moved to someone
    // else): null, which the page shows as not found instead of failing.
    if (!checklist || !(await mayOpenChecklist(ctx, viewer, checklist))) return null;
    const people = await peopleMap(ctx);
    const employee = people.get(checklist.employeeId);
    const person = await displayPerson(ctx, people, checklist.employeeId);
    const items = await ctx.db
      .query("hrChecklistItems")
      .withIndex("by_checklist", (q) => q.eq("checklistId", checklist._id))
      .collect();
    let canManage = atLeast(viewer.role, "hr");
    if (!canManage && viewer.role === "manager") {
      canManage = employee?.managerId === viewer._id;
    }
    return {
      ...checklist,
      employeeName: person.name,
      employeeAvatarUrl: person.avatarUrl,
      designation: employee?.user.designation ?? "",
      canManage,
      items: await decorateItems(ctx, items),
    };
  },
});

export const forEmployee = query({
  args: { employeeId: v.id("employees") },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    await requireCanViewEmployee(ctx, viewer, args.employeeId);
    const checklists = await ctx.db
      .query("hrChecklists")
      .withIndex("by_employee", (q) => q.eq("employeeId", args.employeeId))
      .collect();
    const out = [];
    for (const checklist of checklists) {
      const items = await ctx.db
        .query("hrChecklistItems")
        .withIndex("by_checklist", (q) => q.eq("checklistId", checklist._id))
        .collect();
      out.push({ ...checklist, items: await decorateItems(ctx, items) });
    }
    return out.sort((a, b) => b.createdAt - a.createdAt);
  },
});

/** Steps assigned to the viewer that are still open. */
export const myOpenItems = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireViewer(ctx);
    const items = await ctx.db
      .query("hrChecklistItems")
      .withIndex("by_assignee_open", (q) =>
        q.eq("assigneeId", viewer._id).eq("done", false),
      )
      .collect();
    const people = await peopleMap(ctx);
    const today = todayIst();
    const out = [];
    for (const item of items) {
      const checklist = await ctx.db.get(item.checklistId);
      if (!checklist || checklist.status !== "open") continue;
      const employee = await displayPerson(ctx, people, item.employeeId);
      out.push({
        _id: item._id,
        checklistId: item.checklistId,
        title: item.title,
        description: item.description ?? null,
        owner: item.owner,
        dueDate: item.dueDate ?? null,
        due: dueStatus(item.dueDate, today),
        kind: checklist.kind,
        checklistName: checklist.name,
        employeeId: item.employeeId,
        employeeName: employee.name,
        href: `/hrms/checklists?id=${item.checklistId}`,
      });
    }
    const rank = { overdue: 0, today: 1, upcoming: 2, none: 3 } as const;
    return out.sort(
      (a, b) =>
        rank[a.due] - rank[b.due] ||
        (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999"),
    );
  },
});

export const toggleItem = mutation({
  args: { itemId: v.id("hrChecklistItems"), done: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const item = await ctx.db.get(args.itemId);
    if (!item) throw new Error("Step not found.");
    await requireItemAccess(ctx, viewer, item);
    const done = args.done ?? !item.done;
    if (done === item.done) return;
    await ctx.db.patch(args.itemId, {
      done,
      doneBy: done ? viewer._id : undefined,
      doneAt: done ? Date.now() : undefined,
    });
    const employee = await displayPerson(ctx, await peopleMap(ctx), item.employeeId);
    await logAudit(ctx, viewer, {
      action: done ? "checklistItem.done" : "checklistItem.reopened",
      entityTable: "hrChecklistItems",
      entityId: args.itemId,
      employeeId: item.employeeId,
      summary: `${done ? "Ticked" : "Reopened"} "${item.title}" for ${employee.name}`,
    });
    await syncChecklistStatus(ctx, viewer, item.checklistId);
  },
});

export const reassignItem = mutation({
  args: {
    itemId: v.id("hrChecklistItems"),
    assigneeId: v.optional(v.id("employees")),
  },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const item = await ctx.db.get(args.itemId);
    if (!item) throw new Error("Step not found.");
    await requireManageAccess(ctx, viewer, item.employeeId);
    if (item.assigneeId === args.assigneeId) return;
    await ctx.db.patch(args.itemId, { assigneeId: args.assigneeId });
    const people = await peopleMap(ctx);
    const employee = await displayPerson(ctx, people, item.employeeId);
    const before = item.assigneeId ? await displayPerson(ctx, people, item.assigneeId) : null;
    const after = args.assigneeId ? await displayPerson(ctx, people, args.assigneeId) : null;
    if (args.assigneeId) {
      await notify(ctx, {
        recipientId: args.assigneeId,
        kind: "checklist.assigned",
        title: `You now own "${item.title}"`,
        body: `${employee.name}'s checklist${item.dueDate ? ` · due ${item.dueDate}` : ""}`,
        href: `/hrms/checklists?id=${item.checklistId}`,
        actorId: viewer._id,
      });
    }
    await logAudit(ctx, viewer, {
      action: "checklistItem.reassigned",
      entityTable: "hrChecklistItems",
      entityId: args.itemId,
      employeeId: item.employeeId,
      summary: `Reassigned "${item.title}" from ${before ? before.name : "nobody"} to ${after ? after.name : "nobody"}`,
      before: { assigneeId: item.assigneeId },
      after: { assigneeId: args.assigneeId },
    });
  },
});

export const setDue = mutation({
  args: { itemId: v.id("hrChecklistItems"), dueDate: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const item = await ctx.db.get(args.itemId);
    if (!item) throw new Error("Step not found.");
    await requireItemAccess(ctx, viewer, item);
    await ctx.db.patch(args.itemId, { dueDate: args.dueDate });
    await logAudit(ctx, viewer, {
      action: "checklistItem.due",
      entityTable: "hrChecklistItems",
      entityId: args.itemId,
      employeeId: item.employeeId,
      summary: `Moved "${item.title}" due date to ${args.dueDate ?? "none"}`,
      before: { dueDate: item.dueDate },
      after: { dueDate: args.dueDate },
    });
  },
});

export const addItem = mutation({
  args: {
    checklistId: v.id("hrChecklists"),
    title: v.string(),
    description: v.optional(v.string()),
    owner: checklistOwnerValidator,
    assigneeId: v.optional(v.id("employees")),
    dueDate: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const checklist = await ctx.db.get(args.checklistId);
    if (!checklist) throw new Error("Checklist not found.");
    await requireManageAccess(ctx, viewer, checklist.employeeId);
    const title = args.title.trim();
    if (!title) throw new Error("Give the step a title.");
    const items = await ctx.db
      .query("hrChecklistItems")
      .withIndex("by_checklist", (q) => q.eq("checklistId", args.checklistId))
      .collect();
    const people = await peopleMap(ctx);
    const employee = people.get(checklist.employeeId);
    const assigneeId =
      args.assigneeId ??
      (employee ? resolveAssignee(args.owner, employee, people) : undefined);
    const id = await ctx.db.insert("hrChecklistItems", {
      checklistId: args.checklistId,
      employeeId: checklist.employeeId,
      title,
      description: args.description,
      owner: args.owner,
      assigneeId,
      dueDate: args.dueDate,
      order: items.length ? Math.max(...items.map((i) => i.order)) + 1 : 0,
      done: false,
    });
    if (assigneeId) {
      await notify(ctx, {
        recipientId: assigneeId,
        kind: "checklist.assigned",
        title: `New step: "${title}"`,
        body: `${(await displayPerson(ctx, people, checklist.employeeId)).name}'s ${checklist.kind} checklist`,
        href: `/hrms/checklists?id=${args.checklistId}`,
        actorId: viewer._id,
      });
    }
    // A done checklist gains an open step, so it reopens.
    await syncChecklistStatus(ctx, viewer, args.checklistId);
    return id;
  },
});

export const removeItem = mutation({
  args: { itemId: v.id("hrChecklistItems") },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const item = await ctx.db.get(args.itemId);
    if (!item) return;
    await requireManageAccess(ctx, viewer, item.employeeId);
    await ctx.db.delete(args.itemId);
    await logAudit(ctx, viewer, {
      action: "checklistItem.removed",
      entityTable: "hrChecklistItems",
      entityId: args.itemId,
      employeeId: item.employeeId,
      summary: `Removed step "${item.title}"`,
      before: { title: item.title, owner: item.owner, dueDate: item.dueDate },
    });
    await syncChecklistStatus(ctx, viewer, item.checklistId);
  },
});

/** Close a checklist by hand, ticking whatever is left. `reopen` undoes it. */
export const complete = mutation({
  args: { checklistId: v.id("hrChecklists") },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const checklist = await ctx.db.get(args.checklistId);
    if (!checklist) throw new Error("Checklist not found.");
    await requireManageAccess(ctx, viewer, checklist.employeeId);
    const items = await ctx.db
      .query("hrChecklistItems")
      .withIndex("by_checklist", (q) => q.eq("checklistId", args.checklistId))
      .collect();
    const skipped: Id<"hrChecklistItems">[] = [];
    for (const item of items) {
      if (item.done) continue;
      skipped.push(item._id);
      await ctx.db.patch(item._id, {
        done: true,
        doneBy: viewer._id,
        doneAt: Date.now(),
      });
    }
    await ctx.db.patch(args.checklistId, {
      status: "done",
      completedAt: Date.now(),
    });
    const employee = await displayPerson(ctx, await peopleMap(ctx), checklist.employeeId);
    await logAudit(ctx, viewer, {
      action: "checklist.completed",
      entityTable: "hrChecklists",
      entityId: args.checklistId,
      employeeId: checklist.employeeId,
      summary: `Closed ${checklist.kind} checklist for ${employee.name}${skipped.length ? ` (${skipped.length} steps ticked on close)` : ""}`,
    });
    return { ticked: skipped };
  },
});

export const reopen = mutation({
  args: {
    checklistId: v.id("hrChecklists"),
    /** Steps to untick again: what `complete` returned. */
    untick: v.optional(v.array(v.id("hrChecklistItems"))),
  },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const checklist = await ctx.db.get(args.checklistId);
    if (!checklist) throw new Error("Checklist not found.");
    await requireManageAccess(ctx, viewer, checklist.employeeId);
    for (const itemId of args.untick ?? []) {
      const item = await ctx.db.get(itemId);
      if (item && item.checklistId === args.checklistId) {
        await ctx.db.patch(itemId, {
          done: false,
          doneBy: undefined,
          doneAt: undefined,
        });
      }
    }
    await ctx.db.patch(args.checklistId, {
      status: "open",
      completedAt: undefined,
    });
    await logAudit(ctx, viewer, {
      action: "checklist.reopened",
      entityTable: "hrChecklists",
      entityId: args.checklistId,
      employeeId: checklist.employeeId,
      summary: `Reopened ${checklist.kind} checklist`,
    });
  },
});

export const remove = mutation({
  args: { checklistId: v.id("hrChecklists") },
  handler: async (ctx, args) => {
    const viewer = await requireRole(ctx, "hr");
    const checklist = await ctx.db.get(args.checklistId);
    if (!checklist) return;
    const items = await ctx.db
      .query("hrChecklistItems")
      .withIndex("by_checklist", (q) => q.eq("checklistId", args.checklistId))
      .collect();
    for (const item of items) await ctx.db.delete(item._id);
    await ctx.db.delete(args.checklistId);
    const employee = await displayPerson(ctx, await peopleMap(ctx), checklist.employeeId);
    await logAudit(ctx, viewer, {
      action: "checklist.deleted",
      entityTable: "hrChecklists",
      entityId: args.checklistId,
      employeeId: checklist.employeeId,
      summary: `Deleted ${checklist.kind} checklist for ${employee.name} (${items.length} steps)`,
    });
  },
});
