"use client";

import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { api } from "@/convex/_generated/api";
import { Button, useToast } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { fieldClass } from "@/components/ui/classes";
import { FIELDS, parseCsv, readApplicants, type CsvApplicant, type FieldKey } from "@/lib/applicantCsv";

/**
 * Applicants from a CSV file. Pick the file and the position they are for: the page shows which of the
 * file's columns it will take (only the ones the applicants table has), which it will leave, and the first
 * few people as they will be added. Someone already in that position with the same email is not added twice.
 */

const LABEL = "mb-1 block text-[12px] font-medium text-[var(--text-secondary)]";
const PIECE = 200;
type Read = { file: string; applicants: CsvApplicant[]; skipped: number; taken: { label: string; heading: string }[]; ignored: string[] };

export function ImportApplicants({ onClose }: { onClose: () => void }) {
  const jobs = useQuery(api.recruitment.listJobs, {});
  const add = useMutation(api.recruitment.importApplicants);
  const { toast } = useToast();
  const [read, setRead] = useState<Read | null>(null);
  const [problem, setProblem] = useState("");
  const [job, setJob] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const [done, setDone] = useState<{ added: number; already: number; invalid: number } | null>(null);

  async function pick(file: File | undefined) {
    setRead(null);
    setProblem("");
    setDone(null);
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) return setProblem("That file is over 5 MB. Split it into smaller files.");
    const rows = parseCsv(await file.text());
    if (rows.length < 2) return setProblem("That file has no rows under its headings.");
    const got = readApplicants(rows, Date.now());
    const { at } = got.columns;
    if ((at.name === undefined && got.columns.first === undefined) || at.email === undefined) {
      return setProblem("The file needs a column for the name and one for the email. Its headings are: " + rows[0].filter(Boolean).join(", "));
    }
    if (got.applicants.length > 5000) return setProblem("That is more than 5,000 people. Split it into smaller files.");
    setRead({
      file: file.name,
      applicants: got.applicants,
      skipped: got.skipped,
      taken: [
        ...(got.columns.first !== undefined ? [{ label: "Name", heading: [rows[0][got.columns.first], got.columns.last !== undefined ? rows[0][got.columns.last] : ""].filter(Boolean).join(" + ") }] : []),
        ...(Object.keys(FIELDS) as FieldKey[]).filter((k) => at[k] !== undefined).map((k) => ({ label: FIELDS[k].label, heading: rows[0][at[k]!] })),
      ],
      ignored: got.columns.ignored,
    });
  }

  async function run() {
    if (!read || !job) return;
    const total = { added: 0, already: 0, invalid: 0 };
    setProgress(0);
    try {
      // In pieces, so a large file never passes what one save may hold.
      for (let i = 0; i < read.applicants.length; i += PIECE) {
        const got = await add({ jobSourceId: Number(job), rows: read.applicants.slice(i, i + PIECE) });
        total.added += got.added;
        total.already += got.already;
        total.invalid += got.invalid;
        setProgress(Math.min(read.applicants.length, i + PIECE));
      }
      setDone(total);
    } catch (e) {
      // What went in before the failure stays; running the file again adds only the rest.
      toast("error", `${e instanceof Error ? e.message.replace(/^.*Uncaught Error: /, "").split("\n")[0] : "The import stopped"}. ${total.added} were added before it stopped; import the file again to add the rest.`);
    } finally {
      setProgress(null);
    }
  }

  const position = (jobs ?? []).find((j) => String(j.sourceId) === job);
  return (
    <Modal
      open
      onClose={onClose}
      title="Import applicants from a CSV"
      size="lg"
      footer={
        done ? (
          <Button onClick={onClose}>Done</Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button loading={progress !== null} disabled={!read || !job || read.applicants.length === 0} onClick={run}>
              {read && position ? `Add ${read.applicants.length.toLocaleString("en-IN")} to ${position.name}` : "Add them"}
            </Button>
          </>
        )
      }
    >
      {done ? (
        <div role="status" className="text-[14px] leading-6 text-[var(--text-primary)]">
          <p className="font-semibold">
            {done.added.toLocaleString("en-IN")} {done.added === 1 ? "applicant" : "applicants"} added to {position?.name}.
          </p>
          {done.already > 0 && <p className="text-[var(--text-secondary)]">{done.already.toLocaleString("en-IN")} were already there with the same email, or were in the file twice, and were left as they are.</p>}
          {(done.invalid > 0 || (read?.skipped ?? 0) > 0) && <p className="text-[var(--text-secondary)]">{((read?.skipped ?? 0) + done.invalid).toLocaleString("en-IN")} rows had no name or no proper email and were left out.</p>}
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block">
              <span className={LABEL}>CSV file</span>
              <input type="file" accept=".csv,text/csv" onChange={(e) => void pick(e.target.files?.[0])} className="block w-full text-[13px] text-[var(--text-primary)] file:mr-3 file:h-control file:cursor-pointer file:rounded-control file:border file:border-solid file:border-[var(--border)] file:bg-white file:px-3 file:text-[13px] file:font-medium file:text-[var(--text-primary)]" />
            </label>
            <label className="block">
              <span className={LABEL}>Position to add them for</span>
              <select value={job} onChange={(e) => setJob(e.target.value)} className={`${fieldClass} w-full`}>
                <option value="">Pick a position</option>
                {(jobs ?? []).map((j) => (
                  <option key={j.sourceId} value={j.sourceId}>
                    {j.parentName ? `${j.parentName}: ${j.name}` : j.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {problem && (
            <p role="alert" className="rounded-control bg-[var(--danger-dim)] px-3 py-2 text-[13px] text-[var(--danger)]">
              {problem}
            </p>
          )}
          {!read && !problem && <p className="text-[13px] leading-5 text-[var(--text-muted)]">The first row of the file is its headings. A name and an email are needed; phone, experience, current and expected CTC, notice period, resume link, portfolio link and the date applied are taken when the file has them. Any other column is left out.</p>}
          {read && (
            <>
              <p className="text-[14px] text-[var(--text-primary)]">
                <span className="font-semibold">{read.applicants.length.toLocaleString("en-IN")}</span> {read.applicants.length === 1 ? "person" : "people"} in {read.file}
                {read.skipped > 0 && <span className="text-[var(--text-secondary)]">, and {read.skipped.toLocaleString("en-IN")} rows left out for having no name or no proper email</span>}.
              </p>
              <div className="grid grid-cols-1 gap-3 text-[13px] sm:grid-cols-2">
                <div>
                  <p className={LABEL}>Columns taken</p>
                  <ul className="flex flex-col gap-1">
                    {read.taken.map((t) => (
                      <li key={t.label} className="flex justify-between gap-3 border-b border-[var(--border-subtle)] pb-1">
                        <span className="text-[var(--text-primary)]">{t.label}</span>
                        <span className="truncate text-[var(--text-muted)]">from &quot;{t.heading}&quot;</span>
                      </li>
                    ))}
                  </ul>
                </div>
                <div>
                  <p className={LABEL}>Columns left out</p>
                  <p className="text-[var(--text-secondary)]">{read.ignored.length ? read.ignored.join(", ") : "None. Every column is used."}</p>
                </div>
              </div>
              <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
                <table className="w-full min-w-[560px] text-left text-[12px]">
                  <thead className="bg-[var(--bg-primary)] text-[var(--text-secondary)]">
                    <tr>
                      {["Name", "Email", "Phone", "Experience", "Expected CTC"].map((h) => (
                        <th key={h} className="px-3 py-2 font-medium">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {read.applicants.slice(0, 5).map((a, i) => (
                      <tr key={i} className="border-t border-[var(--border-subtle)] text-[var(--text-primary)]">
                        <td className="px-3 py-1.5">{a.name}</td>
                        <td className="px-3 py-1.5">{a.email}</td>
                        <td className="px-3 py-1.5 tabular-nums">{a.number ?? ""}</td>
                        <td className="px-3 py-1.5">{a.experience ?? ""}</td>
                        <td className="px-3 py-1.5">{a.expectedCtc ?? ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {read.applicants.length > 5 && <p className="-mt-2 text-[12px] text-[var(--text-muted)]">The first 5 of {read.applicants.length.toLocaleString("en-IN")}.</p>}
              {progress !== null && (
                <p role="status" className="text-[13px] text-[var(--text-secondary)]">
                  Adding: {progress.toLocaleString("en-IN")} of {read.applicants.length.toLocaleString("en-IN")}
                </p>
              )}
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
