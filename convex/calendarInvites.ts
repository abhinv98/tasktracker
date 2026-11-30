// Outside meeting invites: when someone outside the company (a client, a vendor) puts a staff member
// on a meeting, whatever tool it is on, that person gets a notification in the task tracker.
// Every 5 minutes (convex/crons.ts) each connected Google Calendar is asked what changed since last time.
// Check: npx tsx scripts/calendarInvites.check.ts
import { v } from "convex/values";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { joinLinkOf, type CalendarEvent } from "../src/lib/echo";
import { unseal } from "./lib/echoKey";
import { googleToken } from "./lib/google";
import { whenIst } from "./lib/slots";

/** The parts of a changed Google Calendar event this reads. */
export type InviteEvent = CalendarEvent & {
  recurringEventId?: string;
  recurrence?: string[];
  organizer?: { email?: string; displayName?: string; self?: boolean };
};

export type Notice = { key: string; title: string; message: string };

/** Text from someone else's invite: one line, no control characters, at most `max` long. Shown as text only. */
const clean = (s: string | undefined, max: number) => (s ?? "").replace(/[\s\p{Cc}]+/gu, " ").trim().slice(0, max);

/** A repeating series is one invite: its occurrences and changed occurrences carry the series id. */
export const inviteKey = (e: InviteEvent) => e.recurringEventId ?? e.id ?? "";

/** When a series' rule says it stops (UNTIL); none means it goes on. */
function seriesEnd(e: InviteEvent): number {
  const m = e.recurrence?.join(";").match(/UNTIL=(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2}))?/);
  // ponytail: COUNT is not counted, so an ended COUNT series that changes is still told once.
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 23), +(m[5] ?? 59), +(m[6] ?? 59)) : Infinity;
}

