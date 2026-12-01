export function formatDate(dateKey: string | null | undefined) {
  if (!dateKey) return "-";
  return new Date(`${dateKey}T00:00:00.000Z`).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

export function formatDayMonth(monthDay: string) {
  return new Date(`2000-${monthDay}T00:00:00.000Z`).toLocaleDateString(
    "en-IN",
    {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    },
  );
}

/** HRMS times are India's, whatever zone the laptop is in (dates.ts timeOnDate). */
const INDIA_TZ = "Asia/Kolkata";

export function formatTime(ms: number | null | undefined) {
  if (!ms) return "-";
  return new Date(ms).toLocaleTimeString("en-IN", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: INDIA_TZ,
  });
}

export function formatDateTime(ms: number | null | undefined) {
  if (!ms) return "-";
  return new Date(ms).toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    timeZone: INDIA_TZ,
  });
}

export function formatRelative(ms: number) {
  const diff = Date.now() - ms;
  const minutes = Math.round(diff / 60_000);
  if (Math.abs(minutes) < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (Math.abs(days) < 30) return `${days}d ago`;
  return formatDate(new Date(ms + 19_800_000).toISOString().slice(0, 10));
}

export function formatCurrency(amount: number, currency = "INR") {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency,
    maximumFractionDigits: 0,
  }).format(amount);
}

export function formatDuration(minutes: number | null | undefined) {
  if (minutes == null) return "-";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export function initials(name: string) {
  return name
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

const ACRONYMS = new Set(["hr", "ctc", "hra", "pf", "tds", "lop"]);

export function titleCase(value: string) {
  return value
    .split("_")
    .map((word) =>
      ACRONYMS.has(word.toLowerCase())
        ? word.toUpperCase()
        : word.charAt(0).toUpperCase() + word.slice(1),
    )
    .join(" ");
}

/** Today in India, as the server counts days (convex/lib/hrDates indiaDate). */
export function todayKey() {
  return new Date(Date.now() + 19_800_000).toISOString().slice(0, 10);
}

export function monthLabel(year: number, month: number) {
  return new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString("en-IN", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}
