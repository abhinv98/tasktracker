import { v } from "convex/values";
import { action, internalAction, internalMutation, internalQuery, mutation, query, type ActionCtx, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { getAuthUserId } from "./lib/internalAuth";
import { myCandidate, recruitAccess } from "./lib/guards";
import { calendarCall, calendarEvents, canWriteCalendar } from "./lib/google";
import { unseal } from "./lib/echoKey";
import { standing, today } from "./lib/candidates";
import { cleanFields, type Fields } from "./lib/hrTrackers";
import { addInterview, tellInterviewer } from "./hrOps";
import {
  DAY,
  HORIZON_DAYS,
  busyOf,
  changeRefused,
  cleanSlots,
  clockIst,
  freeSlots,
  fromIst,
  icsAttachment,
  icsInvite,
  istDate,
  istTime,
  whenIst,
  type GoogleEvent,
  type Span,
} from "./lib/slots";

// ── INTERVIEW BOOKING ──────────────────────────────────────────
// Instead of Calendly. Each interviewer sets weekly free times (interviewSlots).
// HR picks a candidate's interviewer and round; the candidate gets a link
// (SITE_URL/book/<token>), picks a free slot, and that makes the interview row,
// a Google Calendar event with a Meet link on the interviewer's calendar, and
// four emails to the candidate: the invitation, the confirmation, and reminders
// a day and 30 minutes before. The page is public: the token is the only key,
// and everything it sends is checked again here.

const text = (fields: Fields, key: string) => (typeof fields[key] === "string" ? (fields[key] as string) : "");
const firstName = (name: string | undefined) => (name ?? "").trim().split(/\s+/)[0] || "our team";
const TOKEN = /^[A-Za-z0-9_-]{24}$/;
/** Which booking a reminder belongs to: every change of its time, the candidate's or HR's, makes it another one, so A to B to A sends one set. */
const seqOf = (i: { changes?: number; moves?: number }) => (i.changes ?? 0) + 1000 * (i.moves ?? 0);
/** An interview in one of these is over: its link stops working. */
const OVER = ["Completed", "Cancelled", "No Show"];

const FOOTER =
  "This is an automated, system-generated email. Please do not reply to it. If you want any clarification or want to talk more, write to hr@ecultify.com.";
/** What every candidate is told before the interview. ponytail: one text for all; make it a setting when HR wants to edit it. */
export const INSTRUCTIONS = [
  "Before the interview:",
  "1. Join from a laptop with a working camera and microphone.",
  "2. Sit somewhere quiet, with a steady internet connection.",
  "3. Keep your resume, and your portfolio if you have one, open to share.",
  "4. Join 5 minutes early. If you cannot make it, open your booking link and pick another time.",
].join("\n");

/* ── Slots: when someone takes interviews ───────────────────── */

/** Whose slots the caller may see and set: their own, and anyone's for HR and super admins. Null when not allowed. */
async function slotsTarget(ctx: QueryCtx, raw: string | undefined) {
  const meId = await getAuthUserId(ctx);
  const me = meId ? await ctx.db.get(meId) : null;
  if (!me) return null;
  const hr = me.isHR === true || me.isSuperAdmin === true;
  if (!raw || raw === me._id) return { me, hr, user: me };
  const id = hr ? ctx.db.normalizeId("users", raw) : null;
  const user = id ? await ctx.db.get(id) : null;
  if (!user || user.role === "client" || user.isReviewer === true) return null;
  return { me, hr, user };
}

const calendarOf = (ctx: QueryCtx, userId: Id<"users">) =>
  ctx.db.query("echoCalendars").withIndex("by_user", (q) => q.eq("userId", userId)).first();
const slotsOf = (ctx: QueryCtx, userId: Id<"users">) =>
  ctx.db.query("interviewSlots").withIndex("by_user", (q) => q.eq("userId", userId)).first();

export const slots = query({
  args: { userId: v.optional(v.string()) },
  handler: async (ctx, { userId }) => {
    const t = await slotsTarget(ctx, userId);
    if (!t) return null;
    const [row, calendar] = await Promise.all([slotsOf(ctx, t.user._id), calendarOf(ctx, t.user._id)]);
    const people = t.hr
      ? (await ctx.db.query("users").collect())
          .filter((u) => u.role !== "client" && u.isReviewer !== true)
          .map((u) => ({ _id: u._id, name: u.name ?? u.email ?? "Unnamed" }))
          .sort((a, b) => a.name.localeCompare(b.name))
      : null;
    return {
      userId: t.user._id,
      name: t.user.name ?? t.user.email ?? "Unnamed",
      self: t.user._id === t.me._id,
      windows: row?.windows ?? [],
      minutes: row?.minutes ?? 30,
      calendar: !calendar ? ("none" as const) : canWriteCalendar(calendar.scope) ? ("write" as const) : ("read" as const),
      people,
    };
  },
});

export const saveSlots = mutation({
  args: {
    userId: v.optional(v.string()),
    windows: v.array(v.object({ day: v.number(), start: v.string(), end: v.string() })),
    minutes: v.number(),
  },
  handler: async (ctx, args) => {
    const t = await slotsTarget(ctx, args.userId);
    if (!t) throw new Error("Not authorized");
    const clean = cleanSlots(args.windows, args.minutes);
    // Booking makes the event on their calendar: no free times without it.
    if (clean.windows.length && !canWriteCalendar((await calendarOf(ctx, t.user._id))?.scope)) {
      throw new Error(
        t.user._id === t.me._id
          ? "Connect Google Calendar first, so bookings go on your calendar"
          : `${firstName(t.user.name)} has to connect Google Calendar from their profile first`
      );
    }
    const row = await slotsOf(ctx, t.user._id);
    if (row) await ctx.db.patch(row._id, { ...clean, updatedAt: Date.now() });
    else await ctx.db.insert("interviewSlots", { userId: t.user._id, ...clean, updatedAt: Date.now() });
  },
});

/** Whether a link to book them would offer anything: free times set, and a calendar bookings can go on. */
async function bookable(ctx: QueryCtx, userId: Id<"users">) {
  const row = await slotsOf(ctx, userId);
  return !!row?.windows.length && canWriteCalendar((await calendarOf(ctx, userId))?.scope);
}

/** The interviewers a booking link can be sent for, for whoever schedules interviews. */
export const bookableInterviewers = query({
  args: {},
  handler: async (ctx) => {
    if (!(await recruitAccess(ctx))) return [];
    const out: Id<"users">[] = [];
    for (const row of await ctx.db.query("interviewSlots").collect()) {
      if (await bookable(ctx, row.userId)) out.push(row.userId);
    }
    return out;
  },
});

/* ── Inviting a candidate ───────────────────────────────────── */

/** The candidate's email: from their application, else what HR typed under Contact. */
async function emailOf(ctx: QueryCtx, candidate: Doc<"hrRecords">) {
  const applicantId = ctx.db.normalizeId("recruitCandidates", text(candidate.fields, "applicantId"));
  const applied = applicantId ? (await ctx.db.get(applicantId))?.email?.trim() : "";
  if (applied) return applied;
  const typed = text(candidate.fields, "contact").match(/[^\s<>,;]+@[^\s<>,;]+\.[a-z]{2,}/i);
  return typed?.[0] ?? "";
}

/** The position a candidate is for, by name, and its website id (for the email log). */
async function positionOf(ctx: QueryCtx, candidate: Doc<"hrRecords">) {
  const roundId = ctx.db.normalizeId("hrRecords", text(candidate.fields, "reqId"));
  const round = roundId ? await ctx.db.get(roundId) : null;
  const job = Number(round ? text(round.fields, "job") : text(candidate.fields, "job")) || undefined;
  const jobRow = job
    ? await ctx.db
        .query("recruitJobs")
        .withIndex("by_source", (q) => q.eq("sourceId", job))
        .first()
    : null;
  const name = (round && text(round.fields, "role")) || jobRow?.name || text(candidate.fields, "roleOriginal") || "the role";
  return { name, jobSourceId: jobRow ? job : undefined, jobName: jobRow?.name ?? name };
}

/**
 * HR (or whoever hires for the position) sends a candidate a link to book an
 * interview with this interviewer. The token is made here, in an action, so it
 * comes from real randomness: 144 bits from crypto.getRandomValues.
 */
export const invite = action({
  args: { candidateId: v.id("hrRecords"), interviewerId: v.id("users"), round: v.string() },
  handler: async (ctx, args): Promise<{ email: string }> => {
    const bytes = crypto.getRandomValues(new Uint8Array(18));
    const token = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_");
    // Auth carries over to the mutation, which does every check.
    return await ctx.runMutation(internal.booking._invite, { ...args, token });
  },
});

export const _invite = internalMutation({
  args: { candidateId: v.id("hrRecords"), interviewerId: v.id("users"), round: v.string(), token: v.string() },
  handler: async (ctx, { candidateId, interviewerId, round: rawRound, token }): Promise<{ email: string }> => {
    const access = await recruitAccess(ctx);
    if (!access) throw new Error("Recruitment is HR only");
    if (!process.env.SITE_URL) throw new Error("Booking links are not set up on the server yet");
    const candidate = await myCandidate(ctx, candidateId, access);
    if (!candidate || standing(candidate.fields) !== "Active") throw new Error("Candidate not found, or no longer in the running");
    const interviewer = await ctx.db.get(interviewerId);
    if (!interviewer || interviewer.role === "client" || interviewer.isReviewer === true) throw new Error("Interviewer: pick a team member");
    if (!(await bookable(ctx, interviewerId))) {
      throw new Error(`${firstName(interviewer.name)} has not set interview slots yet. Pick a date and time instead.`);
    }
    if (!(await emailOf(ctx, candidate))) throw new Error("This candidate has no email address. Add it under Contact / email first.");
    // Checked now as the interview row will be, so booking cannot fail on it later.
    const round = text(cleanFields("interviews", { candidateId, interviewer: interviewerId, round: rawRound }), "round");
    const now = Date.now();
    const theirs = await ctx.db
      .query("bookingInvites")
      .withIndex("by_candidate", (q) => q.eq("candidateId", candidateId))
      .collect();
    // Booked already for this round: the candidate changes it from the link they have.
    for (const i of theirs.filter((i) => i.round === round && i.interviewId)) {
      const row = await ctx.db.get(i.interviewId!);
      if (row && !OVER.includes(text(row.fields, "status")) && !row.fields.feedbackReceived && i.start) {
        throw new Error(`Already booked for ${whenIst(i.start)}. They can change the time from the link they have.`);
      }
    }
    // Sent before and not booked: the same link again, with this interviewer and a fresh 14 days.
    const open = theirs.find((i) => i.round === round && !i.interviewId);
    const fresh = { interviewerId, createdBy: access.user._id, createdAt: now, expiresAt: now + HORIZON_DAYS * DAY };
    let inviteId: Id<"bookingInvites">;
    if (open) {
      inviteId = open._id;
      await ctx.db.patch(open._id, fresh);
    } else {
      if (!TOKEN.test(token)) throw new Error("Could not make the link");
      inviteId = await ctx.db.insert("bookingInvites", { token, candidateId, round, ...fresh });
    }
    await ctx.scheduler.runAfter(0, internal.booking.sendEmail, { inviteId, kind: "invite" });
    return { email: await emailOf(ctx, candidate) };
  },
});

/* ── The public page ────────────────────────────────────────── */

/** Planned interviews of this interviewer in the tracker, as busy times. Booked ones are as long as their slot, others 45 minutes. */
async function trackerBusy(ctx: QueryCtx, interviewerId: Id<"users">, except?: Id<"hrRecords">): Promise<Span[]> {
  // ponytail: reads every booking of theirs and every interview row; index interviews by interviewer past a few thousand.
  const lengths = new Map<string, number>();
  for (const i of await ctx.db.query("bookingInvites").withIndex("by_interviewer", (q) => q.eq("interviewerId", interviewerId)).collect()) {
    if (i.interviewId) lengths.set(i.interviewId, i.minutes ?? 45);
  }
  const since = istDate(Date.now() - DAY);
  return (await ctx.db.query("hrRecords").withIndex("by_tracker", (q) => q.eq("tracker", "interviews")).collect())
    .filter(
      (r) =>
        r._id !== except &&
        r.fields.interviewer === interviewerId &&
        text(r.fields, "status") === "Planned" &&
        /^\d\d:\d\d$/.test(text(r.fields, "time")) &&
        text(r.fields, "date") >= since
    )
    .map((r) => {
      const start = fromIst(text(r.fields, "date"), text(r.fields, "time"));
      return { start, end: start + (lengths.get(r._id) ?? 45) * 60_000 };
    });
}

/** Everything about a link, or why it no longer works. Shared by the page and the booking itself. */
async function stateOf(ctx: QueryCtx, token: string) {
  if (!TOKEN.test(token)) return null;
  const invite = await ctx.db
    .query("bookingInvites")
    .withIndex("by_token", (q) => q.eq("token", token))
    .unique();
  if (!invite || invite.expiresAt < Date.now()) return null;
  const candidate = await ctx.db.get(invite.candidateId);
  if (!candidate || standing(candidate.fields) !== "Active") return null;
  const row = invite.interviewId ? await ctx.db.get(invite.interviewId) : null;
  // Booked, and the interview has since happened, been called off or deleted.
  if (invite.interviewId && (!row || OVER.includes(text(row.fields, "status")) || row.fields.feedbackReceived)) return null;
  const [slots, calendar, interviewer] = await Promise.all([
    slotsOf(ctx, invite.interviewerId),
    calendarOf(ctx, invite.interviewerId),
    ctx.db.get(invite.interviewerId),
  ]);
  // The booked time is what the row says now: HR may have moved it by hand.
  const booked =
    row && text(row.fields, "status") === "Planned" && /^\d\d:\d\d$/.test(text(row.fields, "time"))
      ? fromIst(text(row.fields, "date"), text(row.fields, "time"))
      : null;
  return {
    invite,
    row,
    booked,
    windows: slots?.windows ?? [],
    minutes: slots?.minutes ?? 30,
    sealed: calendar?.refreshTokenEnc ?? null,
    interviewer: firstName(interviewer?.name),
    position: (await positionOf(ctx, candidate)).name,
    busy: await trackerBusy(ctx, invite.interviewerId, row?._id),
  };
}

export const _state = internalQuery({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const s = await stateOf(ctx, token);
    // Said before the calendar is read, so the page shows it; _book checks it again.
    const refused = s?.row ? changeRefused(s.invite.changes, s.invite.changedAt, Date.now()) : "";
    return s && { windows: s.windows, minutes: s.minutes, sealed: s.sealed, busy: s.busy, booked: s.booked, interviewer: s.interviewer, position: s.position, refused };
  },
});

