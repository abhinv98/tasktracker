// Filing a meeting: which brand it belongs to, the outside people it met, the
// brand's Meeting Minutes copy and the action items offered to staff. It only
// touches ctx.db and imports types alone, so scripts/echo.check.ts can run it
// against an in-memory stand-in.
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

const nameKey = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
const domainOf = (email: string) => email.split("@")[1] ?? "";
// Sharing one of these says nothing about which company someone is from.
const PUBLIC_MAIL = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "yahoo.in", "yahoo.co.in", "yahoo.co.uk", "ymail.com",
  "rocketmail.com", "outlook.com", "outlook.in", "hotmail.com", "hotmail.co.uk", "live.com", "live.in",
  "msn.com", "icloud.com", "me.com", "mac.com", "aol.com", "rediffmail.com", "rediff.com", "proton.me",
  "protonmail.com", "pm.me", "zoho.com", "zohomail.in", "zohomail.com", "mail.com", "gmx.com", "gmx.net",
  "yandex.com", "tutanota.com", "fastmail.com", "sify.com", "in.com",
]);

/**
 * Could these be the same person's name? "Ravi" or "Ravi S" on a call is the
 * tracker's "Ravi Shah"; "Rahul Gupta" is not "Rahul Verma". Leans towards yes:
 * taking an outsider for staff only costs a remembered contact, while taking
 * staff for an outsider could file an internal meeting under a brand.
 */
function sameName(a: string, b: string): boolean {
  const [short, long] = [nameKey(a).split(" "), nameKey(b).split(" ")].sort((x, y) => x.length - y.length);
  return short.every((t) => long.some((u) => u.startsWith(t) || t.startsWith(u)));
}
/** Wall-clock time in India, the way Meeting Minutes stores start and end. */
const hhmm = (ms: number) => new Date(ms + 330 * 60_000).toISOString().slice(11, 16);
/** The day in India, the way the HR trackers store dates. */
const istDay = (ms: number) => new Date(ms + 330 * 60_000).toISOString().slice(0, 10);
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** The Meet code of a link ("abc-defg-hij"), lower case, or "" when it is not a Meet link. */
export const meetCode = (url: unknown) =>
  /meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})(?![a-z])/i.exec(str(url))?.[1].toLowerCase() ?? "";

export function momText(m: Doc<"echoMeetings">): string {
  const list = (title: string, lines: string[]) =>
    lines.length ? `${title}\n${lines.map((l) => `- ${l}`).join("\n")}\n\n` : "";
  return (
    list("Summary", m.summary) +
    list(
      "Action items",
      m.actionItems.map((a) => {
        const due = a.dueDate ?? a.dueText;
        return `${a.task} (${a.ownerName ?? "no owner yet"}${due ? `, due ${due}` : ""})`;
      })
    ) +
    list("Decisions", m.decisions.map((d) => d.text)) +
    list("Open questions", m.openQuestions) +
    (m.nextMeeting ? `Next meeting\n${m.nextMeeting}\n\n` : "") +
    "Recorded and written up by Echo."
  );
}

/** "28 Nov 2026", the day in India. */
export const istDayName = (ms: number) =>
  new Date(ms + 330 * 60_000).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** Job applicants among a meeting's people, from applicantsIn. */
export type Applicants = { interview: boolean; emails: ReadonlySet<string> };

/**
 * Who the owner may email a meeting's notes to: the other people in it with an
 * address. Never an interview or hiring call (a candidate must never get them),
 * whether filed under Recruitment or held in an interview's Meet room, nor an
 * outside reviewer's or client's recording: `refused` says why. A job
 * applicant is never sent them (`applicants` names them), and `noEmail` names
 * the rest, so the owner sees who will not get them.
 */