const toolOf = (url: string | null) => {
  const host = url?.match(/^https:\/\/([^/?#:]+)/)?.[1]?.toLowerCase() ?? "";
  if (host === "meet.google.com") return "Google Meet ";
  if (host === "zoom.us" || host.endsWith(".zoom.us")) return "Zoom ";
  if (host === "teams.microsoft.com" || host === "teams.live.com") return "Teams ";
  return "";
};

/**
 * What to tell the calendar's owner about one changed event, or null. Only a timed meeting still
 * to come (or a series still running) that the owner is invited to and has not declined, organised by
 * someone who is neither the owner nor on the staff. `ownerEmails` and `staff` are lower case.
 */
export function inviteNotice(e: InviteEvent, o: { now: number; ownerEmails: string[]; staff: ReadonlySet<string> }): Notice | null {
  const key = inviteKey(e);
  const start = Date.parse(e.start?.dateTime ?? "");
  const me = e.attendees?.find((a) => a.self);
  const organiser = (e.organizer?.email ?? "").toLowerCase();
  if (!key || e.status === "cancelled" || !start) return null;
  if (!(start > o.now) && !(e.recurrence?.length && seriesEnd(e) > o.now)) return null;
  if (!me || me.responseStatus === "declined") return null;
  if (!organiser || e.organizer?.self || o.ownerEmails.includes(organiser) || o.staff.has(organiser)) return null;
  const who = clean(e.organizer?.displayName, 80) || clean(organiser, 80);
  const link = joinLinkOf(e);
  const tool = toolOf(link);
  const what = e.recurrence?.length ? `a repeating ${tool}meeting, first on` : `a ${tool}meeting on`;
  return {
    key,
    title: `Meeting invite: ${clean(e.summary, 120) || "Untitled meeting"}`,
    message: `${who} invited you to ${what} ${whenIst(start)} (India time). It is on your Google Calendar, and on your dashboard on the day${link ? " with a link to join" : ""}.`,
  };
}

/** The notices not told before (`seen`), each event once. */
export function fresh(notices: Notice[], seen: ReadonlySet<string>): Notice[] {
  const told = new Set(seen);
  return notices.filter((n) => !told.has(n.key) && !!told.add(n.key));
}

/** Everything that changed on a primary calendar since `syncToken` (all of it, when there is none). */
async function changes(access: string, syncToken?: string): Promise<{ items: InviteEvent[]; syncToken: string } | "gone" | "failed"> {
  const items: InviteEvent[] = [];
  let pageToken: string | undefined;
  // ponytail: 20 pages of 2,500; a calendar bigger than that never finishes its first read.
  for (let page = 0; page < 20; page++) {
    const params = new URLSearchParams({
      maxResults: "2500",
      // Only what inviteNotice reads: never the guest list.
      fields:
        "nextPageToken,nextSyncToken,items(id,status,summary,start,recurrence,recurringEventId,organizer(email,displayName,self),attendees(self,responseStatus),hangoutLink,conferenceData(entryPoints(entryPointType,uri)),location,description)",
      ...(syncToken ? { syncToken } : {}),
      ...(pageToken ? { pageToken } : {}),
    });
    const res = await fetch(`https://www.googleapis.com/calendar/v3/calendars/primary/events?${params}`, {
      headers: { Authorization: `Bearer ${access}` },
    }).catch(() => null);
    // Google forgot where we were: read everything again, quietly.
    if (res?.status === 410) return "gone";
    if (!res?.ok) return "failed";
    const data = (await res.json()) as { items?: InviteEvent[]; nextPageToken?: string; nextSyncToken?: string };
    items.push(...(data.items ?? []));
    if (data.nextSyncToken) return { items, syncToken: data.nextSyncToken };
    if (!data.nextPageToken) return "failed";
    pageToken = data.nextPageToken;
  }
  return "failed";
}

type Calendar = { _id: Id<"echoCalendars">; userId: Id<"users">; refreshTokenEnc: string; syncToken?: string; ownerEmails: string[] };

export const checkInvites = internalAction({
  args: {},
  handler: async (ctx) => {
    const secret = process.env.ECHO_LINK_SECRET;
    if (!secret) return;
    const { calendars, staff } = await ctx.runQuery(internal.calendarInvites.calendars, {});
    const staffSet = new Set(staff);
    // Well inside an action's 10 minutes, and done before the next run starts.
    // ponytail: always the same order, so with hundreds of slow calendars the last ones wait; rotate the start then.
    const stopAt = Date.now() + 4 * 60_000;
    for (const cal of calendars as Calendar[]) {
      if (Date.now() > stopAt) break;
      try {
        const token = await googleToken({ refresh_token: await unseal(cal.refreshTokenEnc, secret), grant_type: "refresh_token" });
        // Access withdrawn or Google down: nothing now, try again next run. The dashboard asks them to reconnect.
        if (!token.access_token) continue;
        let first = !cal.syncToken;
        let got = await changes(token.access_token, cal.syncToken);
        if (got === "gone") {
          first = true;
          got = await changes(token.access_token);
        }
        if (typeof got === "string") continue;
        const now = Date.now();
        const notices = got.items
          .map((e) => inviteNotice(e, { now, ownerEmails: cal.ownerEmails, staff: staffSet }))
          .filter((n): n is Notice => n !== null);
        // The first read tells nothing: the invites already there are only marked as known.
        await ctx.runMutation(internal.calendarInvites.record, { calendarId: cal._id, syncToken: got.syncToken, notices, notify: !first });
      } catch (err) {
        // One person's trouble does not stop the others.
        console.error(`calendar invites: ${cal.userId}: ${err instanceof Error ? err.message : "failed"}`);
      }
    }
  },
});

/** Every connected staff calendar, and every staff email (lower case) to tell outside organisers apart. */
export const calendars = internalQuery({
  args: {},
  handler: async (ctx) => {
    const rows = await ctx.db.query("echoCalendars").collect();
    const users = new Map((await ctx.db.query("users").collect()).map((u) => [u._id, u]));
    const lower = (list: (string | undefined)[]) => list.filter((s): s is string => !!s).map((s) => s.toLowerCase());
    const staff = lower([...[...users.values()].filter((u) => u.role !== "client").map((u) => u.email), ...rows.map((r) => r.googleEmail)]);
    return {
      staff,
      calendars: rows
        .filter((r) => users.has(r.userId) && users.get(r.userId)?.role !== "client")
        .map((r) => ({
          _id: r._id,
          userId: r.userId,
          refreshTokenEnc: r.refreshTokenEnc,
          syncToken: r.syncToken,
          ownerEmails: lower([r.googleEmail, users.get(r.userId)?.email]),
        })),
    };
  },
});

/** Notes each new invite and tells its person, in one go, so two runs at once cannot tell it twice. */
export const record = internalMutation({
  args: {
    calendarId: v.id("echoCalendars"),
    syncToken: v.string(),
    notify: v.boolean(),
    notices: v.array(v.object({ key: v.string(), title: v.string(), message: v.string() })),
  },
  handler: async (ctx, { calendarId, syncToken, notify, notices }) => {
    const cal = await ctx.db.get(calendarId);
    // Disconnected meanwhile: keep nothing.
    if (!cal) return;
    const seen = new Set<string>();
    for (const n of notices) {
      const had = await ctx.db
        .query("calendarInvites")
        .withIndex("by_user_event", (q) => q.eq("userId", cal.userId).eq("eventId", n.key))
        .first();
      if (had) seen.add(n.key);
    }
    for (const n of fresh(notices, seen)) {
      await ctx.db.insert("calendarInvites", { userId: cal.userId, eventId: n.key });
      if (!notify) continue;
      await ctx.db.insert("notifications", {
        recipientId: cal.userId,
        type: "meeting_invite",
        title: n.title,
        message: n.message,
        // No one in the tracker sent it, so the person themselves.
        triggeredBy: cal.userId,
        read: false,
        createdAt: Date.now(),
      });
    }
    await ctx.db.patch(calendarId, { syncToken });
  },
});
