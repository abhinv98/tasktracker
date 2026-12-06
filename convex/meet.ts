import { v } from "convex/values";
import { action, internalAction, internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { getAuthUserId } from "./lib/internalAuth";
import { fileMeeting } from "./lib/echoFiling";
import { NOTES_PROMPT, ROOM_CODE, nameVoices, readNotes, roomCode, seatToken, serviceToken, transcribePrompt } from "./lib/meet";

// ── OUR OWN MEETINGS ───────────────────────────────────────────
// A meeting on our own video server (LiveKit) in place of Google Meet. Staff
// make one from the calendar, for a brand if it has one; its link is
// /meet/<code>. Staff with the link walk in. Anyone else gives a name and waits
// in the lobby until someone on the team lets them in. While Echo is on, the
// host's browser records the call's sound in pieces; each piece is transcribed
// as it arrives, and when the meeting ends the notes are written and filed as
// an Echo meeting, so Meetings, action items and "Email notes" all work as for
// a recorded Google Meet.
// The page is public: the code finds the room, and only a seat token lets
// anyone hear it. A token is given to staff, or to a knock that was let in.

type Staff = Doc<"users">;

/** The signed-in staff member, or null (a client, a reviewer, or nobody). */
async function staffOf(ctx: QueryCtx): Promise<Staff | null> {
  const id = await getAuthUserId(ctx);
  const user = id ? await ctx.db.get(id) : null;
  return user && user.role !== "client" && user.isReviewer !== true ? user : null;
}
async function requireStaff(ctx: QueryCtx): Promise<Staff> {
  const user = await staffOf(ctx);
  if (!user) throw new Error("Not authorized");
  return user;
}
const roomBy = (ctx: QueryCtx, code: string) =>
  ROOM_CODE.test(code)
    ? ctx.db
        .query("meetRooms")
        .withIndex("by_code", (q) => q.eq("code", code))
        .unique()
    : null;
const firstName = (name: string | undefined) => (name ?? "").trim().split(/\s+/)[0] || "The team";
const over = (room: Doc<"meetRooms">) => room.status === "ended" || room.status === "cancelled";
/** Whoever runs the meeting: its host, or a super admin. */
const runs = (room: Doc<"meetRooms">, me: Staff) => room.hostId === me._id || me.isSuperAdmin === true;

/* ── Making and changing a meeting ──────────────────────────── */

const details = {
  title: v.string(),
  startsAt: v.number(),
  minutes: v.number(),
  brandId: v.optional(v.id("brands")),
  staffIds: v.array(v.id("users")),
  guests: v.array(v.object({ name: v.string(), email: v.optional(v.string()) })),
  lobby: v.boolean(),
};
type Details = { title: string; startsAt: number; minutes: number; brandId?: Id<"brands">; staffIds: Id<"users">[]; guests: { name: string; email?: string }[]; lobby: boolean };

/** The same checks for a new meeting and a changed one. */
async function cleanDetails(ctx: QueryCtx, me: Staff, d: Details) {
  const title = d.title.replace(/\s+/g, " ").trim().slice(0, 120);
  if (!title) throw new Error("Give the meeting a title");
  if (!Number.isInteger(d.minutes) || d.minutes < 15 || d.minutes > 240) throw new Error("A meeting is 15 minutes to 4 hours long");
  if (!Number.isFinite(d.startsAt) || d.startsAt < Date.now() - 86_400_000 || d.startsAt > Date.now() + 366 * 86_400_000) throw new Error("Pick a date in the coming year");
  if (d.brandId && !(await ctx.db.get(d.brandId))) throw new Error("Brand: pick one from the list");
  const staffIds = [...new Set(d.staffIds)].filter((id) => id !== me._id).slice(0, 50);
  for (const id of staffIds) {
    const u = await ctx.db.get(id);
    if (!u || u.role === "client" || u.isReviewer === true) throw new Error("Team: pick people from the list");
  }
  if (d.guests.length > 20) throw new Error("20 guests at most");
  const guests = d.guests
    .map((g, i) => {
      const name = g.name.replace(/\s+/g, " ").trim().slice(0, 80);
      const email = (g.email ?? "").trim().toLowerCase().slice(0, 200);
      if (!name) throw new Error(`Guest ${i + 1}: add a name`);
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error(`Guest ${i + 1}: the email does not look right`);
      return { name, ...(email ? { email } : {}) };
    });
  return { title, startsAt: d.startsAt, minutes: d.minutes, brandId: d.brandId, staffIds, guests, lobby: d.lobby };
}

/** A new meeting. An action, so its link code comes from real randomness. */
export const create = action({
  args: details,
  handler: async (ctx, args): Promise<string> => {
    // Tried a few times: two meetings can, very rarely, draw the same code.
    for (let i = 0; i < 5; i++) {
      const code = roomCode(crypto.getRandomValues(new Uint8Array(10)));
      const made: string | null = await ctx.runMutation(internal.meet._create, { ...args, code });
      if (made) return made;
    }
    throw new Error("Could not make the link. Try again.");
  },
});

export const _create = internalMutation({
  args: { ...details, code: v.string() },
  handler: async (ctx, { code, ...args }) => {
    const me = await requireStaff(ctx);
    if (!ROOM_CODE.test(code) || (await roomBy(ctx, code))) return null;
    await ctx.db.insert("meetRooms", { code, hostId: me._id, status: "planned", ...(await cleanDetails(ctx, me, args)) });
    return code;
  },
});

export const update = mutation({
  args: { code: v.string(), ...details },
  handler: async (ctx, { code, ...args }) => {
    const me = await requireStaff(ctx);
    const room = await roomBy(ctx, code);
    if (!room || !runs(room, me)) throw new Error("Only its host can change a meeting");
    if (over(room)) throw new Error("This meeting is over");
    await ctx.db.patch(room._id, await cleanDetails(ctx, me, args));
  },
});

export const cancel = mutation({
  args: { code: v.string() },
  handler: async (ctx, { code }) => {
    const me = await requireStaff(ctx);
    const room = await roomBy(ctx, code);
    if (!room || !runs(room, me)) throw new Error("Only its host can cancel a meeting");
    if (room.status !== "planned") throw new Error("It has already started");
    await ctx.db.patch(room._id, { status: "cancelled" });
  },
});

/** My meetings that have ended and whose notes are not there yet (or failed), for the Meetings page: so a meeting never seems lost while Echo writes. */
export const pending = query({
  args: {},
  handler: async (ctx) => {
    const me = await staffOf(ctx);
    if (!me) return [];
    const rooms = await ctx.db
      .query("meetRooms")
      .withIndex("by_start", (q) => q.gte("startsAt", Date.now() - 2 * 86_400_000))
      .collect();
    return rooms
      .filter((r) => r.status === "ended" && (r.notes === "writing" || r.notes === "failed") && (r.hostId === me._id || r.staffIds.includes(me._id) || (r.joined ?? []).includes(me._id)))
      .map((r) => ({ code: r.code, title: r.title, notes: r.notes as "writing" | "failed", error: r.notesError ?? "", endedAt: r.endedAt ?? r.startsAt }));
  },
});

/** Take a meeting off the calendar for good, with everything of its own. Its notes, once written, stay under Meetings. */
export const remove = mutation({
  args: { code: v.string() },
  handler: async (ctx, { code }) => {
    const me = await requireStaff(ctx);
    const room = await roomBy(ctx, code);
    if (!room || !runs(room, me)) throw new Error("Only its host can delete a meeting");
    if (room.status === "live") throw new Error("It is on right now. End it first.");
    for (const table of ["meetKnocks", "meetPoints"] as const) {
      for (const row of await ctx.db.query(table).withIndex("by_room", (q) => q.eq("roomId", room._id)).collect()) await ctx.db.delete(row._id);
    }
    for (const p of await ctx.db.query("meetAudio").withIndex("by_room", (q) => q.eq("roomId", room._id)).collect()) {
      await ctx.storage.delete(p.storageId);
      await ctx.db.delete(p._id);
    }
    await ctx.db.delete(room._id);
  },
});

/** My meetings between two moments, for the calendar: the ones I host or am invited to. */
export const list = query({
  args: { from: v.number(), to: v.number() },
  handler: async (ctx, { from, to }) => {
    const me = await staffOf(ctx);
    if (!me) return [];
    const rooms = await ctx.db
      .query("meetRooms")
      .withIndex("by_start", (q) => q.gte("startsAt", from).lt("startsAt", to))
      .collect();
    const out = [];
    for (const r of rooms) {
      if (r.status === "cancelled" || (r.hostId !== me._id && !r.staffIds.includes(me._id))) continue;
      const brand = r.brandId ? await ctx.db.get(r.brandId) : null;
      const host = await ctx.db.get(r.hostId);
      // Who came: the team members who walked in, and the guests who were let in.
      const cameIn = (await Promise.all((r.joined ?? []).map((id) => ctx.db.get(id)))).map((u) => u?.name ?? "A teammate");
      const letIn = (
        await ctx.db
          .query("meetKnocks")
          .withIndex("by_room", (q) => q.eq("roomId", r._id).eq("status", "admitted"))
          .collect()
      ).map((k) => k.name);
      out.push({
        came: { team: cameIn, guests: letIn },
        invited: (await Promise.all(r.staffIds.map((id) => ctx.db.get(id)))).map((u) => u?.name ?? "A teammate"),
        code: r.code,
        title: r.title,
        startsAt: r.startsAt,
        minutes: r.minutes,
        status: r.status,
        lobby: r.lobby,
        mine: r.hostId === me._id,
        host: host?.name ?? "A teammate",
        brand: brand ? { _id: brand._id, name: brand.name, color: brand.color } : null,
        staffIds: r.staffIds,
        guests: r.guests,
        notes: r.notes ?? null,
        echoMeetingId: r.echoMeetingId ?? null,
      });
    }
    return out;
  },
});

/** Who can be invited and which brands a meeting can be for. Names only. */
export const options = query({
  args: {},
  handler: async (ctx) => {
    const me = await staffOf(ctx);
    if (!me) return null;
    const people = (await ctx.db.query("users").collect())
      .filter((u) => u.role !== "client" && u.isReviewer !== true && u._id !== me._id)
      .map((u) => ({ _id: u._id, name: u.name ?? u.email ?? "Unnamed" }))
      .sort((x, y) => x.name.localeCompare(y.name));
    // Every brand's name is an admin's to see (as in brands.listBrandNames); others make meetings without one.
    const brands = (me.role === "admin" ? await ctx.db.query("brands").collect() : [])
      .filter((b) => !b.onHold)
      .map((b) => ({ _id: b._id, name: b.name, color: b.color }))
      .sort((x, y) => x.name.localeCompare(y.name));
    return { people, brands };
  },
});

/* ── The meeting's page ─────────────────────────────────────── */

/**
 * Everything the meeting's page shows, live. Open to anyone with the link, who
 * gets the title, the host's first name, the brand and the time. Staff also get
 * who is waiting; a guest also gets how their own knock stands.
 */
export const room = query({
  args: { code: v.string(), key: v.optional(v.string()) },
  handler: async (ctx, { code, key }) => {
    const r = await roomBy(ctx, code);
    if (!r) return null;
    const me = await staffOf(ctx);
    const [host, brand] = await Promise.all([ctx.db.get(r.hostId), r.brandId ? ctx.db.get(r.brandId) : null]);
    const knock = key
      ? await ctx.db
          .query("meetKnocks")
          .withIndex("by_key", (q) => q.eq("key", key))
          .unique()
      : null;
    const waiting = me
      ? await ctx.db
          .query("meetKnocks")
          .withIndex("by_room", (q) => q.eq("roomId", r._id).eq("status", "waiting"))
          .collect()
      : [];
    return {
      title: r.title,
      host: firstName(host?.name),
      brand: brand ? { name: brand.name, color: brand.color } : null,
      startsAt: r.startsAt,
      startedAt: r.startedAt ?? null,
      minutes: r.minutes,
      status: r.status,
      lobby: r.lobby,
      recording: r.recording === true,
      // Echo can only take notes where a transcriber is set up; without one nothing is recorded at all.
      echo: !!process.env.GEMINI_API_KEY,
      me: me ? { name: me.name ?? me.email ?? "Me", runs: runs(r, me) } : null,
      knock: knock && knock.roomId === r._id ? knock.status : null,
      // After the meeting, for a guest who was in it: the brand's client portal, and whether the notes are theirs to read.
      after:
        !me && r.status === "ended" && knock && knock.roomId === r._id && knock.status === "admitted"
          ? { portal: brand ? await portalOf(ctx, brand._id) : null, asked: knock.askedPortal === true, notes: r.shareNotes !== true ? ("none" as const) : (r.notes ?? ("none" as const)) }
          : null,
      waiting: waiting.map((k) => ({ _id: k._id, name: k.name, at: k.at })),
      notes: me ? (r.notes ?? null) : null,
      notesError: me ? (r.notesError ?? null) : null,
      echoMeetingId: me ? (r.echoMeetingId ?? null) : null,
    };
  },
});

/** The brand's client portal, where it has one switched on. Its address shows a login page, nothing more. */
async function portalOf(ctx: QueryCtx, brandId: Id<"brands">) {
  const portal = (await ctx.db.query("clientPortals").withIndex("by_brand", (q) => q.eq("brandId", brandId)).collect()).find((p) => p.isActive);
  return portal ? `/portal/${portal.token}` : null;
}

/** A guest's own knock on this meeting, once they were let in and the meeting is over. */
async function guestAfter(ctx: QueryCtx, code: string, key: string) {
  const r = await roomBy(ctx, code);
  const k = r
    ? await ctx.db
        .query("meetKnocks")
        .withIndex("by_key", (q) => q.eq("key", key))
        .unique()
    : null;
  return r && k && k.roomId === r._id && k.status === "admitted" && r.status === "ended" ? { r, k } : null;
}

/**
 * The meeting's notes for a guest who was in it, when the host chose to share them: the summary,
 * the decisions, what Echo heard as action points, and the transcript. Never what the team typed for itself.
 */
export const guestNotes = query({
  args: { code: v.string(), key: v.string() },
  handler: async (ctx, { code, key }) => {
    const g = await guestAfter(ctx, code, key);
    if (!g || g.r.shareNotes !== true || g.r.notes !== "ready" || !g.r.echoMeetingId) return null;
    const m = await ctx.db.get(g.r.echoMeetingId);
    if (!m) return null;
    const kept = await ctx.db
      .query("echoTranscripts")
      .withIndex("by_meeting", (q) => q.eq("meetingId", m._id))
      .first();
    return {
      title: m.title,
      summary: m.summary,
      actionItems: m.actionItems.slice(g.r.typedPoints ?? 0).map((a) => ({ task: a.task, owner: a.ownerName ?? "", due: a.dueText ?? a.dueDate ?? "" })),
      decisions: m.decisions.map((d) => d.text),
      transcript: kept?.transcript ?? m.transcript ?? "",
    };
  },
});

/** A guest says they are from the brand and asks for a login to its portal. The host is told; an admin makes the login. */
export const askPortal = mutation({
  args: { code: v.string(), key: v.string(), email: v.string() },
  handler: async (ctx, { code, key, email: raw }): Promise<{ ok: boolean; problem?: string }> => {
    const g = await guestAfter(ctx, code, key);
    if (!g || !g.r.brandId) return { ok: false, problem: "This link no longer works." };
    if (g.k.askedPortal) return { ok: true };
    const email = raw.trim().toLowerCase().slice(0, 200);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, problem: "That email does not look right." };
    const brand = await ctx.db.get(g.r.brandId);
    await ctx.db.patch(g.k._id, { askedPortal: true });
    await ctx.db.insert("notifications", {
      recipientId: g.r.hostId,
      type: "meeting_invite",
      title: `Portal login asked for: ${g.k.name}`,
      message: `${g.k.name} (${email}) was in "${g.r.title.slice(0, 80)}" and asked for a login to the ${brand?.name ?? "brand"} client portal. Make one under the brand's Clients if they are from the client.`,
      triggeredBy: g.r.hostId,
      read: false,
      createdAt: Date.now(),
    });
    return { ok: true };
  },
});

