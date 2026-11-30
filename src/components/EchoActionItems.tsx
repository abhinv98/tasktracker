"use client";

import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import Link from "next/link";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { Button, Modal, Panel, useToast } from "@/components/ui";
import { fieldClass } from "@/components/ui/classes";
import { NewSelfTaskModal } from "@/components/NewSelfTaskModal";

type Item = {
  _id: Id<"echoActionItems">;
  task: string;
  dueDate?: string;
  brandId?: Id<"brands">;
};

const LABEL = "mb-1 block text-[12px] font-medium text-[var(--text-secondary)]";

/**
 * Accept, Delegate and Dismiss for one action item given to me. Accept and
 * Delegate open the same small form (who, by when, where it goes) and make a
 * real task (echo.actionItemToTask). Used on the dashboard and in the meeting.
 */
export function ActionItemActions({ item }: { item: Item }) {
  const resolve = useMutation(api.echo.resolveActionItem);
  const [mode, setMode] = useState<"accept" | "delegate" | null>(null);
  return (
    <div className="flex shrink-0 gap-2">
      <Button size="sm" variant="secondary" onClick={() => setMode("accept")}>
        Accept
      </Button>
      <Button size="sm" variant="secondary" onClick={() => setMode("delegate")}>
        Delegate
      </Button>
      <Button size="sm" variant="ghost" onClick={() => resolve({ itemId: item._id, status: "dismissed" })}>
        Dismiss
      </Button>
      {mode && <TaskForm key={mode} item={item} delegate={mode === "delegate"} onClose={() => setMode(null)} />}
    </div>
  );
}

function TaskForm({ item, delegate, onClose }: { item: Item; delegate: boolean; onClose: () => void }) {
  const me = useQuery(api.users.getCurrentUser, {});
  const options = useQuery(api.echo.taskOptions, { itemId: item._id });
  const toTask = useMutation(api.echo.actionItemToTask);
  const resolve = useMutation(api.echo.resolveActionItem);
  const { toast } = useToast();
  const [who, setWho] = useState<string>("");
  const [due, setDue] = useState(/^\d{4}-\d{2}-\d{2}$/.test(item.dueDate ?? "") ? item.dueDate! : "");
  const [briefId, setBriefId] = useState("");
  const [nextAction, setNextAction] = useState(false);
  const [selfTask, setSelfTask] = useState(false);
  const [saving, setSaving] = useState(false);

  // Accept is for me unless I change it; Delegate waits for a pick.
  const assignee = who || (delegate ? "" : (me?._id ?? ""));
  const brief = briefId || (options && !options.recruit ? (options.briefs[0]?._id ?? "") : "");
  const ready = !!options && !!assignee && (options.recruit || !!brief);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!options || !ready || saving) return;
    setSaving(true);
    try {
      await toTask({
        itemId: item._id,
        assigneeId: assignee as Id<"users">,
        ...(due ? { due } : {}),
        ...(options.recruit ? { setNextAction: nextAction } : { briefId: brief as Id<"briefs"> }),
      });
      const name = options.people.find((p) => p._id === assignee)?.name;
      toast("success", assignee === me?._id ? "Added to your tasks" : `${name ?? "They"} has it, and has been told`);
      onClose();
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "Could not make the task");
    } finally {
      setSaving(false);
    }
  }

  // Someone who manages no brief can still make it a task of their own under a brand, as before.
  if (selfTask) {
    return (
      <NewSelfTaskModal
        open
        onClose={onClose}
        initial={{
          title: item.task,
          brandId: item.brandId,
          deadline: due ? Date.parse(`${due}T18:00:00+05:30`) : undefined,
        }}
        onCreated={() => void resolve({ itemId: item._id, status: "accepted" }).catch(() => {})}
      />
    );
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={delegate ? "Delegate as a task" : "Accept as a task"}
      footer={
        <>
          <Button variant="ghost" type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={`action-item-${item._id}`} disabled={!ready} loading={saving}>
            Make the task
          </Button>
        </>
      }
    >
      <form id={`action-item-${item._id}`} onSubmit={submit} className="flex flex-col gap-3">
        <p className="text-[13px] font-medium text-[var(--text-primary)]">{item.task}</p>
        {options === undefined ? (
          <p className="text-[13px] text-[var(--text-muted)]">Loading...</p>
        ) : options === null ? (
          <p className="text-[13px] text-[var(--text-muted)]">This action item is no longer yours.</p>
        ) : (
          <>
            <label className="block">
              <span className={LABEL}>Who</span>
              <select value={assignee} required onChange={(e) => setWho(e.target.value)} className={`${fieldClass} w-full`}>
                <option value="">Select...</option>
                {options.people.map((p) => (
                  <option key={p._id} value={p._id}>
                    {p._id === me?._id ? `${p.name} (me)` : p.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className={LABEL}>By when</span>
              <input type="date" value={due} onChange={(e) => setDue(e.target.value)} className={`${fieldClass} w-full`} />
            </label>
            {options.recruit ? (
              <>
                <p className="text-[12px] text-[var(--text-muted)]">
                  It goes into the recruitment tasks of this meeting&apos;s position
                  {options.candidate ? `, about ${options.candidate}` : ""}.
                </p>
                {options.candidate && (
                  <label className="flex items-center gap-2 text-[13px] text-[var(--text-primary)]">
                    <input type="checkbox" checked={nextAction} onChange={(e) => setNextAction(e.target.checked)} />
                    Also set as {options.candidate}&apos;s next action
                  </label>
                )}
              </>
            ) : options.briefs.length > 0 ? (
              <label className="block">
                <span className={LABEL}>Which brief</span>
                <select value={brief} required onChange={(e) => setBriefId(e.target.value)} className={`${fieldClass} w-full`}>
                  {options.briefs.map((b) => (
                    <option key={b._id} value={b._id}>
                      {b.brand ? `${b.brand}: ${b.title}` : b.title}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <p className="text-[12px] text-[var(--text-muted)]">
                You can add tasks only to briefs you manage, and you manage none that are open.{" "}
                {assignee === me?._id && (
                  <button type="button" onClick={() => setSelfTask(true)} className="font-medium text-[var(--accent-admin)] hover:underline">
                    Make it a task for me under a brand
                  </button>
                )}
              </p>
            )}
          </>
        )}
      </form>
    </Modal>
  );
}

/**
 * Dashboard card: action items Echo heard being given to you in a meeting.
 * Nothing becomes a task by itself: accept it, delegate it, or dismiss it.
 */
export function EchoActionItems() {
  const items = useQuery(api.echo.myActionItems, {});

  if (!items?.length) return null;

  return (
    <Panel title="From your meetings" count={items.length} className="mb-4">
      <p className="px-4 py-2.5 text-[12px] text-[var(--text-muted)] border-b border-[var(--border-subtle)]">
        Action items that were given to you. Accept or delegate the ones that are real, dismiss the rest.
      </p>
      <ul className="flex flex-col divide-y divide-[var(--border-subtle)]">
        {items.map((item) => (
          <li key={item._id} className="px-4 py-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <div className="min-w-0">
              <p className="text-[14px] font-medium text-[var(--text-primary)]">{item.task}</p>
              <p className="text-[12px] text-[var(--text-muted)] mt-0.5">
                <Link href={`/meetings?id=${item.meetingId}`} className="hover:underline">
                  {item.meetingTitle}
                </Link>
                {item.dueDate && ` · due ${item.dueDate}`}
              </p>
            </div>
            <ActionItemActions item={item} />
          </li>
        ))}
      </ul>
    </Panel>
  );
}
