"use client";

import { useAction } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { api } from "@/convex/_generated/api";
import { Button } from "@/components/ui";
import { clockIst, dayIst, istDate, whenIst } from "@/convex/lib/slots";

type Page = FunctionReturnType<typeof api.booking.open>;

/**
 * Where a candidate books their interview, from the link in their email. No
 * login: the token in the address is the key, and the server checks every pick.
 */
export default function BookInterviewPage() {
  const { token } = useParams<{ token: string }>();
  const open = useAction(api.booking.open);
  const book = useAction(api.booking.book);
  const [page, setPage] = useState<Page | "failed" | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(() => open({ token }).then(setPage, () => setPage("failed")), [open, token]);
  useEffect(() => {
    void load();
  }, [load]);

  async function confirm() {
    if (picked === null) return;
    setSaving(true);
    setMessage(null);
    try {
      const r = await book({ token, start: picked });
      setMessage(r.ok ? { ok: true, text: "Booked. Your confirmation, with the Google Meet link, is on its way to your email." } : { ok: false, text: r.reason ?? "That did not work. Please try again." });
      setPicked(null);
      await load();
    } catch {
      setMessage({ ok: false, text: "That did not work. Please try again in a moment." });
    } finally {
      setSaving(false);
    }
  }

  const days = new Map<string, number[]>();
  if (page && page !== "failed" && page.state === "open") {
    for (const s of page.slots) days.set(istDate(s), [...(days.get(istDate(s)) ?? []), s]);
  }

  return (
    <main className="mx-auto min-h-screen max-w-2xl px-4 py-10 sm:py-16">
      <p className="text-[13px] font-semibold tracking-wide text-[var(--text-muted)]">Ecultify</p>
      <h1 className="mt-1 text-[24px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">Book your interview</h1>

      {page === null ? (
        <p className="mt-6 text-[14px] text-[var(--text-muted)]">Loading...</p>
      ) : page === "failed" ? (
        <p className="mt-6 text-[14px] text-[var(--text-secondary)]">This page could not load. Please refresh it in a moment.</p>
      ) : page.state === "closed" ? (
        <p className="mt-6 text-[14px] text-[var(--text-secondary)]">This link no longer works. Write to hr@ecultify.com if you need help.</p>
      ) : (
        <>
          <p className="mt-2 text-[14px] text-[var(--text-secondary)]">
            {page.position} · with {page.interviewer} · {page.minutes} minutes on Google Meet. All times are India time.
          </p>

          {page.booked !== null && (
            <div className="mt-6 rounded-lg border border-[var(--border)] bg-white px-4 py-3">
              <p className="text-[12px] font-medium text-[var(--text-muted)]">Your interview</p>
              <p className="mt-0.5 text-[15px] font-semibold text-[var(--text-primary)]">{whenIst(page.booked)}</p>
              <p className="mt-1 text-[13px] text-[var(--text-secondary)]">The Google Meet link is in your confirmation email. To change the time, pick another one below.</p>
            </div>
          )}

          {message && (
            <p role="status" className={`mt-4 text-[14px] ${message.ok ? "text-[var(--text-primary)]" : "text-[var(--danger)]"}`}>
              {message.text}
            </p>
          )}

          <h2 className="mt-8 text-[15px] font-semibold text-[var(--text-primary)]">{page.booked !== null ? "Pick another time" : "Pick a time"}</h2>
          {page.problem ? (
            <p className="mt-2 text-[14px] text-[var(--text-secondary)]">The free times could not be loaded just now. Please try again in a few minutes.</p>
          ) : days.size === 0 ? (
            <p className="mt-2 text-[14px] text-[var(--text-secondary)]">There are no free times in the next 14 days. Write to hr@ecultify.com and we will find one.</p>
          ) : (
            <div className="mt-3 flex flex-col gap-5">
              {[...days].map(([day, slots]) => (
                <section key={day}>
                  <h3 className="text-[13px] font-medium text-[var(--text-secondary)]">{dayIst(slots[0])}</h3>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {slots.map((s) => (
                      <button
                        key={s}
                        type="button"
                        aria-pressed={picked === s}
                        onClick={() => setPicked(s)}
                        className={`h-9 rounded-md border px-3 text-[14px] tabular-nums transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-admin)] ${
                          picked === s
                            ? "border-[var(--text-primary)] bg-[var(--text-primary)] text-white"
                            : "border-[var(--border)] bg-white text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        {clockIst(s)}
                      </button>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          )}

          {picked !== null && (
            <div className="sticky bottom-4 mt-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--border)] bg-white px-4 py-3 shadow-sm">
              <span className="text-[14px] text-[var(--text-primary)]">{whenIst(picked)}</span>
              <Button loading={saving} onClick={confirm}>
                {page.booked !== null ? "Change to this time" : "Confirm this time"}
              </Button>
            </div>
          )}
        </>
      )}
    </main>
  );
}
