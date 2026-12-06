"use client";

import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Check, Clock } from "lucide-react";
import { useTopLayerTray } from "./Tray";

// Check: npx tsx scripts/pickers.check.ts

const pad = (n: number) => String(n).padStart(2, "0");

/** "4:30 pm", "4.30PM", "16:30", "1630", "430p", "12am" → "HH:MM" on the 24-hour clock; null when it is not a time.
 *  With no am or pm the hour is on the 24-hour clock, so "9" is nine in the morning. */
export function parseTime(text: string): string | null {
  const t = /^(\d{1,2})(?:[:.]?(\d{2}))?\s*(?:([ap])\.?\s*(?:m\.?)?)?$/i.exec(text.trim());
  if (!t) return null;
  const hour = Number(t[1]);
  const minute = Number(t[2] ?? 0);
  const half = t[3]?.toLowerCase();
  if (minute > 59 || (half ? hour < 1 || hour > 12 : hour > 23)) return null;
  return `${pad(half ? (hour % 12) + (half === "p" ? 12 : 0) : hour)}:${pad(minute)}`;
}

/** "16:30" → "4:30 PM", as the app writes times. */
export function formatTime(hhmm: string) {
  const [h, m] = hhmm.split(":").map(Number);
  return `${h % 12 || 12}:${pad(m)} ${h < 12 ? "AM" : "PM"}`;
}

/** Every `step` minutes of the day, with `extra` (a time typed off the steps) in its place among them. */
function listTimes(step: number, extra: string) {
  const out: string[] = [];
  for (let m = 0; m < 24 * 60; m += Math.max(1, step)) out.push(`${pad(Math.floor(m / 60))}:${pad(m % 60)}`);
  return extra && !out.includes(extra) ? [...out, extra].sort() : out;
}

type TimePickerProps = {
  /** "HH:MM" on the 24-hour clock, "" for none: what <input type="time"> gives. */
  value: string;
  onChange: (value: string) => void;
  /** Minutes between the times listed. Any time can still be typed. */
  step?: number;
  /** The earliest and latest time it takes, "HH:MM". */
  min?: string;
  max?: string;
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
  /** Layout only (width, margin): the field fills the box this makes. Below 100px wide it drops its clock. */
  className?: string;
  id?: string;
  title?: string;
  "aria-label"?: string;
};

/** A time field: type a time ("4:30 pm", "1630") and press Enter, or pick one from its list. Up and Down move
 *  through the list, Enter picks, Escape closes. */
