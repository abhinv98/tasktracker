// Interview booking's slot maths: India time, slot length, busy times, notice and horizon.
// Run: npx tsx scripts/slots.check.ts
import assert from "node:assert";
import { awaitsLink, busyOf, changeRefused, clockIst, cleanSlots, dayIst, freeSlots, fromIst, icsInvite, istDate, istTime, whenIst } from "../convex/lib/slots";

// Monday 30 Nov 2026, 10:00 India time.
const now = fromIst("2026-11-30", "10:00");
assert.equal(new Date(now).toISOString(), "2026-11-30T04:30:00.000Z");
assert.equal(istDate(now), "2026-11-30");
assert.equal(istTime(now), "10:00");
// Late evening UTC is already tomorrow in India.
assert.equal(istDate(Date.parse("2026-11-30T20:00:00Z")), "2026-12-01");
assert.equal(whenIst(fromIst("2026-12-01", "17:30")), "Tuesday, 1 December 2026, 5:30 pm");
assert.equal(clockIst(fromIst("2026-12-01", "09:05")), "9:05 am");
assert.equal(dayIst(fromIst("2026-12-01", "23:59")), "Tuesday, 1 December");

const times = (slots: number[]) => slots.map((s) => `${istDate(s)} ${istTime(s)}`);

// The founder's example: Monday 5 to 7 pm, 30 minute slots.
const monday = [{ day: 1, start: "17:00", end: "19:00" }];
const slots = freeSlots({ windows: monday, minutes: 30, busy: [], now });
assert.deepEqual(times(slots).slice(0, 4), ["2026-11-30 17:00", "2026-11-30 17:30", "2026-11-30 18:00", "2026-11-30 18:30"]);
// 14 days from Monday 10:00 ends Monday 14 Dec 10:00, before that day's 5 pm: two Mondays.
assert.deepEqual([...new Set(times(slots).map((t) => t.slice(0, 10)))], ["2026-11-30", "2026-12-07"]);
assert.equal(slots.length, 8);

// A slot that does not fit whole is not offered: 5 to 6:45 pm in 30s gives 5, 5:30, 6.
assert.equal(freeSlots({ windows: [{ day: 1, start: "17:00", end: "18:45" }], minutes: 30, busy: [], now, days: 1 }).length, 3);

// Two hours' notice: at 4 pm the 5 pm slot is too soon, 6 pm is fine.
const at4 = fromIst("2026-11-30", "16:00");
assert.deepEqual(times(freeSlots({ windows: monday, minutes: 30, busy: [], now: at4, days: 1 })), ["2026-11-30 18:00", "2026-11-30 18:30"]);

// Busy time takes out every slot it touches, and only those: 5:15 to 5:45 kills 5:00 and 5:30.
const busy = [{ start: fromIst("2026-11-30", "17:15"), end: fromIst("2026-11-30", "17:45") }];
assert.deepEqual(times(freeSlots({ windows: monday, minutes: 30, busy, now, days: 1 })), ["2026-11-30 18:00", "2026-11-30 18:30"]);
// Ending exactly when a slot starts does not touch it.
const before = [{ start: fromIst("2026-11-30", "16:00"), end: fromIst("2026-11-30", "17:00") }];
assert.equal(freeSlots({ windows: monday, minutes: 30, busy: before, now, days: 1 }).length, 4);

// Overlapping windows do not offer a slot twice.
assert.equal(freeSlots({ windows: [...monday, { day: 1, start: "18:00", end: "19:00" }], minutes: 30, busy: [], now, days: 1 }).length, 4);

// A window late at night India time stays on its own India day.
const late = freeSlots({ windows: [{ day: 2, start: "23:00", end: "23:30" }], minutes: 30, busy: [], now, days: 2 });
assert.deepEqual(times(late), ["2026-12-01 23:00"]);

// Checking what someone saves.
assert.deepEqual(cleanSlots([{ day: 3, start: "10:00", end: "11:00" }, ...monday], 30).windows.map((w) => w.day), [1, 3]);
assert.throws(() => cleanSlots(monday, 25), /slot length/);
assert.throws(() => cleanSlots([{ day: 1, start: "17:00", end: "17:20" }], 30), /shorter/);
assert.throws(() => cleanSlots([{ day: 1, start: "5pm", end: "19:00" }], 30), /start and an end/);
assert.throws(() => cleanSlots([{ day: 7, start: "17:00", end: "19:00" }], 30), /day/);

