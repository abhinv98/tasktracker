"use client";

import { Check, ChevronDown, Search, X, type LucideIcon } from "lucide-react";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";

/**
 * The HRMS app's list furniture, in this app's colours:
 *  - Tray: a small panel that opens under the button that asked for it, for
 *    the "and also…" choices that would otherwise crowd a toolbar.
 *  - FilterTray: a tray holding one filter's options.
 *  - StatChips: a row of counts you can click to filter by.
 *  - SearchField: the search box that leads a filter row.
 */

const TrayContext = createContext<{ close: () => void }>({ close: () => {} });

const TRIGGER =
  "inline-flex items-center gap-1.5 h-control px-3 rounded-control border bg-white text-[13px] font-medium whitespace-nowrap transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-admin)]";

export function Tray({
  label,
  icon: Icon,
  active = false,
  title,
  width = "w-max max-w-[24rem]",
  align = "start",
  children,
}: {
  /** What the button says. */
  label: ReactNode;
  icon?: LucideIcon;
  /** Marks the button when its tray holds something that is switched on. */
  active?: boolean;
  /** A quiet heading inside the tray. */
  title?: string;
  /** Tailwind width classes for the tray. By default it grows to fit its
   *  longest row, and is never narrower than the button it hangs from. */
  width?: string;
  /** The side of the button the tray lines up with, where it can all be seen; else it goes the other way. */
  align?: "start" | "end";
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  // A row that wraps can put the button at either end of it, so where the tray goes is settled once it is open
  // and its width is known, before it is drawn: lined up with the side asked for if it can all be seen there,
  // else with the other side; on a screen too narrow for either, moved over just enough to be seen.
  useLayoutEffect(() => {
    const el = panel.current;
    if (!open || !ref.current || !el) return;
    el.style.left = `${trayLeft(ref.current, el.offsetWidth, align) - ref.current.getBoundingClientRect().left}px`;
    el.style.right = "auto";
    // After every draw while it is open, not only when it opens: a pick that leaves the tray open can move the button
    // to the other end of its row (a position added on Recruitment Access wraps it).
  });

  // Click outside or Escape closes it. The tray sits inside its own wrapper,
  // so a pick inside it (a date in a calendar, say) does not count as outside.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    // Heard first and marked handled, so Escape closes this and not the panel or window it sits in.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`${TRIGGER} ${
          active
            ? "border-[var(--accent-admin)] text-[var(--text-primary)]"
            : "border-[var(--border)] text-[var(--text-primary)]"
        }`}
      >
        {Icon && <Icon className="h-3.5 w-3.5 text-[var(--text-muted)]" aria-hidden />}
        {label}
        <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" aria-hidden />
      </button>
      {open && (
        <div
          ref={panel}
          className={`animate-scaleIn absolute top-full z-30 mt-1.5 flex max-h-[24rem] flex-col gap-0.5 overflow-y-auto rounded-xl border border-[var(--border)] bg-white p-1 shadow-lg min-w-[max(100%,11rem)] ${width} ${
            align === "end" ? "right-0" : "left-0"
          }`}
        >
          {title && (
            <p className="px-2 pb-1 pt-1.5 text-[12px] font-semibold text-[var(--text-primary)]">{title}</p>
          )}
          <TrayContext.Provider value={{ close: () => setOpen(false) }}>{children}</TrayContext.Provider>
        </div>
      )}
    </div>
  );
}

/** Where a tray `width` wide that hangs from `anchor` goes, as its left edge on the screen. */
function trayLeft(anchor: HTMLElement, width: number, align: "start" | "end") {
  const button = anchor.getBoundingClientRect();
  const seen = visibleSpan(anchor);
  const fits = (left: number) => left >= seen.left && left + width <= seen.right;
  const [asked, other] = align === "end" ? [button.right - width, button.left] : [button.left, button.right - width];
  return fits(asked) ? asked : fits(other) ? other : Math.max(seen.left, Math.min(asked, seen.right - width));
}

/**
 * A tray that a modal or a scrolling panel must not cut off: the date and time pickers'. Give its element
 * popover="manual" and it opens in the browser's top layer, above the modal too, lined up with `wrap` as a Tray is
 * and under it, or over it where there is no room below. It follows `wrap` when anything scrolls, and a press
 * outside `wrap` (which holds the field and the tray) closes it. `matchWidth`: never narrower than the field.
 */
export function useTopLayerTray(
  open: boolean,
  setOpen: (open: boolean) => void,
  wrap: RefObject<HTMLElement | null>,
  tray: RefObject<HTMLElement | null>,
  matchWidth = false,
) {
  // After every draw while it is open: what it shows can change its size (a calendar turned to its months).
  useLayoutEffect(() => {
    if (open) placeInTopLayer(wrap.current, tray.current, matchWidth);
  });

  useEffect(() => {
    if (!open) return;
    const place = () => placeInTopLayer(wrap.current, tray.current, matchWidth);
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    document.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
      document.removeEventListener("mousedown", onDown);
    };
  }, [open, setOpen, wrap, tray, matchWidth]);
}

function placeInTopLayer(anchor: HTMLElement | null, el: HTMLElement | null, matchWidth: boolean) {
  if (!anchor || !el) return;
  if ("showPopover" in el && !el.matches(":popover-open")) el.showPopover();
  const field = anchor.getBoundingClientRect();
  if (matchWidth) el.style.minWidth = `${field.width}px`;
  const { offsetWidth: width, offsetHeight: height } = el;
  const below = field.bottom + 6; // Tray's mt-1.5
  const above = field.top - 6 - height;
  const fitsBelow = below + height <= window.innerHeight - 8;
  const top = fitsBelow || (above < 8 && window.innerHeight - field.bottom > field.top) ? below : above;
  el.style.top = `${Math.max(8, Math.min(top, window.innerHeight - height - 8))}px`;
  el.style.left = `${Math.max(8, Math.min(trayLeft(anchor, width, "start"), window.innerWidth - width - 8))}px`;
}

/** The left and right edges of where an element can be seen: those of its nearest ancestor that cuts off what
 *  spills sideways (the page that scrolls beside the sidebar, a side panel), within the screen's. */
function visibleSpan(el: HTMLElement) {
  let clip = el.parentElement;
  while (clip && getComputedStyle(clip).overflowX === "visible") clip = clip.parentElement;
  // Inside its border and scrollbar, where there is one.
  const left = clip ? clip.getBoundingClientRect().left + clip.clientLeft : 0;
  return { left: Math.max(left, 0), right: Math.min(clip ? left + clip.clientWidth : window.innerWidth, window.innerWidth) };
}

/** One row in a tray. `active` marks the single current choice. */
export function TrayItem({
  label,
  icon: Icon,
  active = false,
  destructive = false,
  onSelect,
  closeOnSelect = true,
}: {
  label: ReactNode;
  icon?: LucideIcon;
  active?: boolean;
  destructive?: boolean;
  onSelect: () => void;
  closeOnSelect?: boolean;
}) {
  const { close } = useContext(TrayContext);
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={() => {
        onSelect();
        if (closeOnSelect) close();
      }}
      className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] transition-colors focus:outline-none ${
        destructive
          ? "text-[var(--danger)] hover:bg-[var(--danger-dim)] focus-visible:bg-[var(--danger-dim)]"
          : active
            ? "bg-[var(--accent-admin-dim)] text-[var(--accent-admin-text)]"
            : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)] focus-visible:bg-[var(--bg-hover)]"
      }`}
    >
      {Icon && <Icon className="h-4 w-4 shrink-0" aria-hidden />}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {active && <Check className="h-3.5 w-3.5 shrink-0" aria-hidden />}
    </button>
  );
}