/** Someone from outside asks to come in. They get a key that is theirs alone. */
export const knock = action({
  args: { code: v.string(), name: v.string() },
  handler: async (ctx, { code, name }): Promise<{ key: string } | { problem: string }> => {
    const bytes = crypto.getRandomValues(new Uint8Array(18));
    const key = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_");
    return await ctx.runMutation(internal.meet._knock, { code, name, key });
  },
});

export const _knock = internalMutation({
  args: { code: v.string(), name: v.string(), key: v.string() },
  handler: async (ctx, { code, name: raw, key }): Promise<{ key: string } | { problem: string }> => {
    const r = await roomBy(ctx, code);
    if (!r || over(r)) return { problem: "This meeting is over." };
    const name = raw.replace(/\s+/g, " ").trim().slice(0, 60);
    if (!name) return { problem: "Please type your name." };
    const waiting = await ctx.db
      .query("meetKnocks")
      .withIndex("by_room", (q) => q.eq("roomId", r._id).eq("status", "waiting"))
      .collect();
    // A link passed around cannot fill the host's screen, nor (with the lobby off) the room.
    if (waiting.length >= 30) return { problem: "Too many people are waiting. Please try again in a minute." };
    const all = await ctx.db
      .query("meetKnocks")
      .withIndex("by_room", (q) => q.eq("roomId", r._id))
      .take(200);
    if (all.length >= 200) return { problem: "This meeting is full. Ask the host for help." };
    await ctx.db.insert("meetKnocks", { roomId: r._id, key, name, status: r.lobby ? "waiting" : "admitted", at: Date.now() });
    return { key };
  },
});