/** Busy times on the interviewer's Google Calendar from now to the horizon, or null when it cannot be read. */
async function googleBusy(sealed: string | null, now: number): Promise<Span[] | null> {
  const secret = process.env.ECHO_LINK_SECRET;
  if (!sealed || !secret) return null;
  const refresh = await unseal(sealed, secret).catch(() => null);
  if (!refresh) return null;
  // ponytail: one page of up to 2500 events covers 14 days of anyone's calendar.
  const got = await calendarEvents<GoogleEvent>(refresh, { timeMin: now, timeMax: now + (HORIZON_DAYS + 1) * DAY }, { maxResults: "2500" });
  return got.status === "ok" ? got.items.map(busyOf).filter((s): s is Span => !!s) : null;
}

type Page =
  | { state: "closed" }
  | { state: "open"; position: string; interviewer: string; minutes: number; booked: number | null; slots: number[]; problem: boolean };

/** What the booking page shows. Only this: no emails, no ids, nothing about anyone else. */
export const open = action({
  args: { token: v.string() },
  handler: async (ctx, { token }): Promise<Page> => {
    const s = await ctx.runQuery(internal.booking._state, { token });
    if (!s) return { state: "closed" };
    const now = Date.now();
    const google = await googleBusy(s.sealed, now);
    return {
      state: "open",
      position: s.position,
      interviewer: s.interviewer,
      minutes: s.minutes,
      booked: s.booked,
      // Not checked against their calendar, nothing is offered.
      slots: google ? freeSlots({ windows: s.windows, minutes: s.minutes, busy: [...s.busy, ...google], now }) : [],
      problem: !google,
    };
  },
});

