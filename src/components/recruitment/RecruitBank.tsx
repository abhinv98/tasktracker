"use client";

import { useState } from "react";
import Link from "next/link";
import { useAction, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button, useToast } from "@/components/ui";
import { fieldClass } from "@/components/ui/classes";

/** Fills a position's description from the JD bank. The text is copied: editing the bank later leaves the position as it is. */
export function JdPicker({ onPick }: { onPick: (text: string) => void }) {
  const jds = useQuery(api.recruitBank.list, { kind: "jd" });
  if (!jds) return null;
  if (jds.length === 0) {
    return (
      <Link href="/recruitment/bank/jd" className="text-[12px] text-[var(--text-muted)] underline underline-offset-2 hover:text-[var(--text-primary)]">
        Add JDs to the JD bank
      </Link>
    );
  }
  return (
    <select
      value=""
      aria-label="Fill from the JD bank"
      onChange={(e) => {
        const jd = jds.find((j) => j._id === e.target.value);
        if (jd) onPick(jd.text);
      }}
      className={`${fieldClass} !h-7 max-w-[220px] text-[12px]`}
    >
      <option value="">Fill from the JD bank</option>
      {jds.map((j) => (
        <option key={j._id} value={j._id}>
          {j.title}
        </option>
      ))}
    </select>
  );
}

/** Sends a candidate an assignment from the bank: adds the row and emails it, in one click. */
export function BankAssignment({
  candidateId,
  reviewer: usual,
  people,
  onSent,
}: {
  candidateId: string;
  /** Who reviews it unless HR picks someone else: the person on the pipeline's assignment step. */
  reviewer?: string;
  /** Who can be picked as the reviewer. */
  people: { _id: string; name: string }[];
  /** With the due date, once the row is added. */
  onSent: (due: string) => void;
}) {
  const items = useQuery(api.recruitBank.list, { kind: "assignment" });
  const send = useAction(api.recruitBank.sendAssignment);
  const { toast } = useToast();
  const [picked, setPicked] = useState("");
  const [reviewer, setReviewer] = useState(usual ?? "");
  const [busy, setBusy] = useState(false);
  if (!items?.length) return null;

  async function go() {
    setBusy(true);
    try {
      const r = await send({ bankId: picked as Id<"recruitBank">, candidateId: candidateId as Id<"hrRecords">, ...(reviewer ? { reviewer } : {}) });
      toast(r.emailed ? "success" : "info",r.emailed ? `${r.code} added and emailed` : `${r.code} added, but not emailed. ${r.reason}.`);
      onSent(r.due);
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "Could not send it");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <select value={picked} onChange={(e) => setPicked(e.target.value)} aria-label="Assignment from the bank" className={`${fieldClass} min-w-0 flex-1`}>
        <option value="">Pick one from the assignment bank</option>
        {items.map((a) => (
          <option key={a._id} value={a._id}>
            {a.code} {a.title} ({a.days} {a.days === 1 ? "day" : "days"})
          </option>
        ))}
      </select>
      <select value={reviewer} onChange={(e) => setReviewer(e.target.value)} aria-label="Who reviews it" className={`${fieldClass} w-[180px]`}>
        <option value="">Reviewer: nobody yet</option>
        {people.map((p) => (
          <option key={p._id} value={p._id}>
            Reviewer: {p.name}
          </option>
        ))}
      </select>
      <Button type="button" size="sm" loading={busy} disabled={!picked} onClick={() => void go()}>
        Add and email it
      </Button>
      <span className="w-full text-[12px] text-[var(--text-muted)]">Or type one in below.</span>
    </div>
  );
}