/** Staff let someone in from the lobby, or turn them away. */
export const answer = mutation({
  args: { knockId: v.id("meetKnocks"), admit: v.boolean() },
  handler: async (ctx, { knockId, admit }) => {
    await requireStaff(ctx);
    const k = await ctx.db.get(knockId);
    if (!k || k.status !== "waiting") return;
    await ctx.db.patch(knockId, { status: admit ? "admitted" : "denied" });
  },
});

export const _seat = internalQuery({
  args: { code: v.string(), key: v.optional(v.string()) },
  handler: async (ctx, { code, key }) => {
    const r = await roomBy(ctx, code);
    if (!r || over(r)) return null;
    const me = await staffOf(ctx);
    if (me) return { roomId: r._id, userId: me._id, identity: `u_${me._id}`, name: me.name ?? me.email ?? "Team", admin: runs(r, me) };
    const k = key
      ? await ctx.db
          .query("meetKnocks")
          .withIndex("by_key", (q) => q.eq("key", key))
          .unique()
      : null;
    if (!k || k.roomId !== r._id || k.status !== "admitted") return null;
    return { roomId: r._id, userId: null, identity: `g_${k._id}`, name: k.name, admin: false };
  },
});

/** A team member walks in: they are noted as having come, and the first of them starts the meeting. */
export const _joined = internalMutation({
  args: { roomId: v.id("meetRooms"), userId: v.id("users") },
  handler: async (ctx, { roomId, userId }) => {
    const r = await ctx.db.get(roomId);
    if (!r || over(r)) return;
    const joined = r.joined ?? [];
    await ctx.db.patch(roomId, {
      ...(joined.includes(userId) ? {} : { joined: [...joined, userId] }),
      ...(r.status === "planned" ? { status: "live" as const, startedAt: Date.now() } : {}),
    });
  },
});

