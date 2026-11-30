import { v } from "convex/values";
import { action, internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";
import { getAuthUserId } from "./lib/internalAuth";
import { calendarCall, canWriteCalendar } from "./lib/google";
import { unseal } from "./lib/echoKey";

// ── GOOGLE MEET FROM THE CALENDAR ──────────────────────────────
// A meeting made from the Calendar page is an event on the maker's own Google
// Calendar with a Google Meet link, through the Google account they connected.
// Google sends the invitations. Echo's browser extension records it like any
// other Meet call. (Our own video rooms, convex/meet.ts, are switched off in
// the Calendar for now.)

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Who is asking, their sealed Google access if it can make events, and the addresses of the team members they picked. */
export const _maker = internalQuery({
  args: { staffIds: v.array(v.id("users")) },
  handler: async (ctx, { staffIds }) => {
    const id = await getAuthUserId(ctx);
    const me = id ? await ctx.db.get(id) : null;
    if (!me || me.role === "client" || me.isReviewer === true) return null;
    const calendar = await ctx.db
      .query("echoCalendars")
      .withIndex("by_user", (q) => q.eq("userId", me._id))
      .first();
    const team = [];
    for (const staffId of [...new Set(staffIds)].slice(0, 50)) {
      const u = await ctx.db.get(staffId);
      if (u && u.role !== "client" && u.isReviewer !== true && u._id !== me._id && u.email) team.push({ email: u.email, displayName: u.name ?? u.email });
    }
    return { sealed: calendar && canWriteCalendar(calendar.scope) ? calendar.refreshTokenEnc : null, team };
  },
});

type Made = { id?: string; htmlLink?: string; hangoutLink?: string; conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] } };

/** A sealed Google connection, opened. Null when this backend cannot open it. */
async function opened(sealed: string) {
  const secret = process.env.ECHO_LINK_SECRET;
  return secret ? await unseal(sealed, secret).catch(() => null) : null;
}

/**
 * Make a meeting: an event on my Google Calendar with a Meet link, the team and the guests invited.
 * `link` is the Meet address to join from, when Google gave one straight away.
 */
export const create = action({
  args: {
    title: v.string(),
    startsAt: v.number(),
    minutes: v.number(),
    staffIds: v.array(v.id("users")),
    guests: v.array(v.object({ name: v.optional(v.string()), email: v.string() })),
    note: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<{ ok: true; link: string; eventId: string } | { ok: false; problem: string; reconnect?: boolean }> => {
    const maker = await ctx.runQuery(internal.gmeet._maker, { staffIds: args.staffIds });
    if (!maker) return { ok: false, problem: "Not authorized" };
    const title = args.title.replace(/\s+/g, " ").trim().slice(0, 120);
    if (!title) return { ok: false, problem: "Give the meeting a title" };
    if (!Number.isInteger(args.minutes) || args.minutes < 15 || args.minutes > 240) return { ok: false, problem: "A meeting is 15 minutes to 4 hours long" };
    if (!Number.isFinite(args.startsAt) || args.startsAt < Date.now() - 86_400_000 || args.startsAt > Date.now() + 366 * 86_400_000) return { ok: false, problem: "Pick a date in the coming year" };
    if (args.guests.length > 30) return { ok: false, problem: "30 guests at most" };
    const guests = [];
    for (const [i, g] of args.guests.entries()) {
      const email = g.email.trim().toLowerCase().slice(0, 200);
      if (!EMAIL.test(email)) return { ok: false, problem: `Guest ${i + 1}: the email does not look right` };
      const name = (g.name ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
      guests.push({ email, ...(name ? { displayName: name } : {}) });
    }
    const refresh = maker.sealed ? await opened(maker.sealed) : null;
    if (!refresh) return { ok: false, problem: "Connect your Google Calendar first, so the meeting and its Meet link can be made on it.", reconnect: true };
    const when = (ms: number) => ({ dateTime: new Date(ms).toISOString() });
    const got = await calendarCall<Made>(refresh, "events?conferenceDataVersion=1&sendUpdates=all", {
      method: "POST",
      body: {
        summary: title,
        ...(args.note?.trim() ? { description: args.note.trim().slice(0, 2000) } : {}),
        start: when(args.startsAt),
        end: when(args.startsAt + args.minutes * 60_000),
        attendees: [...maker.team, ...guests],
        // The same request made twice makes one Meet link, not two.
        conferenceData: { createRequest: { requestId: `tt-${args.startsAt}-${title.length}-${args.minutes}`, conferenceSolutionKey: { type: "hangoutsMeet" } } },
      },
    });
    if (got.status === "reconnect") return { ok: false, problem: "Google no longer lets the task tracker make events on your calendar. Connect it again.", reconnect: true };
    if (got.status !== "ok" || !got.data.id) return { ok: false, problem: "Google Calendar did not answer. Try again in a moment." };
    const link = got.data.hangoutLink ?? got.data.conferenceData?.entryPoints?.find((p) => p.entryPointType === "video")?.uri ?? "";
    return { ok: true, link: /^https:\/\/meet\.google\.com\//.test(link) ? link : "", eventId: got.data.id };
  },
});

/** Take a meeting off my Google Calendar. Google tells the guests. Only an event I may delete goes. */
export const remove = action({
  args: { eventId: v.string() },
  handler: async (ctx, { eventId }): Promise<{ ok: boolean; problem?: string }> => {
    const maker = await ctx.runQuery(internal.gmeet._maker, { staffIds: [] });
    if (!maker) return { ok: false, problem: "Not authorized" };
    if (!/^[A-Za-z0-9_-]{5,1024}$/.test(eventId)) return { ok: false, problem: "That event cannot be deleted from here." };
    const refresh = maker.sealed ? await opened(maker.sealed) : null;
    if (!refresh) return { ok: false, problem: "Connect your Google Calendar again to delete events from here." };
    const got = await calendarCall<unknown>(refresh, `events/${encodeURIComponent(eventId)}?sendUpdates=all`, { method: "DELETE" });
    if (got.status === "ok") return { ok: true };
    return { ok: false, problem: got.status === "reconnect" ? "Google did not allow that. It may be someone else's meeting: only its organiser can delete it." : "Google Calendar did not answer. Try again in a moment." };
  },
});
