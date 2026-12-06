"use client";

import { useState } from "react";
import { useParams } from "next/navigation";
import { useMutation, useQuery } from "convex/react";
import { ClipboardList, FileText, Pencil, Plus, Trash2 } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Badge, Button, ConfirmModal, EmptyState, Input, Modal, PageHeader, SkeletonList, SkeletonPageHeader, Textarea, useToast } from "@/components/ui";
import { iconButtonClass, iconButtonDangerClass } from "@/components/ui/classes";

type Editing = { _id?: Id<"recruitBank">; title: string; text: string; link: string; days: string };

const KINDS = {
  jd: {
    title: "JD bank",
    subtitle: "Job descriptions to pick from when you set up a position. Picking one copies it in, so changing it here later leaves positions as they are.",
    one: "JD",
    icon: FileText,
    textLabel: "Job description",
  },
  assignments: {
    title: "Assignment bank",
    subtitle: "Assignments to pick from on a candidate. Picking one adds it to their assignments and emails them the brief, the link and the due date.",
    one: "assignment",
    icon: ClipboardList,
    textLabel: "Brief",
  },
} as const;

/** /recruitment/bank/jd and /recruitment/bank/assignments: what HR keeps to pick from. */
export default function RecruitBankPage() {
  const key = String(useParams().kind ?? "") === "assignments" ? "assignments" : "jd";
  const kind = key === "jd" ? "jd" : "assignment";
  const k = KINDS[key];
  const items = useQuery(api.recruitBank.list, { kind });
  const save = useMutation(api.recruitBank.save);
  const remove = useMutation(api.recruitBank.remove);
  const { toast } = useToast();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<Id<"recruitBank"> | null>(null);
  const set = (patch: Partial<Editing>) => setEditing((e) => e && { ...e, ...patch });

  async function handleSave() {
    if (!editing) return;
    setSaving(true);
    try {
      await save({
        id: editing._id,
        kind,
        title: editing.title,
        text: editing.text,
        ...(kind === "assignment" ? { link: editing.link, days: Number(editing.days) } : {}),
      });
      toast("success", editing._id ? "Saved" : "Added");
      setEditing(null);
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "Could not save");
    } finally {
      setSaving(false);
    }
  }

  if (items === undefined) {
    return (
      <div className="p-4 sm:p-6 lg:p-8">
        <SkeletonPageHeader />
        <SkeletonList rows={5} what={k.title} />
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8">
      <PageHeader
        title={k.title}
        subtitle={k.subtitle}
        icon={k.icon}
        actions={
          <Button onClick={() => setEditing({ title: "", text: "", link: "", days: "3" })}>
            <Plus size={14} />
            New {k.one}
          </Button>
        }
      />

      {items.length === 0 ? (
        <EmptyState icon={k.icon} title={`No ${k.one === "JD" ? "JDs" : "assignments"} yet`} description="Add one to pick it in a click." />
      ) : (
        <div className="flex flex-col gap-2">
          {items.map((it) => {
            const open = () => setEditing({ _id: it._id, title: it.title, text: it.text, link: it.link ?? "", days: String(it.days ?? 3) });
            return (
              <div key={it._id} className="flex items-start gap-3 rounded-lg border border-[var(--border)] bg-white px-4 py-3 transition-colors hover:border-[var(--border-strong)]">
                <button type="button" onClick={open} className="min-w-0 flex-1 text-left">
                  <span className="flex flex-wrap items-center gap-2">
                    {it.code && <span className="text-[12px] tabular-nums text-[var(--text-muted)]">{it.code}</span>}
                    <span className="text-[14px] font-medium text-[var(--text-primary)]">{it.title}</span>
                    {it.days && <Badge>{`${it.days} ${it.days === 1 ? "day" : "days"} to submit`}</Badge>}
                  </span>
                  {it.link && <span className="mt-1 block truncate text-[12px] text-[var(--text-secondary)]">{it.link}</span>}
                  <span className="mt-0.5 line-clamp-2 text-[12px] text-[var(--text-muted)]">{it.text}</span>
                </button>
                <div className="flex shrink-0 items-center gap-1">
                  <button onClick={open} aria-label={`Edit ${it.title}`} title="Edit" className={iconButtonClass}>
                    <Pencil size={14} />
                  </button>
                  <button onClick={() => setDeleting(it._id)} aria-label={`Delete ${it.title}`} title="Delete" className={iconButtonDangerClass}>
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Modal
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={editing?._id ? `Edit ${k.one}` : `New ${k.one}`}
        icon={k.icon}
        size="lg"
        footer={
          <>
            <Button variant="ghost" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button loading={saving} disabled={!editing?.title.trim()} onClick={() => void handleSave()}>
              Save
            </Button>
          </>
        }
      >
        {editing && (
          <div className="flex flex-col gap-4">
            <Input label="Title" value={editing.title} maxLength={120} onChange={(e) => set({ title: e.target.value })} placeholder={kind === "jd" ? "e.g. Motion designer" : "e.g. Reel edit test"} />
            {kind === "assignment" && (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_160px]">
                <Input label="Link (doc or sheet)" value={editing.link} maxLength={500} inputMode="url" onChange={(e) => set({ link: e.target.value })} placeholder="https://" />
                <Input label="Days to submit" type="number" min={1} max={60} value={editing.days} onChange={(e) => set({ days: e.target.value })} />
              </div>
            )}
            <Textarea label={k.textLabel} value={editing.text} maxLength={8000} onChange={(e) => set({ text: e.target.value })} className="min-h-[240px]" />
          </div>
        )}
      </Modal>

      <ConfirmModal
        open={deleting !== null}
        title={`Delete ${k.one}`}
        message={kind === "jd" ? "Positions that use it keep their text." : "Candidates who were sent it keep their assignment. Its ID is not used again."}
        confirmLabel="Delete"
        variant="danger"
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await remove({ id: deleting });
            toast("success", "Deleted");
          } catch (err) {
            toast("error", err instanceof Error ? err.message : "Could not delete");
          }
          setDeleting(null);
        }}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}
