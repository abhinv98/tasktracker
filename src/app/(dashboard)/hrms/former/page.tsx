"use client";

import { useQuery } from "convex/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { ReinstateDialog } from "@/components/hrms/employees/exit-dialog";
import { EmptyState, PageHeader } from "@/components/hrms/page-header";
import { StatusBadge } from "@/components/hrms/status-badge";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@/components/hrms/ui/avatar";
import { Button } from "@/components/hrms/ui/button";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/hrms/ui/table";
import { formatDate, initials, titleCase } from "@/lib/hrms/format";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { atLeast } from "@/convex/lib/hrmsRole";

/** Ex-employees: everyone who resigned or was terminated. HR and super admins only; the server refuses everyone else too. */
export default function FormerPage() {
  const me = useQuery(api.hrms.me);
  const router = useRouter();
  const allowed = !!me && atLeast(me.role, "hr");
  useEffect(() => {
    if (me && !allowed) router.replace("/hrms/me");
  }, [me, allowed, router]);
  if (!allowed) return null;
  return <FormerList />;
}

function FormerList() {
  const people = useQuery(api.hrEmployees.former);
  const [asking, setAsking] = useState<{
    _id: Id<"employees">;
    name: string;
  } | null>(null);

  return (
    <div data-hrms="" className="p-4 sm:p-6 lg:p-8">
      <PageHeader description="People who resigned or were terminated, latest last working day first. Their records and history stay here." />

      {people === undefined ? (
        <Skeleton className="h-64 w-full rounded-xl" />
      ) : people.length === 0 ? (
        <EmptyState
          illustration="people"
          title="No ex-employees"
          description="Someone marked as leaving on their profile shows here once their last working day has come."
        />
      ) : (
        <div className="overflow-hidden rounded-xl bg-card ring-1 ring-border">
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="pl-3">Employee</TableHead>
                <TableHead>Department</TableHead>
                <TableHead>Employment type</TableHead>
                <TableHead>Left as</TableHead>
                <TableHead>Joined</TableHead>
                <TableHead>Last working day</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead>Login</TableHead>
                <TableHead className="pr-3" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {people.map((p) => (
                <TableRow key={p._id}>
                  <TableCell className="pl-3">
                    <div className="flex items-center gap-3">
                      <Avatar className="size-7">
                        {p.avatarUrl && <AvatarImage src={p.avatarUrl} alt="" />}
                        <AvatarFallback className="text-[10px]">
                          {initials(p.name)}
                        </AvatarFallback>
                      </Avatar>
                      <div className="min-w-0">
                        <Link
                          href={`/hrms/people/${p._id}`}
                          className="text-sm font-medium underline-offset-4 hover:underline"
                        >
                          {p.name}
                        </Link>
                        <div className="truncate text-xs text-muted-foreground">
                          {p.designation}
                        </div>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {p.departmentName ?? "-"}
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {p.employmentType ? titleCase(p.employmentType) : "-"}
                  </TableCell>
                  <TableCell>
                    <StatusBadge status={p.status} />
                  </TableCell>
                  <TableCell className="text-sm tabular-nums">
                    {formatDate(p.joiningDate)}
                  </TableCell>
                  <TableCell className="text-sm tabular-nums">
                    {formatDate(p.exitDate)}
                  </TableCell>
                  <TableCell
                    className="max-w-64 truncate text-sm text-muted-foreground"
                    title={p.exitReason ?? undefined}
                  >
                    {p.exitReason ?? "-"}
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {p.loginOff ? "Off" : "Still on"}
                  </TableCell>
                  <TableCell className="pr-3 text-right">
                    {p.canReinstate && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setAsking({ _id: p._id, name: p.name })}
                      >
                        Reinstate
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <ReinstateDialog person={asking} onClose={() => setAsking(null)} />
    </div>
  );
}
