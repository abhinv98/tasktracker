import type { ChangePatch } from "./lib/hrCatalogs";
import { FIELD_LABEL, SELF_SERVICE_FIELDS, SelfServiceField } from "./lib/hrCatalogs";
import { v } from "convex/values";
import { mutation, query, MutationCtx, QueryCtx } from "./_generated/server";
import { Doc, Id } from "./_generated/dataModel";
import {
  diffFields,
  displayPerson,
  logAudit,
  requireRole,
  requireViewer,
  staffLine,
  staffOne,
  type StaffRow,
  type Viewer,
} from "./lib/hrms";
import { atLeast, maySetManager } from "./lib/hrmsRole";
import { hrRecipients, notify, notifyMany } from "./lib/hrNotify";

/**
 * Self-service change requests. An employee edits a handful of their own
 * fields from /hrms/me; the edit is parked here as a `patch` until HR
 * approves it, at which point it is applied to the `employees` row. Somebody
 * else always decides, also when the requester is HR.
 *
 * One pending request per person: a second edit merges into the open one so
 * HR sees a single before/after table rather than a stack of partial ones.
 */

/** The only employee fields a person may change about themselves this way. */
const patchValidator = v.object({
  phone: v.optional(v.string()),
  address: v.optional(v.string()),
  emergencyContactName: v.optional(v.string()),
  emergencyContactPhone: v.optional(v.string()),
  bankName: v.optional(v.string()),
  bankAccountNumber: v.optional(v.string()),
  ifscCode: v.optional(v.string()),
  panNumber: v.optional(v.string()),
});

const UNDO_WINDOW_MS = 15 * 60_000;

function isSelfServiceField(key: string): key is SelfServiceField {
  return (SELF_SERVICE_FIELDS as readonly string[]).includes(key);
}

/** Keep only allowed keys, trim values, and treat "" as "clear this field". */
function sanitize(patch: Record<string, unknown>): ChangePatch {
  const out: ChangePatch = {};
  for (const [key, value] of Object.entries(patch)) {
    if (!isSelfServiceField(key)) continue;
    if (value === undefined || value === null) continue;
    out[key] = String(value).trim();
  }
  return out;
}

/** Current values of the patched fields, so a diff can be shown. */
function snapshot(employee: Doc<"employees">, patch: ChangePatch) {
  const before: ChangePatch = {};
  for (const key of Object.keys(patch) as SelfServiceField[]) {
    before[key] = employee[key] ?? "";
  }
  return before;
}

async function pendingFor(
  ctx: QueryCtx | MutationCtx,
  employeeId: Id<"employees">,
) {
  const rows = await ctx.db
    .query("hrChangeRequests")
    .withIndex("by_employee", (q) => q.eq("employeeId", employeeId))
    .order("desc")
    .collect();
  return rows.find((r) => r.status === "pending") ?? null;
}

/** Everyone on staff, by HR record: read once per query and handed to decorate. */
async function staffMap(ctx: QueryCtx | MutationCtx) {
  return new Map<Id<"employees">, StaffRow>(
    (await staffLine(ctx)).map((e) => [e._id, e]),
  );
}

async function decorate(
  ctx: QueryCtx | MutationCtx,
  request: Doc<"hrChangeRequests">,
  staff: Map<Id<"employees">, StaffRow>,
) {
  const employee = staff.get(request.employeeId);
  const person = await displayPerson(ctx, staff, request.employeeId);
  const decider = request.decidedBy
    ? await displayPerson(ctx, staff, request.decidedBy)
    : null;
  const patch = request.patch as ChangePatch;
  const fields = (Object.keys(patch) as SelfServiceField[]).filter(
    isSelfServiceField,
  );
  // Pending requests diff against the live row; decided ones against the
  // snapshot taken at decision time so history stays truthful.
  const before: ChangePatch =
    request.status === "pending" && employee
      ? snapshot(employee, patch)
      : ((request.before as ChangePatch | undefined) ?? {});
  return {
    _id: request._id,
    employeeId: request.employeeId,
    employeeName: person.name,
    employeeAvatarUrl: person.avatarUrl,
    designation: employee?.user.designation ?? "",
    status: request.status,
    reason: request.reason ?? null,
    createdAt: request.createdAt,
    decidedAt: request.decidedAt ?? null,
    decidedByName: decider ? decider.name : null,
    decisionNote: request.decisionNote ?? null,
    fields: fields.map((key) => ({
      key,
      label: FIELD_LABEL[key],
      before: before[key] ?? "",
      after: patch[key] ?? "",
    })),
    undoUntil:
      request.decidedAt &&
      request.status !== "pending" &&
      request.status !== "cancelled"
        ? request.decidedAt + UNDO_WINDOW_MS
        : null,
  };
}

export type DecoratedChangeRequest = Awaited<ReturnType<typeof decorate>>;

// ------------------------------------------------------------------ queries

