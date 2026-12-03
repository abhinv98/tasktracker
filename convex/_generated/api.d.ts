/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as activityLog from "../activityLog.js";
import type * as agencyProfile from "../agencyProfile.js";
import type * as aiAction from "../aiAction.js";
import type * as analytics from "../analytics.js";
import type * as approvals from "../approvals.js";
import type * as attachments from "../attachments.js";
import type * as auth from "../auth.js";
import type * as booking from "../booking.js";
import type * as brandCredentials from "../brandCredentials.js";
import type * as brandDocuments from "../brandDocuments.js";
import type * as brandLinks from "../brandLinks.js";
import type * as brands from "../brands.js";
import type * as briefs from "../briefs.js";
import type * as calendarInvites from "../calendarInvites.js";
import type * as chat from "../chat.js";
import type * as clientPortal from "../clientPortal.js";
import type * as clientUsers from "../clientUsers.js";
import type * as comments from "../comments.js";
import type * as contentCalendar from "../contentCalendar.js";
import type * as crons from "../crons.js";
import type * as debug from "../debug.js";
import type * as deliverables from "../deliverables.js";
import type * as dm from "../dm.js";
import type * as echo from "../echo.js";
import type * as freelancers from "../freelancers.js";
import type * as gmeet from "../gmeet.js";
import type * as hr from "../hr.js";
import type * as hrAnnouncements from "../hrAnnouncements.js";
import type * as hrAttendance from "../hrAttendance.js";
import type * as hrChangeRequests from "../hrChangeRequests.js";
import type * as hrChecklists from "../hrChecklists.js";
import type * as hrDashboard from "../hrDashboard.js";
import type * as hrDepartments from "../hrDepartments.js";
import type * as hrDocuments from "../hrDocuments.js";
import type * as hrEmployees from "../hrEmployees.js";
import type * as hrImport from "../hrImport.js";
import type * as hrJobs from "../hrJobs.js";
import type * as hrLeaves from "../hrLeaves.js";
import type * as hrLoans from "../hrLoans.js";
import type * as hrOffices from "../hrOffices.js";
import type * as hrOps from "../hrOps.js";
import type * as hrOrg from "../hrOrg.js";
import type * as hrPayReports from "../hrPayReports.js";
import type * as hrPayroll from "../hrPayroll.js";
import type * as hrRegularizations from "../hrRegularizations.js";
import type * as hrReimbursements from "../hrReimbursements.js";
import type * as hrSalaryRevisions from "../hrSalaryRevisions.js";
import type * as hrShifts from "../hrShifts.js";
import type * as hrTaxDeclarations from "../hrTaxDeclarations.js";
import type * as hrWorkFromHome from "../hrWorkFromHome.js";
import type * as hrms from "../hrms.js";
import type * as http from "../http.js";
import type * as invoices from "../invoices.js";
import type * as jsr from "../jsr.js";
import type * as lib_applicantMatch from "../lib/applicantMatch.js";
import type * as lib_autoApproveDeliverables from "../lib/autoApproveDeliverables.js";
import type * as lib_candidates from "../lib/candidates.js";
import type * as lib_cascadeDeleteTask from "../lib/cascadeDeleteTask.js";
import type * as lib_cascadeTaskStatus from "../lib/cascadeTaskStatus.js";
import type * as lib_clientReview from "../lib/clientReview.js";
import type * as lib_echoFiling from "../lib/echoFiling.js";
import type * as lib_echoKey from "../lib/echoKey.js";
import type * as lib_google from "../lib/google.js";
import type * as lib_guards from "../lib/guards.js";
import type * as lib_hirePipeline from "../lib/hirePipeline.js";
import type * as lib_hrCatalogs from "../lib/hrCatalogs.js";
import type * as lib_hrDates from "../lib/hrDates.js";
import type * as lib_hrGeo from "../lib/hrGeo.js";
import type * as lib_hrNotify from "../lib/hrNotify.js";
import type * as lib_hrPay from "../lib/hrPay.js";
import type * as lib_hrTrackers from "../lib/hrTrackers.js";
import type * as lib_hrValidators from "../lib/hrValidators.js";
import type * as lib_hrms from "../lib/hrms.js";
import type * as lib_hrmsRole from "../lib/hrmsRole.js";
import type * as lib_internalAuth from "../lib/internalAuth.js";
import type * as lib_links from "../lib/links.js";
import type * as lib_mail from "../lib/mail.js";
import type * as lib_meet from "../lib/meet.js";
import type * as lib_openBriefs from "../lib/openBriefs.js";
import type * as lib_pipelines from "../lib/pipelines.js";
import type * as lib_recomputeBriefDeadline from "../lib/recomputeBriefDeadline.js";
import type * as lib_recruitOverview from "../lib/recruitOverview.js";
import type * as lib_recruitScope from "../lib/recruitScope.js";
import type * as lib_rounds from "../lib/rounds.js";
import type * as lib_slots from "../lib/slots.js";
import type * as lib_stopTaskTimers from "../lib/stopTaskTimers.js";
import type * as lib_syncBriefStatus from "../lib/syncBriefStatus.js";
import type * as lib_tagForOversight from "../lib/tagForOversight.js";
import type * as lib_taskFlowResources from "../lib/taskFlowResources.js";
import type * as managerWorklog from "../managerWorklog.js";
import type * as meet from "../meet.js";
import type * as meetingMinutes from "../meetingMinutes.js";
import type * as migrations from "../migrations.js";
import type * as migrations_backfillBrandHold from "../migrations/backfillBrandHold.js";
import type * as migrations_backfillIsHelper from "../migrations/backfillIsHelper.js";
import type * as migrations_backfillReviewAt from "../migrations/backfillReviewAt.js";
import type * as migrations_brandLogos from "../migrations/brandLogos.js";
import type * as migrations_checkDeadlineValues from "../migrations/checkDeadlineValues.js";
import type * as migrations_checkPremTask from "../migrations/checkPremTask.js";
import type * as migrations_checkTimeEntries from "../migrations/checkTimeEntries.js";
import type * as migrations_clearContentCalendarDeadlines from "../migrations/clearContentCalendarDeadlines.js";
import type * as migrations_deleteDuplicateTask from "../migrations/deleteDuplicateTask.js";
import type * as migrations_fillCreativeSlots from "../migrations/fillCreativeSlots.js";
import type * as migrations_findDuplicateUsers from "../migrations/findDuplicateUsers.js";
import type * as migrations_findFaizOrphanTasks from "../migrations/findFaizOrphanTasks.js";
import type * as migrations_findUser from "../migrations/findUser.js";
import type * as migrations_fixAdminDoneBriefs from "../migrations/fixAdminDoneBriefs.js";
import type * as migrations_fixCalendarPlaceholderAssignor from "../migrations/fixCalendarPlaceholderAssignor.js";
import type * as migrations_fixCompletedBriefsWithOpenTasks from "../migrations/fixCompletedBriefsWithOpenTasks.js";
import type * as migrations_fixDeadlines from "../migrations/fixDeadlines.js";
import type * as migrations_fixSingleTaskBriefStatus from "../migrations/fixSingleTaskBriefStatus.js";
import type * as migrations_inspectAdAdapt1 from "../migrations/inspectAdAdapt1.js";
import type * as migrations_mergeAccounts from "../migrations/mergeAccounts.js";
import type * as migrations_normalizeDeadlines from "../migrations/normalizeDeadlines.js";
import type * as migrations_provisionUsers from "../migrations/provisionUsers.js";
import type * as migrations_provisionUsersInternals from "../migrations/provisionUsersInternals.js";
import type * as migrations_reopenCompletedBriefs from "../migrations/reopenCompletedBriefs.js";
import type * as migrations_repairCascadeAndOnHold from "../migrations/repairCascadeAndOnHold.js";
import type * as migrations_resetPassword from "../migrations/resetPassword.js";
import type * as migrations_resetPasswordLookup from "../migrations/resetPasswordLookup.js";
import type * as migrations_reviewerAccount from "../migrations/reviewerAccount.js";
import type * as migrations_rollupBriefDeadlines from "../migrations/rollupBriefDeadlines.js";
import type * as migrations_syncSingleTaskBriefs from "../migrations/syncSingleTaskBriefs.js";
import type * as notifications from "../notifications.js";
import type * as oversight from "../oversight.js";
import type * as passwordChange from "../passwordChange.js";
import type * as personalNotes from "../personalNotes.js";
import type * as pettyCash from "../pettyCash.js";
import type * as quotations from "../quotations.js";
import type * as recruitBank from "../recruitBank.js";
import type * as recruitOverview from "../recruitOverview.js";
import type * as recruitSetup from "../recruitSetup.js";
import type * as recruitTasks from "../recruitTasks.js";
import type * as recruitment from "../recruitment.js";
import type * as reminders from "../reminders.js";
import type * as reports from "../reports.js";
import type * as schedule from "../schedule.js";
import type * as search from "../search.js";
import type * as seed from "../seed.js";
import type * as suggestions from "../suggestions.js";
import type * as taskDailySummaries from "../taskDailySummaries.js";
import type * as tasks from "../tasks.js";
import type * as teams from "../teams.js";
import type * as templates from "../templates.js";
import type * as timeTracking from "../timeTracking.js";
import type * as users from "../users.js";
import type * as worklog from "../worklog.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  activityLog: typeof activityLog;
  agencyProfile: typeof agencyProfile;
  aiAction: typeof aiAction;
  analytics: typeof analytics;
  approvals: typeof approvals;
  attachments: typeof attachments;
  auth: typeof auth;
  booking: typeof booking;
  brandCredentials: typeof brandCredentials;
  brandDocuments: typeof brandDocuments;
  brandLinks: typeof brandLinks;
  brands: typeof brands;
  briefs: typeof briefs;
  calendarInvites: typeof calendarInvites;
  chat: typeof chat;
  clientPortal: typeof clientPortal;
  clientUsers: typeof clientUsers;
  comments: typeof comments;
  contentCalendar: typeof contentCalendar;
  crons: typeof crons;
  debug: typeof debug;
  deliverables: typeof deliverables;
  dm: typeof dm;
  echo: typeof echo;
  freelancers: typeof freelancers;
  gmeet: typeof gmeet;
  hr: typeof hr;
  hrAnnouncements: typeof hrAnnouncements;
  hrAttendance: typeof hrAttendance;
  hrChangeRequests: typeof hrChangeRequests;
  hrChecklists: typeof hrChecklists;
  hrDashboard: typeof hrDashboard;
  hrDepartments: typeof hrDepartments;
  hrDocuments: typeof hrDocuments;
  hrEmployees: typeof hrEmployees;
  hrImport: typeof hrImport;
  hrJobs: typeof hrJobs;
  hrLeaves: typeof hrLeaves;
  hrLoans: typeof hrLoans;
  hrOffices: typeof hrOffices;
  hrOps: typeof hrOps;
  hrOrg: typeof hrOrg;
  hrPayReports: typeof hrPayReports;
  hrPayroll: typeof hrPayroll;
  hrRegularizations: typeof hrRegularizations;
  hrReimbursements: typeof hrReimbursements;
  hrSalaryRevisions: typeof hrSalaryRevisions;
  hrShifts: typeof hrShifts;
  hrTaxDeclarations: typeof hrTaxDeclarations;
  hrWorkFromHome: typeof hrWorkFromHome;
  hrms: typeof hrms;
  http: typeof http;
  invoices: typeof invoices;
  jsr: typeof jsr;
  "lib/applicantMatch": typeof lib_applicantMatch;
  "lib/autoApproveDeliverables": typeof lib_autoApproveDeliverables;
  "lib/candidates": typeof lib_candidates;
  "lib/cascadeDeleteTask": typeof lib_cascadeDeleteTask;
  "lib/cascadeTaskStatus": typeof lib_cascadeTaskStatus;
  "lib/clientReview": typeof lib_clientReview;
  "lib/echoFiling": typeof lib_echoFiling;
  "lib/echoKey": typeof lib_echoKey;
  "lib/google": typeof lib_google;
  "lib/guards": typeof lib_guards;
  "lib/hirePipeline": typeof lib_hirePipeline;
  "lib/hrCatalogs": typeof lib_hrCatalogs;
  "lib/hrDates": typeof lib_hrDates;
  "lib/hrGeo": typeof lib_hrGeo;
  "lib/hrNotify": typeof lib_hrNotify;
  "lib/hrPay": typeof lib_hrPay;
  "lib/hrTrackers": typeof lib_hrTrackers;
  "lib/hrValidators": typeof lib_hrValidators;
  "lib/hrms": typeof lib_hrms;
  "lib/hrmsRole": typeof lib_hrmsRole;
  "lib/internalAuth": typeof lib_internalAuth;
  "lib/links": typeof lib_links;
  "lib/mail": typeof lib_mail;
  "lib/meet": typeof lib_meet;
  "lib/openBriefs": typeof lib_openBriefs;
  "lib/pipelines": typeof lib_pipelines;
  "lib/recomputeBriefDeadline": typeof lib_recomputeBriefDeadline;
  "lib/recruitOverview": typeof lib_recruitOverview;
  "lib/recruitScope": typeof lib_recruitScope;
  "lib/rounds": typeof lib_rounds;
  "lib/slots": typeof lib_slots;
  "lib/stopTaskTimers": typeof lib_stopTaskTimers;
  "lib/syncBriefStatus": typeof lib_syncBriefStatus;
  "lib/tagForOversight": typeof lib_tagForOversight;
  "lib/taskFlowResources": typeof lib_taskFlowResources;
  managerWorklog: typeof managerWorklog;
  meet: typeof meet;
  meetingMinutes: typeof meetingMinutes;
  migrations: typeof migrations;
  "migrations/backfillBrandHold": typeof migrations_backfillBrandHold;
  "migrations/backfillIsHelper": typeof migrations_backfillIsHelper;
  "migrations/backfillReviewAt": typeof migrations_backfillReviewAt;
  "migrations/brandLogos": typeof migrations_brandLogos;
  "migrations/checkDeadlineValues": typeof migrations_checkDeadlineValues;
  "migrations/checkPremTask": typeof migrations_checkPremTask;
  "migrations/checkTimeEntries": typeof migrations_checkTimeEntries;
  "migrations/clearContentCalendarDeadlines": typeof migrations_clearContentCalendarDeadlines;
  "migrations/deleteDuplicateTask": typeof migrations_deleteDuplicateTask;
  "migrations/fillCreativeSlots": typeof migrations_fillCreativeSlots;
  "migrations/findDuplicateUsers": typeof migrations_findDuplicateUsers;
  "migrations/findFaizOrphanTasks": typeof migrations_findFaizOrphanTasks;
  "migrations/findUser": typeof migrations_findUser;
  "migrations/fixAdminDoneBriefs": typeof migrations_fixAdminDoneBriefs;
  "migrations/fixCalendarPlaceholderAssignor": typeof migrations_fixCalendarPlaceholderAssignor;
  "migrations/fixCompletedBriefsWithOpenTasks": typeof migrations_fixCompletedBriefsWithOpenTasks;
  "migrations/fixDeadlines": typeof migrations_fixDeadlines;
  "migrations/fixSingleTaskBriefStatus": typeof migrations_fixSingleTaskBriefStatus;
  "migrations/inspectAdAdapt1": typeof migrations_inspectAdAdapt1;
  "migrations/mergeAccounts": typeof migrations_mergeAccounts;
  "migrations/normalizeDeadlines": typeof migrations_normalizeDeadlines;
  "migrations/provisionUsers": typeof migrations_provisionUsers;
  "migrations/provisionUsersInternals": typeof migrations_provisionUsersInternals;
  "migrations/reopenCompletedBriefs": typeof migrations_reopenCompletedBriefs;
  "migrations/repairCascadeAndOnHold": typeof migrations_repairCascadeAndOnHold;
  "migrations/resetPassword": typeof migrations_resetPassword;
  "migrations/resetPasswordLookup": typeof migrations_resetPasswordLookup;
  "migrations/reviewerAccount": typeof migrations_reviewerAccount;
  "migrations/rollupBriefDeadlines": typeof migrations_rollupBriefDeadlines;
  "migrations/syncSingleTaskBriefs": typeof migrations_syncSingleTaskBriefs;
  notifications: typeof notifications;
  oversight: typeof oversight;
  passwordChange: typeof passwordChange;
  personalNotes: typeof personalNotes;
  pettyCash: typeof pettyCash;
  quotations: typeof quotations;
  recruitBank: typeof recruitBank;
  recruitOverview: typeof recruitOverview;
  recruitSetup: typeof recruitSetup;
  recruitTasks: typeof recruitTasks;
  recruitment: typeof recruitment;
  reminders: typeof reminders;
  reports: typeof reports;
  schedule: typeof schedule;
  search: typeof search;
  seed: typeof seed;
  suggestions: typeof suggestions;
  taskDailySummaries: typeof taskDailySummaries;
  tasks: typeof tasks;
  teams: typeof teams;
  templates: typeof templates;
  timeTracking: typeof timeTracking;
  users: typeof users;
  worklog: typeof worklog;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