const CLOSED = "This link no longer works. Write to hr@ecultify.com if you need help.";
const TAKEN = "That time is no longer free. Please pick another.";

/** The candidate picks a slot. Checked against their calendar here, and against everything else again in the mutation. */
export const book = action({
  args: { token: v.string(), start: v.number() },
  handler: async (ctx, { token, start }): Promise<{ ok: boolean; reason?: string }> => {
    const s = await ctx.runQuery(internal.booking._state, { token });
    if (!s) return { ok: false, reason: CLOSED };
    if (start === s.booked) return { ok: true };
    if (s.refused) return { ok: false, reason: s.refused };
    const now = Date.now();
    const google = await googleBusy(s.sealed, now);
    if (!google) return { ok: false, reason: "We could not check the interviewer's calendar just now. Please try again in a few minutes." };
    if (!freeSlots({ windows: s.windows, minutes: s.minutes, busy: [...s.busy, ...google], now }).includes(start)) return { ok: false, reason: TAKEN };
    return await ctx.runMutation(internal.booking._book, { token, start });
  },
});

export const _book = internalMutation({
  args: { token: v.string(), start: v.number() },
  handler: async (ctx, { token, start }): Promise<{ ok: boolean; reason?: string }> => {
    const s = await stateOf(ctx, token);
    if (!s) return { ok: false, reason: CLOSED };
    if (start === s.booked) return { ok: true };
    const now = Date.now();
    const { invite, row } = s;
    // A change of a booked time: each one tells the interviewer, moves their event and sends emails, so a few, spaced out.
    const refused = row ? changeRefused(invite.changes, invite.changedAt, now) : "";
    if (refused) return { ok: false, reason: refused };
    // Again, inside the one transaction: the windows, the notice, and nobody else booked into it meanwhile.
    if (!freeSlots({ windows: s.windows, minutes: s.minutes, busy: s.busy, now }).includes(start)) return { ok: false, reason: TAKEN };
    const at = { date: istDate(start), time: istTime(start) };
    let interviewId: Id<"hrRecords">;
    if (row) {
      const after = {
        ...row.fields,
        ...at,
        status: "Planned",
        mode: "Google Meet",
        feedbackDue: istDate(start + DAY),
        lastUpdate: today(),
      };
      await ctx.db.patch(row._id, { fields: after, updatedAt: now });
      await tellInterviewer(ctx, row._id, row.fields, after, invite.createdBy, false);
      interviewId = row._id;
    } else {
      // The same row HR's own Schedule makes: the interviewer is told in the app and sees it on their dashboard.
      interviewId = await addInterview(
        ctx,
        { candidateId: invite.candidateId, round: invite.round || null, interviewer: invite.interviewerId, mode: "Google Meet", ...at },
        invite.createdBy,
        false
      );
    }
    const changes = (invite.changes ?? 0) + (row ? 1 : 0);
    const seq = seqOf({ changes, moves: invite.moves });
    await ctx.db.patch(invite._id, {
      interviewId,
      start,
      minutes: s.minutes,
      // The link keeps working up to the interview, for the reminders and for changing it.
      expiresAt: Math.max(invite.expiresAt, start),
      ...(row ? { changes, changedAt: now } : {}),
    });
    // The calendar event and Meet link, then the interviewer's invite and the candidate's confirmation.
    await ctx.scheduler.runAfter(0, internal.booking.afterBooking, { inviteId: invite._id, start, changed: !!row });
    // Each reminder checks this booking (time and change count, so A to B to A sends one set) still stands before it goes.
    if (start - DAY > now) await ctx.scheduler.runAt(start - DAY, internal.booking.sendEmail, { inviteId: invite._id, kind: "day", start, seq });
    await ctx.scheduler.runAt(start - 30 * 60_000, internal.booking.sendEmail, { inviteId: invite._id, kind: "soon", start, seq });
    return { ok: true };
  },
});

