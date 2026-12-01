import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

// Check deadlines every hour
crons.interval(
  "check deadlines",
  { hours: 1 },
  internal.reminders.checkDeadlines
);

// Fire due "revisit later" note reminders every hour
crons.interval(
  "check note reminders",
  { hours: 1 },
  internal.personalNotes.checkNoteReminders
);

// Rolled-up daily oversight digest for Vivek & Mayur (08:00 UTC)
crons.daily(
  "oversight digest",
  { hourUTC: 8, minuteUTC: 0 },
  internal.oversight.sendOversightDigest
);

// Roll forward worklog auto-tasks whose deadline has passed without
// being checked off. Runs once per day shortly after midnight UTC so
// the "Carried over by N day(s)" count increments daily.
crons.daily(
  "roll worklog deadlines",
  { hourUTC: 0, minuteUTC: 15 },
  internal.managerWorklog.rollWorklogDeadlines
);

// Remind HR about requests left open for more than 3 days (04:00 UTC, 9:30 am IST).
crons.daily(
  "hr stale requests",
  { hourUTC: 4, minuteUTC: 0 },
  internal.hr.remindStaleRequests
);

// Positions past their last day to apply come off the website form (18:45 UTC, 12:15 am IST).
crons.daily(
  "close positions",
  { hourUTC: 18, minuteUTC: 45 },
  internal.recruitSetup.closePositions
);

// Tell staff about new meeting invites from people outside the company (Google Calendar changes).
crons.interval(
  "calendar invites",
  { minutes: 5 },
  internal.calendarInvites.checkInvites
);

// Recorded sound from our own meetings that never became notes (convex/meet.ts).
crons.daily("sweep meeting audio", { hourUTC: 21, minuteUTC: 30 }, internal.meet.sweepAudio, {});

// HRMS attendance and leave (convex/hrJobs.ts). UTC schedules; the company calendar is Asia/Kolkata.
crons.daily(
  "missing checkout - 19:30 IST",
  { hourUTC: 14, minuteUTC: 0 },
  internal.hrJobs.remindMissingCheckout,
  {},
);
crons.daily(
  "close attendance - 23:30 IST",
  { hourUTC: 18, minuteUTC: 0 },
  internal.hrJobs.autoMarkAbsent,
  {},
);
crons.cron(
  "monthly leave accrual",
  "30 0 1 * *",
  internal.hrJobs.accrueMonthly,
  {},
);
crons.cron(
  "yearly carry forward",
  "15 0 1 1 *",
  internal.hrJobs.carryForwardYearEnd,
  {},
);

// HRMS people, documents and checklists (convex/hrJobs.ts).
crons.daily(
  "people milestones - 09:00 IST",
  { hourUTC: 3, minuteUTC: 30 },
  internal.hrJobs.dailyPeopleEvents,
  {},
);
crons.daily(
  "document expiry - 09:15 IST",
  { hourUTC: 3, minuteUTC: 45 },
  internal.hrJobs.notifyExpiringDocuments,
  {},
);
crons.daily(
  "checklist reminders - 09:20 IST",
  { hourUTC: 3, minuteUTC: 50 },
  internal.hrJobs.remindDue,
  {},
);
// The day after a last working day: notice period closes and the login goes off.
crons.daily(
  "process exits - 00:05 IST",
  { hourUTC: 18, minuteUTC: 35 },
  internal.hrJobs.processExits,
  {},
);

export default crons;
