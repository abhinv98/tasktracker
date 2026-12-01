// Reading a CSV of applicants: which of its columns the applicants table takes, and its rows as that table
// wants them. Pure, so scripts/applicantCsv.check.ts can run it.

/** The applicants table's own columns, with the words a spreadsheet's heading might use for each. */
export const FIELDS = {
  name: { label: "Name", words: ["name", "full name", "candidate name", "applicant name", "candidate", "applicant"] },
  email: { label: "Email", words: ["email", "e-mail", "e mail", "email id", "email address", "mail", "mail id", "email-id"] },
  number: { label: "Phone", words: ["phone", "mobile", "number", "contact", "contact number", "phone number", "mobile number", "phone no", "mobile no", "contact no", "whatsapp", "whatsapp number"] },
  experience: { label: "Experience", words: ["experience", "total experience", "exp", "years of experience", "work experience", "experience (years)", "experience in years", "work ex", "work-ex"] },
  currentCtc: { label: "Current CTC", words: ["current ctc", "ctc", "current salary", "current ctc (lpa)", "cctc", "current package"] },
  expectedCtc: { label: "Expected CTC", words: ["expected ctc", "expected salary", "ectc", "expected ctc (lpa)", "expected package"] },
  noticePeriod: { label: "Notice period", words: ["notice period", "notice", "notice period (days)", "np"] },
  resume: { label: "Resume link", words: ["resume", "cv", "resume link", "cv link", "resume url", "resume/cv", "cv/resume"] },
  portfolioLink: { label: "Portfolio link", words: ["portfolio", "portfolio link", "portfolio url", "work link", "behance", "website"] },
  appliedOn: { label: "Applied on", words: ["applied on", "applied date", "date applied", "date", "timestamp", "applied at", "application date", "submitted at", "created at"] },
} as const;
export type FieldKey = keyof typeof FIELDS;
/** Headings that say which position each row is for. "Designation" and "profile" are left out: they usually mean the job someone has now. */
const POSITION_WORDS = ["position", "position title", "position applied for", "role", "role applied for", "job role", "job title", "job position", "job", "applied for", "applying for", "post applied for", "opening"];
export type CsvApplicant = { name: string; email: string; number?: string; experience?: string; currentCtc?: string; expectedCtc?: string; noticePeriod?: string; resume?: string; portfolioLink?: string; appliedOn?: number };

/** A CSV as rows of cells: quoted cells, commas and line breaks inside quotes, doubled quotes, Windows line ends, a leading BOM. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      rows.push(row);
      row = [];
    } else cell += c;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  // A line with nothing on it is not a row.
  return rows.filter((r) => r.some((x) => x.trim() !== ""));
}

const plain = (s: string) => s.trim().toLowerCase().replace(/[_*:]+/g, " ").replace(/\s+/g, " ").trim();

/** Which column holds each field, by its heading. A heading is used once; "first name" and "last name" together make the name. `exact` takes only a heading that is one of the words, not one that starts with it. */
export function mapColumns(headings: string[], exact = false): { at: Partial<Record<FieldKey, number>>; first?: number; last?: number; position?: number; ignored: string[] } {
  const heads = headings.map(plain);
  const at: Partial<Record<FieldKey, number>> = {};
  const used = new Set<number>();
  for (const key of Object.keys(FIELDS) as FieldKey[]) {
    // The exact heading first, then one that starts with it ("email id of candidate").
    let i = heads.findIndex((h, n) => !used.has(n) && (FIELDS[key].words as readonly string[]).includes(h));
    if (i < 0 && !exact) i = heads.findIndex((h, n) => !used.has(n) && FIELDS[key].words.some((w) => w.length > 3 && h.startsWith(`${w} `)));
    if (i >= 0) {
      at[key] = i;
      used.add(i);
    }
  }
  const position = heads.findIndex((h, n) => !used.has(n) && POSITION_WORDS.includes(h));
  if (position >= 0) used.add(position);
  const first = heads.findIndex((h) => h === "first name");
  const last = heads.findIndex((h) => h === "last name" || h === "surname");
  if (at.name === undefined && first >= 0) {
    used.add(first);
    if (last >= 0) used.add(last);
  }
  return {
    at,
    ...(at.name === undefined && first >= 0 ? { first, ...(last >= 0 ? { last } : {}) } : {}),
    ...(position >= 0 ? { position } : {}),
    ignored: headings.filter((h, n) => !used.has(n) && h.trim() !== ""),
  };
}

/** "25/11/2026", "25-11-2026 14:30", "2026-11-25", "Nov 25, 2026": a day in the past ten years, else nothing. */
export function readDate(raw: string, now: number): number | undefined {
  const s = raw.trim();
  if (!s) return undefined;
  const dmy = /^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})(?:[ ,T]+(\d{1,2}):(\d{2}))?/.exec(s);
  // Day first, as written in India.
  const ms = dmy ? new Date(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1]), Number(dmy[4] ?? 12), Number(dmy[5] ?? 0)).getTime() : Date.parse(s);
  return Number.isFinite(ms) && ms <= now + 86_400_000 && ms > now - 10 * 366 * 86_400_000 ? ms : undefined;
}

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

const named = (c: ReturnType<typeof mapColumns>) => (c.at.name !== undefined || c.first !== undefined) && c.at.email !== undefined;

/**
 * The file's rows as applicants: only the table's own fields. `skipped` counts rows with no name or no
 * proper email. The headings are the first of the top ten rows with a column called exactly a name and
 * one called exactly an email (a sheet often has a title above them), else the first row. `asked` is what
 * the file's position column says for each applicant.
 */
export function readApplicants(rows: string[][], now: number): { applicants: CsvApplicant[]; asked: string[]; skipped: number; headings: string[]; columns: ReturnType<typeof mapColumns> } {
  const top = Math.max(0, rows.slice(0, 10).findIndex((r) => named(mapColumns(r, true))));
  const headings = rows[top] ?? [];
  const body = rows.slice(top + 1);
  const columns = mapColumns(headings);
  const { at } = columns;
  const asked: string[] = [];
  const cell = (r: string[], i: number | undefined) => (i === undefined ? "" : (r[i] ?? "").trim());
  const applicants: CsvApplicant[] = [];
  let skipped = 0;
  for (const r of body) {
    const name = at.name !== undefined ? cell(r, at.name) : [cell(r, columns.first), cell(r, columns.last)].filter(Boolean).join(" ");
    const email = cell(r, at.email).toLowerCase();
    if (!name || !EMAIL.test(email)) {
      skipped++;
      continue;
    }
    const a: CsvApplicant = { name, email };
    for (const key of ["number", "experience", "currentCtc", "expectedCtc", "noticePeriod", "resume", "portfolioLink"] as const) {
      const v = cell(r, at[key]);
      if (v) a[key] = v;
    }
    const applied = readDate(cell(r, at.appliedOn), now);
    if (applied !== undefined) a.appliedOn = applied;
    applicants.push(a);
    asked.push(cell(r, columns.position));
  }
  return { applicants, asked, skipped, headings, columns };
}