/** A seat in the call: for staff, or for someone the team let in. Nobody else gets one. */
export const seat = action({
  args: { code: v.string(), key: v.optional(v.string()) },
  handler: async (ctx, args): Promise<{ url: string; token: string } | null> => {
    const url = process.env.LIVEKIT_URL;
    const apiKey = process.env.LIVEKIT_API_KEY;
    const secret = process.env.LIVEKIT_API_SECRET;
    if (!url || !apiKey || !secret) throw new Error("The video server is not set up on this backend");
    const s = await ctx.runQuery(internal.meet._seat, args);
    if (!s) return null;
    // The meeting starts when the first of the team walks in.
    if (s.userId) await ctx.runMutation(internal.meet._joined, { roomId: s.roomId, userId: s.userId });
    return { url, token: await seatToken({ apiKey, secret, room: args.code, identity: s.identity, name: s.name, admin: s.admin, now: Date.now() }) };
  },
});

/* ── Action points typed during the call ────────────────────── */

/** The team's own action points for this meeting. Staff only: guests never see them. */
export const points = query({
  args: { code: v.string() },
  handler: async (ctx, { code }) => {
    const me = await staffOf(ctx);
    const r = me ? await roomBy(ctx, code) : null;
    if (!me || !r) return [];
    const rows = await ctx.db
      .query("meetPoints")
      .withIndex("by_room", (q) => q.eq("roomId", r._id))
      .collect();
    return rows.map((p) => ({ _id: p._id, text: p.text, ownerName: p.ownerName ?? "", mine: p.byId === me._id }));
  },
});

