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
  type StaffRow,
  type Viewer,
} from "./lib/hrms";
import { atLeast } from "./lib/hrmsRole";
import { hrRecipients, notify, notifyMany } from "./lib/hrNotify";
import { addDays, indiaDate } from "./lib/hrDates";
import { documentKindValidator } from "./lib/hrValidators";

// Employee documents only. Candidate files, resumes and letter templates are
// not brought across. Files stay in Convex storage.

type DocumentKind = Doc<"hrDocuments">["kind"];

/** Kinds an employee may add to their own vault without HR. */
const SELF_SERVICE_KINDS: DocumentKind[] = [
  "id_proof",
  "address_proof",
  "certificate",
  "other",
];

const EXPIRY_WINDOW_DAYS = 30;

/** Everyone on staff, by HR record. Names of people who left come through displayPerson. */
async function staffMap(ctx: QueryCtx | MutationCtx) {
  return new Map<Id<"employees">, StaffRow>(
    (await staffLine(ctx)).map((e) => [e._id, e]),
  );
}

/** Expiry is by India's date, like the rest of HRMS. */
function todayKey() {
  return indiaDate();
}

/** A person's documents are for HR and that person only, not their reporting manager. */
function requireMayOpen(viewer: Viewer, employeeId: Id<"employees">) {
  if (!atLeast(viewer.role, "hr") && viewer._id !== employeeId) {
    throw new Error("Only HR and the person themselves can see these documents.");
  }
}

// ---------------------------------------------------------------- uploads

/** Short-lived URL the browser POSTs the file to. Any signed-in person. */
export const generateUploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    await requireViewer(ctx);
    return await ctx.storage.generateUploadUrl();
  },
});

/**
 * Who may add which kinds to whose vault:
 * - HR/admin: any kind, for anyone.
 * - Everyone: SELF_SERVICE_KINDS on their own profile.
 */
function assertCanAttach(
  viewer: Viewer,
  target: { employeeId: Id<"employees"> },
  kind: DocumentKind,
) {
  if (atLeast(viewer.role, "hr")) return;
  if (target.employeeId === viewer._id) {
    if (SELF_SERVICE_KINDS.includes(kind)) return;
    throw new Error(
      "You can add ID proofs, address proofs and certificates to your own vault. HR adds letters and contracts.",
    );
  }
  throw new Error("You cannot add documents to another person's vault.");
}

export const attach = mutation({
  args: {
    storageId: v.id("_storage"),
    name: v.string(),
    kind: documentKindValidator,
    mimeType: v.string(),
    size: v.number(),
    employeeId: v.id("employees"),
    note: v.optional(v.string()),
    expiresOn: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    assertCanAttach(viewer, args, args.kind);

    const name = args.name.trim();
    if (!name) throw new Error("Give the document a name.");
    // A file goes in one vault once: filing someone else's file again would
    // let its new owner read it, or delete it from under the original.
    const filed = await ctx.db
      .query("hrDocuments")
      .withIndex("by_storage", (q) => q.eq("storageId", args.storageId))
      .first();
    if (filed) throw new Error("That file is already filed. Upload it again.");

    // Someone who left is out of the line, and HR still files their letters
    // (the experience letter comes after the last day). Anyone else reaches
    // here only for themselves, and they are on staff.
    const staff = await staffMap(ctx);
    const target = await displayPerson(ctx, staff, args.employeeId);

    const id = await ctx.db.insert("hrDocuments", {
      storageId: args.storageId,
      name,
      kind: args.kind,
      mimeType: args.mimeType,
      size: args.size,
      employeeId: args.employeeId,
      note: args.note?.trim() || undefined,
      expiresOn: args.expiresOn || undefined,
      uploadedBy: viewer._id,
      createdAt: Date.now(),
    });

    await logAudit(ctx, viewer, {
      action: "document.attached",
      entityTable: "hrDocuments",
      entityId: id,
      employeeId: args.employeeId,
      summary: `Added ${labelForKind(args.kind).toLowerCase()} "${name}" for ${target.name}`,
      after: { kind: args.kind, size: args.size, expiresOn: args.expiresOn },
    });

    const kindLabel = labelForKind(args.kind).toLowerCase();
    // `notify` never tells someone about their own action, so both calls
    // are safe when the uploader is the employee or is in HR.
    await notify(ctx, {
      recipientId: args.employeeId,
      kind: "document.added",
      title: `${viewer.name} added a ${kindLabel} to your documents`,
      body: name,
      href: "/hrms/me?tab=documents",
      actorId: viewer._id,
    });
    await notifyMany(ctx, await hrRecipients(ctx), {
      kind: "document.added",
      title: `${viewer.name} added a ${kindLabel} for ${target.name}`,
      body: name,
      href: `/hrms/people/${args.employeeId}`,
      actorId: viewer._id,
    });

    return id;
  },
});

// ---------------------------------------------------------------- reading

function expiryState(expiresOn: string | undefined, today: string) {
  if (!expiresOn) return "none" as const;
  if (expiresOn < today) return "expired" as const;
  if (expiresOn <= addDays(today, EXPIRY_WINDOW_DAYS)) return "soon" as const;
  return "ok" as const;
}

async function decorateDocument(
  ctx: QueryCtx,
  doc: Doc<"hrDocuments">,
  staff: Map<Id<"employees">, StaffRow>,
) {
  const [url, uploader] = await Promise.all([
    ctx.storage.getUrl(doc.storageId),
    displayPerson(ctx, staff, doc.uploadedBy),
  ]);
  return {
    ...doc,
    url,
    uploadedByName: uploader.name,
    expiry: expiryState(doc.expiresOn, todayKey()),
  };
}