/* ── After booking: Google Calendar and the emails ──────────── */

export const _context = internalQuery({
  args: { inviteId: v.id("bookingInvites") },
  handler: async (ctx, { inviteId }) => {
    const invite = await ctx.db.get(inviteId);
    const candidate = invite ? await ctx.db.get(invite.candidateId) : null;
    if (!invite || !candidate) return null;
    const row = invite.interviewId ? await ctx.db.get(invite.interviewId) : null;
    const [interviewer, calendar, slots, position] = await Promise.all([
      ctx.db.get(invite.interviewerId),
      calendarOf(ctx, invite.interviewerId),
      slotsOf(ctx, invite.interviewerId),
      positionOf(ctx, candidate),
    ]);
    return {
      invite,
      interviewId: row?._id ?? null,
      // Still on, at the time it was booked for, and the candidate still in the running.
      standing:
        !!row &&
        standing(candidate.fields) === "Active" &&
        invite.start !== undefined &&
        text(row.fields, "status") === "Planned" &&
        text(row.fields, "date") === istDate(invite.start) &&
        text(row.fields, "time") === istTime(invite.start),
      // Only a real Meet address goes into emails and the .ics, whatever was typed on the row.
      meetLink: row ? isMeet(text(row.fields, "meetLink")) : "",
      to: { email: await emailOf(ctx, candidate), name: text(candidate.fields, "name") || "there" },
      interviewer: firstName(interviewer?.name),
      sealed: calendar && canWriteCalendar(calendar.scope) ? calendar.refreshTokenEnc : null,
      minutes: invite.minutes ?? slots?.minutes ?? 30,
      position,
      link: `${process.env.SITE_URL}/book/${invite.token}`,
    };
  },
});

type Context = NonNullable<Awaited<ReturnType<typeof contextOf>>>;
const contextOf = (ctx: ActionCtx, inviteId: Id<"bookingInvites">) => ctx.runQuery(internal.booking._context, { inviteId });

type GoogleMade = { id?: string; hangoutLink?: string; conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] } };
const isMeet = (url: string | undefined) => (url && /^https:\/\/meet\.google\.com\/[a-z0-9-]+$/i.test(url) ? url : "");

export const afterBooking = internalAction({
  args: { inviteId: v.id("bookingInvites"), start: v.number(), changed: v.boolean() },
  handler: async (ctx, { inviteId, start, changed }): Promise<void> => {
    const c = await contextOf(ctx, inviteId);
    // Moved again since: that booking's own run does this.
    if (!c || c.invite.start !== start || !c.standing || !c.interviewId) return;
    let { meetLink } = c;
    let eventId = c.invite.eventId;
    let problem = "";
    const secret = process.env.ECHO_LINK_SECRET;
    const refresh = c.sealed && secret ? await unseal(c.sealed, secret).catch(() => null) : null;
    if (!refresh) problem = "the interviewer's Google Calendar is not connected for booking";
    else {
      const when = (ms: number) => ({ dateTime: `${istDate(ms)}T${istTime(ms)}:00+05:30`, timeZone: "Asia/Kolkata" });
      const times = { start: when(start), end: when(start + c.minutes * 60_000) };
      // sendUpdates=none: the candidate's invite is our own email, with its .ics.
      const got = eventId
        ? await calendarCall<GoogleMade>(refresh, `events/${encodeURIComponent(eventId)}?conferenceDataVersion=1&sendUpdates=none`, { method: "PATCH", body: times })
        : await calendarCall<GoogleMade>(refresh, "events?conferenceDataVersion=1&sendUpdates=none", {
            method: "POST",
            body: {
              ...times,
              summary: `Interview: ${c.to.name} for ${c.position.name}`,
              description: [c.invite.round, "Booked by the candidate from the Ecultify booking page."].filter(Boolean).join("\n"),
              attendees: [{ email: c.to.email, displayName: c.to.name }],
              conferenceData: { createRequest: { requestId: `${inviteId}-${start}-${Date.now()}`, conferenceSolutionKey: { type: "hangoutsMeet" } } },
            },
          });
      if (got.status === "ok") {
        eventId = got.data.id ?? eventId;
        meetLink = isMeet(got.data.hangoutLink) || isMeet(got.data.conferenceData?.entryPoints?.find((p) => p.entryPointType === "video")?.uri) || meetLink;
        if (!meetLink) problem = "Google made the calendar event but gave no Meet link";
      } else {
        problem = got.status === "reconnect" ? "the interviewer has to reconnect Google Calendar" : "Google Calendar did not answer";
      }
    }
    await ctx.runMutation(internal.booking._afterGoogle, { inviteId, start, eventId, meetLink, problem });
    // The interviewer's invite (their Zoho calendar), now with the Meet link.
    await ctx.scheduler.runAfter(0, internal.hrOps.sendInterviewInvite, { id: c.interviewId });
    await send(ctx, { ...c, meetLink }, changed ? "changed" : "booked", start);
  },
});

/** The booking stands as it was made: the Meet link goes on the row, and a Google problem is written there for HR. */
export const _afterGoogle = internalMutation({
  args: { inviteId: v.id("bookingInvites"), start: v.number(), eventId: v.optional(v.string()), meetLink: v.string(), problem: v.string() },
  handler: async (ctx, { inviteId, start, eventId, meetLink, problem }) => {
    const invite = await ctx.db.get(inviteId);
    if (!invite || invite.start !== start || !invite.interviewId) return;
    if (eventId) await ctx.db.patch(inviteId, { eventId });
    const row = await ctx.db.get(invite.interviewId);
    if (!row) return;
    const notes = text(row.fields, "notes");
    const said = problem ? `Booking: no Meet link was made (${problem}). Add one under Meet link and tell the candidate.` : "";
    await ctx.db.patch(row._id, {
      fields: {
        ...row.fields,
        ...(meetLink ? { meetLink } : {}),
        ...(said ? { notes: (notes ? `${notes}\n${said}` : said).slice(-5000) } : {}),
      },
      updatedAt: Date.now(),
    });
  },
});

type Kind = "invite" | "booked" | "changed" | "day" | "soon";

