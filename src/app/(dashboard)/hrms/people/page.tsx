"use client";

import { useMutation, useQuery } from "convex/react";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  PageHeader,
  Select,
  SkeletonTable,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  useToast,
} from "@/components/ui";
import { getDisplayRole } from "@/lib/roles";

/** HR's list of staff and who each reports to. */
export default function PeoplePage() {
  const people = useQuery(api.hrms.people);
  const setManager = useMutation(api.hrms.setManager);
  const router = useRouter();
  const { toast } = useToast();

  // Below HR the server answers null; their own page is the place for them.
  useEffect(() => {
    if (people === null) router.replace("/hrms/me");
  }, [people, router]);

  if (!people) {
    return (
      <div className="p-4 sm:p-6 lg:p-8">
        <SkeletonTable />
      </div>
    );
  }

  const nameOf = new Map(people.map((p) => [p.employeeId, p.name]));
  const save = (employeeId: Id<"employees">, managerId: Id<"employees"> | null) =>
    setManager({ employeeId, managerId }).catch((err) =>
      toast("error", err instanceof Error ? err.message : "Could not save. Try again."),
    );
  const unset = people.filter((p) => !p.managerId).length;

  return (
    <div className="p-4 sm:p-6 lg:p-8">
      <PageHeader
        title="People"
        subtitle={`Who reports to whom. Leave and other approvals will go up this line.${unset ? ` ${unset} of ${people.length} not set.` : ""}`}
      />
      <div className="overflow-hidden rounded-lg border border-[var(--border)] bg-white">
        <Table>
          <TableHeader>
            <TableHead>Name</TableHead>
            <TableHead>Designation</TableHead>
            <TableHead>Account</TableHead>
            <TableHead>Reports to</TableHead>
            <TableHead className="text-right">Reporting to them</TableHead>
          </TableHeader>
          <TableBody>
            {people.map((p) => (
              <TableRow key={p.employeeId}>
                <TableCell>
                  <span className="font-medium">{p.name}</span>
                  {p.email && <span className="block text-[12px] text-[var(--text-muted)]">{p.email}</span>}
                </TableCell>
                <TableCell className="text-[var(--text-secondary)]">{p.designation ?? ""}</TableCell>
                <TableCell className="text-[var(--text-secondary)]">{getDisplayRole(p.account)}</TableCell>
                <TableCell>
                  <div className="flex items-center gap-2">
                    <Select
                      aria-label={`Who ${p.name} reports to`}
                      className="min-w-[180px] disabled:cursor-not-allowed disabled:opacity-60"
                      title={p.canEdit ? undefined : "Only a super admin can change this."}
                      disabled={!p.canEdit}
                      value={p.managerId ?? ""}
                      onChange={(e) => save(p.employeeId, (e.target.value || null) as Id<"employees"> | null)}
                      options={[
                        { value: "", label: "Not set" },
                        ...people
                          .filter((m) => m.employeeId !== p.employeeId)
                          .map((m) => ({ value: m.employeeId, label: m.name })),
                      ]}
                    />
                    {p.canEdit && p.suggestedManagerId && (
                      <button
                        onClick={() => save(p.employeeId, p.suggestedManagerId)}
                        className="whitespace-nowrap text-[12px] font-medium text-[var(--accent-admin-text)] hover:underline"
                      >
                        Use team lead: {nameOf.get(p.suggestedManagerId)}
                      </button>
                    )}
                  </div>
                </TableCell>
                <TableCell className="text-right tabular-nums text-[var(--text-secondary)]">{p.reports || ""}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
