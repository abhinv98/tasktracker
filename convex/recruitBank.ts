import { ConvexError, v } from "convex/values";
import { action, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { api, internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { myCandidate, recruitAccess } from "./lib/guards";
import { today } from "./lib/candidates";
import { webLink } from "./lib/links";
import { mailProblem } from "./lib/mail";

// The JD bank and the assignment bank: what HR keeps to pick from, like the
// email templates. HR and super admins only. Picking one copies it (into a
// position's description, or into a candidate's assignment row), so editing
// the bank later never changes what is already out.

const KIND = v.union(v.literal("jd"), v.literal("assignment"));

async function requireFull(ctx: QueryCtx | MutationCtx) {
  const access = await recruitAccess(ctx);
  if (!access?.full) throw new ConvexError("Only HR and super admins can do this");
  return access;
}

/** The next assignment ID after these: AB-001, AB-002, ... Deleted ones count, so none is given out twice. */
export function nextBankCode(codes: (string | undefined)[]) {
  const last = Math.max(0, ...codes.map((c) => Number(/^AB-(\d+)$/.exec(c ?? "")?.[1] ?? 0)));
  return `AB-${String(last + 1).padStart(3, "0")}`;
}

/** The first email address in a Candidates row's "Contact / email". */
export const emailIn = (contact: string) => /[^\s·,;:<>()]+@[^\s·,;:<>()]+\.[a-z]{2,}/i.exec(contact)?.[0] ?? "";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayText = (date: string) => {
  const [y, m, d] = date.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
};
const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The email that takes an assignment to a candidate. Everything in it is escaped. */
export function assignmentEmail(a: { name: string; jobName: string; title: string; text: string; link: string; due: string }) {
  const lines = [
    `Hi ${escapeHtml(a.name)},`,
    `Here is your assignment${a.jobName ? ` for the ${escapeHtml(a.jobName)} role` : ""}: <b>${escapeHtml(a.title)}</b>`,
    a.text.trim() && escapeHtml(a.text.trim()).replace(/\r?\n/g, "<br>"),
    a.link && `Assignment link - <a href="${escapeHtml(a.link)}">${escapeHtml(a.link)}</a>`,
    `Please submit it by <b>${dayText(a.due)}</b>. Let us know if you have any questions.`,
    "Regards,<br>HR Team",
  ].filter(Boolean);
  return { subject: `Assignment: ${a.title}`, html: lines.map((l) => `<p>${l}</p>`).join("") };
}

export const list = query({
  args: { kind: KIND },
  handler: async (ctx, { kind }) => {
    const access = await recruitAccess(ctx);
    if (!access?.full) return [];
    const rows = await ctx.db.query("recruitBank").withIndex("by_kind", (q) => q.eq("kind", kind)).collect();
    return rows.filter((r) => !r.removedAt).sort((a, b) => (a.code ?? a.title).localeCompare(b.code ?? b.title));
  },
});

export const save = mutation({
  args: {
    id: v.optional(v.id("recruitBank")),
    kind: KIND,
    title: v.string(),
    text: v.string(),
    link: v.optional(v.string()),
    days: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    await requireFull(ctx);
    const title = args.title.replace(/\s+/g, " ").trim().slice(0, 120);
    if (!title) throw new ConvexError("Give it a title");
    const text = args.text.trim().slice(0, 8000);
    const assignment = args.kind === "assignment";
    const link = assignment && args.link?.trim() ? webLink(args.link) : "";
    if (assignment && args.link?.trim() && !link) throw new ConvexError("Link: paste a full web address");
    const days = assignment ? args.days ?? 3 : undefined;
    if (days !== undefined && (!Number.isInteger(days) || days < 1 || days > 60)) throw new ConvexError("Days to submit must be a whole number from 1 to 60");
    const values = { title, text, link: link || undefined, days };
    if (args.id) {
      const row = await ctx.db.get(args.id);
      if (!row || row.removedAt || row.kind !== args.kind) throw new ConvexError("It was deleted. Add it again.");
      await ctx.db.patch(args.id, values);
      return args.id;
    }
    const all = assignment ? await ctx.db.query("recruitBank").withIndex("by_kind", (q) => q.eq("kind", "assignment")).collect() : [];
    return await ctx.db.insert("recruitBank", {
      kind: args.kind,
      ...(assignment ? { code: nextBankCode(all.map((r) => r.code)) } : {}),
      ...values,
      createdAt: Date.now(),
    });
  },
});

export const remove = mutation({
  args: { id: v.id("recruitBank") },
  handler: async (ctx, { id }) => {
    await requireFull(ctx);
    if (await ctx.db.get(id)) await ctx.db.patch(id, { removedAt: Date.now() });
  },
});

/** What sending a bank assignment to a candidate needs. Auth carries over from sendAssignment. */
export const _assignmentContext = internalQuery({
  args: { bankId: v.id("recruitBank"), candidateId: v.id("hrRecords") },
  handler: async (ctx, { bankId, candidateId }) => {
    const access = await requireFull(ctx);
    const item = await ctx.db.get(bankId);
    if (!item || item.kind !== "assignment" || item.removedAt) throw new ConvexError("That assignment was deleted from the bank");
    const row = await myCandidate(ctx, candidateId, access);
    if (!row) throw new ConvexError("Candidate not found");
    const c = await candidateContact(ctx, row);
    return {
      me: access.userId as string,
      code: item.code ?? "",
      title: item.title,
      text: item.text,
      link: item.link ?? "",
      days: item.days ?? 3,
      name: c.name,
      email: c.email,
      jobSourceId: c.jobSourceId,
      jobName: c.jobName,
    };
  },
});

/** Who a Candidates row is to email: their application (if any), name, address and position. */
export async function candidateContact(ctx: QueryCtx, row: Doc<"hrRecords">) {
  const applicantId = ctx.db.normalizeId("recruitCandidates", String(row.fields.applicantId ?? ""));
  const applicant = applicantId ? await ctx.db.get(applicantId) : null;
  // Their position: their hiring round's, or their own.
  const roundId = ctx.db.normalizeId("hrRecords", String(row.fields.reqId ?? ""));
  const jobSourceId = Number((roundId ? (await ctx.db.get(roundId))?.fields.job : row.fields.job) ?? 0) || 0;
  const job = jobSourceId ? await ctx.db.query("recruitJobs").withIndex("by_source", (q) => q.eq("sourceId", jobSourceId)).first() : null;
  return {
    applicant,
    name: String(row.fields.name ?? ""),
    email: applicant?.email || emailIn(String(row.fields.contact ?? "")),
    jobSourceId,
    jobName: job?.name ?? "",
  };
}

/**
 * Give a candidate an assignment from the bank in one go: its row on
 * Assignments (through hrOps.save, as the candidate panel adds one), then the
 * email with the brief, link and due date, logged under Email activity.
 */
export const sendAssignment = action({
  args: { bankId: v.id("recruitBank"), candidateId: v.id("hrRecords"), reviewer: v.optional(v.string()) },
  handler: async (ctx, { bankId, candidateId, reviewer }): Promise<{ code: string; due: string; emailed: boolean; reason: string }> => {
    const a = await ctx.runQuery(internal.recruitBank._assignmentContext, { bankId, candidateId });
    const sent = today();
    const due = today(Date.now() + a.days * 86_400_000);
    await ctx.runMutation(api.hrOps.save, {
      tracker: "assignments",
      fields: {
        candidateId,
        task: `${a.code} ${a.title}`.slice(0, 300),
        link: a.link || null,
        sentDate: sent,
        submissionDue: due,
        assignedBy: a.me,
        reviewer: reviewer || null,
        decision: "Pending",
      },
    });
    const out = { code: a.code, due };
    if (!a.email) return { ...out, emailed: false, reason: "They have no email on file" };
    const token = process.env.ZEPTO_API_TOKEN;
    if (!token) return { ...out, emailed: false, reason: "Email is not set up" };
    const fromEmail = process.env.ZEPTO_FROM_EMAIL ?? "hr@ecultify.com";
    const { subject, html } = assignmentEmail({ ...a, due });
    let errText = "";
    try {
      const res = await fetch("https://api.zeptomail.com/v1.1/email", {
        method: "POST",
        headers: { Authorization: token, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          from: { address: fromEmail, name: process.env.ZEPTO_FROM_NAME ?? "HR Team" },
          to: [{ email_address: { address: a.email, name: a.name } }],
          subject,
          htmlbody: html,
        }),
      });
      if (!res.ok) errText = `HTTP ${res.status} | ${(await res.text()).slice(0, 300)}`;
    } catch (e) {
      errText = e instanceof Error ? e.message || "Send failed" : String(e);
    }
    await ctx.runMutation(internal.recruitment._logSend, {
      jobSourceId: a.jobSourceId,
      jobName: a.jobName,
      contactEmail: a.email,
      contactName: a.name,
      templateName: `Assignment ${a.code}: ${a.title}`,
      smtpFrom: fromEmail,
      status: errText ? "failed" : "sent",
      error: errText,
      campaignSourceId: null,
    });
    return { ...out, emailed: !errText, reason: errText ? mailProblem(errText) || "The email did not go through" : "" };
  },
});
