import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * What to show when a save fails. A Convex error arrives wrapped as
 * "[CONVEX M(x:y)] [Request ID: ...] Server Error Uncaught Error: <what the
 * server said> at handler (...)"; only the server's own sentence is for the
 * person. Same rule as the task tracker's toasts (components/ui/Toast).
 */
export function errorText(error: unknown, fallback = "Could not save. Please try again.") {
  if (!(error instanceof Error)) return fallback;
  const thrown = error.message.match(/Uncaught (?:\w*Error): ([^\n]*)/);
  const text = (
    thrown
      ? thrown[1]
      : error.message.replace(
          /^\[CONVEX [^\]]*\]\s*(?:\[Request ID: [^\]]*\]\s*)?/,
          "",
        )
  )
    .replace(/\s+at \w+ \([\s\S]*$/, "")
    .trim();
  return text === "" || text === "Server Error" ? fallback : text;
}