// Google Calendar events.
const timed = { start: { dateTime: "2026-11-30T17:00:00+05:30" }, end: { dateTime: "2026-11-30T18:00:00+05:30" } };
assert.deepEqual(busyOf(timed), { start: fromIst("2026-11-30", "17:00"), end: fromIst("2026-11-30", "18:00") });
assert.equal(busyOf({ ...timed, transparency: "transparent" }), null);
assert.equal(busyOf({ ...timed, status: "cancelled" }), null);
assert.equal(busyOf({ ...timed, attendees: [{ self: true, responseStatus: "declined" }] }), null);
assert.deepEqual(busyOf({ start: { date: "2026-12-01" }, end: { date: "2026-12-02" } }), {
  start: fromIst("2026-12-01", "00:00"),
  end: fromIst("2026-12-02", "00:00"),
});

// The calendar invite carries the slot in UTC, its length, and the Meet link.
const ics = icsInvite({
  uid: "x@y",
  sequence: 1,
  when: { start: fromIst("2026-12-01", "17:30"), minutes: 30 },
  title: "Interview, Design",
  details: "a\nb",
  location: "https://meet.google.com/abc-defg-hij",
  organizer: { name: "R", email: "r@e.com" },
  attendee: { name: "C", email: "c@e.com" },
});
assert.match(ics, /DTSTART:20261201T120000Z\r\nDTEND:20261201T123000Z/);
assert.match(ics, /SUMMARY:Interview\\, Design/);
assert.match(ics, /LOCATION:https:\/\/meet.google.com\/abc-defg-hij/);

// Changing a booked time from the link: three changes, at least 10 minutes apart. The first booking is not one.
assert.equal(changeRefused(undefined, undefined, now), "");
assert.equal(changeRefused(1, now - 11 * 60_000, now), "");
assert.equal(changeRefused(2, now - 10 * 60_000, now), "");
assert.match(changeRefused(1, now - 9 * 60_000, now), /few minutes ago.*hr@ecultify\.com/);
assert.match(changeRefused(3, now - 86_400_000, now), /as often as this link allows.*hr@ecultify\.com/);
assert.match(changeRefused(4, undefined, now), /hr@ecultify\.com/);

// Called off: the same event, as a cancellation.
{
  const off = icsInvite({ uid: "x@y", sequence: 2, when: { start: Date.UTC(2026, 11, 2, 9), minutes: 45 }, title: "T", details: "Cancelled.", organizer: { name: "O", email: "o@x.test" }, attendee: { name: "A", email: "a@x.test" }, cancelled: true });
  assert.ok(off.includes("METHOD:CANCEL") && off.includes("STATUS:CANCELLED") && off.includes("UID:x@y"));
}
// An interview scheduled before its interviewer connected Google: planned when they connect.
{
  const row = { status: "Planned", interviewer: "u1", mode: "Google Meet", date: "2026-12-03", time: "16:00" };
  const noon = fromIst("2026-12-03", "12:40");
  assert.ok(awaitsLink(row, "u1", noon));
  assert.ok(awaitsLink({ ...row, mode: "" }, "u1", noon));
  assert.ok(!awaitsLink(row, "u2", noon), "someone else's interview");
  assert.ok(!awaitsLink(row, "u1", fromIst("2026-12-03", "16:00")), "already started");
  assert.ok(!awaitsLink({ ...row, calEventId: "e1" }, "u1", noon), "already on the calendar");
  assert.ok(!awaitsLink({ ...row, meetLink: "https://zoom.us/j/1" }, "u1", noon), "a link typed in by hand stays");
  assert.ok(!awaitsLink({ ...row, mode: "In Person" }, "u1", noon));
  assert.ok(!awaitsLink({ ...row, status: "Cancelled" }, "u1", noon));
  assert.ok(!awaitsLink({ ...row, time: "" }, "u1", noon), "no time, no event");
}
// India's day and month, as invoices (Overdue, Collected this month), the manager work log (MoMs by day) and
// the analytics week labels read them: at 00:30 and 05:29 India time UTC is still on the day before.
for (const t of [fromIst("2026-12-01", "00:30"), fromIst("2026-12-01", "05:29")]) {
  assert.equal(istDate(t), "2026-12-01");
  const dayStart = fromIst(istDate(t), "00:00");
  assert.equal(new Date(dayStart).toISOString(), "2026-11-30T18:30:00.000Z");
  assert.ok(fromIst("2026-11-30", "12:00") < dayStart, "an invoice due yesterday is overdue from midnight");
  assert.ok(!(fromIst("2026-12-01", "12:00") < dayStart), "one due today is not");
  assert.equal(fromIst(istDate(t).slice(0, 8) + "01", "00:00"), dayStart, "on the 1st the month starts today");
  assert.equal(new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "Asia/Kolkata" }), "Dec 1");
}
// A meeting saved at India midnight (18:30 UTC the day before) is on its own India day.
assert.equal(istDate(Date.parse("2026-11-30T18:30:00Z")), "2026-12-01");
console.log("slots: all checks passed");
