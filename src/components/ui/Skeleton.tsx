/**
 * Loading placeholders shaped like the thing that's coming.
 *
 * The app used to render a grey "Loading..." string on 21 pages, so every
 * navigation read as a stall and then a snap. A skeleton in the real layout's
 * shape makes the identical wait feel roughly half as long, because the
 * structure arrives before the data does.
 *
 * Rule: match the real layout. A skeleton that doesn't reflow into the loaded
 * content is worse than none — it makes the page jump at the moment of arrival.
 */

export function Skeleton({
  className = "",
  style,
}: {
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <div
      aria-hidden
      style={style}
      className={`animate-shimmer rounded bg-[var(--bg-hover)] ${className}`}
    />
  );
}

/** Screen-reader announcement for any skeleton block — they're aria-hidden. */
function LoadingLabel({ what }: { what: string }) {
  return (
    <span role="status" aria-live="polite" className="sr-only">
      Loading {what}
    </span>
  );
}

/** Matches the PageHeader block so the title area doesn't jump on arrival. */
export function SkeletonPageHeader() {
  return (
    // PageHeader's own layout. Each bar sits in a box the height of the line it stands for: the 26px title's
    // 32.5px line, then mt-1 and the 13px subtitle's 19.5px line.
    <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 mb-6">
      <div>
        <div className="flex h-[32.5px] items-center">
          <Skeleton className="h-[24px] w-[180px]" />
        </div>
        <div className="mt-1 flex h-[19.5px] items-center">
          <Skeleton className="h-[13px] w-[260px] max-w-full" />
        </div>
      </div>
      <Skeleton className="h-control w-[140px] rounded-control" />
    </div>
  );
}

/** Card grid, e.g. the request boards. */
export function SkeletonCards({
  count = 6,
  what = "cards",
}: {
  count?: number;
  what?: string;
}) {
  return (
    <>
      <LoadingLabel what={what} />
      <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
        {Array.from({ length: count }, (_, i) => (
          <div
            key={i}
            // Cards stagger by 60ms so the grid reads as filling in rather than
            // flashing as one block. Caps at 5 so a long list doesn't crawl.
            style={{ animationDelay: `${(i % 5) * 60}ms` }}
            className="animate-fadeIn rounded-lg border border-[var(--border)] bg-white p-4"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex flex-col gap-1.5">
                <Skeleton className="h-[13px] w-[110px]" />
                <Skeleton className="h-[11px] w-[70px]" />
              </div>
              <Skeleton className="h-[16px] w-[64px] rounded-full" />
            </div>
            <Skeleton className="mt-4 h-[15px] w-[80%]" />
            <Skeleton className="mt-2 h-[12px] w-[95%]" />
            <Skeleton className="mt-1.5 h-[12px] w-[55%]" />
            <div className="mt-5 flex gap-2 border-t border-[var(--border-subtle)] pt-3">
              <Skeleton className="h-control w-[88px] rounded-control" />
              <Skeleton className="h-control w-[88px] rounded-control" />
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

/** Table body, e.g. Users & Teams. */
export function SkeletonTable({
  rows = 8,
  cols = 5,
  what = "table",
}: {
  rows?: number;
  cols?: number;
  what?: string;
}) {
  return (
    <>
      <LoadingLabel what={what} />
      {/* Rows as tall as the Table component's: a h-8 header on the page ground, h-9 rows. */}
      <div className="rounded-lg border border-[var(--border)] bg-white overflow-hidden">
        <div className="flex h-8 items-center gap-4 border-b border-[var(--border)] bg-[var(--bg-primary)] px-3">
          {Array.from({ length: cols }, (_, i) => (
            <Skeleton key={i} className="h-[11px] flex-1" />
          ))}
        </div>
        {Array.from({ length: rows }, (_, r) => (
          <div
            key={r}
            className="flex h-9 items-center gap-4 border-b border-[var(--border-subtle)] px-3"
          >
            {Array.from({ length: cols }, (_, c) => (
              <div key={c} className="flex-1">
                {/* Ragged, deterministic widths. Uniform bars read as a
                    progress meter; uneven ones read as text about to land. */}
                <Skeleton
                  className="h-[13px]"
                  style={{ width: `${55 + ((r * 7 + c * 23) % 40)}%` }}
                />
              </div>
            ))}
          </div>
        ))}
      </div>
    </>
  );
}

/** A grid of plain cards (a name and two lines), e.g. teams, brands, notes. `className` sets the columns
 *  to the real grid's. */
export function SkeletonTiles({
  count = 6,
  className = "grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3",
  what = "cards",
}: {
  count?: number;
  className?: string;
  what?: string;
}) {
  return (
    <>
      <LoadingLabel what={what} />
      <div className={className} aria-hidden>
        {Array.from({ length: count }, (_, i) => (
          <div key={i} className="rounded-lg border border-[var(--border)] bg-white p-4">
            <Skeleton className="h-[16px]" style={{ width: `${40 + ((i * 17) % 30)}%` }} />
            <Skeleton className="mt-2.5 h-[12px] w-[75%]" />
            <Skeleton className="mt-1.5 h-[12px] w-[35%]" />
          </div>
        ))}
      </div>
    </>
  );
}

/** Rows split by hairlines, no box: the list down the side of a two-pane page (Discussions, Messages). */
export function SkeletonRows({ rows = 6, what = "list" }: { rows?: number; what?: string }) {
  return (
    <>
      <LoadingLabel what={what} />
      <div aria-hidden>
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="border-b border-[var(--border-subtle)] px-4 py-3">
            <Skeleton className="h-[14px]" style={{ width: `${50 + ((i * 13) % 35)}%` }} />
            <Skeleton className="mt-2 h-[11px] w-[40%]" />
          </div>
        ))}
      </div>
    </>
  );
}

/** Stacked rows of text, for list and detail panes. */
export function SkeletonList({
  rows = 5,
  what = "list",
}: {
  rows?: number;
  what?: string;
}) {
  const widths = ["85%", "70%", "92%", "60%", "78%"];
  return (
    <>
      <LoadingLabel what={what} />
      <div className="flex flex-col gap-3">
        {Array.from({ length: rows }, (_, i) => (
          <div
            key={i}
            className="rounded-lg border border-[var(--border)] bg-white p-3"
          >
            <Skeleton className="h-[13px]" />
            <Skeleton
              className="mt-2 h-[11px]"
              style={{ width: widths[i % widths.length] }}
            />
          </div>
        ))}
      </div>
    </>
  );
}