export type DecoratedDocument = Awaited<ReturnType<typeof decorateDocument>>;

export const listForEmployee = query({
  args: { employeeId: v.id("employees") },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    requireMayOpen(viewer, args.employeeId);
    const docs = await ctx.db
      .query("hrDocuments")
      .withIndex("by_employee", (q) => q.eq("employeeId", args.employeeId))
      .order("desc")
      .collect();
    const staff = await staffMap(ctx);
    return await Promise.all(docs.map((d) => decorateDocument(ctx, d, staff)));
  },
});

/** Everything the viewer may see that expires within the window (or already has). */
export const expiringSoon = query({
  args: {},
  handler: async (ctx) => {
    await requireRole(ctx, "hr");
    const today = todayKey();
    const docs = await ctx.db
      .query("hrDocuments")
      .withIndex("by_expiry", (q) =>
        q
          .gte("expiresOn", "0000")
          .lte("expiresOn", addDays(today, EXPIRY_WINDOW_DAYS)),
      )
      .collect();
    const staff = await staffMap(ctx);
    const rows = await Promise.all(
      docs.map(async (d) => {
        const employee = await displayPerson(ctx, staff, d.employeeId);
        return {
          _id: d._id,
          name: d.name,
          kind: d.kind,
          expiresOn: d.expiresOn!,
          expiry: expiryState(d.expiresOn, today),
          employeeId: d.employeeId,
          employeeName: employee.name,
        };
      }),
    );
    return rows.sort((a, b) => a.expiresOn.localeCompare(b.expiresOn));
  },
});

// --------------------------------------------------------------- mutating

async function loadOwned(ctx: MutationCtx, documentId: Id<"hrDocuments">) {
  const doc = await ctx.db.get(documentId);
  if (!doc) throw new Error("That document no longer exists.");
  return doc;
}

export const update = mutation({
  args: {
    documentId: v.id("hrDocuments"),
    name: v.optional(v.string()),
    kind: v.optional(documentKindValidator),
    note: v.optional(v.union(v.string(), v.null())),
    expiresOn: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const doc = await loadOwned(ctx, args.documentId);
    requireMayOpen(viewer, doc.employeeId);
    const isHr = atLeast(viewer.role, "hr");
    if (!isHr && doc.uploadedBy !== viewer._id) {
      throw new Error("Only HR or the person who uploaded this can edit it.");
    }
    if (args.kind && !isHr) {
      assertCanAttach(viewer, { employeeId: doc.employeeId }, args.kind);
    }

    const patch: Partial<Doc<"hrDocuments">> = {};
    if (args.name !== undefined) {
      const name = args.name.trim();
      if (!name) throw new Error("A document needs a name.");
      patch.name = name;
    }
    if (args.kind !== undefined) patch.kind = args.kind;
    if (args.note !== undefined) patch.note = args.note?.trim() || undefined;
    if (args.expiresOn !== undefined) {
      patch.expiresOn = args.expiresOn || undefined;
      // A new date means a fresh reminder cycle.
      patch.lastNotifiedAt = undefined;
    }

    const { before, after, changed } = diffFields(
      {
        name: doc.name,
        kind: doc.kind,
        note: doc.note,
        expiresOn: doc.expiresOn,
      },
      {
        name: patch.name,
        kind: patch.kind,
        note: patch.note,
        expiresOn: patch.expiresOn,
      },
    );
    // diffFields skips undefined, so clearing a field is tracked by hand.
    if (args.note === null && doc.note) {
      before.note = doc.note;
      after.note = undefined;
      changed.push("note");
    }
    if (args.expiresOn === null && doc.expiresOn) {
      before.expiresOn = doc.expiresOn;
      after.expiresOn = undefined;
      changed.push("expiresOn");
    }
    if (changed.length === 0) return;

    await ctx.db.replace(args.documentId, { ...doc, ...patch });
    await logAudit(ctx, viewer, {
      action: "document.updated",
      entityTable: "hrDocuments",
      entityId: args.documentId,
      employeeId: doc.employeeId,
      summary: `Updated ${changed.join(", ")} on "${patch.name ?? doc.name}"`,
      before,
      after,
    });
  },
});

/** Deletes the row and the stored file. There is no undo. */
export const remove = mutation({
  args: { documentId: v.id("hrDocuments") },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const doc = await loadOwned(ctx, args.documentId);
    requireMayOpen(viewer, doc.employeeId);
    if (!atLeast(viewer.role, "hr") && doc.uploadedBy !== viewer._id) {
      throw new Error("Only HR or the person who uploaded this can delete it.");
    }
    await ctx.storage.delete(doc.storageId);
    await ctx.db.delete(args.documentId);
    await logAudit(ctx, viewer, {
      action: "document.removed",
      entityTable: "hrDocuments",
      entityId: args.documentId,
      employeeId: doc.employeeId,
      summary: `Deleted ${labelForKind(doc.kind).toLowerCase()} "${doc.name}"`,
      before: { name: doc.name, kind: doc.kind, size: doc.size },
    });
  },
});

// ------------------------------------------------------------------ misc

export function labelForKind(kind: DocumentKind) {
  switch (kind) {
    case "id_proof":
      return "ID proof";
    case "address_proof":
      return "Address proof";
    default:
      return titleCase(kind);
  }
}

function titleCase(value: string) {
  return value
    .split("_")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