export function notesRecipients(
  m: Doc<"echoMeetings">,
  owner: Pick<Doc<"users">, "role" | "isReviewer" | "email" | "name">,
  found: Applicants
) {
  const none = { to: [] as { name: string; email: string }[], noEmail: [] as string[], applicants: [] as string[] };
  // First, so an outside reviewer is never told a Meet room is an interview's.
  if (owner.role === "client" || owner.isReviewer === true) return { ...none, refused: "Not authorized" };
  if (m.recruitJobSourceId !== undefined || m.recruitCandidateId !== undefined || found.interview) {
    return { ...none, refused: "Notes from a recruitment meeting are never emailed." };
  }
  const mine = owner.email?.trim().toLowerCase();
  const usable = (email?: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email?.trim() ?? "");
  const to = new Map<string, { name: string; email: string }>();
  const applicants = new Map<string, string>();
  for (const a of m.attendees) {
    const email = a.email?.trim().toLowerCase() ?? "";
    if (!usable(email) || email === mine || to.has(email) || applicants.has(email)) continue;
    if (found.emails.has(email)) applicants.set(email, a.name.trim() || email);
    else to.set(email, { name: a.name.trim() || email, email });
  }
  const noEmail: string[] = [];
  const known = () => [...[...to.values()].map((p) => p.name), ...applicants.values(), ...noEmail, owner.name ?? ""].filter((n) => nameKey(n));
  for (const name of [...m.attendees.filter((a) => !usable(a.email)).map((a) => a.name), ...m.seenNames]) {
    if (nameKey(name) && !known().some((n) => sameName(name, n))) noEmail.push(name.trim());
  }
  return { to: [...to.values()], noEmail, applicants: [...applicants.values()], refused: "" };
}

/** Addresses written in a free-text field such as a candidate's Contact, lower case. */
export const emailsIn = (text: unknown) => (str(text).match(/[^\s<>,;:()"]+@[^\s<>,;:()"]+\.[a-z]{2,}/gi) ?? []).map((e) => e.toLowerCase());

/**
 * What notesRecipients needs to keep notes from a job applicant: whether the
 * meeting was in the Meet room of any interview on the tracker, and which of
 * its addresses are an applicant's (applied on the website, or written under a
 * candidate's Contact). Only reads.
 */
export async function applicantsIn(ctx: QueryCtx, m: Doc<"echoMeetings">): Promise<Applicants> {
  const rows = (tracker: string) => ctx.db.query("hrRecords").withIndex("by_tracker", (q) => q.eq("tracker", tracker)).collect();
  const code = meetCode(m.meetingUrl);
  const emails = new Set<string>();
  if (code && (await rows("interviews")).some((i) => meetCode(i.fields.meetLink) === code)) return { interview: true, emails };
  const contacts = new Set((await rows("pipeline")).flatMap((r) => emailsIn(r.fields.contact)));
  for (const a of m.attendees) {
    const raw = a.email?.trim() ?? "";
    const email = raw.toLowerCase();
    if (!raw || emails.has(email)) continue;
    // ponytail: the index matches case exactly, so the address is tried as written and in lower case.
    const applied = (e: string) => ctx.db.query("recruitCandidates").withIndex("by_email", (q) => q.eq("email", e)).first();
    if (contacts.has(email) || (await applied(raw)) || (raw !== email && (await applied(email)))) emails.add(email);
  }
  return { interview: false, emails };
}

/** The notes email: a one-line opener, then the notes as in Meeting Minutes. Plain text. */
export function notesEmail(m: Doc<"echoMeetings">, ownerName: string) {
  const day = istDayName(m.startedAt);
  return {
    subject: `Notes: ${m.title.replace(/\s+/g, " ").trim()}, ${day}`.slice(0, 200),
    body: `${ownerName} has shared the notes from "${m.title.trim()}" on ${day}.\n\n${momText(m)}`,
  };
}

/**
 * Works out which brand a meeting belongs to from who was in it, remembers the
 * outside people it met, keeps the brand's Meeting Minutes copy in step and
 * offers each action item to the staff member it was given to. Safe to repeat.
 * `manual` is the owner's own choice of brand (null: not a brand meeting).
 */
