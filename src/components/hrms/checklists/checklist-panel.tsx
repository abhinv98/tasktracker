"use client";
import { EmptyState } from "@/components/hrms/page-header";
import { Button } from "@/components/hrms/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/hrms/ui/card";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import {
  Field,
  perform,
  SelectField,
} from "@/components/hrms/workflows/shared";
import { formatDate, titleCase } from "@/lib/hrms/format";
import { cn } from "@/lib/hrms/utils";
import { useMutation, useQuery } from "convex/react";
import Link from "next/link";
import { useState } from "react";
import { api } from "@/convex/_generated/api";
import { Doc, Id } from "@/convex/_generated/dataModel";

type Owner = Doc<"hrChecklistItems">["owner"];

/** Who a step belongs to, in the words used on screen. */
const OWNER_LABEL: Record<Owner, string> = {
  hr: "HR",
  manager: "Reporting manager",
  it: "IT",
  finance: "Finance",
  employee: "Employee",
};

/** One person's checklists, for their profile. */
export function ChecklistPanel({
  employeeId,
}: {
  employeeId: Id<"employees">;
}) {
  const rows = useQuery(api.hrChecklists.forEmployee, { employeeId });
  return !rows ? (
    <Skeleton className="h-48" />
  ) : !rows.length ? (
    <EmptyState
      title="No checklists yet"
      description="An onboarding checklist shows here when HR starts one. An offboarding checklist starts when HR marks an exit."
    />
  ) : (
    <div className="space-y-4">
      {rows.map((c) => (
        <ChecklistDetail key={c._id} checklistId={c._id} />
      ))}
    </div>
  );
}

export function ChecklistDetail({
  checklistId,
}: {
  checklistId: Id<"hrChecklists">;
}) {
  const data = useQuery(api.hrChecklists.get, { checklistId });
  const me = useQuery(api.hrms.me);
  const toggle = useMutation(api.hrChecklists.toggleItem);
  const add = useMutation(api.hrChecklists.addItem);
  const reassign = useMutation(api.hrChecklists.reassignItem);
  const due = useMutation(api.hrChecklists.setDue);
  const complete = useMutation(api.hrChecklists.complete);
  const reopen = useMutation(api.hrChecklists.reopen);
  const canManage = data?.canManage === true;
  const people = useQuery(api.hrEmployees.options, canManage ? {} : "skip");
  const [title, setTitle] = useState("");
  const [owner, setOwner] = useState<Owner>("hr");
  if (data === undefined) return <Skeleton className="h-64" />;
  if (!data) return <EmptyState title="Checklist not found" />;
  const done = data.items.filter((i) => i.done).length;
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle>{data.name}</CardTitle>
            <p className="text-sm text-muted-foreground">
              <Link
                href={`/hrms/people/${data.employeeId}`}
                className="underline-offset-4 hover:underline"
              >
                {data.employeeName}
              </Link>
              , {done} of {data.items.length} steps done
              {data.status === "done" ? ". Closed." : ""}
            </p>
          </div>
          {canManage &&
            (data.status === "done" ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  void perform(
                    () => reopen({ checklistId }),
                    "Checklist reopened.",
                  )
                }
              >
                Reopen
              </Button>
            ) : (
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  void perform(
                    () => complete({ checklistId }),
                    "Checklist closed. Every step is ticked.",
                  )
                }
              >
                Close checklist
              </Button>
            ))}
        </div>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
          <div
            className="h-full bg-success transition-all"
            style={{
              width: `${data.items.length ? (done / data.items.length) * 100 : 0}%`,
            }}
          />
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {data.items.map((item) => {
          // The server lets HR, the person's reporting manager and the step's owner tick it.
          const mayTick = canManage || item.assigneeId === me?.employeeId;
          return (
            <div className="rounded-lg border p-3" key={item._id}>
              <div className="flex items-start gap-3">
                <input
                  aria-label={`${item.done ? "Reopen" : "Complete"} ${item.title}`}
                  type="checkbox"
                  checked={item.done}
                  disabled={!mayTick}
                  onChange={() =>
                    void perform(
                      () => toggle({ itemId: item._id }),
                      item.done ? "Step reopened." : "Step done.",
                    )
                  }
                  className="mt-1 size-4 accent-[var(--accent-admin)] disabled:opacity-50"
                />
                <div className="min-w-0 flex-1">
                  <p
                    className={cn(
                      "text-sm font-medium",
                      item.done && "text-muted-foreground line-through",
                    )}
                  >
                    {item.title}
                  </p>
                  {item.description && (
                    <p className="text-xs text-muted-foreground">
                      {item.description}
                    </p>
                  )}
                  <p className="mt-1 text-xs text-muted-foreground">
                    {OWNER_LABEL[item.owner] ?? titleCase(item.owner)}:{" "}
                    {item.assigneeName ?? "nobody yet"}
                    {item.dueDate && (
                      <span
                        className={cn(
                          item.due === "overdue" && "text-danger-ink",
                          item.due === "today" && "text-warning-ink",
                        )}
                      >
                        {item.due === "overdue"
                          ? `. Was due ${formatDate(item.dueDate)}`
                          : item.due === "today"
                            ? ". Due today"
                            : `. Due ${formatDate(item.dueDate)}`}
                      </span>
                    )}
                  </p>
                </div>
              </div>
              {canManage && (
                <details className="mt-2 text-xs">
                  <summary className="cursor-pointer text-muted-foreground">
                    Change who does it or when
                  </summary>
                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    <SelectField
                      label="Who does it"
                      value={item.assigneeId ?? ""}
                      onChange={(v) =>
                        void perform(() =>
                          reassign({
                            itemId: item._id,
                            assigneeId: v ? (v as Id<"employees">) : undefined,
                          }),
                        )
                      }
                      options={[
                        { value: "", label: "Nobody yet" },
                        ...(people ?? []).map((p) => ({
                          value: p._id,
                          label: p.name,
                        })),
                      ]}
                    />
                    <Field
                      label="Due date"
                      type="date"
                      value={item.dueDate ?? ""}
                      onChange={(v) =>
                        void perform(() =>
                          due({ itemId: item._id, dueDate: v || undefined }),
                        )
                      }
                    />
                  </div>
                </details>
              )}
            </div>
          );
        })}
        {canManage && (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              if (
                await perform(
                  () => add({ checklistId, title, owner }),
                  "Step added.",
                )
              )
                setTitle("");
            }}
          >
            <div className="min-w-48 flex-1">
              <Field
                label="Add a step"
                value={title}
                onChange={setTitle}
                required
              />
            </div>
            <div className="w-44">
              <SelectField
                label="For"
                value={owner}
                onChange={(v) => setOwner(v as Owner)}
                options={(Object.keys(OWNER_LABEL) as Owner[]).map((o) => ({
                  value: o,
                  label: OWNER_LABEL[o],
                }))}
              />
            </div>
            <Button type="submit">Add</Button>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
