import { Card, CardContent } from "@/components/hrms/ui/card";
import { cn } from "@/lib/hrms/utils";
import { LucideIcon } from "lucide-react";

/**
 * The number is the point, so it gets the size and the tabular figures. The
 * icon is a recognition aid at the edge of vision and stays quiet: a tinted
 * chip, never a saturated block competing with the value it labels.
 */
export function StatCard({
  label,
  value,
  hint,
  icon: Icon,
  tone = "default",
  className,
}: {
  label: string;
  value: string | number;
  hint?: string;
  icon: LucideIcon;
  tone?: "default" | "positive" | "warning" | "negative" | "accent";
  className?: string;
}) {
  const tones = {
    default: "bg-neutral-surface text-neutral-ink",
    positive: "bg-success-surface text-success-ink",
    warning: "bg-warning-surface text-warning-ink",
    negative: "bg-danger-surface text-danger-ink",
    accent: "bg-primary-subtle text-primary-ink",
  };

  return (
    <Card className={className}>
      <CardContent className="flex items-start justify-between gap-4 py-1">
        <div className="min-w-0">
          <p className="text-sm text-muted-foreground">{label}</p>
          <p className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">
            {value}
          </p>
          {hint && (
            <p className="mt-1 truncate text-xs text-muted-foreground">
              {hint}
            </p>
          )}
        </div>
        <div
          className={cn(
            "flex size-9 shrink-0 items-center justify-center rounded-lg",
            tones[tone],
          )}
          aria-hidden="true"
        >
          <Icon className="size-4" />
        </div>
      </CardContent>
    </Card>
  );
}