/** The invitation, and the two reminders: each re-checks before it goes. */
export const sendEmail = internalAction({
  args: {
    inviteId: v.id("bookingInvites"),
    kind: v.union(v.literal("invite"), v.literal("day"), v.literal("soon")),
    start: v.optional(v.number()),
    /** A reminder's booking: the invite's change count when it was made. */
    seq: v.optional(v.number()),
  },
  handler: async (ctx, { inviteId, kind, start, seq }): Promise<void> => {
    const c = await contextOf(ctx, inviteId);
    if (!c) return;
    // Invited, and booked before this went: the confirmation says it all.
    if (kind === "invite" ? !!c.invite.interviewId : !(c.standing && c.invite.start === start && seqOf(c.invite) === (seq ?? 0))) return;
    await send(ctx, c, kind, start ?? 0);
  },
});

const TEMPLATE: Record<Kind, string> = {
  invite: "Interview: invitation to book",
  booked: "Interview: booking confirmed",
  changed: "Interview: time changed",
  day: "Interview: reminder a day before",
  soon: "Interview: reminder 30 minutes before",
};

/** One email to the candidate through ZeptoMail, logged where Email activity reads it. */
async function send(ctx: ActionCtx, c: Context, kind: Kind, start: number) {
  // The two reminders come from the recruitment address; the invitation and the booking itself from the meetings one.
  const from =
    kind === "day" || kind === "soon"
      ? (process.env.RECRUIT_FROM_EMAIL ?? "recruitment@ecultify.com")
      : (process.env.MEET_FROM_EMAIL ?? "meet.bot@ecultify.com");
  if (!c.to.email) return;
  const position = c.position.name;
  const round = c.invite.round ? ` (${c.invite.round})` : "";
  const when = `${whenIst(start)} (India time)`;
  const join = c.meetLink ? `Join on Google Meet: ${c.meetLink}` : "The Google Meet link will be sent to you before the interview.";
  const [subject, ...lines] = {
    invite: [
      `Book your interview for ${position}`,
      `Thank you for applying for ${position} at Ecultify. We would like to invite you to an interview${round} with ${c.interviewer}.`,
      `Please pick a time that suits you here:\n${c.link}`,
      `The interview is on Google Meet and takes about ${c.minutes} minutes. The link works for 14 days, and you can open it again to change the time.`,
    ],
    booked: [
      `Interview booked: ${whenIst(start)}`,
      `Your interview for ${position}${round} with ${c.interviewer} is booked for ${when}. It takes about ${c.minutes} minutes.`,
      join,
      INSTRUCTIONS,
      `To change the time, open your booking link:\n${c.link}`,
      "The attached invite adds it to your calendar.",
    ],
    changed: [
      `Interview time changed: ${whenIst(start)}`,
      `Your interview for ${position}${round} with ${c.interviewer} is now on ${when}. It takes about ${c.minutes} minutes.`,
      join,
      INSTRUCTIONS,
      `To change the time again, open your booking link:\n${c.link}`,
      "The attached invite updates it in your calendar.",
    ],
    day: [
      `Reminder: your interview is tomorrow at ${clockIst(start)}`,
      `This is a reminder of your interview for ${position}${round} with ${c.interviewer} on ${when}.`,
      join,
      INSTRUCTIONS,
      `If you cannot make it, pick another time here:\n${c.link}`,
    ],
    soon: [
      "Your interview starts in 30 minutes",
      `Your interview for ${position}${round} with ${c.interviewer} starts at ${when}.`,
      join,
    ],
  }[kind];
  const body = [`Hi ${firstName(c.to.name)},`, ...lines, "Regards,\nEcultify Recruitment", FOOTER].join("\n\n");
  const ics =
    kind === "booked" || kind === "changed"
      ? icsInvite({
          uid: `booking-${c.invite._id}@tasktracker.ecultify.com`,
          sequence: Math.floor(Date.now() / 1000),
          when: { start, minutes: c.minutes },
          title: `Interview with Ecultify: ${position}`,
          details: [join, INSTRUCTIONS, `Change the time: ${c.link}`].join("\n\n"),
          location: c.meetLink || undefined,
          organizer: { name: "Ecultify Recruitment", email: from },
          attendee: { name: c.to.name, email: c.to.email },
        })
      : null;
  await deliver(ctx, { from, to: c.to, subject, body, ics, position: c.position, template: TEMPLATE[kind] });
}

type Position = Awaited<ReturnType<typeof positionOf>>;

type Mail = { from: string; fromName?: string; to: { email: string; name: string }; subject: string; body: string; ics: string | null };

