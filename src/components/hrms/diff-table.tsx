import { titleCase } from "@/lib/hrms/format";
import { cn } from "@/lib/hrms/utils";

/** Field-by-field before and after, for a profile change request. */
export function DiffTable({
  before,
  after,
  labels,
  className,
}: {
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  labels?: Record<string, string>;
  className?: string;
}) {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  if (keys.length === 0) return null;
  return (
    <div className={cn("mt-2 overflow-x-auto rounded-md border", className)}>
      <table className="w-full text-xs">
        <thead className="bg-muted/50 text-left text-muted-foreground">
          <tr>
            <th className="px-2 py-1 font-medium">Field</th>
            <th className="px-2 py-1 font-medium">Now</th>
            <th className="px-2 py-1 font-medium">Change to</th>
          </tr>
        </thead>
        <tbody>
          {keys.map((key) => (
            <tr key={key} className="border-t">
              <td className="px-2 py-1 whitespace-nowrap text-muted-foreground">
                {labels?.[key] ??
                  titleCase(key.replace(/([A-Z])/g, "_$1").toLowerCase())}
              </td>
              <td className="px-2 py-1 text-muted-foreground line-through decoration-muted-foreground/50">
                {show(before[key])}
              </td>
              <td className="px-2 py-1 font-medium">{show(after[key])}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function show(value: unknown) {
  if (value === undefined || value === null || value === "") return "-";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}
