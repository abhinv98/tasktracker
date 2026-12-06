import type { LucideIcon } from "lucide-react";

interface SegmentedTabsProps<K extends string> {
  value: K;
  options: readonly { value: K; label: string; icon?: LucideIcon; count?: number }[];
  onChange: (value: K) => void;
  className?: string;
}

/**
 * Compact segmented control for scope/filter/view tabs. Use instead of
 * hand-rolling the pill cluster per page so density and states stay
 * identical everywhere. Optional icon and count per option.
 */
export function SegmentedTabs<K extends string>({
  value,
  options,
  onChange,
  className = "",
}: SegmentedTabsProps<K>) {
  return (
    <div
      // One control high: 32px, the buttons' 26.4px plus the 1.8px padding and 1px border on each side. A
      // minimum, not a fixed height, so a caller's flex-wrap can still make a second row. Otherwise, on a
      // narrow screen, the track scrolls sideways with no scrollbar shown.
      className={`inline-flex min-h-control max-w-full items-center gap-0.5 overflow-x-auto p-0.5 rounded-lg border border-[var(--border)] bg-[var(--bg-hover)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${className}`}
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          onClick={() => onChange(o.value)}
          aria-pressed={o.value === value}
          // 7px corners: the track's 10px less the 3px (border and p-0.5) the buttons sit in. The focus ring is
          // drawn inside the button, as the scrolling track would clip one drawn outside it.
          className={`inline-flex h-[26.4px] shrink-0 items-center gap-1.5 px-3 rounded-[7px] text-[12px] font-medium whitespace-nowrap transition-colors duration-150 focus-visible:-outline-offset-2! ${
            o.value === value
              ? "bg-white text-[var(--text-primary)] border border-[var(--border)]"
              : "text-[var(--text-muted)] border border-transparent hover:text-[var(--text-primary)]"
          }`}
        >
          {o.icon && <o.icon className="h-3.5 w-3.5" />}
          {o.label}
          {o.count !== undefined && (
            <span className="text-[11px] tabular-nums text-[var(--text-muted)]">{o.count}</span>
          )}
        </button>
      ))}
    </div>
  );
}
