"use client";

import { TONE_DOT, toneFor } from "@/components/hrms/status-badge";
import { ToolboxItem } from "@/components/hrms/toolbox";
import { EmployeeStatus, WORKING_STATUSES } from "@/lib/hrms/employee-options";
import { cn } from "@/lib/hrms/utils";

/**
 * Toolbox contents for changing an employment status. Only the working
 * statuses: a leaving status comes with a last working day and a reason, so
 * it is set through Mark exit and cleared through Reinstate.
 */
export function StatusPicker({
  current,
  onPick,
}: {
  current?: EmployeeStatus | string | null;
  onPick: (status: "active" | "probation") => void;
}) {
  return (
    <>
      {WORKING_STATUSES.map((status) => (
        <ToolboxItem
          key={status.value}
          label={
            <span className="flex items-center gap-2">
              <span
                className={cn(
                  "size-2 rounded-full",
                  TONE_DOT[toneFor(status.value)],
                )}
                aria-hidden
              />
              {status.label}
            </span>
          }
          hint={status.hint}
          active={status.value === current}
          onSelect={() => onPick(status.value as "active" | "probation")}
        />
      ))}
    </>
  );
}
