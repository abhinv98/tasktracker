// Class strings for the two things pages still write by hand: icon-only
// buttons and native fields that the Input / Select / Textarea components do
// not fit (inline editors, filter rows). One place, so they stay one size.

/** A 32px icon-only button. Always give the element an aria-label. */
export const iconButtonClass =
  "inline-flex items-center justify-center h-control w-control shrink-0 rounded-control text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors";

/** The same, for delete and remove: quiet until hovered. */
export const iconButtonDangerClass =
  "inline-flex items-center justify-center h-control w-control shrink-0 rounded-control text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--danger-dim)] transition-colors";

/** A native textarea or other field with its own height. No width: add w-full or a fixed one. */
export const fieldBaseClass =
  "px-2.5 rounded-control border border-[var(--border)] bg-[var(--bg-input)] text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-disabled)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-admin)] disabled:opacity-50";

/** A native input or select at the standard 32px height. No width: add w-full or a fixed one. */
export const fieldClass = `h-control ${fieldBaseClass}`;

/** A 24px icon-only button, for inside a field or a dense row (h-6 would be 21.6px here). Always give it an aria-label. */
export const iconButtonSmClass =
  "inline-flex items-center justify-center h-[24px] w-[24px] shrink-0 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors";

/** The padding round a page's content inside the frame. */
export const pageClass = "p-4 sm:p-6 lg:p-8";
