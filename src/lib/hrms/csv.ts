type Cell = string | number | null | undefined;

function escape(value: Cell) {
  const text = value == null ? "" : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Build a CSV in the browser and hand it to the viewer as a download. */
export function downloadCsv(
  filename: string,
  header: string[],
  rows: Cell[][],
) {
  const body = [header, ...rows]
    .map((row) => row.map(escape).join(","))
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