export async function fileMeeting(
  ctx: MutationCtx,
  meetingId: Id<"echoMeetings">,
  manual?: { brandId: Id<"brands"> | null }
) {
  const m = await ctx.db.get(meetingId);
  if (!m) return;
  const now = Date.now();
  const users = await ctx.db.query("users").collect();
  const staff = users.filter((u) => u.role !== "client" && u.isReviewer !== true);
  const staffByEmail = new Map(
    staff.filter((u) => u.email).map((u) => [u.email!.toLowerCase(), u] as const)
  );
  const staffByName = new Map(
    staff.filter((u) => u.name?.trim()).map((u) => [nameKey(u.name!), u] as const)
  );
  const staffNamed = (name: string) => [...staffByName.values()].filter((u) => sameName(name, u.name!));
  const staffDomains = new Set(
    [...staffByEmail.keys()].map(domainOf).filter((d) => d && !PUBLIC_MAIL.has(d))
  );
  const clientBrand = new Map(
    users
      .filter((u) => u.role === "client" && u.email && u.clientBrandId)
      .map((u) => [u.email!.toLowerCase(), u.clientBrandId!] as const)
  );

  // Everyone in the meeting who is not staff: invitees (with emails) and the
  // names read off the call. A company address settles it either way; with no
  // address, or only a webmail one, a name that could be a staff member's
  // counts as staff, so "Asha" on the call never becomes an outside contact.
  const outside = new Map<string, { name: string; email?: string }>();
  const everyone = [...m.attendees, ...m.seenNames.map((name) => ({ name, email: undefined }))];
  for (const p of everyone) {
    const k = nameKey(p.name);
    const email = p.email?.trim().toLowerCase();
    if (!k) continue;
    const companyAddress = !!email && !PUBLIC_MAIL.has(domainOf(email));
    const isStaff =
      (email && (staffByEmail.has(email) || staffDomains.has(domainOf(email)))) ||
      (!companyAddress && staffNamed(p.name).length > 0);
    if (isStaff) continue;
    outside.set(k, { name: p.name.trim(), email: email ?? outside.get(k)?.email });
  }

  // What we already know about each of them.
  const known = new Map<string, { person: Doc<"echoPeople"> | null; brandId?: Id<"brands"> }>();
  for (const [k, p] of outside) {
    const email = p.email;
    let person = email
      ? await ctx.db.query("echoPeople").withIndex("by_email", (q) => q.eq("email", email)).first()
      : null;
    if (!person) {
      const sameName = await ctx.db
        .query("echoPeople")
        .withIndex("by_name", (q) => q.eq("nameKey", k))
        .first();
      // Same name but a different email is a different person.
      if (sameName && !(email && sameName.email && sameName.email !== email)) person = sameName;
    }
    let brandId = (email && clientBrand.get(email)) || person?.brandId;
    const domain = email ? domainOf(email) : "";
    if (!brandId && domain && !PUBLIC_MAIL.has(domain)) {
      const colleagues = await ctx.db
        .query("echoPeople")
        .withIndex("by_domain", (q) => q.eq("domain", domain))
        .collect();
      brandId = colleagues.find((c) => c.brandId)?.brandId;
    }
    known.set(k, { person, brandId });
  }

  // The brand: the owner's choice stands; otherwise file it only when everyone
  // we recognise points at the same brand.
  let brandId = m.brandId;
  let brandSource = m.brandSource;
  if (manual) {
    brandId = manual.brandId ?? undefined;
    brandSource = "manual";
  } else if (m.brandSource !== "manual") {
    const candidates = new Set([...known.values()].map((x) => x.brandId).filter((b) => !!b));
    brandId = candidates.size === 1 ? [...candidates][0] : undefined;
    brandSource = brandId ? "auto" : undefined;
  }
  if (brandId && !(await ctx.db.get(brandId))) brandId = undefined;

  // Remember the outside people. A brand picked by hand teaches Echo where they
  // all belong; an automatic match only fills in what it worked out for each.
  for (const [k, p] of outside) {
    const { person, brandId: theirs } = known.get(k)!;
    const learn = manual ? manual.brandId ?? undefined : person?.brandId ? undefined : theirs;
    const domain = p.email ? domainOf(p.email) : undefined;
    if (!person) {
      await ctx.db.insert("echoPeople", {
        name: p.name,
        nameKey: k,
        email: p.email,
        domain,
        brandId: learn,
        updatedAt: now,
      });
    } else {
      const patch: Partial<Doc<"echoPeople">> = {};
      if (p.email && !person.email) Object.assign(patch, { email: p.email, domain });
      if (learn && person.brandId !== learn) patch.brandId = learn;
      if (Object.keys(patch).length) await ctx.db.patch(person._id, { ...patch, updatedAt: now });
    }
  }

  // The brand folder: one Meeting Minutes row that follows the meeting around.
  let momId = m.momId && (await ctx.db.get(m.momId)) ? m.momId : undefined;
  if (brandId) {
    const owner = await ctx.db.get(m.ownerId);
    const names = new Set([owner?.name ?? "", ...everyone.map((p) => p.name.trim())].filter(Boolean));
    const fields = {
      brandId,
      title: m.title,
      meetingDate: m.startedAt,
      startTime: hhmm(m.startedAt),
      endTime: hhmm(m.startedAt + m.durationMs),
      attendees: [...names],
      content: momText(m),
      updatedAt: now,
    };
    if (momId) await ctx.db.patch(momId, fields);
    else momId = await ctx.db.insert("meetingMinutes", { ...fields, createdBy: m.ownerId, createdAt: now });
  } else if (momId) {
    await ctx.db.delete(momId);
    momId = undefined;
  }
  await ctx.db.patch(meetingId, { brandId, brandSource, momId });

  // Action items: offered afresh on every run, except the ones already answered.
  const before = await ctx.db
    .query("echoActionItems")
    .withIndex("by_meeting", (q) => q.eq("meetingId", meetingId))
    .collect();
  const answered = new Set<string>();
  for (const row of before) {
    if (row.status === "suggested") await ctx.db.delete(row._id);
    else answered.add(`${row.assigneeId}|${row.task}`);
  }
  for (const a of m.actionItems) {
    // By address when there is one; by name only when exactly one staff member
    // could be meant, and never when the address shows the owner is an outsider.
    const ownerEmail = a.ownerEmail?.trim().toLowerCase();
    let assignee = ownerEmail ? staffByEmail.get(ownerEmail) : undefined;
    const outsider =
      !!ownerEmail && !assignee && !PUBLIC_MAIL.has(domainOf(ownerEmail)) && !staffDomains.has(domainOf(ownerEmail));
    if (!assignee && a.ownerName && !outsider) {
      // Every word of the owner must be in their name: "Ecultify team" is not a person called "Ecultify".
      const words = nameKey(a.ownerName).split(" ").length;
      const named = staffNamed(a.ownerName).filter((u) => words <= nameKey(u.name!).split(" ").length);
      if (named.length === 1) assignee = named[0];
    }
    if (!assignee || answered.has(`${assignee._id}|${a.task}`)) continue;
    answered.add(`${assignee._id}|${a.task}`);
    await ctx.db.insert("echoActionItems", {
      meetingId,
      assigneeId: assignee._id,
      task: a.task,
      dueDate: a.dueDate,
      status: "suggested",
      createdAt: now,
    });
  }
}