export const addPoint = mutation({
  args: { code: v.string(), text: v.string(), ownerName: v.optional(v.string()) },
  handler: async (ctx, { code, text: raw, ownerName }) => {
    const me = await requireStaff(ctx);
    const r = await roomBy(ctx, code);
    if (!r || r.status === "cancelled") throw new Error("Meeting not found");
    const text = raw.replace(/\s+/g, " ").trim().slice(0, 300);
    if (!text) return;
    const owner = (ownerName ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
    const have = await ctx.db
      .query("meetPoints")
      .withIndex("by_room", (q) => q.eq("roomId", r._id))
      .collect();
    if (have.length >= 60) throw new Error("60 action points at most");
    await ctx.db.insert("meetPoints", { roomId: r._id, text, ...(owner ? { ownerName: owner } : {}), byId: me._id, at: Date.now() });
  },
});

export const removePoint = mutation({
  args: { pointId: v.id("meetPoints") },
  handler: async (ctx, { pointId }) => {
    await requireStaff(ctx);
    if (await ctx.db.get(pointId)) await ctx.db.delete(pointId);
  },
});

/* ── Echo in the meeting: recording, then the notes ─────────── */

/** Echo on or off. Everyone in the call sees it. */
export const setRecording = mutation({
  args: { code: v.string(), on: v.boolean() },
  handler: async (ctx, { code, on }) => {
    await requireStaff(ctx);
    const r = await roomBy(ctx, code);
    if (!r || over(r)) return;
    // Sound that could never be transcribed is not recorded.
    await ctx.db.patch(r._id, { recording: on && !!process.env.GEMINI_API_KEY });
  },
});

export const uploadUrl = mutation({
  args: { code: v.string() },
  handler: async (ctx, { code }) => {
    await requireStaff(ctx);
    const r = await roomBy(ctx, code);
    if (!r || r.status === "cancelled") throw new Error("Meeting not found");
    return await ctx.storage.generateUploadUrl();
  },
});

/** One recorded piece has been uploaded. It is transcribed straight away, so the notes are quick at the end. */
export const addAudio = mutation({
  args: { code: v.string(), seq: v.number(), storageId: v.id("_storage"), startedAt: v.number(), speakers: v.string() },
  handler: async (ctx, { code, seq, storageId, startedAt, speakers }) => {
    const me = await requireStaff(ctx);
    const r = await roomBy(ctx, code);
    if (!r || r.status === "cancelled") throw new Error("Meeting not found");
    // The call's sound is its own people's to send. Sending any other storage id would put that file in the notes and
    // have sweepAudio delete it.
    if (!runs(r, me) && !(r.joined ?? []).includes(me._id)) throw new Error("Only someone in the meeting can record it");
    const meta = await ctx.db.system.get(storageId);
    if (!meta || Date.now() - meta._creationTime > 10 * 60 * 1000) throw new Error("The recording was not uploaded");
    // ponytail: 200 pieces of 3 minutes is a 10 hour meeting; nothing real is longer.
    if (!Number.isInteger(seq) || seq < 0 || seq > 200) throw new Error("Bad piece");
    const pieceId = await ctx.db.insert("meetAudio", { roomId: r._id, seq, storageId, startedAt, speakers: speakers.slice(0, 12000) });
    await ctx.scheduler.runAfter(0, internal.meet.transcribe, { pieceId });
  },
});

/** The host ends the meeting for everyone. The notes are written from what was recorded. */
export const end = mutation({
  args: { code: v.string(), shareNotes: v.optional(v.boolean()) },
  handler: async (ctx, { code, shareNotes }) => {
    const me = await requireStaff(ctx);
    const r = await roomBy(ctx, code);
    if (!r || !runs(r, me)) throw new Error("Only its host can end the meeting");
    if (over(r)) return;
    const sound = await ctx.db
      .query("meetAudio")
      .withIndex("by_room", (q) => q.eq("roomId", r._id))
      .first();
    const typed = await ctx.db
      .query("meetPoints")
      .withIndex("by_room", (q) => q.eq("roomId", r._id))
      .first();
    const pieces = sound ?? typed;
    await ctx.db.patch(r._id, { status: "ended", endedAt: Date.now(), recording: false, shareNotes: shareNotes === true, ...(pieces ? { notes: "writing" as const, notesError: undefined } : {}) });
    // A moment for the last piece's own transcription to be queued first.
    if (pieces) await ctx.scheduler.runAfter(2000, internal.meet.writeNotes, { roomId: r._id });
    // Everyone still connected is put out, and their seat tokens open nothing after this.
    await ctx.scheduler.runAfter(0, internal.meet.closeRoom, { code });
  },
});

/** Close the room on the video server, which disconnects anyone still in it. */
export const closeRoom = internalAction({
  args: { code: v.string() },
  handler: async (_ctx, { code }): Promise<void> => {
    const url = process.env.LIVEKIT_URL;
    const apiKey = process.env.LIVEKIT_API_KEY;
    const secret = process.env.LIVEKIT_API_SECRET;
    if (!url || !apiKey || !secret) return;
    const token = await serviceToken({ apiKey, secret, room: code, now: Date.now() });
    await fetch(`${url.replace(/^ws/, "http").replace(/\/$/, "")}/twirp/livekit.RoomService/DeleteRoom`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ room: code }),
    }).catch(() => {});
  },
});

