"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Check, ChevronsUpDown, SquareKanban, UserRoundSearch, UsersRound, type LucideIcon } from "lucide-react";

// The app is more than one place to work in: the task tracker, Recruitment, and HRMS when it arrives. This
// card at the foot of the sidebar says which one you are in and who is signed in; its list, which opens
// upwards from it, takes you to another. The sidebar's rows above are that place's own.

export type Area = "work" | "recruitment";

const AREAS: { key: Area | "hrms"; name: string; note: string; href: string | null; icon: LucideIcon }[] = [
  { key: "work", name: "Task Tracker", note: "Briefs and tasks", href: "/dashboard", icon: SquareKanban },
  { key: "recruitment", name: "Recruitment", note: "Hiring", href: "/recruitment", icon: UserRoundSearch },
  // Built, on its staging copy; it has no page in this app yet, so it cannot be opened from here.
  { key: "hrms", name: "HRMS", note: "Leave and pay", href: null, icon: UsersRound },
];

// Corners share a centre with the box they sit in: an inner radius is the outer one less the gap between them.
// The card (14px, 8px in) and a row of the list (10px, 4px in) both leave 6px for the tile.
const tile = "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-sm";

/**
 * `who` is the signed-in person's name and `role` what they are here. `rail`: the sidebar is folded to its
 * icons, so the card is its tile alone and the list opens beside it.
 */
export function AreaSwitch({ current, who, role, rail, onNavigate }: { current: Area; who: string; role: string; rail: boolean; onNavigate: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const here = AREAS.find((a) => a.key === current)!;

  // A click anywhere else, or Escape, closes the list.
  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("keydown", key);
    };
  }, [open]);

  return (
    <div ref={ref} className={`relative m-2.5 shrink-0 ${rail ? "md:m-2" : ""}`}>
      {open && (
        <div
          role="menu"
          aria-label="Switch to"
          className={`absolute bottom-full left-0 right-0 z-50 mb-1.5 rounded-xl border border-[var(--border)] bg-white p-1 shadow-lg ${
            rail ? "md:bottom-0 md:left-full md:right-auto md:mb-0 md:ml-2 md:w-60" : ""
          }`}
        >
          <p className="truncate px-2 pb-1.5 pt-1.5 text-[11px] text-[var(--text-muted)]">
            {who} <span aria-hidden>·</span> <span className="capitalize">{role}</span>
          </p>
          <div className="flex flex-col gap-1">
          {AREAS.map((a) => {
            const on = a.key === current;
            const row = (
              <>
                <span className={`${tile} ${on ? "bg-[var(--accent-admin)] text-white" : "bg-[var(--bg-primary)] text-[var(--text-secondary)]"}`}>
                  <a.icon className="h-4 w-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium leading-tight text-[var(--text-primary)]">{a.name}</span>
                  <span className="block truncate text-[11px] leading-tight text-[var(--text-muted)]">{a.note}</span>
                </span>
                {on && (
                  <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[var(--text-primary)] text-white" aria-label="You are here">
                    <Check className="h-2.5 w-2.5" strokeWidth={3} />
                  </span>
                )}
                {!a.href && <span className="shrink-0 text-[11px] font-medium text-[var(--text-muted)]">Soon</span>}
              </>
            );
            const rowClass = "flex items-center gap-2.5 rounded-lg p-1 pr-2.5";
            return a.href ? (
              <Link
                key={a.key}
                href={a.href}
                role="menuitem"
                aria-current={on ? "page" : undefined}
                onClick={() => {
                  setOpen(false);
                  onNavigate();
                }}
                className={`${rowClass} transition-colors hover:bg-[var(--bg-primary)] ${on ? "bg-[var(--bg-primary)]" : ""}`}
              >
                {row}
              </Link>
            ) : (
              <div key={a.key} role="menuitem" aria-disabled className={`${rowClass} cursor-default opacity-60`}>
                {row}
              </div>
            );
          })}
          </div>
        </div>
      )}

      <button
        onClick={() => setOpen(!open)}
        aria-haspopup="menu"
        aria-expanded={open}
        title={rail ? `${here.name}: switch` : undefined}
        className={`flex w-full items-center gap-2.5 rounded-xl border border-[var(--border)] bg-white px-2 py-2 text-left transition-colors hover:border-[var(--text-disabled)] ${
          open ? "border-[var(--text-disabled)]" : ""
        } ${rail ? "md:justify-center md:border-0 md:bg-transparent md:p-0" : ""}`}
      >
        <span className={`${tile} bg-[var(--accent-admin)] text-white`}>
          <here.icon className="h-4 w-4" />
        </span>
        <span className={`min-w-0 flex-1 ${rail ? "md:hidden" : ""}`}>
          <span className="block truncate text-[13px] font-semibold leading-tight text-[var(--text-primary)]">{here.name}</span>
          <span className="block truncate text-[11px] leading-tight text-[var(--text-muted)]">{who}</span>
        </span>
        <ChevronsUpDown className={`h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] ${rail ? "md:hidden" : ""}`} />
      </button>
    </div>
  );
}
