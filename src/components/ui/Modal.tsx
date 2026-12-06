"use client";

import { useEffect, useRef, useSyncExternalStore, type RefObject } from "react";
import { X, type LucideIcon } from "lucide-react";
import { iconButtonClass } from "./classes";

type ModalSize = "sm" | "md" | "lg";
/** What a window's cursor starts on: something to type in or pick from, not a tick box or a file button. */
const FIELD = "input:not([type=hidden],[type=file],[type=checkbox],[type=radio],:disabled,[readonly]), textarea:not(:disabled,[readonly]), select:not(:disabled)";

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  icon?: LucideIcon;
  size?: ModalSize;
  /** Right-aligned footer slot — buttons go here, not in children. */
  footer?: React.ReactNode;
  children: React.ReactNode;
}

const SIZES: Record<ModalSize, string> = {
  sm: "max-w-[420px]",
  md: "max-w-[560px]",
  lg: "max-w-[760px]",
};

// The dialogs open now, the last opened last. A pop-up message is drawn inside the last one (Toast.tsx):
// anything outside an open dialog sits under its backdrop and cannot be clicked.
const onTop: HTMLDialogElement[] = [];
const watchers = new Set<() => void>();
function setOnTop(el: HTMLDialogElement, open: boolean) {
  const at = onTop.indexOf(el);
  if (at >= 0) onTop.splice(at, 1);
  if (open) onTop.push(el);
  watchers.forEach((tell) => tell());
}
const watch = (tell: () => void) => {
  watchers.add(tell);
  return () => void watchers.delete(tell);
};
/** The dialog in front of everything, or null with none open. */
export function useTopDialog() {
  return useSyncExternalStore(watch, () => onTop[onTop.length - 1] ?? null, () => null);
}
/** For a component that opens a native dialog with showModal(): call it after the effect that opens it. */
export function useOnTop(ref: RefObject<HTMLDialogElement | null>, open: boolean) {
  useEffect(() => {
    const el = ref.current;
    if (!el || !open) return;
    setOnTop(el, true);
    return () => setOnTop(el, false);
  }, [ref, open]);
}

/** For a panel that closes on Escape: is this Escape meant for it? Not when a calendar, time list or menu
 *  took the key (they mark the event handled), nor with a dialog open over the panel. */
export function isPanelEscape(e: KeyboardEvent) {
  return e.key === "Escape" && !e.defaultPrevented && !document.querySelector("dialog[open]");
}

/**
 * The one modal. Built on native <dialog>.showModal(), which hands us focus
 * trapping, Escape-to-close, inertness of the page behind, and top-layer
 * rendering that no z-index or overflow:hidden ancestor can clip — all of
 * which the six hand-rolled overlays in this app each had to re-solve, and
 * mostly didn't.
 */
export function Modal({
  open,
  onClose,
  title,
  icon: Icon,
  size = "sm",
  footer,
  children,
}: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const pressed = useRef<EventTarget | null>(null);

  const body = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!open && el.open) el.close();
    if (!open || el.open) return;
    el.showModal();
    // showModal() puts the cursor on the close button, so typing did nothing and Enter closed the window.
    // It starts on the field marked data-autofocus, else the first thing to fill in. (A field's autoFocus
    // cannot do it: it fires while the dialog is still closed, when nothing takes the cursor.)
    (el.querySelector<HTMLElement>("[data-autofocus]") ?? body.current?.querySelector<HTMLElement>(FIELD))?.focus();
  }, [open]);
  useOnTop(ref, open);

  // Escape fires `cancel` before `close`; route both through onClose so the
  // parent's state stays the single source of truth.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const handle = (e: Event) => {
      e.preventDefault();
      onClose();
    };
    el.addEventListener("cancel", handle);
    return () => el.removeEventListener("cancel", handle);
  }, [onClose]);

  return (
    <dialog
      ref={ref}
      aria-labelledby="modal-title"
      onMouseDown={(e) => (pressed.current = e.target)}
      onClick={(e) => {
        // Clicks land on the dialog element itself only when they hit the
        // backdrop — anything inside the content div stops here. Pressed there
        // too: selecting text and letting go outside is not a click to close.
        if (e.target === ref.current && pressed.current === ref.current) onClose();
      }}
      // m-auto is load-bearing: the UA stylesheet centres a modal <dialog>
      // with `margin: auto` inside its inset-0 box, and Tailwind's preflight
      // zeroes margin on every element — which drops the dialog into the
      // top-left corner. Restoring it is what centres this.
      className={`
        m-auto w-[calc(100%-2rem)] ${SIZES[size]} max-h-[calc(100dvh-4rem)]
        p-0 bg-transparent overflow-visible
        backdrop:bg-[#171717]/40 backdrop:backdrop-blur-[2px]
        open:animate-scaleIn
      `}
    >
      <div className="bg-white border border-[var(--border)] rounded-xl shadow-lg overflow-hidden">
        <div className="flex items-center justify-between px-6 pt-5 pb-4 border-b border-[var(--border-subtle)]">
          <div className="flex items-center gap-2.5 min-w-0">
            {Icon && (
              <div className="flex items-center justify-center w-8 h-8 rounded-lg bg-[var(--accent-admin-dim)] shrink-0">
                <Icon size={15} className="text-[var(--accent-admin-text)]" />
              </div>
            )}
            <h2
              id="modal-title"
              className="font-semibold text-[15px] text-[var(--text-primary)] tracking-tight truncate"
            >
              {title}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            // -my-1 keeps the header as tall as it was with the old 25px button.
            className={`${iconButtonClass} -my-1`}
          >
            <X size={15} />
          </button>
        </div>

        <div ref={body} className="px-6 py-5 max-h-[70vh] overflow-y-auto">{children}</div>

        {footer && (
          <div className="flex justify-end gap-2 px-6 py-4 border-t border-[var(--border-subtle)] bg-[var(--bg-primary)]">
            {footer}
          </div>
        )}
      </div>
    </dialog>
  );
}
