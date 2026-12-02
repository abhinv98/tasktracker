"use client";
import { ChecklistDetail } from "@/components/hrms/checklists/checklist-panel";
import { EmptyState, PageHeader } from "@/components/hrms/page-header";
import { Button } from "@/components/hrms/ui/button";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import {
  Editor,
  SelectField,
  perform,
} from "@/components/hrms/workflows/shared";
import { cn } from "@/lib/hrms/utils";
import { useMutation, useQuery } from "convex/react";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { atLeast } from "@/convex/lib/hrmsRole";

export default function ChecklistsPage() {
  // useSearchParams needs a Suspense boundary to prerender.
  return (
    <Suspense fallback={null}>
      <Checklists />
    </Suspense>
  );
}

/**
 * Onboarding and offboarding checklists. HR sees everyone's, a reporting
 * manager their reports', and everyone their own. A person with a step on
 * someone else's checklist sees that checklist too.
 */
function Checklists() {
  const router = useRouter();
  const linked = useSearchParams().get("id") as Id<"hrChecklists"> | null;
  const [includeDone, setIncludeDone] = useState(false);
  const rows = useQuery(api.hrChecklists.listOpen, { includeDone });
  const mine = useQuery(api.hrChecklists.myOpenItems);
  const me = useQuery(api.hrms.me);
  const canStart = !!me && atLeast(me.role, "hr");
  const people = useQuery(api.hrEmployees.options, canStart ? {} : "skip");
  const start = useMutation(api.hrChecklists.startFor);
  const [open, setOpen] = useState(false);
  const [employee, setEmployee] = useState("");
  const [kind, setKind] = useState<"onboarding" | "offboarding">("onboarding");
  const [busy, setBusy] = useState(false);

  // Checklists of other people where a step is the viewer's to do.
  const listed = new Set((rows ?? []).map((c) => c._id));
  const helping = new Map<
    Id<"hrChecklists">,
    { name: string; kind: string; steps: number }
  >();
  for (const item of mine ?? []) {
    if (listed.has(item.checklistId)) continue;
    const entry = helping.get(item.checklistId) ?? {
      name: item.employeeName,
      kind: item.kind,
      steps: 0,
    };
    entry.steps += 1;
    helping.set(item.checklistId, entry);
  }

  const id = linked ?? rows?.[0]?._id ?? [...helping.keys()][0];
  const select = (next: Id<"hrChecklists">) =>
    router.replace(`/hrms/checklists?id=${next}`, { scroll: false });
  const empty = !!rows && rows.length === 0 && helping.size === 0;

  return (
    <div data-hrms="" className="p-4 sm:p-6 lg:p-8">
      <PageHeader
        description="Steps for someone joining or leaving: who does each one, and by when."
        actions={
          <>
            <Button variant="outline" onClick={() => setIncludeDone((v) => !v)}>
              {includeDone ? "Show open only" : "Show closed too"}
            </Button>
            {canStart && (
              <Button onClick={() => setOpen(true)}>Start checklist</Button>
            )}
          </>
        }
      />
      {!rows || mine === undefined ? (
        <Skeleton className="h-64" />
      ) : empty && !linked ? (
        <EmptyState
          illustration="people"
          title="No open checklists"
          description={
            canStart
              ? "Start onboarding for someone joining. Offboarding starts by itself when you mark an exit."
              : "When you have steps to do for someone joining or leaving, they show here."
          }
          action={
            canStart ? (
              <Button onClick={() => setOpen(true)}>Start checklist</Button>
            ) : undefined
          }
        />
      ) : (
        <div className="grid items-start gap-6 lg:grid-cols-[280px_1fr]">
          <div className="space-y-2">
            {rows.map((c) => (
              <button
                className={cn(
                  "w-full rounded-lg border p-4 text-left transition-colors",
                  id === c._id
                    ? "border-primary/40 bg-primary-subtle"
                    : "bg-card hover:bg-muted",
                )}
                key={c._id}
                onClick={() => select(c._id)}
              >
                <p className="text-sm font-medium">{c.employeeName}</p>
                <p className="text-xs text-muted-foreground">
                  {c.kind === "onboarding" ? "Onboarding" : "Offboarding"},{" "}
                  {c.done} of {c.total} done
                  {c.status === "done" ? ", closed" : ""}
                </p>
                {(c.overdue > 0 || c.mine > 0) && (
                  <p className="mt-2 text-xs">
                    {c.overdue > 0 && (
                      <span className="text-danger-ink">
                        {c.overdue} overdue
                      </span>
                    )}
                    {c.overdue > 0 && c.mine > 0 && ", "}
                    {c.mine > 0 && (
                      <span className="text-primary-ink">
                        {c.mine} for you
                      </span>
                    )}
                  </p>
                )}
              </button>
            ))}
            {[...helping].map(([checklistId, c]) => (
              <button
                className={cn(
                  "w-full rounded-lg border p-4 text-left transition-colors",
                  id === checklistId
                    ? "border-primary/40 bg-primary-subtle"
                    : "bg-card hover:bg-muted",
                )}
                key={checklistId}
                onClick={() => select(checklistId)}
              >
                <p className="text-sm font-medium">{c.name}</p>
                <p className="text-xs text-muted-foreground">
                  {c.kind === "onboarding" ? "Onboarding" : "Offboarding"}
                </p>
                <p className="mt-2 text-xs text-primary-ink">
                  {c.steps} for you
                </p>
              </button>
            ))}
          </div>
          {id && <ChecklistDetail key={id} checklistId={id} />}
        </div>
      )}
      <Editor
        title="Start a checklist"
        description="The steps come from the checklist template. Each step goes to the person who does it."
        open={open}
        onOpenChange={setOpen}
      >
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            await perform(async () => {
              const started = await start({
                employeeId: employee as Id<"employees">,
                kind,
              });
              select(started);
              setOpen(false);
            }, "Checklist started.");
            setBusy(false);
          }}
        >
          <SelectField
            label="Employee"
            value={employee}
            onChange={setEmployee}
            required
            options={[
              { value: "", label: "Choose a person" },
              ...(people ?? []).map((p) => ({ value: p._id, label: p.name })),
            ]}
          />
          <SelectField
            label="Checklist"
            value={kind}
            onChange={(v) => setKind(v as typeof kind)}
            options={[
              { value: "onboarding", label: "Onboarding" },
              { value: "offboarding", label: "Offboarding" },
            ]}
          />
          <Button disabled={busy} type="submit">
            Start checklist
          </Button>
        </form>
      </Editor>
    </div>
  );
}