/** Sound left behind by a meeting whose notes never got written is thrown away after three days. */
export const sweepAudio = internalMutation({
  args: {},
  handler: async (ctx) => {
    // ponytail: 50 a run, once a day. Nothing leaves more than that behind.
    const old = (await ctx.db.query("meetAudio").take(500)).filter((p) => p.startedAt < Date.now() - 3 * 86_400_000).slice(0, 50);
    for (const p of old) {
      await ctx.storage.delete(p.storageId);
      await ctx.db.delete(p._id);
    }
    return old.length;
  },
});

/** Try the notes again after a failure (a missing key, the model being down). */
export const retryNotes = mutation({
  args: { code: v.string() },
  handler: async (ctx, { code }) => {
    const me = await requireStaff(ctx);
    const r = await roomBy(ctx, code);
    if (!r || !runs(r, me) || r.status !== "ended" || r.notes !== "failed") return;
    await ctx.db.patch(r._id, { notes: "writing", notesError: undefined });
    await ctx.scheduler.runAfter(0, internal.meet.writeNotes, { roomId: r._id });
  },
});

const NO_KEY = "No GEMINI_API_KEY is set on this backend, so the notes cannot be written yet.";

// Which Gemini does what, chosen by trying both on Hindi and English mixed in one sentence with this
// key (30 Nov 2026): 3.1 Pro kept the words, the names and the times right, so it writes the transcript;
// 3.8 Flash is quick and wrote the same notes from a transcript, so it writes those.
const TRANSCRIBER = () => process.env.GEMINI_MODEL ?? "gemini-3.1-pro-preview";
const WRITER = () => process.env.GEMINI_NOTES_MODEL ?? "gemini-3.8-flash";
/** The key in use is a Vertex AI one; an AI Studio key would want https://generativelanguage.googleapis.com/v1beta/models here. */
const GEMINI_BASE = () => (process.env.GEMINI_BASE ?? "https://aiplatform.googleapis.com/v1/publishers/google/models").replace(/\/$/, "");

/** One call to a model, text out. An empty or refused answer is asked for once more, from the other model. */
async function gemini(parts: unknown[], model: string, json = false): Promise<string> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error(NO_KEY);
  let problem = "";
  for (const m of [model, model === WRITER() ? TRANSCRIBER() : WRITER()]) {
    const res = await fetch(`${GEMINI_BASE()}/${m}:generateContent`, {
      method: "POST",
      headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
      body: JSON.stringify({ contents: [{ role: "user", parts }], ...(json ? { generationConfig: { responseMimeType: "application/json" } } : {}) }),
    }).catch(() => null);
    if (!res?.ok) {
      problem = `The model answered ${res?.status ?? "nothing"}: ${res ? (await res.text()).slice(0, 160) : "no connection"}`;
      continue;
    }
    const data = (await res.json()) as { candidates?: { finishReason?: string; content?: { parts?: { text?: string }[] } }[] };
    const first = data.candidates?.[0];
    // No candidate at all is a refusal or a hiccup, not silence: silence comes back as an empty answer that finished.
    if (first) return (first.content?.parts ?? []).map((p) => p.text ?? "").join("");
    problem = "The model gave no answer.";
  }
  throw new Error(problem);
}

