"use client";

import { useMutation, useQuery } from "convex/react";
import { Check, Loader2, Pencil, Plus, Trash2, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { AppSelect } from "@/components/hrms/app-select";
import { Button } from "@/components/hrms/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/hrms/ui/card";
import { Input } from "@/components/hrms/ui/input";
import { Label } from "@/components/hrms/ui/label";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/hrms/ui/table";
import { perform } from "@/components/hrms/workflows/shared";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { errorText } from "@/lib/hrms/utils";

/** Departments: the HR grouping of people. Teams stay the grouping for work. */
export function DepartmentsPanel() {
  const departments = useQuery(api.hrDepartments.list);
  const people = useQuery(api.hrEmployees.options);
  const me = useQuery(api.hrms.me);
  const create = useMutation(api.hrDepartments.create);
  const update = useMutation(api.hrDepartments.update);
  const remove = useMutation(api.hrDepartments.remove);

  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [saving, setSaving] = useState(false);
  const [renaming, setRenaming] = useState<{
    id: Id<"hrDepartments">;
    name: string;
  } | null>(null);
  // Removing a department is a super admin's to do; the server refuses HR.
  const canRemove = me?.role === "admin";

  async function handleCreate(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      await create({ name: name.trim(), code: code.trim() });
      toast.success("Department added.");
      setName("");
      setCode("");
    } catch (error) {
      toast.error(errorText(error, "Could not add."));
    } finally {
      setSaving(false);
    }
  }

  async function saveName() {
    if (!renaming) return;
    const next = renaming.name.trim();
    if (!next) return;
    if (
      await perform(
        () => update({ departmentId: renaming.id, name: next }),
        "Department renamed.",
      )
    )
      setRenaming(null);
  }

  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <Card className="lg:col-span-2">
        <CardHeader>
          <CardTitle className="text-base">Departments</CardTitle>
          <CardDescription>
            Each person belongs to one department. Set it on their profile.
            {canRemove
              ? " A department can be removed once nobody is in it."
              : " A super admin can remove a department once nobody is in it."}
          </CardDescription>
        </CardHeader>
        <CardContent className="px-0">
          {departments === undefined ? (
            <Skeleton className="mx-6 h-40" />
          ) : departments.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              No departments yet. Add the first one.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Code</TableHead>
                  <TableHead className="text-right">People</TableHead>
                  <TableHead>Head</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {departments.map((department) => (
                  <TableRow key={department._id}>
                    <TableCell className="font-medium">
                      {renaming?.id === department._id ? (
                        <form
                          className="flex items-center gap-1"
                          onSubmit={(e) => {
                            e.preventDefault();
                            void saveName();
                          }}
                        >
                          <Input
                            aria-label="Department name"
                            className="w-48"
                            value={renaming.name}
                            onChange={(e) =>
                              setRenaming({
                                id: department._id,
                                name: e.target.value,
                              })
                            }
                            autoFocus
                            required
                          />
                          <Button
                            type="submit"
                            variant="ghost"
                            size="icon-sm"
                            aria-label="Save name"
                          >
                            <Check aria-hidden />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label="Cancel"
                            onClick={() => setRenaming(null)}
                          >
                            <X aria-hidden />
                          </Button>
                        </form>
                      ) : (
                        <span className="inline-flex items-center gap-1">
                          {department.name}
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            className="text-muted-foreground"
                            aria-label={`Rename ${department.name}`}
                            onClick={() =>
                              setRenaming({
                                id: department._id,
                                name: department.name,
                              })
                            }
                          >
                            <Pencil aria-hidden />
                          </Button>
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground">
                      {department.code}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {department.headcount}
                    </TableCell>
                    <TableCell>
                      <div className="w-44">
                        <AppSelect
                          value={department.headId ?? ""}
                          placeholder="No head"
                          onChange={(headId) =>
                            void perform(
                              () =>
                                update({
                                  departmentId: department._id,
                                  headId: headId as Id<"employees">,
                                }),
                              "Department head updated.",
                            )
                          }
                          options={(people ?? []).map((p) => ({
                            value: p._id,
                            label: p.name,
                          }))}
                        />
                      </div>
                    </TableCell>
                    <TableCell className="text-right">
                      {canRemove && (
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Remove ${department.name}`}
                          onClick={() =>
                            void perform(
                              () => remove({ departmentId: department._id }),
                              "Department removed.",
                            )
                          }
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Add a department</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleCreate} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="dname">Name</Label>
              <Input
                id="dname"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Client Servicing"
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="dcode">Code</Label>
              <Input
                id="dcode"
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                placeholder="CS"
                maxLength={6}
                required
              />
            </div>
            <Button type="submit" disabled={saving} className="w-full">
              {saving ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Plus className="size-4" />
              )}
              Add
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
