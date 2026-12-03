"use client";

import { useEffect, useState, useCallback, createContext, useContext } from "react";
import { CheckCircle2, XCircle, Info, X } from "lucide-react";

type ToastType = "success" | "error" | "info";

/** A button on the toast, for a toast that brings something to act on. */
interface ToastAction {
  label: string;
  onClick: () => void;
}

interface ToastItem {
  id: number;
  type: ToastType;
  message: string;
  action?: ToastAction;
}

interface ToastContextType {
  toast: (type: ToastType, message: string, action?: ToastAction) => void;
}

const ToastContext = createContext<ToastContextType>({ toast: () => {} });

export function useToast() {
  return useContext(ToastContext);
}

let nextId = 0;

/**
 * Pages pass `err.message` straight into a toast. From Convex that arrives as
 * "[CONVEX M(tasks:x)] [Request ID: ...] Server Error\nUncaught Error: <what
 * the server said>\n    at handler (...)". Only the sentence the server wrote
 * is for the person; with none, say so plainly. Done here so every toast in
 * the app is covered, not each call site. Check: node scripts/toastMessage.check.ts
 */
export function plainMessage(message: string): string {
  const thrown = message.match(/Uncaught (?:\w*Error): ([^\n]*)/);
  const text = (thrown ? thrown[1] : message.replace(/^\[CONVEX [^\]]*\]\s*(?:\[Request ID: [^\]]*\]\s*)?/, ""))
    .replace(/\s+at \w+ \([\s\S]*$/, "")
    .trim();
  return text === "" || text === "Server Error" ? "Something went wrong. Please try again." : text;
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  // Only a failure carries a server error to tidy. Other toasts are shown as
  // written: a reviewer's note saying "look at the logo (top left)" would
  // otherwise be cut where it looks like a stack line.
  const toast = useCallback((type: ToastType, message: string, action?: ToastAction) => {
    const id = nextId++;
    setToasts((prev) => [...prev, { id, type, message: type === "error" ? plainMessage(message) : message, action }]);
  }, []);

  const dismiss = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  return (
    <ToastContext.Provider value={{ toast }}>
      {children}
      {/* Live regions have to be in the DOM *before* the text lands, so they're
          permanent and empty rather than mounted with each toast. They carry
          the announcement; the visible stack below is aria-hidden so the
          message isn't read out twice. Politeness differs by type: a success
          can wait for a pause in speech, a failure can't. */}
      <div className="sr-only" role="status" aria-live="polite">
        {toasts.filter((t) => t.type !== "error").map((t) => (
          <p key={t.id}>{t.message}</p>
        ))}
      </div>
      <div className="sr-only" role="alert" aria-live="assertive">
        {toasts.filter((t) => t.type === "error").map((t) => (
          <p key={t.id}>{t.message}</p>
        ))}
      </div>

      {/* Not aria-hidden: it holds a real dismiss button, and hiding focusable
          content from AT is its own bug. It sits outside any live region, so
          it stays silent on insert and the regions above do the announcing. */}
      {/* Top-right, under the top bar: bottom-right sat on top of side panels' sticky Save buttons. */}
      <div className="fixed top-16 right-4 z-[80] flex flex-col gap-2 pointer-events-none">
        {toasts.map((t) => (
          <ToastMessage key={t.id} item={t} onDismiss={() => dismiss(t.id)} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

function ToastMessage({ item, onDismiss }: { item: ToastItem; onDismiss: () => void }) {
  const [paused, setPaused] = useState(false);

  // Errors stay until dismissed — a failed save that disappears in 3.5s while
  // the user is looking at the form is a support message later. So does a
  // toast with an action: it brings something to act on. Hovering holds the
  // others open so a long message can actually be read.
  const stays = item.type === "error" || !!item.action;
  useEffect(() => {
    if (stays || paused) return;
    const timer = setTimeout(onDismiss, 3500);
    return () => clearTimeout(timer);
  }, [onDismiss, stays, paused]);

  const ICONS = {
    success: <CheckCircle2 className="h-4 w-4 text-[var(--accent-employee-text)]" />,
    error: <XCircle className="h-4 w-4 text-[var(--danger)]" />,
    info: <Info className="h-4 w-4 text-[var(--accent-admin-text)]" />,
  };

  // Tinted surface instead of the old 3px left stripe — same semantics, and it
  // reads as a designed state rather than a tacked-on accent bar.
  const SURFACE = {
    success: "bg-[var(--accent-employee-dim)] border-[var(--accent-employee)]/30",
    error: "bg-[var(--danger-dim)] border-[var(--danger)]/30",
    info: "bg-white border-[var(--border)]",
  };

  return (
    <div
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      className={`pointer-events-auto flex items-start gap-2.5 px-4 py-3 rounded-lg shadow-lg border ${SURFACE[item.type]} animate-slideInRight min-w-[260px] max-w-[380px]`}
    >
      <div className="shrink-0 mt-0.5">{ICONS[item.type]}</div>
      <div className="flex-1 min-w-0">
        <p className="text-[13px] text-[var(--text-primary)] leading-snug whitespace-pre-wrap break-words">
          {item.message}
        </p>
        {item.action && (
          <button
            type="button"
            onClick={() => {
              item.action!.onClick();
              onDismiss();
            }}
            className="mt-1.5 text-[13px] font-medium text-[var(--accent-admin-text)] hover:underline underline-offset-2"
          >
            {item.action.label}
          </button>
        )}
      </div>
      <button
        onClick={onDismiss}
        aria-label="Dismiss notification"
        className="shrink-0 text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