/** One email through ZeptoMail. Returns what went wrong, or "". */
async function post(m: Mail) {
  const token = process.env.ZEPTO_API_TOKEN;
  if (!token) return "ZEPTO_API_TOKEN is not configured";
  try {
    const res = await fetch("https://api.zeptomail.com/v1.1/email", {
      method: "POST",
      headers: { Authorization: token, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        from: { address: m.from, name: m.fromName ?? "Ecultify Recruitment" },
        to: [{ email_address: { address: m.to.email, name: m.to.name } }],
        subject: m.subject,
        textbody: m.body,
        ...(m.ics ? { attachments: [icsAttachment(m.ics)] } : {}),
      }),
    });
    return res.ok ? "" : `HTTP ${res.status} | ${(await res.text()).slice(0, 300)}`;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** One email to a candidate through ZeptoMail, logged where Email activity reads it. Returns what went wrong, or "". */
async function deliver(ctx: ActionCtx, m: Mail & { position: Position; template: string }) {
  const error = await post(m);
  if (error) console.error("candidate email failed", m.template, error);
  // Email activity lists sends by position; one with none is not logged.
  if (m.position.jobSourceId !== undefined) {
    await ctx.runMutation(internal.recruitment._logSend, {
      jobSourceId: m.position.jobSourceId,
      jobName: m.position.jobName,
      contactEmail: m.to.email,
      contactName: m.to.name,
      templateName: m.template,
      smtpFrom: m.from,
      status: error ? "failed" : "sent",
      error,
    });
  }
  return error;
}

/* ── An interview HR scheduled by hand: the candidate's email ── */

/** What the candidate's email needs, and what they were last told (kept beside the fields, like calEventId). */
export const _scheduled = internalQuery({
  args: { id: v.id("hrRecords") },
  handler: async (ctx, { id }) => {
    const row = await ctx.db.get(id);
    if (!row || row.tracker !== "interviews") return null;
    const candidateId = ctx.db.normalizeId("hrRecords", text(row.fields, "candidateId"));
    const candidate = candidateId ? await ctx.db.get(candidateId) : null;
    if (!candidate) return null;
    const interviewerId = ctx.db.normalizeId("users", text(row.fields, "interviewer"));
    const interviewer = interviewerId ? await ctx.db.get(interviewerId) : null;
    const booking = await ctx.db.query("bookingInvites").withIndex("by_interview", (q) => q.eq("interviewId", id)).first();
    const eventBy = booking ? booking.interviewerId : ctx.db.normalizeId("users", text(row.fields, "calEventBy"));
    const eventId = booking ? (booking.eventId ?? "") : text(row.fields, "calEventId");
    return {
      // A booking tells its own candidate (afterBooking).
      booked: !!booking,
      bookingId: booking?._id ?? null,
      /** Their own link to pick a time, where they booked this one. */
      link: booking && process.env.SITE_URL ? `${process.env.SITE_URL}/book/${booking.token}` : "",
      /** Its event on Google Calendar, and whose calendar it is on. */
      eventId,
      eventBy: eventBy ?? null,
      status: text(row.fields, "status"),
      date: text(row.fields, "date"),
      time: text(row.fields, "time"),
      mode: text(row.fields, "mode"),
      round: text(row.fields, "round"),
      // What HR typed, or Google made: any web address (a Zoom or Teams link is as good).
      meetLink: /^https:\/\/\S+$/.test(text(row.fields, "meetLink").trim()) ? text(row.fields, "meetLink").trim() : "",
      to: { email: await emailOf(ctx, candidate), name: text(candidate.fields, "name") || "there" },
      interviewer: firstName(interviewer?.name),
      interviewerId: interviewerId ?? "",
      /** Where the interviewer's own invite went (hrOps.sendInterviewInvite): "" when their account has no email. */
      interviewerMail: interviewer?.email ? { email: interviewer.email, name: interviewer.name ?? interviewer.email } : null,
      position: await positionOf(ctx, candidate),
      told: text(row.fields, "candidateTold"),
      /** The calendar entry the candidate already has, when they booked it and HR took it over since (_handEdit). */
      inviteUid: text(row.fields, "inviteUid"),
    };
  },
});

/**
 * Marks what the candidate is about to be told, so two runs at once send one email. `fresh` is false when
 * they were told just this already, or when the interview is no longer in the state the email is about
 * (`planned`: still on, or still off), as when a cancel is undone within the second.
 */
export const _claim = internalMutation({
  args: { id: v.id("hrRecords"), key: v.string(), planned: v.boolean() },
  handler: async (ctx, { id, key, planned }) => {
    const row = await ctx.db.get(id);
    const was = row ? text(row.fields, "candidateTold") : "";
    if (!row || was === key || (text(row.fields, "status") === "Planned") !== planned) return { fresh: false, was };
    await ctx.db.patch(id, { fields: { ...row.fields, candidateTold: key } });
    return { fresh: true, was };
  },
});

/** Puts back what the candidate was last told after a send that failed, and tells whoever scheduled it what did not reach someone. */
export const _told = internalMutation({
  args: { id: v.id("hrRecords"), told: v.optional(v.string()), by: v.optional(v.id("users")), title: v.string(), message: v.string() },
  handler: async (ctx, { id, told, by, title, message }) => {
    const row = await ctx.db.get(id);
    if (row && told !== undefined) await ctx.db.patch(id, { fields: { ...row.fields, candidateTold: told } });
    if (by && title) await ctx.db.insert("notifications", { recipientId: by, type: "interview", title, message, link: `/interview/${id}`, triggeredBy: by, read: false, createdAt: Date.now() });
  },
});

const OFF = "off";

/**
 * HR changed, by hand, an interview its candidate booked from their link.
 * A new time with the same interviewer: the booking moves with it ("synced"), and afterBooking moves the
 * Google event, emails the interviewer and the candidate the new time, and the reminders are set for it.
 * The candidate's link still works; HR's change does not count against their own changes.
 * Another interviewer, or a time already past: their slots and their calendar are not this booking's, so
 * the interview becomes an ordinary one HR scheduled ("handed"): the booking and its link go, the row takes over the Google event (planInterview
 * takes it off the old calendar and makes one on the new) and the calendar entry the candidate has
 * (tellCandidate updates that one, not a second).
 */
export const _handEdit = internalMutation({
  args: { id: v.id("hrRecords") },
  handler: async (ctx, { id }): Promise<"none" | "synced" | "handed"> => {
    const booking = await ctx.db.query("bookingInvites").withIndex("by_interview", (q) => q.eq("interviewId", id)).first();
    const row = await ctx.db.get(id);
    if (!booking || !row || text(row.fields, "status") !== "Planned") return "none";
    const now = Date.now();
    const timed = /^\d\d:\d\d$/.test(text(row.fields, "time"));
    const start = timed ? fromIst(text(row.fields, "date"), text(row.fields, "time")) : NaN;
    // Another interviewer, or a time already past (an interview being written down): no longer the booking's.
    if (text(row.fields, "interviewer") !== booking.interviewerId || (timed && !(start > now))) {
      await ctx.db.patch(id, {
        fields: {
          ...row.fields,
          ...(booking.eventId ? { calEventId: booking.eventId, calEventBy: booking.interviewerId } : {}),
          inviteUid: `booking-${booking._id}@tasktracker.ecultify.com`,
          candidateTold: "booked",
        },
      });
      // Gone, not kept: sent again for this round it would be a second interview under the calendar entry this one keeps.
      await ctx.db.delete(booking._id);
      return "handed";
    }
    if (!timed || booking.start === start) return "none";
    const moves = (booking.moves ?? 0) + 1;
    await ctx.db.patch(booking._id, { start, moves, expiresAt: Math.max(booking.expiresAt, start) });
    const seq = seqOf({ changes: booking.changes, moves });
    await ctx.scheduler.runAfter(0, internal.booking.afterBooking, { inviteId: booking._id, start, changed: true });
    if (start - DAY > now) await ctx.scheduler.runAt(start - DAY, internal.booking.sendEmail, { inviteId: booking._id, kind: "day", start, seq });
    // Moved to within the half hour: the email about the new time is the reminder.
    if (start - 30 * 60_000 > now) await ctx.scheduler.runAt(start - 30 * 60_000, internal.booking.sendEmail, { inviteId: booking._id, kind: "soon", start, seq });
    return "synced";
  },
});

/** Someone's Google connection, sealed, if it may still change events. Read when it is needed, never passed along. */
export const _sealedOf = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const calendar = await calendarOf(ctx, userId);
    return calendar && canWriteCalendar(calendar.scope) ? calendar.refreshTokenEnc : null;
  },
});

/**
 * An interview that is off lets go of what it held. Its Google event, once deleted (`eventId`, and only if
 * the row still points at that one: it may have been planned afresh meanwhile). And the candidate's booking:
 * the interview is from then on an ordinary one, which HR can put back on like any other. The link is dead
 * for a cancelled or deleted interview; for one to be rescheduled it works again, for a fresh 14 days.
 */