export function TimePicker({
  value,
  onChange,
  step = 15,
  min,
  max,
  placeholder = "Set time",
  required,
  disabled,
  className = "",
  id,
  title,
  "aria-label": ariaLabel,
}: TimePickerProps) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState<string | null>(null); // what is in the box while it is not yet the value
  const [active, setActive] = useState(-1); // the row the list is scrolled to, and the keys are on
  const wrap = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const centre = useRef(false);
  const listId = useId();
  useTopLayerTray(open, setOpen, wrap, list, true);

  const allowed = (t: string) => (!min || t >= min) && (!max || t <= max);
  const times = listTimes(step, value).filter(allowed);

  // The chosen time, or the next one from now, is in the middle of the list when it opens; after that the row the
  // keys are on is scrolled to only as far as it takes to show it.
  useLayoutEffect(() => {
    const box = list.current;
    const row = box?.children[active] as HTMLElement | undefined;
    if (!open || !box || !row) return;
    if (centre.current) {
      centre.current = false;
      box.scrollTop = row.offsetTop - (box.clientHeight - row.offsetHeight) / 2;
    } else if (row.offsetTop < box.scrollTop) box.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = row.offsetTop + row.offsetHeight - box.clientHeight;
  }, [open, active]);

  function show() {
    if (open) return;
    const now = new Date();
    const later = times.findIndex((t) => t >= `${pad(now.getHours())}:${pad(now.getMinutes())}`);
    const at = times.indexOf(value);
    centre.current = true;
    setActive(at >= 0 ? at : later >= 0 ? later : times.length - 1);
    setOpen(true);
  }

  /** What was typed becomes the value; something that is not a time it can take puts back the one it was. */
  function commit() {
    if (typed === null) return;
    setTyped(null);
    const t = typed.trim() ? parseTime(typed) : "";
    if (t === null || (t && !allowed(t)) || t === value) return;
    onChange(t);
  }

  function pick(t: string) {
    setTyped(null);
    setOpen(false);
    if (t !== value) onChange(t);
  }

  function onKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) return show();
      // The first press lands on the row in view when nothing is chosen yet.
      const next = Math.min(times.length - 1, Math.max(0, typed === null && !value ? active : active + (e.key === "ArrowDown" ? 1 : -1)));
      setActive(next);
      setTyped(formatTime(times[next]));
    } else if (e.key === "Enter" && (open || typed !== null)) {
      e.preventDefault(); // picking a time, not sending the form
      commit();
      setOpen(false);
    } else if (e.key === "Escape" && (open || typed !== null)) {
      e.preventDefault(); // a modal round it stays open
      e.stopPropagation();
      setTyped(null);
      setOpen(false);
    }
  }

  return (
    <div ref={wrap} className={`@container relative shrink-0 ${className}`}>
      <input
        id={id}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && typed !== null && active >= 0 ? `${listId}-${active}` : undefined}
        aria-label={ariaLabel}
        title={title}
        autoComplete="off"
        spellCheck={false}
        value={typed ?? (value ? formatTime(value) : "")}
        placeholder={placeholder}
        required={required}
        disabled={disabled}
        onClick={show}
        onChange={(e) => {
          const t = parseTime(e.target.value);
          const at = t ? times.findIndex((x) => x >= t) : -1;
          show();
          setTyped(e.target.value);
          if (at >= 0) setActive(at);
        }}
        onKeyDown={onKey}
        onBlur={() => {
          commit();
          setOpen(false);
        }}
        className={`h-control w-full rounded-control border bg-[var(--bg-input)] px-2 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-disabled)] transition-colors focus:outline-none focus:ring-2 focus:ring-[var(--accent-admin)] focus:ring-offset-1 focus:ring-offset-white focus:border-transparent disabled:cursor-not-allowed disabled:opacity-50 @min-[6.25rem]:pl-8.5 @min-[6.25rem]:pr-2.5 ${
          open ? "border-transparent ring-2 ring-[var(--accent-admin)] ring-offset-1 ring-offset-white" : "border-[var(--border)] hover:border-[var(--border-strong)]"
        }`}
      />
      {/* Narrower than "12:30 PM" needs beside it, the field drops its clock. */}
      <Clock className="pointer-events-none absolute left-2.5 top-1/2 hidden h-4 w-4 -translate-y-1/2 text-[var(--text-muted)] @min-[6.25rem]:block" aria-hidden />

      {open && (
        <div
          ref={list}
          id={listId}
          role="listbox"
          aria-label="Times"
          popover="manual"
          onMouseDown={(e) => e.preventDefault()} // the cursor stays in the field
          className="animate-scaleIn fixed inset-auto z-50 m-0 flex max-h-[16rem] w-max flex-col gap-0.5 overflow-y-auto rounded-xl border border-[var(--border)] bg-white p-1 shadow-lg"
        >
          {times.map((t, i) => {
            const chosen = t === value;
            return (
              <button
                key={t}
                id={`${listId}-${i}`}
                type="button"
                role="option"
                aria-selected={chosen}
                tabIndex={-1}
                onClick={() => pick(t)}
                className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] tabular-nums transition-colors ${
                  chosen
                    ? "bg-[var(--accent-admin-dim)] text-[var(--accent-admin-text)]"
                    : typed !== null && i === active
                      ? "bg-[var(--bg-hover)] text-[var(--text-primary)]"
                      : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <span className="flex-1">{formatTime(t)}</span>
                {chosen && <Check className="h-3.5 w-3.5 shrink-0" aria-hidden />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
