"use client";

import { useMutation, useQuery } from "convex/react";
import { useEffect, useRef, useState } from "react";
import { api } from "@/convex/_generated/api";
import { Button, Input, useToast } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { fieldClass } from "@/components/ui/classes";

/**
 * One applicant, typed in: the position they are for, a name and an email, and whatever else the table
 * holds. It goes in the way a CSV row does (recruitment.importApplicants), so a role's person is filed
 * under the role and someone already in that position with the same email is not added twice.
 */

const LABEL = "mb-1.5 block text-[13px] font-medium text-[var(--text-secondary)]";
const EMPTY = { name: "", email: "", number: "", experience: "", currentCtc: "", expectedCtc: "", noticePeriod: "", resume: "", portfolioLink: "" };
const WEB = /^https?:\/\/\S+$/i;

export function AddApplicant({ position = "", onClose }: { /** The position the list is narrowed to, picked to begin with. */ position?: string; onClose: () => void }) {
  const jobs = useQuery(api.recruitment.listJobs, {});
  const add = useMutation(api.recruitment.importApplicants);
  const { toast } = useToast();
  const [job, setJob] = useState(position);
  const [f, setF] = useState(EMPTY);
  const [problem, setProblem] = useState("");
  const [saving, setSaving] = useState(false);
  // The window puts the cursor on its close button when it opens; it belongs on the first thing to fill in.
  const first = useRef<HTMLSelectElement>(null);
  const name = useRef<HTMLInputElement>(null);
  useEffect(() => (position ? name : first).current?.focus(), [position]);
  const set = (key: keyof typeof EMPTY) => (e: React.ChangeEvent<HTMLInputElement>) => setF((was) => ({ ...was, [key]: e.target.value }));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const picked = (jobs ?? []).find((j) => String(j.sourceId) === job);
    if (!picked) return setProblem("Pick the position they are for.");
    for (const [key, label] of [["resume", "resume"], ["portfolioLink", "portfolio"]] as const) {
      if (f[key].trim() && !WEB.test(f[key].trim())) return setProblem(`The ${label} link should start with https://`);
    }
    setProblem("");
    setSaving(true);
    try {
      // Only what was filled in: an empty box leaves the field out.
      const row = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v)) as { name: string; email: string };
      const got = await add({ jobSourceId: picked.sourceId, rows: [row] });
      if (got.added) {
        toast("success", `${row.name} added to ${picked.name}`);
        onClose();
      } else setProblem(got.already ? `Someone with this email is already in ${picked.name}.` : "They need a name and a proper email.");
    } catch (err) {
      setProblem(err instanceof Error ? err.message.replace(/^.*Uncaught Error: /, "").split("\n")[0] : "Could not add them. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Add an applicant"
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="add-applicant" loading={saving}>
            Add applicant
          </Button>
        </>
      }
    >
      <form id="add-applicant" onSubmit={save} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="block sm:col-span-2">
          <span className={LABEL}>Position</span>
          <select ref={first} required value={job} onChange={(e) => setJob(e.target.value)} className={`${fieldClass} w-full`}>
            <option value="">Pick a position</option>
            {(jobs ?? []).map((j) => (
              <option key={j.sourceId} value={j.sourceId}>
                {j.parentName ? `${j.parentName}: ${j.name}` : j.name}
              </option>
            ))}
          </select>
        </label>
        <Input ref={name} label="Name" required maxLength={120} value={f.name} onChange={set("name")} />
        <Input label="Email" required type="email" maxLength={200} value={f.email} onChange={set("email")} />
        <Input label="Phone" type="tel" maxLength={30} value={f.number} onChange={set("number")} />
        <Input label="Experience" maxLength={50} placeholder="2 years" value={f.experience} onChange={set("experience")} />
        <Input label="Current CTC" maxLength={100} placeholder="4 LPA" value={f.currentCtc} onChange={set("currentCtc")} />
        <Input label="Expected CTC" maxLength={100} placeholder="6 LPA" value={f.expectedCtc} onChange={set("expectedCtc")} />
        <Input label="Notice period" maxLength={100} placeholder="30 days" value={f.noticePeriod} onChange={set("noticePeriod")} />
        <Input label="Resume link" type="url" placeholder="https://" value={f.resume} onChange={set("resume")} />
        <div className="sm:col-span-2">
          <Input label="Portfolio link" type="url" placeholder="https://" value={f.portfolioLink} onChange={set("portfolioLink")} />
        </div>
        {problem && (
          <p role="alert" className="rounded-control bg-[var(--danger-dim)] px-3 py-2 text-[13px] text-[var(--danger)] sm:col-span-2">
            {problem}
          </p>
        )}
      </form>
    </Modal>
  );
}
