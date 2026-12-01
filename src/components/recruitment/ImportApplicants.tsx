"use client";

import { useMutation, useQuery } from "convex/react";
import { useMemo, useState } from "react";
import { api } from "@/convex/_generated/api";
import { Button, useToast } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { fieldClass } from "@/components/ui/classes";
import { FIELDS, parseCsv, readApplicants, type CsvApplicant, type FieldKey } from "@/lib/applicantCsv";
import { guessPosition } from "@/lib/recruitTeams";

/**
 * Applicants from a CSV file. Pick the file and the position they are for: the page shows which of the
 * file's columns it will take (only the ones the applicants table has), which it will leave, and the first
 * few people as they will be added. Someone already in that position with the same email is not added twice.
 * A file with a column for the position ("Role", "Job title", "Applied for") sends each row to the position
 * its words match. Each thing that column says is listed with the position it was matched to, to change or
 * to pick where nothing matched; what is left with no position is left out.
 */

const LABEL = "mb-1 block text-[12px] font-medium text-[var(--text-secondary)]";
const PIECE = 200;
type Read = { file: string; applicants: CsvApplicant[]; asked: string[]; positionHeading: string; skipped: number; taken: { label: string; heading: string }[]; ignored: string[] };

export function ImportApplicants({ onClose }: { onClose: () => void }) {
  const jobs = useQuery(api.recruitment.listJobs, {});
  const add = useMutation(api.recruitment.importApplicants);
  const { toast } = useToast();
  const [read, setRead] = useState<Read | null>(null);
  const [problem, setProblem] = useState("");
  const [job, setJob] = useState("");
  // The position picked for something the file's position column says, over the one guessed. "" leaves those rows out.
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [progress, setProgress] = useState<number | null>(null);
  const [done, setDone] = useState<{ added: number; already: number; invalid: number; into: string[]; unplaced: number } | null>(null);

  async function pick(file: File | undefined) {
    setRead(null);
    setProblem("");
    setDone(null);
    setChoice({});
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) return setProblem("That file is over 5 MB. Split it into smaller files.");
    const rows = parseCsv(await file.text());
    if (rows.length < 2) return setProblem("That file has no rows under its headings.");
    const got = readApplicants(rows, Date.now());
    const { at } = got.columns;
    if ((at.name === undefined && got.columns.first === undefined) || at.email === undefined) {
      return setProblem("The file needs a column for the name and one for the email. Its headings are: " + got.headings.filter(Boolean).join(", "));
    }
    if (got.applicants.length > 5000) return setProblem("That is more than 5,000 people. Split it into smaller files.");
    setRead({
      file: file.name,
      applicants: got.applicants,
      asked: got.asked,
      positionHeading: got.columns.position !== undefined ? got.headings[got.columns.position] : "",
      skipped: got.skipped,
      taken: [
        ...(got.columns.first !== undefined ? [{ label: "Name", heading: [got.headings[got.columns.first], got.columns.last !== undefined ? got.headings[got.columns.last] : ""].filter(Boolean).join(" + ") }] : []),
        ...(got.columns.position !== undefined ? [{ label: "Position", heading: got.headings[got.columns.position] }] : []),
        ...(Object.keys(FIELDS) as FieldKey[]).filter((k) => at[k] !== undefined).map((k) => ({ label: FIELDS[k].label, heading: got.headings[at[k]!] })),
      ],
      ignored: got.columns.ignored,
    });
  }

  const byColumn = !!read?.positionHeading;
  // What the position column says, each with its people and the position they go to: picked, else guessed, else none.
  const said = useMemo(() => {
    const groups = new Map<string, CsvApplicant[]>();
    if (read?.positionHeading) read.applicants.forEach((person, i) => groups.set(read.asked[i], [...(groups.get(read.asked[i]) ?? []), person]));
    return [...groups].map(([text, people]) => ({ text, people, job: choice[text] ?? String(guessPosition(text, jobs ?? [])?.sourceId ?? "") }));
  }, [read, jobs, choice]);
  /** Who goes where: position id to its people. */
  const batches = useMemo(() => {
    const to = new Map<string, CsvApplicant[]>();
    for (const g of byColumn ? said : read && job ? [{ job, people: read.applicants }] : []) if (g.job) to.set(g.job, [...(to.get(g.job) ?? []), ...g.people]);
    return to;
  }, [byColumn, said, read, job]);
  const nameOf = (id: string) => (jobs ?? []).find((j) => String(j.sourceId) === id)?.name ?? "";
  const going = [...batches.values()].reduce((n, people) => n + people.length, 0);
  const targets = [...batches.keys()].map(nameOf);
  const where = (names: string[]) => (names.length === 1 ? names[0] : `${names.length} positions`);

  async function run() {
    if (!read || going === 0) return;
    const total = { added: 0, already: 0, invalid: 0, into: targets, unplaced: read.applicants.length - going };
    let sent = 0;
    setProgress(0);
    try {
      // In pieces, so a large file never passes what one save may hold.
      for (const [id, people] of batches) {
        for (let i = 0; i < people.length; i += PIECE) {
          const got = await add({ jobSourceId: Number(id), rows: people.slice(i, i + PIECE) });
          total.added += got.added;
          total.already += got.already;
          total.invalid += got.invalid;
          sent += Math.min(PIECE, people.length - i);
          setProgress(sent);
        }
      }
      setDone(total);
    } catch (e) {
      // What went in before the failure stays; running the file again adds only the rest.
      toast("error", `${e instanceof Error ? e.message.replace(/^.*Uncaught Error: /, "").split("\n")[0] : "The import stopped"}. ${total.added} were added before it stopped; import the file again to add the rest.`);
    } finally {
      setProgress(null);
    }
  }

  const running = progress !== null;
  const options = (jobs ?? []).map((j) => (
    <option key={j.sourceId} value={j.sourceId}>
      {j.parentName ? `${j.parentName}: ${j.name}` : j.name}
    </option>
  ));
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
            <Button loading={progress !== null} disabled={going === 0} onClick={run}>
              {going > 0 ? `Add ${going.toLocaleString("en-IN")} to ${where(targets)}` : "Add them"}
            </Button>
          </>
        )
      }
    >
      {done ? (
        <div role="status" className="text-[14px] leading-6 text-[var(--text-primary)]">
          <p className="font-semibold">
            {done.added.toLocaleString("en-IN")} {done.added === 1 ? "applicant" : "applicants"} added to {where(done.into)}.
          </p>
          {done.unplaced > 0 && <p className="text-[var(--text-secondary)]">{done.unplaced.toLocaleString("en-IN")} had no position picked and were left out. Import the file again and pick one to add them.</p>}
          {done.already > 0 && <p className="text-[var(--text-secondary)]">{done.already.toLocaleString("en-IN")} were already there with the same email, or were in the file twice, and were left as they are.</p>}
          {(done.invalid > 0 || (read?.skipped ?? 0) > 0) && <p className="text-[var(--text-secondary)]">{((read?.skipped ?? 0) + done.invalid).toLocaleString("en-IN")} rows had no name or no proper email and were left out.</p>}
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block">
              <span className={LABEL}>CSV file</span>
              <input type="file" accept=".csv,text/csv" disabled={running} onChange={(e) => void pick(e.target.files?.[0])} className="block w-full text-[13px] text-[var(--text-primary)] file:mr-3 file:h-control file:cursor-pointer file:rounded-control file:border file:border-solid file:border-[var(--border)] file:bg-white file:px-3 file:text-[13px] file:font-medium file:text-[var(--text-primary)]" />
            </label>
            {!byColumn && (
              <label className="block">
                <span className={LABEL}>Position to add them for</span>
                <select value={job} disabled={running} onChange={(e) => setJob(e.target.value)} className={`${fieldClass} w-full`}>
                  <option value="">Pick a position</option>
                  {options}
                </select>
              </label>
            )}
          </div>
          {problem && (
            <p role="alert" className="rounded-control bg-[var(--danger-dim)] px-3 py-2 text-[13px] text-[var(--danger)]">
              {problem}
            </p>
          )}
          {!read && !problem && <p className="text-[13px] leading-5 text-[var(--text-muted)]">The file needs headings, with a name and an email. Phone, experience, current and expected CTC, notice period, resume link, portfolio link and the date applied are taken when the file has them. A column for the position (Role, Job title, Applied for) sends each row to the position it names, which you check before anything is added. Any other column is left out.</p>}
          {read && (
            <>
              <p className="text-[14px] text-[var(--text-primary)]">
                <span className="font-semibold">{read.applicants.length.toLocaleString("en-IN")}</span> {read.applicants.length === 1 ? "person" : "people"} in {read.file}
                {read.skipped > 0 && <span className="text-[var(--text-secondary)]">, and {read.skipped.toLocaleString("en-IN")} rows left out for having no name or no proper email</span>}.
              </p>
              {byColumn && (
                <div className="rounded-lg border border-[var(--border)] px-3 py-2.5 text-[13px]">
                  <p className={LABEL}>Positions, from the &quot;{read.positionHeading}&quot; column. Check each one; a row with no position is left out.</p>
                  <ul className="flex max-h-56 flex-col gap-1.5 overflow-y-auto">
                    {said.map((g) => (
                      <li key={g.text} className="flex items-center gap-3">
                        <span className="min-w-0 flex-1 truncate text-[var(--text-primary)]" title={g.text}>
                          {g.text ? `"${g.text}"` : "Nothing written"}
                          <span className="tabular-nums text-[var(--text-muted)]"> · {g.people.length.toLocaleString("en-IN")}</span>
                        </span>
                        <select
                          aria-label={`Position for ${g.text || "rows with nothing written"}`}
                          value={g.job}
                          disabled={running}
                          onChange={(e) => setChoice((c) => ({ ...c, [g.text]: e.target.value }))}
                          className={`${fieldClass} w-56 shrink-0 ${g.job ? "" : "text-[var(--danger)]"}`}
                        >
                          <option value="">Leave out</option>
                          {options}
                        </select>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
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
                  Adding: {progress.toLocaleString("en-IN")} of {going.toLocaleString("en-IN")}
                </p>
              )}
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
