"use client";
import { EmptyState, PageHeader } from "@/components/hrms/page-header";
import { PersonHoverCard } from "@/components/hrms/people/person-hover-card";
import { Segmented } from "@/components/hrms/segmented";
import { StatusBadge } from "@/components/hrms/status-badge";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/hrms/ui/avatar";
import { Button } from "@/components/hrms/ui/button";
import { Input } from "@/components/hrms/ui/input";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import { initials } from "@/lib/hrms/format";
import { cn } from "@/lib/hrms/utils";
import { useQuery } from "convex/react";
import { FunctionReturnType } from "convex/server";
import {
  ChevronDown,
  LayoutList,
  Network,
  Search,
  Users,
  X,
} from "lucide-react";
import Link from "next/link";
import { ReactNode, useState } from "react";
import { api } from "@/convex/_generated/api";
type Person = FunctionReturnType<typeof api.hrOrg.chart>["people"][number];
type Scope = "company" | "department" | "team";
export default function OrgPage() {
  const data = useQuery(api.hrOrg.chart);
  const [search, setSearch] = useState("");
  const [scope, setScope] = useState<Scope>("company");
  const [view, setView] = useState<"tree" | "list">("tree");
  if (!data)
    return (
      <div data-hrms="" className="p-4 sm:p-6 lg:p-8">
        <PageHeader description="Who reports to whom." />
        <Skeleton className="mb-4 h-8 w-80" />
        <div className="max-w-2xl space-y-2" aria-hidden>
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className={cn("h-14", i && "ml-6")} />
          ))}
        </div>
      </div>
    );
  const people = data.people.filter(
    (p) =>
      (scope === "company" ||
        (scope === "department" &&
          p.departmentId === data.viewer.departmentId) ||
        (scope === "team" &&
          (p.managerId === data.viewer._id || p._id === data.viewer._id))) &&
      (!search ||
        `${p.name} ${p.designation} ${p.departmentName}`
          .toLowerCase()
          .includes(search.toLowerCase())),
  );
  const ids = new Set(people.map((p) => p._id));
  const roots = people.filter((p) => !p.managerId || !ids.has(p.managerId));
  // A search cuts across reporting lines, so its results are always a flat
  // list: a tree of orphaned matches would draw lines that are not real.
  const flat = view === "list" || !!search;
  return (
    <div data-hrms="" className="p-4 sm:p-6 lg:p-8">
      <PageHeader
        description={`${data.people.length} people. Who reports to whom.`}
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative min-w-56 flex-1 sm:max-w-xs">
          <Search
            className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            aria-label="Find a person"
            placeholder="Find a person, designation or department"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pr-8 pl-8"
          />
          {search && (
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={() => setSearch("")}
              className="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground"
            >
              <X aria-hidden />
              <span className="sr-only">Clear search</span>
            </Button>
          )}
        </div>
        <Segmented
          aria-label="Scope"
          value={scope}
          onChange={setScope}
          options={[
            { value: "company", label: "Company" },
            { value: "department", label: "My department" },
            { value: "team", label: "My team" },
          ]}
        />
        <div className="flex-1" />
        <Segmented
          aria-label="View"
          value={flat ? "list" : "tree"}
          onChange={setView}
          options={[
            {
              value: "tree",
              label: "Tree",
              icon: Network,
              disabled: !!search,
            },
            { value: "list", label: "List", icon: LayoutList },
          ]}
        />
      </div>
      {search && (
        <p className="mb-3 text-xs text-muted-foreground" aria-live="polite">
          {people.length} {people.length === 1 ? "match" : "matches"} for
          &ldquo;{search}&rdquo;
        </p>
      )}
      {!people.length ? (
        <EmptyState
          illustration="people"
          title="No people found"
          description="Try another name, or switch to Company."
        />
      ) : flat ? (
        <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
          {people.map((p) => (
            <PersonRow key={p._id} person={p} viewerId={data.viewer._id} />
          ))}
        </div>
      ) : (
        <div className="max-w-2xl space-y-2">
          {(roots.length ? roots : people).map((p) => (
            <Branch
              key={p._id}
              person={p}
              people={people}
              viewerId={data.viewer._id}
              ancestors={new Set()}
            />
          ))}
        </div>
      )}
    </div>
  );
}
/**
 * One person, as a row. Same silhouette in the tree and in the list so the two
 * views read as the same object seen two ways.
 */
function PersonRow({
  person: p,
  viewerId,
  trailing,
}: {
  person: Person;
  viewerId: string;
  trailing?: ReactNode;
}) {
  return (
    <div className="flex items-center gap-3 rounded-lg border bg-card px-3 py-2.5 transition-colors hover:bg-muted/40">
      <PersonHoverCard employeeId={p._id}>
        <Avatar className="size-9">
          <AvatarImage src={p.avatarUrl ?? undefined} />
          <AvatarFallback>{initials(p.name)}</AvatarFallback>
        </Avatar>
      </PersonHoverCard>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <Link
            href={`/hrms/people/${p._id}`}
            className="truncate text-sm font-medium hover:underline"
          >
            {p.name}
          </Link>
          {p._id === viewerId && (
            <span className="shrink-0 rounded-full bg-primary-subtle px-1.5 text-[11px] font-medium text-primary-ink">
              You
            </span>
          )}
          {/* No status means this viewer may not see it. */}
          {p.status && p.status !== "active" && (
            <StatusBadge status={p.status} />
          )}
        </div>
        <p className="truncate text-xs text-muted-foreground">
          {[p.designation, p.departmentName].filter(Boolean).join(", ")}
        </p>
      </div>
      {!trailing && p.reportCount > 0 && (
        <span className="flex shrink-0 items-center gap-1 pr-1 text-xs text-muted-foreground">
          <Users className="size-3.5" aria-hidden />
          {p.reportCount}
        </span>
      )}
      {trailing}
    </div>
  );
}
function Branch({
  person,
  people,
  viewerId,
  ancestors,
}: {
  person: Person;
  people: Person[];
  viewerId: string;
  ancestors: Set<string>;
}) {
  const [open, setOpen] = useState(true);
  if (ancestors.has(person._id)) return null;
  const next = new Set(ancestors).add(person._id);
  const children = people.filter(
    (p) => p.managerId === person._id && !next.has(p._id),
  );
  return (
    <div>
      <PersonRow
        person={person}
        viewerId={viewerId}
        trailing={
          children.length > 0 ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setOpen((v) => !v)}
              aria-expanded={open}
              className="shrink-0 text-muted-foreground"
            >
              <Users className="size-3.5" aria-hidden />
              {children.length}
              <ChevronDown
                data-icon="inline-end"
                className={cn(
                  "transition-transform duration-150",
                  !open && "-rotate-90",
                )}
                aria-hidden
              />
            </Button>
          ) : undefined
        }
      />
      {open && children.length > 0 && (
        <div className="mt-2 space-y-2 pl-4 sm:pl-6">
          {children.map((p, i) => (
            // The rail and its elbow are drawn per child rather than once on
            // the group, so the line stops at the last child instead of
            // running past it and needing a mask.
            <div
              key={p._id}
              className={cn(
                "relative before:absolute before:top-0 before:-left-3 before:w-px before:bg-border after:absolute after:top-7 after:-left-3 after:h-px after:w-3 after:bg-border sm:before:-left-5 sm:after:-left-5 sm:after:w-5",
                i === children.length - 1 ? "before:h-7" : "before:-bottom-2",
              )}
            >
              <Branch
                person={p}
                people={people}
                viewerId={viewerId}
                ancestors={next}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
