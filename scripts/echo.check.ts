// Self-check for how Echo meetings are filed (convex/lib/echoFiling.ts), run against an in-memory
// stand-in for ctx.db:  node scripts/echo.check.ts
import assert from "node:assert/strict";
import { applicantsIn, fileMeeting, linkCandidate, meetCode, notesEmail, notesRecipients } from "../convex/lib/echoFiling.ts";

type Row = Record<string, unknown> & { _id: string };

function fakeDb(tables: Record<string, Row[]>) {
  let n = 0;
  const find = (id: string) => Object.values(tables).flat().find((r) => r._id === id) ?? null;
  return {
    tables,
    get: async (id: string) => find(id),
    normalizeId: (_table: string, id: string) => (id && find(id) ? id : null),
    insert: async (table: string, doc: Record<string, unknown>) => {
      const _id = `${table}:${++n}`;
      const row: Row = { _id };
      for (const [k, v] of Object.entries(doc)) if (v !== undefined) row[k] = v;
      (tables[table] ??= []).push(row);
      return _id;
    },
    patch: async (id: string, fields: Record<string, unknown>) => {
      const row = find(id)!;
      for (const [k, v] of Object.entries(fields)) {
        if (v === undefined) delete row[k];
        else row[k] = v;
      }
    },
    delete: async (id: string) => {
      for (const rows of Object.values(tables)) {
        const i = rows.findIndex((r) => r._id === id);
        if (i >= 0) rows.splice(i, 1);
      }
    },
    query: (table: string) => {
      let rows = [...(tables[table] ?? [])];
      const q = {
        withIndex(_name: string, where: (b: { eq: (f: string, v: unknown) => unknown }) => unknown) {
          const conds: [string, unknown][] = [];
          const b = { eq: (f: string, v: unknown) => (conds.push([f, v]), b) };
          where(b);
          rows = rows.filter((r) => conds.every(([f, v]) => r[f] === v));
          return q;
        },
        first: async () => rows[0] ?? null,
        collect: async () => rows,
      };
      return q;
    },
  };
}

