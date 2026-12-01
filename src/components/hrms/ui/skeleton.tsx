import { cn } from "@/lib/hrms/utils";

function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="skeleton"
      aria-hidden
      className={cn("animate-pulse rounded-md bg-muted", className)}
      {...props}
    />
  );
}

/** A few lines of text-shaped skeleton, widths staggered so it reads as prose. */
function SkeletonText({
  lines = 3,
  className,
}: {
  lines?: number;
  className?: string;
}) {
  const widths = ["w-full", "w-11/12", "w-4/5", "w-2/3", "w-3/4"];
  return (
    <div className={cn("space-y-2", className)} aria-hidden>
      {Array.from({ length: lines }).map((_, i) => (
        <Skeleton key={i} className={cn("h-3", widths[i % widths.length])} />
      ))}
    </div>
  );
}

/** Table-shaped placeholder that matches a card-wrapped table's silhouette. */
function SkeletonTable({
  rows = 8,
  className,
}: {
  rows?: number;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "overflow-hidden rounded-xl bg-card ring-1 ring-border",
        className,
      )}
      aria-hidden
    >
      <div className="flex items-center gap-3 border-b px-3 py-2.5">
        <Skeleton className="h-4 w-24" />
        <div className="flex-1" />
        <Skeleton className="h-6 w-16" />
        <Skeleton className="h-6 w-20" />
      </div>
      <div className="divide-y">
        {Array.from({ length: rows }).map((_, i) => (
          <div key={i} className="flex items-center gap-3 px-3 py-2.5">
            <Skeleton className="size-8 rounded-full" />
            <div className="flex-1 space-y-1.5">
              <Skeleton className="h-3.5 w-40 max-w-[50%]" />
              <Skeleton className="h-3 w-24 max-w-[30%]" />
            </div>
            <Skeleton className="hidden h-3.5 w-24 sm:block" />
            <Skeleton className="hidden h-5 w-16 rounded-full md:block" />
          </div>
        ))}
      </div>
    </div>
  );
}

export { Skeleton, SkeletonTable, SkeletonText };
