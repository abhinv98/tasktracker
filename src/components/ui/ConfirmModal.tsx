"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import { useToast } from "./Toast";
import { Loader2 } from "lucide-react";
import { Button } from "./Button";
import { useOnTop } from "./Modal";

interface ConfirmModalProps {
  open: boolean;
  title: string;
  message: string;
  children?: React.ReactNode;
  confirmLabel?: string;
  confirmingLabel?: string;
  cancelLabel?: string;
  variant?: "danger" | "primary";
  onConfirm: () => Promise<void> | void;
  onCancel: () => void;
}

export function ConfirmModal({
  open,
  title,
  message,
  children,
  confirmLabel = "Confirm",
  confirmingLabel,
  cancelLabel = "Cancel",
  variant = "primary",
  onConfirm,
  onCancel,
}: ConfirmModalProps) {
  const [loading, setLoading] = useState(false);

  // Reset loading when modal closes
  useEffect(() => {
    if (!open) setLoading(false);
  }, [open]);

  // A native dialog, like Modal: it sits above everything, an open Modal included, keeps Tab inside itself, and
  // gives the cursor back to where it was when it closes.
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !open) return;
    if (!el.open) el.showModal();
    // Focus starts on the safe choice, so Enter cannot confirm by accident.
    el.querySelector<HTMLElement>("[data-cancel]")?.focus();
    return () => el.close();
  }, [open]);
  useOnTop(ref, open);

  // Escape cancels only this dialog, and not while the action is running. The browser lets a second Escape
  // through whatever we say, so a dialog it closed itself is cancelled here too. (One we closed and opened
  // again in the same breath is open by the time `close` arrives, and is left alone.)
  useEffect(() => {
    const el = ref.current;
    if (!el || !open) return;
    const escape = (e: Event) => {
      e.preventDefault();
      if (!loading) onCancel();
    };
    const closed = () => {
      if (!el.open) onCancel();
    };
    el.addEventListener("cancel", escape);
    el.addEventListener("close", closed);
    return () => {
      el.removeEventListener("cancel", escape);
      el.removeEventListener("close", closed);
    };
  }, [open, loading, onCancel]);

  // While it is open the page behind never sees a key, so page shortcuts (the planner's N and arrows) stay
  // quiet. Tab, Enter, Space and Escape still work here: those are the browser's own actions.
  useEffect(() => {
    if (!open) return;
    const quiet = (e: KeyboardEvent) => e.stopImmediatePropagation();
    document.addEventListener("keydown", quiet, true);
    return () => document.removeEventListener("keydown", quiet, true);
  }, [open]);

  const activeLabel = confirmingLabel ?? confirmLabel.replace(/e?$/, "ing...");

  async function handleConfirm() {
    setLoading(true);
    try {
      await onConfirm();
    } finally {
      setLoading(false);
    }
  }

  return (
    <dialog
      ref={ref}
      role="alertdialog"
      aria-label={title}
      // A click on the dialog itself is a click on the backdrop.
      onClick={(e) => {
        if (e.target === ref.current && !loading) onCancel();
      }}
      // m-auto centres it: see Modal.
      className="m-auto w-[90vw] max-w-[400px] p-0 bg-transparent overflow-visible backdrop:bg-[#171717]/40 backdrop:backdrop-blur-[2px] open:animate-scaleIn"
    >
      <div className="bg-white rounded-xl shadow-2xl border border-[var(--border)]">
        <div className="px-6 py-5">
          <h3 className="font-semibold text-[15px] text-[var(--text-primary)]">
            {title}
          </h3>
          <p className="text-[13px] text-[var(--text-secondary)] mt-2 leading-relaxed">
            {message}
          </p>
          {children}
        </div>
        <div className="flex items-center justify-end gap-2 px-6 py-4 border-t border-[var(--border)] bg-[var(--bg-primary)] rounded-b-xl">
          <Button variant="ghost" onClick={() => onCancel()} disabled={loading} data-cancel>
            {cancelLabel}
          </Button>
          {/* The click returns nothing, so Button's own spinner stays out of it: this dialog shows its
              "...ing" label and spinner itself. */}
          <Button
            variant={variant === "danger" ? "destructive" : "primary"}
            onClick={() => {
              void handleConfirm();
            }}
            disabled={loading}
          >
            {loading ? activeLabel : confirmLabel}
            {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          </Button>
        </div>
      </div>
    </dialog>
  );
}

type ConfirmRequest = {
  title: string;
  message: string;
  /** Defaults to "Delete". */
  confirmLabel?: string;
  onConfirm: () => Promise<unknown> | unknown;
};

// Outside a ConfirmProvider the button must still work, so fall back to the
// browser's own prompt instead of doing nothing.
const ConfirmContext = createContext<(request: ConfirmRequest) => void>((request) => {
  if (window.confirm(`${request.title}\n\n${request.message}`)) void request.onConfirm();
});

/** Ask before something that cannot be undone:
 *  `const askConfirm = useConfirm(); askConfirm({ title, message, onConfirm })`.
 *  (Not named `confirm`: that would shadow the browser's.) One dialog for the whole app,
 *  above every panel; a failure is shown as a toast instead of vanishing. */
export function useConfirm() {
  return useContext(ConfirmContext);
}

export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const [request, setRequest] = useState<ConfirmRequest | null>(null);
  const { toast } = useToast();
  return (
    <ConfirmContext.Provider value={setRequest}>
      {children}
      <ConfirmModal
        open={request !== null}
        title={request?.title ?? ""}
        message={request?.message ?? ""}
        confirmLabel={request?.confirmLabel ?? "Delete"}
        variant="danger"
        onCancel={() => setRequest(null)}
        onConfirm={async () => {
          try {
            await request?.onConfirm();
          } catch (err) {
            toast("error", err instanceof Error ? err.message : "That did not work. Try again.");
          } finally {
            setRequest(null);
          }
        }}
      />
    </ConfirmContext.Provider>
  );
}
