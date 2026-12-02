import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { diffFields, logAudit, requireRole, requireViewer } from "./lib/hrms";
import { atLeast } from "./lib/hrmsRole";
import { officeError } from "./lib/hrGeo";

// The offices people check in at. Where each one is stays with HR; everyone
// else gets the name and how far out it counts.

export const list = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireViewer(ctx);
    const hr = atLeast(viewer.role, "hr");
    return (await ctx.db.query("hrOffices").collect())
      .filter((o) => hr || o.active)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((o) => ({
        _id: o._id,
        name: o.name,
        radiusMeters: o.radiusMeters,
        active: o.active,
        lat: hr ? o.lat : null,
        lng: hr ? o.lng : null,
      }));
  },
});

function checked(o: { name: string; lat: number; lng: number; radiusMeters: number }) {
  const error = officeError(o);
  if (error) throw new Error(error);
  return { ...o, name: o.name.trim() };
}

export const create = mutation({
  args: { name: v.string(), lat: v.number(), lng: v.number(), radiusMeters: v.number() },
  handler: async (ctx, args) => {
    const viewer = await requireRole(ctx, "hr");
    const office = checked(args);
    const id = await ctx.db.insert("hrOffices", { ...office, active: true });
    await logAudit(ctx, viewer, {
      action: "office.create",
      entityTable: "hrOffices",
      entityId: id,
      summary: `Added office ${office.name} (${office.radiusMeters} m)`,
      after: office,
    });
    return id;
  },
});

export const update = mutation({
  args: {
    officeId: v.id("hrOffices"),
    name: v.optional(v.string()),
    lat: v.optional(v.number()),
    lng: v.optional(v.number()),
    radiusMeters: v.optional(v.number()),
  },
  handler: async (ctx, { officeId, ...patch }) => {
    const viewer = await requireRole(ctx, "hr");
    const office = await ctx.db.get(officeId);
    if (!office) throw new Error("Office not found.");
    const current = { name: office.name, lat: office.lat, lng: office.lng, radiusMeters: office.radiusMeters };
    const next = checked({
      name: patch.name ?? current.name,
      lat: patch.lat ?? current.lat,
      lng: patch.lng ?? current.lng,
      radiusMeters: patch.radiusMeters ?? current.radiusMeters,
    });
    const { before, after, changed } = diffFields(current, next);
    if (changed.length === 0) return;
    await ctx.db.patch(officeId, next);
    await logAudit(ctx, viewer, {
      action: "office.update",
      entityTable: "hrOffices",
      entityId: officeId,
      summary: `Updated office ${next.name}`,
      before,
      after,
    });
  },
});

export const setActive = mutation({
  args: { officeId: v.id("hrOffices"), active: v.boolean() },
  handler: async (ctx, args) => {
    const viewer = await requireRole(ctx, "hr");
    const office = await ctx.db.get(args.officeId);
    if (!office) throw new Error("Office not found.");
    if (office.active === args.active) return;
    await ctx.db.patch(args.officeId, { active: args.active });
    await logAudit(ctx, viewer, {
      action: args.active ? "office.on" : "office.off",
      entityTable: "hrOffices",
      entityId: args.officeId,
      summary: `${args.active ? "Switched on" : "Switched off"} office ${office.name}`,
    });
  },
});