export const _released = internalMutation({
  args: { id: v.id("hrRecords"), eventId: v.string(), bookingId: v.union(v.id("bookingInvites"), v.null()), again: v.boolean() },
  handler: async (ctx, { id, eventId, bookingId, again }) => {
    const booking = bookingId ? await ctx.db.get(bookingId) : null;
    const now = Date.now();
    if (booking?.interviewId === id) {
      await ctx.db.patch(booking._id, { interviewId: undefined, start: undefined, eventId: undefined, expiresAt: again ? Math.max(booking.expiresAt, now + HORIZON_DAYS * DAY) : now });
    }
    const row = await ctx.db.get(id);
    if (!row || !eventId || text(row.fields, "calEventId") !== eventId) return;
    const fields = { ...row.fields };
    delete fields.calEventId;
    delete fields.calEventBy;
    await ctx.db.patch(id, { fields });
  },
});

/** The interviewer's own emailed invite (hrOps.sendInterviewInvite, the same uid) leaves their calendar. */
async function cancelInterviewer(id: Id<"hrRecords">, to: { email: string; name: string }, title: string, date: string, time: string, what: string, word: string) {
  const timed = /^\d\d:\d\d$/.test(time);
  const when = timed ? whenIst(fromIst(date, time)) : date;
  const hr = process.env.ZEPTO_FROM_EMAIL ?? "hr@ecultify.com";
  const error = await post({
    from: hr,
    fromName: process.env.ZEPTO_FROM_NAME ?? "HR Team",
    to,
    subject: `${word}: ${title}, ${when}`,
    body: `${title}\n${when}\n\nThis interview ${what}.\n\nOpen the attached file to take it out of your calendar.`,
    ics: icsInvite({
      uid: `${id}@tasktracker.ecultify.com`,
      sequence: Math.floor(Date.now() / 1000),
      when: timed ? { start: fromIst(date, time), minutes: 45 } : { day: date },
      title,
      details: `${word}.`,
      organizer: { name: "Ecultify HR", email: hr },
      attendee: to,
      cancelled: true,
    }),
  });
  if (error) console.error("interviewer cancellation failed", error);
}

export const _mailOf = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const user = await ctx.db.get(userId);
    return user?.email ? { email: user.email, name: user.name ?? user.email } : null;
  },
});

/** An interview given to another interviewer: the one it was with has it taken out of their calendar, at the time it had then. */
export const interviewerOff = internalAction({
  args: { id: v.id("hrRecords"), userId: v.id("users"), title: v.string(), date: v.string(), time: v.string() },
  handler: async (ctx, { id, userId, title, date, time }): Promise<void> => {
    const to = await ctx.runQuery(internal.booking._mailOf, { userId });
    if (!to || date < istDate(Date.now())) return;
    await cancelInterviewer(id, to, title, date, time, "has been given to another interviewer", "No longer yours");
  },
});

type Scheduled = NonNullable<Awaited<ReturnType<typeof scheduledOf>>>;
const scheduledOf = (ctx: ActionCtx, id: Id<"hrRecords">) => ctx.runQuery(internal.booking._scheduled, { id });

/**
 * An interview that was planned is off: cancelled, marked rescheduled, or deleted (`gone` is then what
 * _scheduled read before the row went). Its event leaves the interviewer's Google Calendar, and a candidate
 * who was told of it (by our email, or by booking it themselves) is emailed that it is off, with a file
 * that takes it out of their calendar. Only for a day not yet past (an old interview keeps its event, and
 * nobody is emailed about it); once for a given time. One they booked themselves is let go by its booking
 * (_released), and when it is to be rescheduled their email carries their link to pick the new time.
 * `quiet`: the candidate is not emailed (lib/candidates.ts callOffInterviews: they are out of the running).
 */
export const calledOff = internalAction({
  // ponytail: `gone` is _scheduled's own answer passed back by hrOps.remove, so it is not validated field by field.
  // `interviewer`: who it was with when called off, where the same save also gave it to someone else.
  args: { id: v.id("hrRecords"), by: v.optional(v.id("users")), gone: v.optional(v.any()), interviewer: v.optional(v.id("users")), quiet: v.optional(v.boolean()) },
  handler: async (ctx, { id, by, gone, interviewer, quiet }): Promise<void> => {
    const it = (gone as Scheduled | undefined) ?? (await scheduledOf(ctx, id));
    if (!it || !(gone ? it.status === "Planned" : ["Cancelled", "Rescheduled"].includes(it.status))) return;
    const moved = !gone && it.status === "Rescheduled";

    if (it.date < istDate(Date.now())) return;

    const secret = process.env.ECHO_LINK_SECRET;
    const sealed = it.eventId && it.eventBy ? await ctx.runQuery(internal.booking._sealedOf, { userId: it.eventBy }) : null;
    const refresh = sealed && secret ? await unseal(sealed, secret).catch(() => null) : null;
    // sendUpdates=none: the candidate hears from our own email below.
    const deleted = refresh ? (await calendarCall(refresh, `events/${encodeURIComponent(it.eventId)}?sendUpdates=none`, { method: "DELETE" })).status === "ok" : false;
    await ctx.runMutation(internal.booking._released, { id, eventId: deleted ? it.eventId : "", bookingId: it.bookingId, again: moved });

    const timed = /^\d\d:\d\d$/.test(it.time);
    const start = timed ? fromIst(it.date, it.time) : NaN;
    const theirs = interviewer ? await ctx.runQuery(internal.booking._mailOf, { userId: interviewer }) : it.interviewerMail;
    if (theirs) {
      await cancelInterviewer(id, theirs, `Interview: ${it.to.name} for ${it.position.name}`, it.date, it.time, moved ? "is to be rescheduled and will not take place at this time" : gone ? "was removed" : "is cancelled", moved ? "To be rescheduled" : "Cancelled");
    }
    // Told it was on: by booking it, or by our email since it was last called off.
    const knew = it.booked || (!!it.told && !it.told.startsWith(OFF));
    if (quiet || !knew || !it.to.email || !(start > Date.now())) return;
    const key = [OFF, it.date, it.time].join(" ");
    const was = gone ? it.told : await ctx.runMutation(internal.booking._claim, { id, key, planned: false });
    if (typeof was !== "string" && !was.fresh) return;
    const position = it.position.name;
    const when = `${whenIst(start)} (India time)`;
    const from = process.env.MEET_FROM_EMAIL ?? "meet.bot@ecultify.com";
    const error = await deliver(ctx, {
      from,
      to: it.to,
      subject: `${moved ? "Interview to be rescheduled" : "Interview cancelled"}: ${whenIst(start)}`,
      body: [
        `Hi ${firstName(it.to.name)},`,
        moved
          ? `Your interview for ${position}${it.round ? ` (${it.round})` : ""} at Ecultify on ${when} will not take place at that time. ${it.link ? `Please pick a new time here:\n${it.link}` : "We will send you the new time."}`
          : `Your interview for ${position}${it.round ? ` (${it.round})` : ""} at Ecultify on ${when} has been cancelled.`,
        "The attached file takes it out of your calendar.",
        "Regards,\nEcultify Recruitment",
        FOOTER,
      ].join("\n\n"),
      ics: icsInvite({
        // The same event they were sent: a booking's, or the one HR scheduled.
        uid: it.bookingId ? `booking-${it.bookingId}@tasktracker.ecultify.com` : it.inviteUid || `interview-${id}@tasktracker.ecultify.com`,
        sequence: Math.floor(Date.now() / 1000),
        when: { start, minutes: 45 },
        title: `Interview with Ecultify: ${position}`,
        details: moved ? "To be rescheduled." : "Cancelled.",
        organizer: { name: "Ecultify Recruitment", email: from },
        attendee: { name: it.to.name, email: it.to.email },
        cancelled: true,
      }),
      position: it.position,
      template: moved ? "Interview: to be rescheduled" : "Interview: cancelled",
    });
    if (!error) return;
    await ctx.runMutation(internal.booking._told, {
      id,
      ...(typeof was === "string" ? {} : { told: was.was }),
      ...(by ? { by } : {}),
      title: `${it.to.name} was not told`,
      message: `The email saying their interview on ${when} is ${moved ? "being rescheduled" : "cancelled"} did not go (${it.to.email}). Tell them yourself.`,
    });
  },
});