/** The viewer's own requests, newest first. `pending` is the open one, if any. */
export const mine = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireViewer(ctx);
    const rows = await ctx.db
      .query("hrChangeRequests")
      .withIndex("by_employee", (q) => q.eq("employeeId", viewer._id))
      .order("desc")
      .take(50);
    const staff = await staffMap(ctx);
    const items = await Promise.all(rows.map((r) => decorate(ctx, r, staff)));
    return {
      pending: items.find((r) => r.status === "pending") ?? null,
      history: items.filter((r) => r.status !== "pending"),
    };
  },
});

/** Everything waiting on HR, oldest first. Not the viewer's own, and not from someone who left: neither can be decided here. */
export const pending = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireRole(ctx, "hr");
    const staff = await staffMap(ctx);
    const rows = (
      await ctx.db
        .query("hrChangeRequests")
        .withIndex("by_status", (q) => q.eq("status", "pending"))
        .collect()
    ).filter((r) => r.employeeId !== viewer._id && staff.has(r.employeeId));
    rows.sort((a, b) => a.createdAt - b.createdAt);
    return Promise.all(rows.map((r) => decorate(ctx, r, staff)));
  },
});

/** One request with its diff, for the inbox's expanded row. */
export const get = query({
  args: { requestId: v.id("hrChangeRequests") },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const request = await ctx.db.get(args.requestId);
    if (!request) return null;
    if (request.employeeId !== viewer._id && !atLeast(viewer.role, "hr")) {
      throw new Error("You do not have access to this request.");
    }
    return decorate(ctx, request, await staffMap(ctx));
  },
});

// ---------------------------------------------------------------- mutations

export const create = mutation({
  args: { patch: patchValidator, reason: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const wanted = sanitize(args.patch);

    // Only keep fields whose value actually differs from what is on file.
    const current = Object.fromEntries(
      SELF_SERVICE_FIELDS.map((k) => [k, viewer[k] ?? ""]),
    ) as Record<SelfServiceField, string>;
    const { changed } = diffFields(current, wanted);
    const patch: ChangePatch = {};
    for (const key of changed) patch[key] = wanted[key];

    const existing = await pendingFor(ctx, viewer._id);
    const reason = args.reason?.trim() || undefined;

    if (existing) {
      // Merge into the open request. Fields that now match the row again
      // drop out so the diff never shows a no-op line.
      const merged: ChangePatch = {
        ...(existing.patch as ChangePatch),
        ...patch,
      };
      for (const key of Object.keys(wanted) as SelfServiceField[]) {
        if (!changed.includes(key)) delete merged[key];
      }
      if (Object.keys(merged).length === 0) {
        await ctx.db.patch(existing._id, { status: "cancelled" });
        await logAudit(ctx, viewer, {
          action: "change_request.cancel",
          entityTable: "hrChangeRequests",
          entityId: existing._id,
          employeeId: viewer._id,
          summary: "Withdrew a profile change request (nothing left to change)",
        });
        return { requestId: existing._id, status: "cancelled" as const };
      }
      await ctx.db.patch(existing._id, {
        patch: merged,
        reason: reason ?? existing.reason,
        createdAt: Date.now(),
      });
      await logAudit(ctx, viewer, {
        action: "change_request.update",
        entityTable: "hrChangeRequests",
        entityId: existing._id,
        employeeId: viewer._id,
        summary: `Updated a pending profile change (${labels(merged)})`,
        after: merged,
      });
      return { requestId: existing._id, status: "pending" as const };
    }

    if (changed.length === 0) {
      throw new Error("Nothing has changed.");
    }

    const requestId = await ctx.db.insert("hrChangeRequests", {
      employeeId: viewer._id,
      patch,
      reason,
      status: "pending",
      createdAt: Date.now(),
    });
    await logAudit(ctx, viewer, {
      action: "change_request.create",
      entityTable: "hrChangeRequests",
      entityId: requestId,
      employeeId: viewer._id,
      summary: `Requested a profile change (${labels(patch)})`,
      after: patch,
    });
    await notifyMany(ctx, await hrRecipients(ctx), {
      kind: "change_request.submitted",
      title: `${viewer.name} wants to update ${labels(patch)}`,
      body: reason,
      href: "/hrms/people?view=requests",
      actorId: viewer._id,
    });
    return { requestId, status: "pending" as const };
  },
});

export const cancel = mutation({
  args: { requestId: v.id("hrChangeRequests") },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const request = await ctx.db.get(args.requestId);
    if (!request) throw new Error("Request not found.");
    if (request.employeeId !== viewer._id && !atLeast(viewer.role, "hr")) {
      throw new Error("Only the requester or HR can cancel this.");
    }
    if (request.status !== "pending") {
      throw new Error("Only a pending request can be cancelled.");
    }
    await ctx.db.patch(args.requestId, { status: "cancelled" });
    await logAudit(ctx, viewer, {
      action: "change_request.cancel",
      entityTable: "hrChangeRequests",
      entityId: args.requestId,
      employeeId: request.employeeId,
      summary: "Withdrew a profile change request",
    });
  },
});

/**
 * Shared decision path. Exported so an inbox can dispatch here without
 * the frontend needing to know which module owns change requests.
 */
