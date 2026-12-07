"use client";

import { isPanelEscape } from "@/components/ui/Modal";
import { useMutation, useQuery } from "convex/react";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { CheckCircle2, ExternalLink, FileDown, X } from "lucide-react";
import { PortalCard, EmptyState, timeAgo } from "./shared";
import { PortalButton, PortalSkeleton } from "./ui";
import { useToast } from "@/components/ui/Toast";

type PendingFile = { name: string; url: string };
type PendingDeliverable = {
  deliverableId: string;
  taskTitle: string;
  taskDescription: string;
  briefTitle: string;
  message?: string;
  link?: string;
  files: PendingFile[];
  sentToClientAt?: number;
};
type Verb = "approved" | "changes" | "denied";
type Done = { key: string; title: string; verb: Verb };

const DONE_TEXT: Record<Verb, string> = {
  approved: "Approved",
  changes: "Changes asked for",
  denied: "Denied",
};

/** Images and videos show inline so the client can judge the work without leaving. */
export function FilePreviews({ files, link }: { files?: PendingFile[]; link?: string }) {
  return (
    <div className="space-y-2">
      {link && (
        <a
          href={link}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 min-h-[44px] sm:min-h-0 text-[13px] font-medium text-[var(--p-text)] underline decoration-[var(--p-border-strong)] hover:decoration-[var(--p-text)] break-all"
        >
          <ExternalLink className="h-3.5 w-3.5 shrink-0 text-[var(--p-text-3)]" />
          {link}
        </a>
      )}
      {files?.map((f, idx) =>
        /\.(jpe?g|png|gif|webp|avif|svg)$/i.test(f.name) ? (
          <a key={idx} href={f.url} target="_blank" rel="noopener noreferrer" className="block">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={f.url}
              alt={f.name}
              loading="lazy"
              className="max-w-full max-h-72 w-auto rounded-md border border-[var(--p-border)] bg-[var(--p-surface-2)] object-contain"
            />
          </a>
        ) : /\.(mp4|webm|mov|m4v)$/i.test(f.name) ? (
          <video
            key={idx}
            src={f.url}
            controls
            playsInline
            preload="metadata"
            aria-label={f.name}
            className="w-full max-h-80 rounded-md bg-black"
          />
        ) : (
          <a
            key={idx}
            href={f.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 min-h-[44px] sm:min-h-0 px-3 py-2 mr-2 rounded-md bg-[var(--p-surface-2)] border border-[var(--p-border)] text-[12px] font-medium text-[var(--p-text-2)] hover:border-[var(--p-border-strong)] max-w-full"
          >
            <FileDown className="h-3.5 w-3.5 shrink-0 text-[var(--p-text-3)]" />
            <span className="truncate">{f.name}</span>
          </a>
        )
      )}
    </div>
  );
}

/**
 * Everything waiting on the client, each item answerable in place:
 * approve in one tap, ask for changes with a note, or open the details.
 * Used at the top of the JSR home and as the "Your pending work" page.
 */
export function WaitingForYou({
  token,
  hiddenTabs,
  title = "Waiting for you",
}: {
  token: string;
  hiddenTabs: string[];
  title?: string;
}) {
  const pending = useQuery(api.clientPortal.getClientPendingWork);
  const approveMut = useMutation(api.clientPortal.approveDeliverable);
  const changesMut = useMutation(api.clientPortal.requestChanges);
  const denyMut = useMutation(api.clientPortal.denyDeliverable);
  const approveDeck = useMutation(api.clientPortal.approveDeckItem);
  const deckChanges = useMutation(api.clientPortal.requestDeckChanges);
  const { toast } = useToast();

  // The ref, not the state, stops a quick second tap sending twice.
  const busyRef = useRef<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<Done[]>([]);
  const [noteFor, setNoteFor] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [open, setOpen] = useState<PendingDeliverable | null>(null);

  async function run(key: string, itemTitle: string, verb: Verb, fn: () => Promise<unknown>) {
    if (busyRef.current) return false;
    busyRef.current = key;
    setBusy(key);
    try {
      await fn();
      setDone((d) => [{ key, title: itemTitle, verb }, ...d.filter((x) => x.key !== key)]);
      setNoteFor(null);
      setNote("");
      toast("success", `${DONE_TEXT[verb]}: ${itemTitle}. The team has been told.`);
      return true;
    } catch {
      toast("error", "That did not go through. Please try again.");
      return false;
    } finally {
      busyRef.current = null;
      setBusy(null);
    }
  }

  if (pending === undefined) return <PortalSkeleton rows={3} />;
  if (!pending) return null;

  const deckActionable = !hiddenTabs.includes("deck");
  const count =
    pending.pendingDeliverables.length + pending.inputRequests.length + pending.pendingDeck.length;

  const noteBox = (key: string, itemTitle: string, send: (n: string) => Promise<unknown>) => (
    <div className="mt-3 space-y-2">
      <label htmlFor={`note-${key}`} className="p-overline block">
        What should change?
      </label>
      <textarea
        id={`note-${key}`}
        autoFocus
        value={note}
        onChange={(e) => setNote(e.target.value)}
        rows={3}
        placeholder="Tell the team what to change"
        className="p-input resize-none"
      />
      <div className="flex gap-2">
        <PortalButton
          className="flex-1 sm:flex-none"
          loading={busy === key}
          disabled={!note.trim() || (busy !== null && busy !== key)}
          onClick={() => void run(key, itemTitle, "changes", () => send(note.trim()))}
        >
          Send to the team
        </PortalButton>
        <PortalButton
          variant="secondary"
          disabled={busy === key}
          onClick={() => {
            setNoteFor(null);
            setNote("");
          }}
        >
          Cancel
        </PortalButton>
      </div>
    </div>
  );

  const actions = (key: string, itemTitle: string, approve: () => Promise<unknown>, extra?: React.ReactNode) =>
    noteFor === key ? null : (
      <div className="mt-3 flex flex-wrap gap-2">
        <PortalButton
          className="flex-1 sm:flex-none"
          loading={busy === key}
          disabled={busy !== null && busy !== key}
          onClick={() => void run(key, itemTitle, "approved", approve)}
        >
          <CheckCircle2 className="h-4 w-4" /> Approve
        </PortalButton>
        <PortalButton
          variant="secondary"
          className="flex-1 sm:flex-none"
          disabled={busy !== null}
          onClick={() => {
            setNoteFor(key);
            setNote("");
          }}
        >
          Ask for changes
        </PortalButton>
        {extra}
      </div>
    );

  return (
    <section aria-labelledby="waiting-title">
      <PortalCard>
        <div className="flex items-center h-[44px] px-4 border-b border-[var(--p-border-subtle)]">
          <h2 id="waiting-title" className="flex items-center gap-2 text-[14px] font-semibold text-[var(--p-text)]">
            {title}
            {count > 0 && <span className="font-normal tabular-nums text-[var(--p-text-3)]">{count}</span>}
          </h2>
        </div>
        {done.map((d) => (
          <div
            key={d.key}
            className="flex items-center gap-3 px-4 py-3 border-b border-[var(--p-border-subtle)] bg-[var(--p-bg)]"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--p-success)]" />
            <p className="flex-1 min-w-0 p-secondary">
              <span className="font-semibold text-[var(--p-text)]">{DONE_TEXT[d.verb]}</span> · {d.title}
              <span className="block text-[var(--p-text-3)]">The team has been told. It now shows under JSR.</span>
            </p>
            <button
              onClick={() => setDone((all) => all.filter((x) => x.key !== d.key))}
              aria-label={`Hide the note about ${d.title}`}
              className="shrink-0 w-[44px] h-[44px] sm:w-8 sm:h-8 flex items-center justify-center rounded-md text-[var(--p-text-3)] hover:bg-[var(--p-hover)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        ))}

        {count === 0 ? (
          <EmptyState
            icon={<CheckCircle2 className="h-6 w-6" />}
            title="Nothing is waiting for you"
            hint="When the team sends work for your approval or needs an answer, it shows here."
          />
        ) : (
          <ul>
            {pending.pendingDeliverables.map((item) => {
              const key = `d:${item.deliverableId}`;
              const deliverableId = item.deliverableId as Id<"deliverables">;
              return (
                <li key={key} className="px-4 py-4 border-b border-[var(--p-border-subtle)] last:border-b-0">
                  <p className="p-overline">Work to approve</p>
                  <h3 className="p-body font-semibold mt-0.5">{item.taskTitle}</h3>
                  <p className="p-secondary text-[var(--p-text-3)]">
                    {[item.briefTitle !== item.taskTitle ? item.briefTitle : null, item.sentToClientAt ? `Sent ${timeAgo(item.sentToClientAt)}` : null]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                  {item.message && <p className="p-body text-[var(--p-text-2)] mt-2 line-clamp-3">{item.message}</p>}
                  {(item.link || item.files.length > 0) && (
                    <div className="mt-2">
                      <FilePreviews files={item.files} link={item.link} />
                    </div>
                  )}
                  {actions(
                    key,
                    item.taskTitle,
                    () => approveMut({ deliverableId }),
                    <PortalButton variant="ghost" size="md" disabled={busy !== null} onClick={() => setOpen(item)}>
                      Details
                    </PortalButton>
                  )}
                  {noteFor === key &&
                    noteBox(key, item.taskTitle, (n) => changesMut({ deliverableId, note: n }))}
                </li>
              );
            })}

            {pending.pendingDeck.map((item) => {
              const key = `k:${item._id}`;
              const deckItemId = item._id as Id<"clientDeckItems">;
              return (
                <li key={key} className="px-4 py-4 border-b border-[var(--p-border-subtle)] last:border-b-0">
                  <p className="p-overline">Document to approve</p>
                  <h3 className="p-body font-semibold mt-0.5">{item.title}</h3>
                  {item.category && <p className="p-secondary text-[var(--p-text-3)] capitalize">{item.category}</p>}
                  {item.url && (
                    <div className="mt-2">
                      <FilePreviews link={item.url} />
                    </div>
                  )}
                  {deckActionable ? (
                    <>
                      {actions(key, item.title, () => approveDeck({ deckItemId }))}
                      {noteFor === key &&
                        noteBox(key, item.title, (n) => deckChanges({ deckItemId, note: n }))}
                    </>
                  ) : null}
                </li>
              );
            })}

            {pending.inputRequests.map((req) => (
              <li key={req._id} className="px-4 py-4 border-b border-[var(--p-border-subtle)] last:border-b-0">
                <p className="p-overline">The team needs your answer</p>
                <h3 className="p-body font-semibold mt-0.5">{req.title}</h3>
                {req.briefTitle && <p className="p-secondary text-[var(--p-text-3)]">{req.briefTitle}</p>}
                {req.clientInputMessage && (
                  <p className="p-body mt-2 p-3 rounded-md bg-[var(--p-bg)]">
                    {req.clientInputMessage}
                  </p>
                )}
                <Link
                  href={`/portal/${token}/messages`}
                  className="mt-3 inline-flex items-center justify-center h-[44px] sm:h-control px-3 rounded-control border border-[var(--p-border)] bg-[var(--p-surface)] text-[13px] font-medium text-[var(--p-text)] hover:border-[var(--p-border-strong)] hover:bg-[var(--p-hover)] w-full sm:w-auto"
                >
                  Reply in messages
                </Link>
              </li>
            ))}
          </ul>
        )}
      </PortalCard>

      {open && (
        <ReviewPanel
          item={open}
          busy={busy}
          onClose={() => setOpen(null)}
          onAct={async (verb, n) => {
            const deliverableId = open.deliverableId as Id<"deliverables">;
            const ok = await run(`d:${open.deliverableId}`, open.taskTitle, verb, () =>
              verb === "approved"
                ? approveMut({ deliverableId, note: n || undefined })
                : verb === "changes"
                  ? changesMut({ deliverableId, note: n })
                  : denyMut({ deliverableId, note: n })
            );
            if (ok) setOpen(null);
          }}
        />
      )}
    </section>
  );
}

/** Full details of one deliverable, with the optional note and Deny. Full screen on a phone. */
function ReviewPanel({
  item,
  busy,
  onClose,
  onAct,
}: {
  item: PendingDeliverable;
  busy: string | null;
  onClose: () => void;
  onAct: (verb: Verb, note: string) => Promise<void>;
}) {
  const [note, setNote] = useState("");
  const [needsNote, setNeedsNote] = useState<"changes" | "denied" | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const key = `d:${item.deliverableId}`;
  const working = busy === key;

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (isPanelEscape(e)) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = "";
      document.removeEventListener("keydown", onKey);
      opener?.focus();
    };
  }, [onClose]);

  function act(verb: Verb) {
    if ((verb === "changes" || verb === "denied") && !note.trim()) {
      setNeedsNote(verb);
      noteRef.current?.focus();
      return;
    }
    void onAct(verb, note.trim());
  }

  return (
    <>
      <div className="fixed inset-0 bg-black/20 z-40" onClick={onClose} aria-hidden="true" />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="review-title"
        className="fixed top-0 right-0 h-full w-full sm:w-[520px] bg-[var(--p-surface)] border-l border-[var(--p-border)] z-50 flex flex-col"
        style={{ boxShadow: "var(--p-shadow)" }}
      >
        <div className="flex items-center justify-between gap-3 pl-5 pr-2 py-2 border-b border-[var(--p-border-subtle)]">
          <h2 id="review-title" className="p-section truncate">
            {item.taskTitle}
          </h2>
          <button
            ref={closeRef}
            onClick={onClose}
            aria-label="Close"
            className="shrink-0 w-[44px] h-[44px] sm:w-8 sm:h-8 flex items-center justify-center rounded-md hover:bg-[var(--p-hover)] text-[var(--p-text-2)]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-5 space-y-5" style={{ overscrollBehavior: "contain" }}>
          <div>
            {item.briefTitle && item.briefTitle !== item.taskTitle && (
              <p className="p-secondary text-[var(--p-text-3)] mb-1">{item.briefTitle}</p>
            )}
            {item.taskDescription && <p className="p-secondary leading-relaxed">{item.taskDescription}</p>}
          </div>
          <div className="border-t border-[var(--p-border-subtle)] pt-4">
            <h3 className="p-overline mb-3">The work</h3>
            {item.message && <p className="p-body text-[var(--p-text-2)] mb-3">{item.message}</p>}
            <FilePreviews files={item.files} link={item.link} />
            {item.sentToClientAt && (
              <p className="p-secondary text-[var(--p-text-3)] mt-3">Sent {timeAgo(item.sentToClientAt)}</p>
            )}
          </div>
          <div className="border-t border-[var(--p-border-subtle)] pt-4">
            <label htmlFor="review-note" className="p-overline block mb-2">
              Your note
            </label>
            <textarea
              id="review-note"
              ref={noteRef}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Optional to approve. Needed to ask for changes or deny."
              rows={3}
              aria-describedby={needsNote && !note.trim() ? "review-note-error" : undefined}
              className="p-input resize-none"
            />
            {needsNote && !note.trim() && (
              <p id="review-note-error" role="alert" className="text-[12px] font-medium text-[var(--p-danger)] mt-2">
                Add a note before {needsNote === "changes" ? "asking for changes" : "denying"}.
              </p>
            )}
          </div>
        </div>
        <div
          className="border-t border-[var(--p-border-subtle)] px-5 pt-3 space-y-2"
          style={{ paddingBottom: "max(12px, env(safe-area-inset-bottom))" }}
        >
          <div className="flex gap-2">
            <PortalButton
              className="flex-1"
              loading={working}
              disabled={busy !== null && !working}
              onClick={() => act("approved")}
            >
              <CheckCircle2 className="h-4 w-4" /> Approve
            </PortalButton>
            <PortalButton variant="secondary" className="flex-1" disabled={busy !== null} onClick={() => act("changes")}>
              Ask for changes
            </PortalButton>
          </div>
          <button
            onClick={() => act("denied")}
            disabled={busy !== null}
            className="w-full h-[44px] sm:h-control rounded-control text-[13px] font-medium text-[var(--p-danger)] hover:bg-[var(--p-danger-soft)] disabled:opacity-50"
          >
            Deny this work
          </button>
        </div>
      </div>
    </>
  );
}
