type Cell = string | number | null | undefined;

/**
 * One CSV cell. Text starting with = + - or @ gets a leading ' so a
 * spreadsheet shows it as text instead of running it as a formula (a name
 * typed as "=HYPERLINK(...)"). Numbers are left as numbers.
 */
export function csvCell(value: Cell) {
  const raw = value == null ? "" : String(value);
  const text = typeof value === "string" && /^[=+\-@]/.test(raw) ? `'${raw}` : raw;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Build a CSV in the browser and hand it to the viewer as a download. */
export function downloadCsv(
  filename: string,
  header: string[],
  rows: Cell[][],
) {
  const body = [header, ...rows]
    .map((row) => row.map(csvCell).join(","))
    .join("\r\n");
  // BOM so Excel opens UTF-8 names correctly.
  const blob = new Blob([`﻿${body}`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}
