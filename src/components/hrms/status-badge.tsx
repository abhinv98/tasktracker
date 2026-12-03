import { Badge } from "@/components/hrms/ui/badge";
import { titleCase } from "@/lib/hrms/format";
import { cn } from "@/lib/hrms/utils";

/**
 * Every status in the app resolves to one of five semantic tones. The tones are
 * defined once in globals.css, so changing what "approved" looks like is a
 * one-line edit rather than a hunt through eleven files.
 *
 * Roles are deliberately NOT tones. A role is metadata about a person, not the
 * state of a record, so painting `admin` red would borrow the error colour for
 * something that isn't an error. Roles get an outline treatment instead, which
 * separates them from status pills structurally rather than by inventing more
 * hues.
 */
type Tone = "success" | "warning" | "danger" | "info" | "neutral";

const TONE_CLASS: Record<Tone, string> = {
  success: "bg-success-surface text-success-ink",
  warning: "bg-warning-surface text-warning-ink",
  danger: "bg-danger-surface text-danger-ink",
  info: "bg-info-surface text-info-ink",
  neutral: "bg-neutral-surface text-neutral-ink",
};

/** Solid swatches for legends and pickers, where there is no text to keep legible. */
const TONE_DOT: Record<Tone, string> = {
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
  info: "bg-info",
  neutral: "bg-muted-foreground/40",
};

const STATUS_TONE: Record<string, Tone> = {
  // employee lifecycle
  active: "success",
  probation: "warning",
  notice_period: "danger",
  resigned: "neutral",
  terminated: "danger",

  // attendance
  present: "success",
  half_day: "warning",
  absent: "danger",
  on_leave: "info",
  holiday: "info",
  weekend: "neutral",

  // approvals and payroll runs
  pending: "warning",
  approved: "success",
  rejected: "danger",
  cancelled: "neutral",
  draft: "neutral",
  processing: "info",
  paid: "success",

  // tax declarations and loans
  submitted: "info",
  verified: "success",
  paused: "warning",

  // hiring: the pipeline reads as a progression rather than five unrelated
  // colours, resolving to success at the end.
  open: "success",
  on_hold: "warning",
  closed: "neutral",
  applied: "neutral",
  screening: "info",
  interview: "info",
  offer: "warning",
  hired: "success",
  withdrawn: "neutral",
};

const ROLE_CLASS: Record<string, string> = {
  admin: "border-foreground/25 text-foreground",
  hr: "border-info/40 text-info-ink",
  manager: "border-border text-foreground/80",
  employee: "border-border text-muted-foreground",
};

export function StatusBadge({
  status,
  className,
}: {
  status: string | null | undefined;
  className?: string;
}) {
  if (!status) {
    return (
      <span className="text-muted-foreground" aria-label="Not set">
        -
      </span>
    );
  }

  const role = ROLE_CLASS[status];
  if (role) {
    return (
      <Badge
        variant="outline"
        className={cn("bg-transparent font-medium", role, className)}
      >
        {titleCase(status)}
      </Badge>
    );
  }

  return (
    <Badge
      variant="secondary"
      className={cn(
        "border-transparent font-medium",
        TONE_CLASS[STATUS_TONE[status] ?? "neutral"],
        className,
      )}
    >
      {titleCase(status)}
    </Badge>
  );
}

/** Exposed so other surfaces can tint themselves consistently with a status. */
export function toneFor(status: string | null | undefined): Tone {
  if (!status) return "neutral";
  return STATUS_TONE[status] ?? "neutral";
}

export { TONE_CLASS, TONE_DOT };
export type { Tone };