const db = fakeDb({
  users: [
    { _id: "u:asha", name: "Asha Rao", email: "asha@ecultify.com", role: "admin" },
    { _id: "u:ravi", name: "Ravi Shah", email: "ravi.personal@gmail.com", role: "employee" },
    { _id: "u:meera", name: "Meera", email: "meera@ecultify.com", role: "employee" },
    { _id: "u:rahul", name: "Rahul Verma", email: "rahul.v@ecultify.com", role: "employee" },
    { _id: "u:portal", name: "Lane Client", email: "priya@masalalane.com", role: "client", clientBrandId: "b:lane" },
  ],
  brands: [
    { _id: "b:lane", name: "Masala Lane" },
    { _id: "b:orbit", name: "Orbit" },
  ],
  echoMeetings: [],
  echoPeople: [],
  echoActionItems: [],
  meetingMinutes: [],
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ctx = { db } as any;
const t = db.tables;

let sessions = 0;
async function meeting(fields: Record<string, unknown>) {
  return db.insert("echoMeetings", {
    ownerId: "u:asha",
    sessionId: `s${++sessions}`,
    title: "Sync",
    startedAt: Date.parse("2026-11-13T05:00:00Z"), // 10:30 in India
    durationMs: 45 * 60_000,
    attendees: [],
    seenNames: [],
    summary: ["Budget fixed at 4 lakh."],
    actionItems: [],
    decisions: [],
    openQuestions: [],
    transcript: "",
    ...fields,
  });
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const get = (id: string) => db.get(id) as Promise<any>;
const person = (key: string) => t.echoPeople.find((p) => p.nameKey === key);

// 1. First meeting with someone new: nothing to go on, so it is not filed. Staff on the call
//    (by full name or a lone first name) never become outside contacts.
const m1 = await meeting({
  seenNames: ["Rohan Mehta", "Asha", "Ravi Shah"],
  actionItems: [
    { task: "Send the deck", ownerName: "Asha" },
    { task: "Share the brief", ownerName: "Rohan Mehta" },
    { task: "Book the studio", ownerName: "Ravi Shah", dueDate: "2026-11-20" },
  ],
});
await fileMeeting(ctx, m1);
assert.equal((await get(m1)).brandId, undefined);
assert.deepEqual(t.echoPeople.map((p) => p.nameKey), ["rohan mehta"]);
assert.equal(t.meetingMinutes.length, 0);
// Action items go to the staff they were given to, never to outsiders.
assert.deepEqual(
  t.echoActionItems.map((a) => [a.assigneeId, a.task, a.status]),
  [["u:asha", "Send the deck", "suggested"], ["u:ravi", "Book the studio", "suggested"]]
);

// 2. The owner files it under a brand: the notes land in that brand's Meeting Minutes and Echo
//    learns where Rohan belongs.
await fileMeeting(ctx, m1, { brandId: "b:lane" });
assert.equal((await get(m1)).brandId, "b:lane");
assert.equal((await get(m1)).brandSource, "manual");
assert.equal(person("rohan mehta")!.brandId, "b:lane");
assert.equal(t.meetingMinutes.length, 1);
const mom = t.meetingMinutes[0];
assert.equal(mom.brandId, "b:lane");
assert.equal(mom.createdBy, "u:asha");
assert.equal(mom.startTime, "10:30");
assert.equal(mom.endTime, "11:15");
assert.match(mom.content as string, /Summary\n- Budget fixed at 4 lakh\./);
assert.match(mom.content as string, /Book the studio \(Ravi Shah, due 2026-11-20\)/);
assert.equal((await get(m1)).momId, mom._id);
assert.equal(t.echoActionItems.length, 2, "filing again must not duplicate action items");

// 3. The next meeting with Rohan files itself.
const m2 = await meeting({ seenNames: ["Rohan Mehta"] });
await fileMeeting(ctx, m2);
assert.equal((await get(m2)).brandId, "b:lane");
assert.equal((await get(m2)).brandSource, "auto");
assert.equal(t.meetingMinutes.length, 2);

// 4. A new person from a known company domain, and a client portal login, both point at the brand.
//    A stranger on Gmail says nothing either way.
await db.insert("echoPeople", { name: "Old Contact", nameKey: "old contact", email: "old@orbit.in", domain: "orbit.in", brandId: "b:orbit" });
const m3 = await meeting({ attendees: [{ name: "New Person", email: "New@Orbit.in" }, { name: "Stranger", email: "stranger@gmail.com" }] });
await fileMeeting(ctx, m3);
assert.equal((await get(m3)).brandId, "b:orbit");
assert.equal(person("new person")!.brandId, "b:orbit");
assert.equal(person("new person")!.email, "new@orbit.in");
assert.equal(person("stranger")!.brandId, undefined, "an automatic match must not teach a brand to someone it knows nothing about");
const m4 = await meeting({ attendees: [{ name: "Priya", email: "priya@masalalane.com" }] });
await fileMeeting(ctx, m4);
assert.equal((await get(m4)).brandId, "b:lane");

// 5. People from two brands in one call: Echo does not guess.
const m5 = await meeting({ seenNames: ["Rohan Mehta", "Old Contact"] });
await fileMeeting(ctx, m5);
assert.equal((await get(m5)).brandId, undefined);

// 6. Staff only (an @ecultify.com address that has no account still counts as staff): internal, no people saved.
const before = t.echoPeople.length;
const m6 = await meeting({ attendees: [{ name: "Intern", email: "intern@ecultify.com" }], seenNames: ["Ravi Shah"] });
await fileMeeting(ctx, m6);
assert.equal((await get(m6)).brandId, undefined);
assert.equal(t.echoPeople.length, before);

// 7. A re-run of the notes keeps the owner's choice, refreshes the minutes and does not bring back
//    an action item that was dismissed.
t.echoActionItems.find((a) => a.task === "Send the deck")!.status = "dismissed";
await db.patch(m1, { summary: ["Budget revised to 5 lakh."] });
await fileMeeting(ctx, m1);
assert.equal((await get(m1)).brandId, "b:lane");
assert.match(t.meetingMinutes.find((r) => r._id === mom._id)!.content as string, /5 lakh/);
assert.deepEqual(
  t.echoActionItems.filter((a) => a.meetingId === m1).map((a) => [a.task, a.status]).sort(),
  [["Book the studio", "suggested"], ["Send the deck", "dismissed"]]
);

// 8. "Not a brand meeting": the minutes copy goes, the people keep what Echo learnt, and a re-run leaves it alone.
await fileMeeting(ctx, m1, { brandId: null });
assert.equal((await get(m1)).brandId, undefined);
assert.equal((await get(m1)).momId, undefined);
assert.equal(t.meetingMinutes.some((r) => r._id === mom._id), false);
assert.equal(person("rohan mehta")!.brandId, "b:lane");
await fileMeeting(ctx, m1);
assert.equal((await get(m1)).brandId, undefined, "a re-run must not override the owner's choice");

// 9. Staff whose name on the call is not exactly their tracker name ("Meera" shown as "Meera Nair",
//    or invited on a personal Gmail) are still staff: a brand picked by hand is never taught to them,
//    so their internal meetings cannot file themselves under it.
const m9 = await meeting({ seenNames: ["Meera Nair", "Kabir Sen"], attendees: [{ name: "Ravi Shah", email: "ravi.other@gmail.com" }] });
await fileMeeting(ctx, m9, { brandId: "b:orbit" });
assert.equal(person("kabir sen")!.brandId, "b:orbit");
assert.equal(person("meera nair"), undefined);
assert.equal(person("ravi shah"), undefined);
const m10 = await meeting({ title: "Appraisal discussion", seenNames: ["Meera Nair"] });
await fileMeeting(ctx, m10);
assert.equal((await get(m10)).brandId, undefined, "an internal meeting was filed under a brand");

// 10. A company address settles it the other way: a client who happens to share a staff name is an outsider.
const m11 = await meeting({ attendees: [{ name: "Asha Rao", email: "asha@clientco.com" }] });
await fileMeeting(ctx, m11);
assert.equal(person("asha rao")!.email, "asha@clientco.com");

// 11. Action items reach only the staff member who was meant: not a namesake of an outsider, and not
//     on a first name alone when the full name says someone else.
const m12 = await meeting({
  actionItems: [
    { task: "Approve artwork", ownerName: "Rahul Gupta", ownerEmail: "rahul@masalalane.com" },
    { task: "Ship files", ownerName: "Rahul Gupta" },
    { task: "Send invoice", ownerName: "Rahul" },
    { task: "Fix the form", ownerName: "Ravi S" },
    { task: "Hold a brainstorm", ownerName: "Meera team" },
  ],
});
await fileMeeting(ctx, m12);
assert.deepEqual(
  t.echoActionItems.filter((a) => a.meetingId === m12).map((a) => [a.assigneeId, a.task]),
  [["u:rahul", "Send invoice"], ["u:ravi", "Fix the form"]]
);

// 12. Recruitment: which candidate a recording is with.
assert.equal(meetCode("https://meet.google.com/ABC-defg-hij?authuser=0"), "abc-defg-hij");
assert.equal(meetCode("https://zoom.us/j/123"), "");
Object.assign(t, {
  recruitJobs: [
    { _id: "j:design", sourceId: 10, name: "Design" },
    { _id: "j:motion", sourceId: 11, name: "Motion", parentSourceId: 10 },
    { _id: "j:copy", sourceId: 20, name: "Copy" },
  ],
  recruitCandidates: [{ _id: "a:das", email: "rohan.das@gmail.com" }],
  hrRecords: [
    { _id: "c:mehta", tracker: "pipeline", fields: { name: "Rohan Mehta", job: "10" } },
    { _id: "c:das", tracker: "pipeline", fields: { name: "Rohan Das", job: "10", roleOriginal: "Motion", applicantId: "a:das" } },
    { _id: "c:kiran", tracker: "pipeline", fields: { name: "Kiran Rao", job: "20" } },
    { _id: "c:asha", tracker: "pipeline", fields: { name: "Asha Kulkarni", job: "10" } },
    // Booked with a Meet link (new rows) and without (older ones).
    { _id: "i:1", tracker: "interviews", fields: { candidateId: "c:kiran", date: "2026-11-13", time: "10:30", meetLink: "https://meet.google.com/abc-defg-hij" } },
    { _id: "i:2", tracker: "interviews", fields: { candidateId: "c:das", date: "2026-11-20" } },
    { _id: "i:3", tracker: "interviews", fields: { candidateId: "c:mehta", date: "2026-11-14", meetLink: "https://meet.google.com/zzz-zzzz-zzz" } },
    { _id: "i:4", tracker: "interviews", fields: { candidateId: "c:asha", date: "2026-11-13", meetLink: "https://meet.google.com/zzz-zzzz-zzz" } },
  ],
  bookingInvites: [],
});

// A Meet link typed into an interview row by hand files nothing: the candidate has to have booked it from their link,
// and the recording (10:30) has to start within 90 minutes of the booked time.
const r0 = await meeting({ meetingUrl: "https://meet.google.com/abc-defg-hij", seenNames: ["Someone Else"] });
await linkCandidate(ctx, r0, true);
assert.equal((await get(r0)).recruitJobSourceId, undefined, "a hand-typed Meet link must not file recordings");
t.bookingInvites.push({ _id: "bi:1", interviewId: "i:1", start: Date.parse("2026-11-13T07:01:00Z") }); // 12:31
await linkCandidate(ctx, r0, true);
assert.equal((await get(r0)).recruitJobSourceId, undefined, "two hours from the booked time must not file it");
t.bookingInvites[0].start = Date.parse("2026-11-13T06:30:00Z"); // 12:00, 90 minutes after

// The Meet code finds them, whatever else the link carries, and a new recording is filed under their position.
const r1 = await meeting({ meetingUrl: "https://meet.google.com/ABC-DEFG-HIJ?authuser=1", seenNames: ["Someone Else"] });
await linkCandidate(ctx, r1, true);
assert.equal((await get(r1)).recruitCandidateId, "c:kiran");
assert.equal((await get(r1)).recruitJobSourceId, 20);
// Taken out of Recruitment, a re-run of the notes does not put it back.
await db.patch(r1, { recruitJobSourceId: undefined });
await linkCandidate(ctx, r1, false);
assert.equal((await get(r1)).recruitJobSourceId, undefined);
assert.equal((await get(r1)).recruitCandidateId, undefined);
// The same room on another day is not their interview, even filed by hand and with nobody else in that room.
const r1b = await meeting({ meetingUrl: "https://meet.google.com/abc-defg-hij", startedAt: Date.parse("2026-11-16T05:00:00Z"), recruitJobSourceId: 20 });
await linkCandidate(ctx, r1b);
assert.equal((await get(r1b)).recruitCandidateId, undefined);
const r1c = await meeting({ meetingUrl: "https://meet.google.com/abc-defg-hij", startedAt: Date.parse("2026-11-16T05:00:00Z") });
await linkCandidate(ctx, r1c, true);
assert.equal((await get(r1c)).recruitJobSourceId, undefined);

// One Meet room booked for two candidates: the one booked that day (the meeting is on 13 Nov).
const r2 = await meeting({ meetingUrl: "https://meet.google.com/zzz-zzzz-zzz", recruitJobSourceId: 10 });
await linkCandidate(ctx, r2);
assert.equal((await get(r2)).recruitCandidateId, "c:asha");

// No Meet link: by name within the position. Two candidates fit "Rohan": no link.
const r3 = await meeting({ seenNames: ["Rohan", "Asha"], recruitJobSourceId: 10 });
await db.patch("i:2", { fields: { candidateId: "c:das", date: "2026-11-13" } });
await db.patch("i:3", { fields: { candidateId: "c:mehta", date: "2026-11-13" } });
await linkCandidate(ctx, r3);
assert.equal((await get(r3)).recruitCandidateId, undefined, "two candidates fit: it must not guess");
// Staff on the call ("Asha" is Asha Rao) are not taken for a candidate called Asha.
assert.notEqual((await get(r3)).recruitCandidateId, "c:asha");
// Rohan Das's interview is on another day: Rohan Mehta it is. Filed under the role (Motion) counts as the position.
await db.patch("i:2", { fields: { candidateId: "c:das", date: "2026-11-20" } });
await db.patch(r3, { recruitJobSourceId: 11 });
await linkCandidate(ctx, r3);
assert.equal((await get(r3)).recruitCandidateId, "c:mehta");
// Their email on the invite settles it whatever name the call shows; outside the position nobody is found.
const r4 = await meeting({ attendees: [{ name: "RD", email: "Rohan.Das@gmail.com" }], startedAt: Date.parse("2026-11-20T05:00:00Z"), recruitJobSourceId: 10 });
await linkCandidate(ctx, r4);
assert.equal((await get(r4)).recruitCandidateId, "c:das");
await db.patch(r4, { recruitJobSourceId: 20 });
await linkCandidate(ctx, r4);
assert.equal((await get(r4)).recruitCandidateId, undefined);

// Emailing the notes: the other people in it with an address, each once; the owner is left out,
// and so is anyone seen on the call who already has a line. Never a recruitment meeting or a reviewer's.
const asha = t.users.find((u) => u._id === "u:asha")!;
const n1 = await get(
  await meeting({
    title: "Weekly  sync",
    attendees: [
      { name: "Asha Rao", email: "ASHA@ecultify.com" },
      { name: "Priya", email: "Priya@masalalane.com" },
      { name: "Priya again", email: "priya@masalalane.com " },
      { name: "Bad", email: "not-an-address" },
      { name: "Karan" },
    ],
    seenNames: ["Asha", "Priya Nair", "Dev Kumar", "Karan"],
    actionItems: [{ task: "Send the deck", ownerName: "Asha", dueDate: "2026-11-20" }],
  })
);
const clear = { interview: false, emails: new Set<string>() };
const r = notesRecipients(n1, asha, clear);
assert.equal(r.refused, "");
assert.deepEqual(r.to, [{ name: "Priya", email: "priya@masalalane.com" }]);
assert.deepEqual(r.noEmail, ["Bad", "Karan", "Dev Kumar"]);
assert.match(notesRecipients({ ...n1, recruitJobSourceId: 10 }, asha, clear).refused, /recruitment/);
assert.match(notesRecipients({ ...n1, recruitCandidateId: "c:das" }, asha, clear).refused, /recruitment/);
assert.deepEqual(notesRecipients({ ...n1, recruitCandidateId: "c:das" }, asha, clear).to, []);
assert.ok(notesRecipients(n1, { ...asha, isReviewer: true }, clear).refused);
// A job applicant is never sent them: listed as one, not ticked, and not again under "no email address".
const withPriya = notesRecipients(n1, asha, { interview: false, emails: new Set(["priya@masalalane.com"]) });
assert.deepEqual(withPriya.to, []);
assert.deepEqual(withPriya.applicants, ["Priya"]);
assert.deepEqual(withPriya.noEmail, ["Bad", "Karan", "Dev Kumar"]);
// In an interview's Meet room, filed or not: nothing goes.
assert.match(notesRecipients(n1, asha, { interview: true, emails: new Set() }).refused, /recruitment/);
// Who counts as an applicant: an address they applied with (any case), or one under a candidate's Contact.
await db.patch("c:mehta", { fields: { name: "Rohan Mehta", job: "10", contact: "98200 11111 / Rohan.Mehta@Outlook.com" } });
const n2 = await get(
  await meeting({
    attendees: [
      { name: "Rohan Das", email: "Rohan.Das@gmail.com" },
      { name: "Rohan M", email: "rohan.mehta@outlook.com" },
      { name: "Priya", email: "priya@masalalane.com" },
    ],
  })
);
const found = await applicantsIn(ctx, n2);
assert.equal(found.interview, false);
assert.deepEqual([...found.emails].sort(), ["rohan.das@gmail.com", "rohan.mehta@outlook.com"]);
assert.deepEqual(notesRecipients(n2, asha, found).to, [{ name: "Priya", email: "priya@masalalane.com" }]);
assert.deepEqual(notesRecipients(n2, asha, found).applicants, ["Rohan Das", "Rohan M"]);
assert.equal((await applicantsIn(ctx, { ...n2, meetingUrl: "https://meet.google.com/zzz-zzzz-zzz" })).interview, true);
const mail = notesEmail(n1, "Asha Rao");
assert.equal(mail.subject, "Notes: Weekly sync, 13 Nov 2026");
assert.match(mail.body, /^Asha Rao has shared the notes from "Weekly  sync" on 13 Nov 2026\.\n\nSummary\n- Budget fixed/);
assert.match(mail.body, /Send the deck \(Asha, due 2026-11-20\)/);

console.log("echo filing: all checks passed");