export async function decideChangeRequest(
  ctx: MutationCtx,
  viewer: Viewer,
  requestId: Id<"hrChangeRequests">,
  approve: boolean,
  note?: string,
) {
  if (!atLeast(viewer.role, "hr")) {
    throw new Error("Only HR can decide profile changes.");
  }
  const request = await ctx.db.get(requestId);
  if (!request) throw new Error("Request not found.");
  if (request.status !== "pending") {
    throw new Error("This request has already been decided.");
  }
  if (request.employeeId === viewer._id) {
    throw new Error("You cannot approve changes to your own profile.");
  }
  const employee = await staffOne(ctx, request.employeeId);
  if (!employee) throw new Error("That employee no longer exists.");
  if (!maySetManager(viewer.role, employee.user)) {
    throw new Error("Only a super admin can change a super admin's record.");
  }

  const patch = sanitize(request.patch as Record<string, unknown>);
  const before = snapshot(employee, patch);
  const decisionNote = note?.trim() || undefined;

  await ctx.db.patch(requestId, {
    status: approve ? "approved" : "rejected",
    before,
    decidedBy: viewer._id,
    decidedAt: Date.now(),
    decisionNote,
  });

  if (approve) {
    // "" means clear the field; Convex needs `undefined` to unset it.
    const applied = Object.fromEntries(
      Object.entries(patch).map(([k, val]) => [
        k,
        val === "" ? undefined : val,
      ]),
    ) as Partial<Doc<"employees">>;
    await ctx.db.patch(request.employeeId, applied);
  }

  await logAudit(ctx, viewer, {
    action: approve ? "change_request.approve" : "change_request.reject",
    entityTable: "hrChangeRequests",
    entityId: requestId,
    employeeId: request.employeeId,
    summary: approve
      ? `Approved a profile change (${labels(patch)})`
      : `Rejected a profile change (${labels(patch)})${decisionNote ? `: ${decisionNote}` : ""}`,
    before: approve ? before : undefined,
    after: approve ? patch : undefined,
  });

  await notify(ctx, {
    recipientId: request.employeeId,
    kind: "change_request.decided",
    title: approve
      ? `Your ${labels(patch)} update was approved`
      : `Your ${labels(patch)} update was not approved`,
    body: decisionNote,
    href: "/hrms/me",
    actorId: viewer._id,
  });
}

export const decide = mutation({
  args: {
    requestId: v.id("hrChangeRequests"),
    approve: v.boolean(),
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    await decideChangeRequest(
      ctx,
      viewer,
      args.requestId,
      args.approve,
      args.note,
    );
  },
});

/** Reopen a decision within fifteen minutes, restoring the old values if it was applied. */
export const undoDecision = mutation({
  args: { requestId: v.id("hrChangeRequests") },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const request = await ctx.db.get(args.requestId);
    if (!request) throw new Error("Request not found.");
    if (request.status !== "approved" && request.status !== "rejected") {
      throw new Error("Only a decided request can be undone.");
    }
    if (request.employeeId === viewer._id) {
      throw new Error("Someone else has to undo a decision on your own request.");
    }
    const mine = request.decidedBy === viewer._id;
    if (!mine && !atLeast(viewer.role, "hr")) {
      throw new Error("Only the decider or HR can undo this.");
    }
    if (!request.decidedAt || Date.now() - request.decidedAt > UNDO_WINDOW_MS) {
      throw new Error("The undo window has passed.");
    }
    const employee = await staffOne(ctx, request.employeeId);
    if (employee && atLeast(viewer.role, "hr") && !maySetManager(viewer.role, employee.user)) {
      throw new Error("Only a super admin can change a super admin's record.");
    }

    if (request.status === "approved") {
      const before = (request.before as ChangePatch | undefined) ?? {};
      const restored = Object.fromEntries(
        Object.entries(before).map(([k, val]) => [
          k,
          val === "" ? undefined : val,
        ]),
      ) as Partial<Doc<"employees">>;
      if (Object.keys(restored).length > 0) {
        await ctx.db.patch(request.employeeId, restored);
      }
    }

    await ctx.db.patch(args.requestId, {
      status: "pending",
      before: undefined,
      decidedBy: undefined,
      decidedAt: undefined,
      decisionNote: undefined,
    });
    await logAudit(ctx, viewer, {
      action: "change_request.undo",
      entityTable: "hrChangeRequests",
      entityId: args.requestId,
      employeeId: request.employeeId,
      summary: `Undid the ${request.status === "approved" ? "approval" : "rejection"} of a profile change`,
    });
  },
});

function labels(patch: ChangePatch) {
  const keys = Object.keys(patch) as SelfServiceField[];
  return keys
    .map((k) => FIELD_LABEL[k] ?? k)
    .join(", ")
    .toLowerCase();
}

export { FIELD_LABEL, SELF_SERVICE_FIELDS } from "./lib/hrCatalogs";
export type { SelfServiceField, ChangePatch } from "./lib/hrCatalogs";