/**
 * The candidate's own email for an interview HR scheduled by hand: when it is, with whom, how to join, and
 * an invite for their calendar; again when its time, interviewer, mode or link changes (calledOff tells
 * them when it is cancelled). Only for a time still ahead:
 * an interview written down afterwards emails nobody. Whoever scheduled it is told when the candidate could
 * not be reached (no email on record, no time set, a send that failed) and when an online interview went
 * out with no link to join.
 */
export const tellCandidate = internalAction({
  args: { id: v.id("hrRecords"), by: v.optional(v.id("users")) },
  handler: async (ctx, { id, by }): Promise<void> => {
    const it = await ctx.runQuery(internal.booking._scheduled, { id });
    if (!it || it.booked || !it.date) return;
    const tell = (title: string, message: string, told?: string) => ctx.runMutation(internal.booking._told, { id, ...(told !== undefined ? { told } : {}), ...(by ? { by } : {}), title, message });
    const position = it.position.name;
    const round = it.round ? ` (${it.round})` : "";
    const timed = /^\d\d:\d\d$/.test(it.time);
    const start = timed ? fromIst(it.date, it.time) : NaN;
    const when = `${timed ? whenIst(start) : it.date} (India time)`;
    const from = process.env.MEET_FROM_EMAIL ?? "meet.bot@ecultify.com";
    const invite = (o: { details: string; location?: string }) =>
      icsInvite({
        // The entry they already have, when they booked it themselves first.
        uid: it.inviteUid || `interview-${id}@tasktracker.ecultify.com`,
        sequence: Math.floor(Date.now() / 1000),
        when: { start, minutes: 45 },
        title: `Interview with Ecultify: ${position}`,
        organizer: { name: "Ecultify Recruitment", email: from },
        attendee: { name: it.to.name, email: it.to.email },
        ...o,
      });
    const letter = (...lines: string[]) => [`Hi ${firstName(it.to.name)},`, ...lines, "Regards,\nEcultify Recruitment", FOOTER].filter(Boolean).join("\n\n");

    if (it.status !== "Planned") return;
    if (!timed) {
      // A day with no time is not an invitation. Said only for a day still to come: an old interview being written down needs no reminder.
      if (it.date >= istDate(Date.now())) await tell(`No invite sent to ${it.to.name} yet`, `Their interview for ${position} on ${it.date} has no time, so it was not emailed to them. Set the time on the interview and it goes.`);
      return;
    }
    if (!(start > Date.now())) return;
    if (!it.to.email) {
      return void (await tell(`No invite sent: ${it.to.name} has no email`, `Their interview for ${position} on ${when} could not be emailed to them: there is no email on their application or under Contact. Tell them yourself.`));
    }
    const { fresh, was } = await ctx.runMutation(internal.booking._claim, { id, key: [it.date, it.time, it.interviewerId, it.mode, it.meetLink].join(" "), planned: true });
    if (!fresh) return;
    // In person or by phone there is nothing to join; anything else (Google Meet, a Zoom link under Other) is joined from its link.
    const remote = !["In Person", "Phone"].includes(it.mode);
    const link = remote ? it.meetLink : "";
    const awaited = ["", "Google Meet"].includes(it.mode) && !link;
    const how = link
      ? `${isMeet(link) ? "Join on Google Meet" : "Join here"}: ${link}`
      : awaited
        ? "The link to join will be sent to you before the interview."
        : it.mode === "In Person"
          ? "This is an in-person interview at our office. Write to hr@ecultify.com if you need the address or directions."
          : it.mode === "Phone"
            ? "This is a phone interview: we will call you at that time."
            : "";
    const before = remote ? [...INSTRUCTIONS.split("\n").slice(0, 4), "4. Join 5 minutes early."].join("\n") : "";
    const again = !!was;
    const body = letter(
      again
        ? `Here are the latest details of your interview for ${position}${round} at Ecultify: it is with ${it.interviewer}, on ${when}, and takes about 45 minutes.`
        : `Thank you for applying for ${position} at Ecultify. Your interview${round} with ${it.interviewer} is scheduled for ${when}. It takes about 45 minutes.`,
      how,
      before,
      "If you cannot make it at this time, write to hr@ecultify.com.",
      `The attached invite ${again ? "updates it in" : "adds it to"} your calendar.`
    );
    const error = await deliver(ctx, {
      from,
      to: it.to,
      subject: `${again ? "Interview updated" : "Interview scheduled"}: ${whenIst(start)}`,
      body,
      ics: invite({ details: [how, before].filter(Boolean).join("\n\n"), ...(link ? { location: link } : {}) }),
      position: it.position,
      template: again ? "Interview: details updated" : "Interview: scheduled by HR",
    });
    if (error) return void (await tell(`Invite not sent to ${it.to.name}`, `The email about their interview for ${position} on ${when} did not go (${it.to.email}). Tell them yourself.`, was));
    if (awaited) {
      await tell(`No link to join yet: ${it.to.name}`, `Their interview on ${when} was emailed to them without a link to join: there is none on the interview (the interviewer's Google Calendar may not be connected). Add one under Meet link on the interview and it is emailed to them.`);
    }
  },
});