/** One filter: a button named after it, and a tray of its options. An empty
 *  value means "all". Once set, the button says what it is set to. */
export function FilterTray({
  label,
  allLabel,
  value,
  options,
  onChange,
}: {
  label: string;
  /** The "no filter" row, e.g. "All managers". */
  allLabel: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  const current = options.find((o) => o.value === value);
  return (
    <Tray
      active={!!current}
      title={label}
      label={
        current ? (
          <>
            <span className="font-normal text-[var(--text-muted)]">{label}:</span>
            <span className="max-w-[160px] truncate">{current.label}</span>
          </>
        ) : (
          label
        )
      }
    >
      <TrayItem label={allLabel} active={!current} onSelect={() => onChange("")} />
      {options.map((o) => (
        <TrayItem key={o.value} label={o.label} active={o.value === value} onSelect={() => onChange(o.value)} />
      ))}
    </Tray>
  );
}

/** A row of counts that doubles as a filter: click a number to see its rows. */
export function StatChips<K extends string>({
  value,
  options,
  onChange,
  label,
  className = "",
}: {
  value: K | null;
  /** `count` undefined shows a dash: the number is not loaded yet. */
  options: readonly { value: K; label: string; count?: number; dot?: string }[];
  onChange: (value: K) => void;
  /** What the row filters by, for screen readers. */
  label: string;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={`grid grid-cols-2 gap-2 sm:grid-flow-col sm:auto-cols-fr sm:grid-cols-none ${className}`}
    >
      {options.map((o) => {
        const pressed = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={pressed}
            onClick={() => onChange(o.value)}
            className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-admin)] ${
              pressed
                ? "border-[var(--accent-admin)] bg-[var(--accent-admin-dim)]"
                : "border-[var(--border)] bg-white hover:bg-[var(--bg-hover)]"
            }`}
          >
            <span className="flex min-w-0 items-center gap-2 text-[12px] font-medium text-[var(--text-secondary)]">
              {o.dot && <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: o.dot }} aria-hidden />}
              <span className="truncate">{o.label}</span>
            </span>
            <span
              className={`text-[18px] font-semibold leading-none tabular-nums ${
                pressed ? "text-[var(--accent-admin-text)]" : "text-[var(--text-primary)]"
              }`}
            >
              {o.count ?? "–"}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** The search box at the head of a filter row, with a clear button. */
export function SearchField({
  value,
  onChange,
  placeholder,
  label,
  className = "",
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  /** Accessible name, e.g. "Search briefs". */
  label: string;
  className?: string;
}) {
  return (
    <div className={`relative min-w-48 flex-1 sm:max-w-xs ${className}`}>
      <Search
        className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]"
        aria-hidden
      />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={label}
        className="w-full border border-[var(--border)] bg-white pl-8 pr-8 text-[var(--text-primary)] placeholder:text-[var(--text-disabled)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-admin)]"
      />
      {value && (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => onChange("")}
          className="absolute right-1 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <X className="h-3.5 w-3.5" aria-hidden />
        </button>
      )}
    </div>
  );
}
