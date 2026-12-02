"use client";

import { useMutation } from "convex/react";
import { Building2, ChevronDown, Download, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { Toolbox, ToolboxItem } from "@/components/hrms/toolbox";
import { Button } from "@/components/hrms/ui/button";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import type { DepartmentOption } from "./employee-table";
import { StatusPicker } from "./status-picker";
import { errorText } from "@/lib/hrms/utils";

type Patch = {
  status?: "active" | "probation";
  departmentId?: Id<"hrDepartments">;
};

/**
 * Appears once rows are ticked. Inverted so it reads as a transient tool over
 * the page rather than part of it, the same treatment tooltips use.
 */
export function BulkBar({
  ids,
  departments,
  onExport,
  onClear,
}: {
  ids: Id<"employees">[];
  departments: DepartmentOption[];
  onExport: () => void;
  onClear: () => void;
}) {
  const bulkUpdate = useMutation(api.hrEmployees.bulkUpdate);
  const [busy, setBusy] = useState(false);

  async function apply(patch: Patch, done: string) {
    setBusy(true);
    try {
      const count = await bulkUpdate({ employeeIds: ids, patch });
      // The server skips anyone marked as leaving when the status changes.
      const skipped = ids.length - count;
      toast.success(
        `${done} for ${count} ${count === 1 ? "person" : "people"}.${
          skipped
            ? ` ${skipped} marked as leaving ${skipped === 1 ? "was" : "were"} skipped: use Mark exit or Reinstate on the profile.`
            : ""
        }`,
      );
      onClear();
    } catch (error) {
      toast.error(errorText(error, "Could not save."));
    } finally {
      setBusy(false);
    }
  }

  const trigger = (label: string, Icon?: typeof Building2) => (
    <Button
      variant="ghost"
      size="sm"
      disabled={busy}
      className="text-white hover:bg-white/15 hover:text-white aria-expanded:bg-white/15 aria-expanded:text-white"
    >
      {Icon && <Icon aria-hidden />}
      {label}
      <ChevronDown className="opacity-60" aria-hidden />
    </Button>
  );

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-6 z-40 flex justify-center px-4">
      <div
        role="toolbar"
        aria-label="Selected people"
        className="animate-fadeIn pointer-events-auto flex flex-wrap items-center gap-0.5 rounded-xl bg-foreground p-1.5 pl-3 text-white shadow-lg"
      >
        <span className="text-sm font-medium tabular-nums">
          {ids.length} selected
        </span>
        <div className="mx-1.5 h-5 w-px bg-white/20" aria-hidden />

        <Toolbox side="top" title="Set status" trigger={trigger("Status")}>
          <StatusPicker
            onPick={(status) => apply({ status }, "Status updated")}
          />
        </Toolbox>

        <Toolbox
          side="top"
          title="Move to department"
          trigger={trigger("Department", Building2)}
        >
          {departments.map((d) => (
            <ToolboxItem
              key={d._id}
              label={d.name}
              onSelect={() => apply({ departmentId: d._id }, "Department set")}
            />
          ))}
          {departments.length === 0 && (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">
              No departments yet. Add them in Settings.
            </p>
          )}
        </Toolbox>

        <div className="mx-1.5 h-5 w-px bg-white/20" aria-hidden />
        <Button
          variant="ghost"
          size="sm"
          onClick={onExport}
          className="text-white hover:bg-white/15 hover:text-white"
        >
          <Download aria-hidden />
          Export
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onClear}
          className="text-white hover:bg-white/15 hover:text-white"
        >
          <X aria-hidden />
          <span className="sr-only">Clear selection</span>
        </Button>
      </div>
    </div>
  );
}