/**
 * Which candidate (a Candidates row) a recruitment meeting is with. An
 * interview that day with the same Meet code says so outright. Otherwise the
 * people in the call are matched, by email or by name, against the candidates
 * of the position it is filed under, and someone whose interviews are all on
 * other days is not it. When two could be meant there is no link. `autoFile`:
 * a new recording not filed yet goes under its candidate's position when the
 * Meet code finds an interview they booked from their link, and it started
 * within 90 minutes of the booked time. Safe to repeat.
 */
export async function linkCandidate(ctx: MutationCtx, meetingId: Id<"echoMeetings">, autoFile = false) {
  const m = await ctx.db.get(meetingId);
  if (!m) return;
  const day = istDay(m.startedAt);
  const jobBy = (sourceId: number) =>
    ctx.db.query("recruitJobs").withIndex("by_source", (q) => q.eq("sourceId", sourceId)).first();
  /** A role is counted under the position above it, as the folders are. */
  const family = async (sourceId: number | undefined) => {
    const job = sourceId === undefined ? null : await jobBy(sourceId);
    return job ? (job.parentSourceId ?? job.sourceId) : sourceId;
  };
  /** Their hiring round's position, else the one they applied for. */
  const positionOf = async (row: Doc<"hrRecords">) => {
    const roundId = ctx.db.normalizeId("hrRecords", str(row.fields.reqId));
    const round = roundId ? await ctx.db.get(roundId) : null;
    const raw = str(round?.fields.job) || str(row.fields.job);
    return raw ? Number(raw) : undefined;
  };
  const rows = (tracker: string) =>
    ctx.db.query("hrRecords").withIndex("by_tracker", (q) => q.eq("tracker", tracker)).collect();
  const interviews = await rows("interviews");
  const candidates = (await rows("pipeline")).filter((r) => r.fields.status !== "Archived");
  const filed = m.recruitJobSourceId;
  const folder = await family(filed);
  const inFolder = async (r: Doc<"hrRecords">) => filed === undefined || (await family(await positionOf(r))) === folder;
  const booked = (r: Doc<"hrRecords">) => interviews.filter((i) => str(i.fields.candidateId) === r._id);

  // 1. The Meet code of an interview on the day of the meeting.
  const code = meetCode(m.meetingUrl);
  const sameRoom = (i: Doc<"hrRecords">) => !!code && meetCode(i.fields.meetLink) === code && str(i.fields.date) === day;
  let pool = candidates.filter((r) => booked(r).some(sameRoom));
  const kept = [];
  for (const r of pool) if (await inFolder(r)) kept.push(r);
  const byCode = kept.length === 1;
  pool = kept;

  // 2. Nobody, or more than one, by code: the people in the call, among those
  //    candidates or else the filed position's. Staff on the call are left out.
  if (!byCode && filed !== undefined) {
    if (pool.length === 0) for (const r of candidates) if (await inFolder(r)) pool.push(r);
    const staff = (await ctx.db.query("users").collect()).filter((u) => u.role !== "client" && u.isReviewer !== true);
    const people = [...m.attendees, ...m.seenNames.map((name) => ({ name, email: undefined }))];
    const emails = new Set(
      people
        .map((p) => p.email?.trim().toLowerCase() ?? "")
        .filter((e) => e && !staff.some((u) => u.email?.toLowerCase() === e))
    );
    const names = people
      .map((p) => p.name)
      .filter((n) => nameKey(n) && !staff.some((u) => u.name?.trim() && sameName(n, u.name)));
    const named = [];
    for (const r of pool) {
      const applicantId = ctx.db.normalizeId("recruitCandidates", str(r.fields.applicantId));
      const applicant = applicantId ? await ctx.db.get(applicantId) : null;
      const theirs = [str(r.fields.contact), applicant?.email ?? ""].map((e) => e.trim().toLowerCase());
      const name = str(r.fields.name);
      if (theirs.some((e) => emails.has(e)) || (nameKey(name) && names.some((n) => sameName(n, name)))) named.push(r);
    }
    // Interviews booked, but none that day: not this meeting.
    pool = named.filter((r) => booked(r).length === 0 || booked(r).some((i) => str(i.fields.date) === day));
  } else if (!byCode) pool = [];

  const found = pool.length === 1 ? pool[0] : undefined;
  if (filed === undefined) {
    // Unfiled, it is linked only by being filed now, from its Meet code, and only when the candidate
    // booked that interview from their link and the recording started within 90 minutes of the booked
    // time. A Meet link typed into an interview row by hand never files anyone's recordings.
    let fromBooking = false;
    for (const i of found && autoFile ? booked(found).filter(sameRoom) : []) {
      const invite = await ctx.db.query("bookingInvites").withIndex("by_interview", (q) => q.eq("interviewId", i._id)).first();
      if (invite?.start !== undefined && Math.abs(m.startedAt - invite.start) <= 90 * 60_000) fromBooking = true;
    }
    const job = found && fromBooking ? await positionOf(found) : undefined;
    const position = job === undefined ? null : await jobBy(job);
    if (found && position && !position.removedAt) {
      await ctx.db.patch(meetingId, { recruitJobSourceId: position.sourceId, recruitCandidateId: found._id });
    }
    else if (m.recruitCandidateId) await ctx.db.patch(meetingId, { recruitCandidateId: undefined });
    return;
  }
  if (m.recruitCandidateId !== found?._id) await ctx.db.patch(meetingId, { recruitCandidateId: found?._id });
}
