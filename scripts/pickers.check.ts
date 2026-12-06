// The date and time pickers' sums and typing (src/components/ui/DatePicker.tsx, TimePicker.tsx).
// Run: npx tsx scripts/pickers.check.ts
import assert from "node:assert/strict";
import { addDays, addMonths, dayOf, monthDays } from "../src/components/ui/DatePicker";
import { formatTime, parseTime } from "../src/components/ui/TimePicker";

// Days are built from their parts, so no time zone moves one: Brazil once skipped the midnight that began a day.
for (const tz of ["Asia/Kolkata", "America/Los_Angeles", "Pacific/Kiritimati", "America/Sao_Paulo"]) {
  process.env.TZ = tz;
  assert.equal(addDays("2026-12-31", 1), "2027-01-01", tz);
  assert.equal(addDays("2024-03-01", -1), "2024-02-29", tz);
  assert.equal(addDays("2018-11-03", 1), "2018-11-04", tz);
  assert.equal(addMonths("2026-01-31", 1), "2026-02-28", tz);
  assert.equal(addMonths("2024-03-31", -1), "2024-02-29", tz);
  assert.equal(addMonths("2026-11-13", -12), "2025-11-13", tz);
  assert.equal(addMonths("2026-12-15", 1), "2027-01-15", tz);
  assert.equal(dayOf("2026-11-13"), "2026-11-13", tz);
  assert.equal(dayOf("2026-11"), "2026-11-01", tz);
  assert.equal(dayOf(""), "", tz);
  // A stored deadline (end of its day here) reads back as that day.
  assert.equal(dayOf(new Date(2026, 10, 13, 23, 59, 59, 999).getTime()), "2026-11-13", tz);
  // November 2026 starts on a Sunday: six weeks from Monday 26 October.
  const nov = monthDays(2026, 11);
  assert.equal(nov.length, 42, tz);
  assert.deepEqual([nov[0], nov[6], nov[41]], ["2026-10-26", "2026-11-01", "2026-12-06"], tz);
  assert.equal(monthDays(2026, 6)[0], "2026-06-01", tz); // a month that starts on a Monday
}

const times: [string, string][] = [
  ["4:30 pm", "16:30"],
  ["4.30PM", "16:30"],
  ["16:30", "16:30"],
  ["1630", "16:30"],
  ["430p", "16:30"],
  ["930", "09:30"],
  ["9", "09:00"],
  ["12am", "00:00"],
  ["12:15 a.m.", "00:15"],
  ["12 pm", "12:00"],
  ["11:59 P.M.", "23:59"],
  ["0:05", "00:05"],
];
for (const [text, want] of times) assert.equal(parseTime(text), want, text);
for (const text of ["", "24:00", "13pm", "0am", "4:60", "4:5", "noon", "4 m"]) assert.equal(parseTime(text), null, text);

assert.equal(formatTime("00:05"), "12:05 AM");
assert.equal(formatTime("12:00"), "12:00 PM");
assert.equal(formatTime("16:30"), "4:30 PM");
for (const [, hhmm] of times) assert.equal(parseTime(formatTime(hhmm)), hhmm, hhmm);

console.log("pickers: ok");
