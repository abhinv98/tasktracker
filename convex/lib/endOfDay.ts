/**
 * A date picked without a time arrives as midnight (UTC, or India's 18:30 UTC the day before). A task is due
 * at the end of that day, not its first minute, so both move to 23:59:59.999 of the same day. Any other time
 * was picked on purpose and is kept. Tasks, briefs and client requests all use this one.
 * Check: npx tsx scripts/deadlineInput.check.ts
 */
export function normalizeDeadlineToEndOfDay(deadline: number): number {
  const d = new Date(deadline);
  const uh = d.getUTCHours(), um = d.getUTCMinutes(), us = d.getUTCSeconds();
  // Midnight UTC
  if (uh === 0 && um === 0 && us === 0) {
    d.setUTCHours(23, 59, 59, 999);
    return d.getTime();
  }
  // Midnight IST (UTC+5:30) = 18:30:00 UTC previous day
  if (uh === 18 && um === 30 && us === 0) {
    // Move to 23:59:59 IST same day = 18:29:59 UTC next day
    d.setUTCDate(d.getUTCDate() + 1);
    d.setUTCHours(18, 29, 59, 999);
    return d.getTime();
  }
  return deadline;
}
