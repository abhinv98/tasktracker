import { cn } from "@/lib/hrms/utils";
import { LEGEND, LEGEND_SWATCH, STATUS_LABEL } from "./attendance-tones";

export function Legend({ className }: { className?: string }) {
  return (
    <div className={cn("flex flex-wrap gap-x-4 gap-y-2 px-1", className)}>
      {LEGEND.map((key) => (
        <div key={key} className="flex items-center gap-1.5">
          <span
            className={cn("size-3 rounded-sm", LEGEND_SWATCH[key])}
            aria-hidden
          />
          <span className="text-xs text-muted-foreground">
            {STATUS_LABEL[key]}
          </span>
        </div>
      ))}
    </div>
  );
}
