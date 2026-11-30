// Which calendar changes become an "outside meeting invite" notification (convex/calendarInvites.ts).
// Run: npx tsx scripts/calendarInvites.check.ts
import assert from "node:assert/strict";
import { fresh, inviteKey, inviteNotice, type InviteEvent } from "../convex/calendarInvites";
import { fromIst } from "../convex/lib/slots";

const now = fromIst("2026-11-30", "10:00");
const o = { now, ownerEmails: ["riya@ecultify.com", "riya.work@gmail.com"], staff: new Set(["riya@ecultify.com", "riya.work@gmail.com", "amit@ecultify.com"]) };
const invite: InviteEvent = {
  id: "ev1",
  status: "confirmed",
  summary: "  Q1 plan\n review  ",
  start: { dateTime: "2026-12-01T17:30:00+05:30" },
  organizer: { email: "Neha@Client.com", displayName: "Neha Kapoor" },
  attendees: [{ responseStatus: "accepted" }, { self: true, responseStatus: "needsAction" }],
  hangoutLink: "https://meet.google.com/abc-defg-hij",
};

// A client's Meet invite: who, what, when in India time, the tool.
assert.deepEqual(inviteNotice(invite, o), {
  key: "ev1",
  title: "Meeting invite: Q1 plan review",
  message:
    "Neha Kapoor invited you to a Google Meet meeting on Tuesday, 1 December 2026, 5:30 pm (India time). It is on your Google Calendar, and on your dashboard on the day with a link to join.",
});

// Own events, in any of the person's addresses, and staff organisers: nothing.
assert.equal(inviteNotice({ ...invite, organizer: { email: "x@group.calendar.google.com", self: true } }, o), null);
assert.equal(inviteNotice({ ...invite, organizer: { email: "RIYA.work@gmail.com" } }, o), null);
assert.equal(inviteNotice({ ...invite, organizer: { email: "amit@ecultify.com", displayName: "Amit" } }, o), null);
assert.equal(inviteNotice({ ...invite, organizer: undefined }, o), null);
// Declined, not a guest, cancelled, past, all-day: nothing.
assert.equal(inviteNotice({ ...invite, attendees: [{ self: true, responseStatus: "declined" }] }, o), null);
assert.equal(inviteNotice({ ...invite, attendees: [{ responseStatus: "accepted" }] }, o), null);
assert.equal(inviteNotice({ ...invite, status: "cancelled" }, o), null);
assert.equal(inviteNotice({ ...invite, start: { dateTime: "2026-11-30T09:59:00+05:30" } }, o), null);
assert.equal(inviteNotice({ ...invite, start: {} }, o), null);

// A repeating series is one invite: the series and its changed occurrences share one key.
const series: InviteEvent = { ...invite, id: "s1", recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO"], start: { dateTime: "2026-11-02T11:00:00+05:30" } };
assert.equal(inviteKey(series), "s1");
assert.equal(inviteKey({ ...invite, id: "s1_20261207T053000Z", recurringEventId: "s1" }), "s1");
// Still running though it started before: told. Ended: not.
assert.match(inviteNotice(series, o)!.message, /a repeating Google Meet meeting, first on Monday, 2 November 2026, 11:00 am/);
assert.equal(inviteNotice({ ...series, recurrence: ["RRULE:FREQ=WEEKLY;UNTIL=20261123T182959Z"] }, o), null);
assert.ok(inviteNotice({ ...series, recurrence: ["RRULE:FREQ=WEEKLY;UNTIL=20261231"] }, o));

// Already told, or twice in one batch (a series and one of its occurrences): told once.
const a = inviteNotice(invite, o)!;
const b = inviteNotice({ ...invite, id: "ev2" }, o)!;
assert.deepEqual(fresh([a, b], new Set(["ev1"])), [b]);
assert.deepEqual(fresh([a, { ...a }, b], new Set()), [a, b]);

// Teams from Outlook (link in the HTML description) and Zoom (link in the location).
const teams = inviteNotice(
  {
    ...invite,
    hangoutLink: undefined,
    location: "Microsoft Teams Meeting",
    description: '<a href="https://teams.microsoft.com/l/meetup-join/19%3ameeting_x%40thread.v2/0?context=%7b%7d&amp;x=1">Join the meeting now</a>',
  },
  o
)!;
assert.match(teams.message, /a Teams meeting on .* with a link to join\.$/);
const zoom = inviteNotice({ ...invite, hangoutLink: undefined, location: "https://us02web.zoom.us/j/8123456789?pwd=abc" }, o)!;
assert.match(zoom.message, /a Zoom meeting on/);
// No link we know: no tool named, no "link to join".
const plain = inviteNotice({ ...invite, hangoutLink: undefined, location: "Client office, Lower Parel" }, o)!;
assert.match(plain.message, /invited you to a meeting on .* on your dashboard on the day\.$/);

// Outside text is one line and capped: title 120, name 80. No name: the email.
const long = inviteNotice({ ...invite, summary: "x".repeat(300), organizer: { email: "n@client.com", displayName: "<b>" + "y".repeat(200) } }, o)!;
assert.equal(long.title, `Meeting invite: ${"x".repeat(120)}`);
assert.ok(long.message.startsWith(`<b>${"y".repeat(77)} invited`));
assert.equal(inviteNotice({ ...invite, summary: " ", organizer: { email: "n@client.com" } }, o)!.title, "Meeting invite: Untitled meeting");
assert.match(inviteNotice({ ...invite, organizer: { email: "n@client.com" } }, o)!.message, /^n@client\.com invited/);

console.log("calendarInvites: all checks passed");