function base64(buf: ArrayBuffer) {
  const bytes = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export const _piece = internalQuery({
  args: { pieceId: v.id("meetAudio") },
  handler: async (ctx, { pieceId }) => {
    const p = await ctx.db.get(pieceId);
    const r = p ? await ctx.db.get(p.roomId) : null;
    if (!p || !r) return null;
    return { piece: p, start: r.startedAt ?? r.startsAt, names: await namesOf(ctx, r) };
  },
});

/** Everyone who was or was meant to be in the meeting, by name. */
async function namesOf(ctx: QueryCtx, r: Doc<"meetRooms">) {
  const staff = await Promise.all([r.hostId, ...r.staffIds].map((id) => ctx.db.get(id)));
  const let_in = await ctx.db
    .query("meetKnocks")
    .withIndex("by_room", (q) => q.eq("roomId", r._id).eq("status", "admitted"))
    .collect();
  return [...new Set([...staff.map((u) => u?.name ?? ""), ...r.guests.map((g) => g.name), ...let_in.map((k) => k.name)].filter(Boolean))];
}

export const _pieceText = internalMutation({
  args: { pieceId: v.id("meetAudio"), text: v.string() },
  handler: async (ctx, { pieceId, text }) => {
    if (await ctx.db.get(pieceId)) await ctx.db.patch(pieceId, { text });
  },
});

/** Turn one piece of sound into its lines of the transcript. Safe to run twice: the second run finds the text there. */
export const transcribe = internalAction({
  args: { pieceId: v.id("meetAudio") },
  handler: async (ctx, { pieceId }): Promise<void> => {
    const got = await ctx.runQuery(internal.meet._piece, { pieceId });
    if (!got || got.piece.text !== undefined || !process.env.GEMINI_API_KEY) return;
    const blob = await ctx.storage.get(got.piece.storageId);
    if (!blob) return;
    const text = await gemini([{ text: transcribePrompt({ names: got.names }) }, { inlineData: { mimeType: "audio/wav", data: base64(await blob.arrayBuffer()) } }], TRANSCRIBER());
    // The model tells the voices apart; whose each is comes from who the recorder measured speaking when.
    await ctx.runMutation(internal.meet._pieceText, { pieceId, text: nameVoices(text, got.piece.speakers, Math.max(0, got.piece.startedAt - got.start)) });
  },
});

export const _notesContext = internalQuery({
  args: { roomId: v.id("meetRooms") },
  handler: async (ctx, { roomId }) => {
    const r = await ctx.db.get(roomId);
    if (!r) return null;
    const pieces = await ctx.db
      .query("meetAudio")
      .withIndex("by_room", (q) => q.eq("roomId", roomId))
      .collect();
    return { pieces: pieces.map((p) => ({ _id: p._id, text: p.text })) };
  },
});

/** The meeting is over: finish any transcription still missing, write the notes, and file them as an Echo meeting. */
export const writeNotes = internalAction({
  args: { roomId: v.id("meetRooms") },
  handler: async (ctx, { roomId }): Promise<void> => {
    try {
      const before = await ctx.runQuery(internal.meet._notesContext, { roomId });
      if (!before) return;
      // Only typed action points, no sound: nothing to transcribe.
      if (before.pieces.length === 0) return void (await ctx.runMutation(internal.meet._file, { roomId, transcript: "", notes: readNotes("") }));
      if (!process.env.GEMINI_API_KEY) throw new Error(NO_KEY);
      // ponytail: four at a time, and one run has ten minutes. A very long meeting whose pieces all
      // failed while it ran may need "Try again" to finish.
      const missing = before.pieces.filter((p) => p.text === undefined);
      for (let i = 0; i < missing.length; i += 4) {
        await Promise.all(missing.slice(i, i + 4).map((p) => ctx.runAction(internal.meet.transcribe, { pieceId: p._id })));
      }
      const after = await ctx.runQuery(internal.meet._notesContext, { roomId });
      if (!after) return;
      if (after.pieces.some((p) => p.text === undefined)) throw new Error("Part of the recording could not be transcribed.");
      const transcript = after.pieces
        .map((p) => p.text ?? "")
        .filter(Boolean)
        .join("\n");
      const notes = transcript.trim() ? readNotes(await gemini([{ text: `${NOTES_PROMPT}\n\nTRANSCRIPT\n${transcript}` }], WRITER(), true)) : readNotes("");
      await ctx.runMutation(internal.meet._file, { roomId, transcript, notes });
    } catch (e) {
      const error = (e instanceof Error ? e.message : "The notes could not be written").slice(0, 300);
      // What the team typed is not lost with the transcript: it is filed now, and the sound is kept for another try.
      await ctx.runMutation(internal.meet._file, { roomId, transcript: "", notes: readNotes(""), failed: error });
    }
  },
});

export const _notesFailed = internalMutation({
  args: { roomId: v.id("meetRooms"), error: v.string() },
  handler: async (ctx, { roomId, error }) => {
    if (await ctx.db.get(roomId)) await ctx.db.patch(roomId, { notes: "failed", notesError: error });
  },
});

const noteLine = v.object({ task: v.string(), ownerName: v.optional(v.string()), dueText: v.optional(v.string()) });

/** The notes go in as an Echo meeting under the brand it was made for, and the recorded sound is thrown away. */
export const _file = internalMutation({
  args: {
    roomId: v.id("meetRooms"),
    transcript: v.string(),
    notes: v.object({
      summary: v.array(v.string()),
      actionItems: v.array(noteLine),
      decisions: v.array(v.object({ text: v.string(), by: v.optional(v.string()) })),
      openQuestions: v.array(v.string()),
      nextMeeting: v.optional(v.string()),
    }),
    /** The transcript could not be made: file what the team typed, keep the sound, and say why. */
    failed: v.optional(v.string()),
  },
  handler: async (ctx, { roomId, transcript, notes: heard, failed }) => {
    const r = await ctx.db.get(roomId);
    if (!r) return;
    const typed = await ctx.db
      .query("meetPoints")
      .withIndex("by_room", (q) => q.eq("roomId", roomId))
      .collect();
    if (failed && typed.length === 0) return void (await ctx.db.patch(roomId, { notes: "failed", notesError: failed }));
    // The team's own points first: they were written on purpose.
    const notes = { ...heard, actionItems: [...typed.map((p) => ({ task: p.text, ...(p.ownerName ? { ownerName: p.ownerName } : {}) })), ...heard.actionItems] };
    const staff = (await Promise.all([r.hostId, ...r.staffIds].map((id) => ctx.db.get(id)))).filter((u): u is Staff => !!u);
    const named = new Set([...staff.map((u) => u.name ?? ""), ...r.guests.map((g) => g.name)].map((n) => n.toLowerCase()));
    const let_in = await ctx.db
      .query("meetKnocks")
      .withIndex("by_room", (q) => q.eq("roomId", r._id).eq("status", "admitted"))
      .collect();
    const startedAt = r.startedAt ?? r.startsAt;
    const meetingId = await ingestMeeting(ctx, {
      sessionId: `meet-${r.code}`,
      ownerId: r.hostId,
      title: r.title,
      startedAt,
      durationMs: Math.max(0, (r.endedAt ?? Date.now()) - startedAt),
      meetingUrl: `${process.env.SITE_URL ?? ""}/meet/${r.code}`,
      attendees: [...staff.map((u) => ({ name: u.name ?? u.email ?? "Team", ...(u.email ? { email: u.email } : {}) })), ...r.guests],
      seenNames: [...new Set(let_in.map((k) => k.name).filter((n) => !named.has(n.toLowerCase())))],
      ...notes,
      transcript,
      sharedWith: [...new Set([...r.staffIds, ...(r.joined ?? [])])].filter((id) => id !== r.hostId),
    });
    // The brand was chosen when the meeting was made: that, not a guess from who came.
    if (r.brandId) await fileMeeting(ctx, meetingId, { brandId: r.brandId });
    await ctx.db.patch(roomId, { typedPoints: typed.length });
    if (failed) return void (await ctx.db.patch(roomId, { notes: "failed", notesError: `${failed} The action points you typed are saved.`, echoMeetingId: meetingId }));
    for (const p of await ctx.db.query("meetAudio").withIndex("by_room", (q) => q.eq("roomId", roomId)).collect()) {
      await ctx.storage.delete(p.storageId);
      await ctx.db.delete(p._id);
    }
    await ctx.db.patch(roomId, { notes: "ready", notesError: undefined, echoMeetingId: meetingId });
  },
});

/** Echo's own intake (echo.ingest), which is what makes a meeting show under Meetings with its action items. */
async function ingestMeeting(
  ctx: MutationCtx,
  m: {
    sessionId: string;
    ownerId: Id<"users">;
    title: string;
    startedAt: number;
    durationMs: number;
    meetingUrl: string;
    attendees: { name: string; email?: string }[];
    seenNames: string[];
    summary: string[];
    actionItems: { task: string; ownerName?: string; dueText?: string }[];
    decisions: { text: string; by?: string }[];
    openQuestions: string[];
    nextMeeting?: string;
    transcript: string;
    sharedWith: Id<"users">[];
  }
): Promise<Id<"echoMeetings">> {
  return await ctx.runMutation(internal.echo.ingest, m);
}
