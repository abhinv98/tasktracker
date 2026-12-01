import { cn } from "@/lib/hrms/utils";
import { ReactNode } from "react";

/**
 * The strip above an HRMS screen: one line saying what the page is for, and
 * its actions. No title: the top bar already shows the page's name.
 */
export function PageHeader({
  description,
  actions,
  className,
}: {
  description?: string;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "mb-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-3",
        className,
      )}
    >
      {description && (
        <p className="max-w-[70ch] min-w-0 text-sm text-pretty text-muted-foreground">
          {description}
        </p>
      )}
      {actions && (
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      )}
    </div>
  );
}

export type EmptyIllustration = "inbox" | "calendar" | "people";

/**
 * Line illustrations in currentColor so they take the muted tone of wherever
 * they sit. Kept deliberately plain: a hint of the object, not a scene.
 */
function Illustration({ kind }: { kind: EmptyIllustration }) {
  const common = {
    width: 120,
    height: 80,
    viewBox: "0 0 120 80",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.5,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  switch (kind) {
    case "inbox":
      return (
        <svg {...common}>
          <path d="M22 44 34 20h52l12 24v24a4 4 0 0 1-4 4H26a4 4 0 0 1-4-4z" />
          <path d="M22 44h26l4 8h16l4-8h26" />
          <path d="M46 32h28M52 24h16" strokeOpacity="0.6" />
        </svg>
      );
    case "calendar":
      return (
        <svg {...common}>
          <rect x="24" y="18" width="72" height="54" rx="6" />
          <path d="M24 32h72M42 12v12M78 12v12" />
          <path
            d="M38 44h6M52 44h6M66 44h6M80 44h6M38 56h6M52 56h6M66 56h6"
            strokeOpacity="0.6"
          />
          <circle cx="83" cy="56" r="4" strokeOpacity="0.9" />
        </svg>
      );
    case "people":
      return (
        <svg {...common}>
          <circle cx="60" cy="30" r="10" />
          <path d="M40 66c0-12 9-20 20-20s20 8 20 20" />
          <circle cx="32" cy="36" r="7" strokeOpacity="0.6" />
          <path d="M18 66c0-9 6-15 14-15" strokeOpacity="0.6" />
          <circle cx="88" cy="36" r="7" strokeOpacity="0.6" />
          <path d="M102 66c0-9-6-15-14-15" strokeOpacity="0.6" />
        </svg>
      );
  }
}

export function EmptyState({
  icon,
  illustration,
  title,
  description,
  action,
  className,
}: {
  icon?: ReactNode;
  /** One of the built-in line drawings; shown above the icon/title. */
  illustration?: EmptyIllustration;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "animate-fadeIn flex flex-col items-center justify-center rounded-lg border border-dashed px-6 py-14 text-center",
        className,
      )}
    >
      {illustration && (
        <div className="mb-2 text-muted-foreground opacity-40" aria-hidden>
          <Illustration kind={illustration} />
        </div>
      )}
      {icon && !illustration && (
        <div
          className="mb-3 flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground"
          aria-hidden
        >
          {icon}
        </div>
      )}
      <p className="text-sm font-medium">{title}</p>
      {description && (
        <p className="mt-1 max-w-sm text-sm text-pretty text-muted-foreground">
          {description}
        </p>
      )}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
