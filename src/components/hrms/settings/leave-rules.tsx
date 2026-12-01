"use client";
import { Field, perform } from "@/components/hrms/workflows/shared";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
export function LeaveRules() {
  const types = useQuery(api.hrLeaves.listTypes);
  const update = useMutation(api.hrLeaves.updateType);
  if (!types?.length) return null;
  return (
    <div className="mt-6 space-y-3">
      <h2 className="font-medium">Leave rules</h2>
      {types?.map((t) => (
        <div key={t._id} className="space-y-3 rounded-lg border bg-card p-4">
          <p className="text-sm font-medium">{t.name}</p>
          <div className="flex flex-wrap gap-4">
            {[
              ["allowHalfDay", "Half-day requests"],
              ["creditBased", "Credit-based (comp-off)"],
              ["accrueMonthly", "Accrue monthly"],
              ["carryForward", "Carry forward"],
            ].map(([key, label]) => (
              <label key={key} className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  className="accent-[var(--accent-admin)]"
                  checked={!!t[key as "allowHalfDay"]}
                  onChange={(e) =>
                    void perform(() =>
                      update({ leaveTypeId: t._id, [key]: e.target.checked }),
                    )
                  }
                />
                {label}
              </label>
            ))}
          </div>
          {t.carryForward && (
            <div className="max-w-xs">
              <Field
                label="Maximum carry-forward days"
                type="number"
                min={0}
                value={String(t.maxCarryForward ?? 0)}
                onChange={(v) =>
                  void perform(() =>
                    update({ leaveTypeId: t._id, maxCarryForward: Number(v) }),
                  )
                }
              />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
