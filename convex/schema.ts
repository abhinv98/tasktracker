import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { authTables } from "@convex-dev/auth/server";
import {
  attendanceStatusValidator,
  checklistKindValidator,
  checklistOwnerValidator,
  documentKindValidator,
  employeeStatusValidator,
  employmentTypeValidator,
  halfDayValidator,
  leaveStatusValidator,
  locationModeValidator,
  payLineValidator,
  pointValidator,
  paySettingsFields,
  salaryParts,
  workModeValidator,
} from "./lib/hrValidators";

export default defineSchema({
  ...authTables,

  // ─── USERS (extends auth users with app fields) ──
  users: defineTable({
    name: v.optional(v.string()),
    image: v.optional(v.string()),
    email: v.optional(v.string()),
    emailVerificationTime: v.optional(v.number()),
    phone: v.optional(v.string()),
    phoneVerificationTime: v.optional(v.number()),
    isAnonymous: v.optional(v.boolean()),
    role: v.optional(
      v.union(
        v.literal("admin"),
        v.literal("employee"),
        v.literal("client")
      )
    ),
    avatarUrl: v.optional(v.string()),
    designation: v.optional(v.string()),
    isSuperAdmin: v.optional(v.boolean()),
    /** Oversight admins (Vivek & Mayur) — get the silent task tag, oversight board & daily digest */
    isOversightAdmin: v.optional(v.boolean()),
    /** Freelancers keep role "employee" (same login & views) — this flag scopes them onto the admin Freelancers page */
    isFreelancer: v.optional(v.boolean()),
    /** HR keeps role "admin" (same permissions) — this flag swaps their nav to the HR view & unlocks the HR Requests page */
    isHR: v.optional(v.boolean()),
    /** Recruitment access handed out by HR or a super admin, one position at a
     *  time: the recruitJobs.sourceId of each position this person may work on.
     *  They see those positions' applicants and hiring rows, nothing else. */
    recruitJobs: v.optional(v.array(v.number())),
    /** May see those applicants' current and expected CTC. HR and super admins always do. */
    recruitPay: v.optional(v.boolean()),
    /** Finance/accounts. Rides on role "admin" like isHR, but is a label only for now — the nav is still the brand-manager view. */
    isAccountant: v.optional(v.boolean()),
    /** For role "client": the single brand this portal login belongs to. */
    clientBrandId: v.optional(v.id("brands")),
    /** An outside reviewer's account (Google's app review): signs in, connects
     *  their own Google Calendar and uses Echo, and sees nothing else. Every
     *  internal function treats it as signed out (lib/internalAuth, lib/guards). */
    isReviewer: v.optional(v.boolean()),
    /** Only while signing up: the invite link's token, checked and cleared in
     *  the same transaction (auth.ts). */
    inviteToken: v.optional(v.string()),
    /** A login HR switched off, usually after someone's last working day. The
     *  account and its history stay; every function treats it as signed out
     *  (lib/internalAuth) and it leaves the lists people are picked from. */
    isDeactivated: v.optional(v.boolean()),
  })
    .index("email", ["email"])
    .index("phone", ["phone"])
    .index("by_role", ["role"])
    .index("by_client_brand", ["clientBrandId"]),

  // ─── PETTY CASH ───────────────────────────────
  // A float model, not a per-record one. HR and the accountant hold cash;
  // they hand chunks of it to the office boys for errands; the office boy
  // brings back the remainder and says what he bought. Only then is anything
  // "spent" — until it comes back it is merely out of the drawer.
  //
  //   in hand = allocated − handed out + returned
  //           = allocated − spent − outstanding

  /** A top-up: money placed into someone's float. */
  pettyCashAllocations: defineTable({
    holderId: v.id("users"),
    amount: v.number(),
    /** "YYYY-MM-DD" — a calendar day, not an instant. */
    date: v.string(),
    note: v.optional(v.string()),
    createdBy: v.id("users"),
  }).index("by_holder", ["holderId"]),

  /** Cash handed from a holder's float to whoever is running the errand. */
  disbursements: defineTable({
    /** Whose float this came out of. */
    holderId: v.id("users"),
    /** Free text: the office boys aren't tasktracker users. */
    recipient: v.string(),
    /** What the money is for, agreed up front ("weekly ration"). */
    purpose: v.string(),
    amountGiven: v.number(),
    givenDate: v.string(),
    /** Settled = the remainder came back and the spend was explained. */
    settled: v.boolean(),
    amountReturned: v.optional(v.number()),
    /** Required at settlement — the whole point of the return step. */
    spentOn: v.optional(v.string()),
    settledAt: v.optional(v.number()),
    createdBy: v.id("users"),
    updatedAt: v.optional(v.number()),
  })
    .index("by_holder", ["holderId"])
    .index("by_settled", ["settled"]),

  // ─── TEAMS ────────────────────────────────────
  teams: defineTable({
    name: v.string(),
    description: v.optional(v.string()),
    leadId: v.id("users"),
    color: v.string(),
    createdBy: v.id("users"),
  }).index("by_lead", ["leadId"]),

  // ─── USER ↔ TEAM (Many-to-Many) ──────────────
  userTeams: defineTable({
    userId: v.id("users"),
    teamId: v.id("teams"),
    joinedAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_team", ["teamId"])
    .index("by_user_team", ["userId", "teamId"]),

  // ─── BRIEFS ───────────────────────────────────
  briefs: defineTable({
    title: v.string(),
    description: v.string(),
    status: v.union(
      v.literal("draft"),
      v.literal("active"),
      v.literal("in-progress"),
      v.literal("review"),
      v.literal("completed"),
      v.literal("archived"),
      v.literal("rejected"),
      v.literal("on_hold"),
      v.literal("sent_to_client")
    ),
    briefType: v.optional(
      v.union(
        v.literal("developmental"),
        v.literal("designing"),
        v.literal("video_editing"),
        v.literal("production"),
        v.literal("content_calendar"),
        v.literal("copywriting"),
        v.literal("single_task"),
        v.literal("recruitment")
      )
    ),
    /** Recruitment briefs: the open position (hrRecords "rounds") they are for. */
    hiringRoundId: v.optional(v.id("hrRecords")),
    createdBy: v.id("users"),
    assignedManagerId: v.optional(v.id("users")),
    globalPriority: v.number(),
    deadline: v.optional(v.number()),
    /** Set when a manager edits the brief deadline directly. While true, the
     *  task-deadline rollup (recomputeBriefDeadline) leaves it alone. */
    deadlineIsManual: v.optional(v.boolean()),
    archivedAt: v.optional(v.number()),
    archivedBy: v.optional(v.id("users")),
    /** Status to restore when the brand's hold is lifted. Only set on briefs
     *  archived by a brand hold, so manually archived briefs stay archived. */
    statusBeforeHold: v.optional(v.string()),
    brandId: v.optional(v.id("brands")),
    /** Expected number of creative deliverables (e.g. 4 static posts). Default UI treats missing as 1. */
    creativesRequired: v.optional(v.number()),
  })
    .index("by_status", ["status"])
    .index("by_type_brand", ["briefType", "brandId"])
    .searchIndex("search_title", { searchField: "title" })
    .searchIndex("search_description", { searchField: "description" })
    .index("by_manager", ["assignedManagerId"])
    .index("by_priority", ["globalPriority"])
    .index("by_brand", ["brandId"]),

  // ─── BRIEF ↔ TEAM (Many-to-Many) ─────────────
  briefTeams: defineTable({
    briefId: v.id("briefs"),
    teamId: v.id("teams"),
    /** Order of this team in the sequential flowchart (0-based) */
    order: v.optional(v.number()),
  })
    .index("by_brief", ["briefId"])
    .index("by_team", ["teamId"]),

  // ─── TASK CONNECTIONS (sequential flow between tasks) ──
  taskConnections: defineTable({
    briefId: v.id("briefs"),
    sourceTaskId: v.id("tasks"),
    targetTaskId: v.id("tasks"),
    /** Which handle on the source node this edge leaves from (React Flow). */
    sourceHandle: v.optional(v.union(v.literal("bottom"), v.literal("right"))),
    createdBy: v.id("users"),
    createdAt: v.number(),
  })
    .index("by_brief", ["briefId"])
    .index("by_source", ["sourceTaskId"])
    .index("by_target", ["targetTaskId"]),

  // ─── TASKS ────────────────────────────────────
  tasks: defineTable({
    briefId: v.id("briefs"),
    title: v.string(),
    description: v.optional(v.string()),
    assigneeId: v.id("users"),
    assignedBy: v.id("users"),
    status: v.union(
      v.literal("pending"),
      v.literal("in-progress"),
      v.literal("review"),
      v.literal("done"),
      v.literal("on-hold")
    ),
    sortOrder: v.number(),
    duration: v.optional(v.string()),
    durationMinutes: v.optional(v.number()),
    deadline: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    submittedForReviewAt: v.optional(v.number()),
    blockedBy: v.optional(v.array(v.id("tasks"))),
    platform: v.optional(v.string()),
    contentType: v.optional(v.string()),
    postDate: v.optional(v.string()),
    assignedAt: v.optional(v.number()),
    parentTaskId: v.optional(v.id("tasks")),
    /** Helper sub-task (createSubTask). Calendar Copy/Design and handoff children also use parentTaskId but are not helpers. */
    isHelper: v.optional(v.boolean()),
    referenceLinks: v.optional(v.array(v.string())),
    clientFacing: v.optional(v.boolean()),
    needsClientInput: v.optional(v.boolean()),
    clientInputMessage: v.optional(v.string()),
    /** Freeform category tag (e.g. "Social", "Blog") — segregates tasks on the internal JSR and client portal. */
    tag: v.optional(v.string()),
    deadlineExtended: v.optional(v.boolean()),
    originalDeadline: v.optional(v.number()),
    overdueAcknowledged: v.optional(v.boolean()),
    overdueContacted: v.optional(v.boolean()),
    overdueContactDenied: v.optional(v.boolean()),
    haltLocked: v.optional(v.boolean()),
    creativeCopy: v.optional(v.string()),
    caption: v.optional(v.string()),
    /** Client-facing display title/description for content-calendar entries.
     *  The portal shows these instead of the raw internal title when set. */
    postTitle: v.optional(v.string()),
    postDescription: v.optional(v.string()),
    /** Pre-configured: which team should receive handoff when this task's deliverable is approved */
    handoffTargetTeamId: v.optional(v.id("teams")),
    /** If this task was created via handoff, the source deliverable */
    sourceDeliverableId: v.optional(v.id("deliverables")),
    /** If this task was created via handoff, the source task it was handed off from */
    handoffSourceTaskId: v.optional(v.id("tasks")),
    /** Number of times changes were requested on deliverables for this task */
    changesCount: v.optional(v.number()),
    /** Daily auto-roll counter for worklog-linked tasks. Incremented each
     *  day a non-done worklog task's deadline rolls forward. Powers the
     *  "Carried over by N days" chip in the oversight view. */
    carryOverDays: v.optional(v.number()),
    /** Per-task override of how many creative deliverables are expected.
     *  Used by content-calendar entries (design assignee can have a
     *  per-entry count, e.g. 4 creatives) and any task the design team
     *  works on. Falls back to brief.creativesRequired when unset. */
    creativesRequired: v.optional(v.number()),
    /** Flow canvas position (X coordinate) */
    flowX: v.optional(v.number()),
    /** Flow canvas position (Y coordinate) */
    flowY: v.optional(v.number()),
    /** Content-calendar staging shelf: set while the entry is parked off the
     *  grid. postDate is preserved so un-staging restores the original day. */
    stagedAt: v.optional(v.number()),
    stagedBy: v.optional(v.id("users")),
    /** A recruitment task's candidate (hrRecords "pipeline"). */
    candidateId: v.optional(v.id("hrRecords")),
  })
    .index("by_candidate", ["candidateId"])
    .index("by_brief", ["briefId"])
    .index("by_assignee", ["assigneeId"])
    .index("by_assignee_sort", ["assigneeId", "sortOrder"])
    .searchIndex("search_title", { searchField: "title", filterFields: ["assigneeId"] })
    .index("by_brief_assignee", ["briefId", "assigneeId"])
    .index("by_parent", ["parentTaskId"])
    .index("by_assigned_by", ["assignedBy"])
    .index("by_deadline", ["deadline"])
    .index("by_completed", ["completedAt"])
    .index("by_brief_deadline", ["briefId", "deadline"]),

  // ─── DELIVERABLES ────────────────────────────
  deliverables: defineTable({
    taskId: v.id("tasks"),
    submittedBy: v.id("users"),
    link: v.optional(v.string()),
    message: v.string(),
    submittedAt: v.number(),
    status: v.optional(
      v.union(
        v.literal("pending"),
        v.literal("approved"),
        v.literal("rejected")
      )
    ),
    reviewedBy: v.optional(v.id("users")),
    reviewNote: v.optional(v.string()),
    reviewedAt: v.optional(v.number()),
    fileIds: v.optional(v.array(v.id("_storage"))),
    fileNames: v.optional(v.array(v.string())),
    /** R2 object keys for files stored in Cloudflare R2 (new uploads use this instead of fileIds) */
    r2FileKeys: v.optional(v.array(v.string())),
    r2FileNames: v.optional(v.array(v.string())),
    teamLeadStatus: v.optional(v.union(v.literal("pending"), v.literal("approved"), v.literal("changes_requested"), v.literal("rejected"))),
    teamLeadReviewedBy: v.optional(v.id("users")),
    teamLeadReviewNote: v.optional(v.string()),
    teamLeadReviewedAt: v.optional(v.number()),
    passedToManagerBy: v.optional(v.id("users")),
    passedToManagerAt: v.optional(v.number()),
    // Sub-task deliverable review by main (parent) task assignee
    mainAssigneeStatus: v.optional(v.union(v.literal("pending"), v.literal("approved"), v.literal("changes_requested"))),
    mainAssigneeReviewedBy: v.optional(v.id("users")),
    mainAssigneeReviewNote: v.optional(v.string()),
    mainAssigneeReviewedAt: v.optional(v.number()),
    clientStatus: v.optional(v.union(v.literal("pending_client"), v.literal("client_approved"), v.literal("client_changes_requested"), v.literal("client_denied"))),
    clientNote: v.optional(v.string()),
    clientReviewedAt: v.optional(v.number()),
    sentToClientAt: v.optional(v.number()),
    sentToClientBy: v.optional(v.id("users")),
  })
    .index("by_task", ["taskId"])
    .index("by_submittedBy", ["submittedBy"])
    // Review queues and their sidebar badges read only the open rows.
    .index("by_status", ["status"])
    .index("by_teamLeadStatus_status", ["teamLeadStatus", "status"])
    .index("by_mainAssigneeStatus_teamLeadStatus", ["mainAssigneeStatus", "teamLeadStatus"])
    .index("by_clientStatus", ["clientStatus"]),

  // ─── COMMENTS ──────────────────────────────────
  comments: defineTable({
    parentType: v.union(v.literal("brief"), v.literal("task")),
    parentId: v.string(),
    userId: v.id("users"),
    content: v.string(),
    createdAt: v.number(),
    pinned: v.optional(v.boolean()),
    pinnedBy: v.optional(v.id("users")),
    attachmentId: v.optional(v.id("_storage")),
    attachmentName: v.optional(v.string()),
  })
    .index("by_parent", ["parentType", "parentId", "createdAt"]),

  // ─── ATTACHMENTS ───────────────────────────────
  attachments: defineTable({
    parentType: v.union(v.literal("brief"), v.literal("task")),
    parentId: v.string(),
    fileId: v.id("_storage"),
    fileName: v.string(),
    fileType: v.optional(v.string()),
    uploadedBy: v.id("users"),
    createdAt: v.number(),
  })
    .index("by_parent", ["parentType", "parentId"]),

  // ─── TIME ENTRIES ──────────────────────────────
  timeEntries: defineTable({
    taskId: v.id("tasks"),
    userId: v.id("users"),
    startedAt: v.number(),
    stoppedAt: v.optional(v.number()),
    durationMinutes: v.optional(v.number()),
    manual: v.boolean(),
  })
    .index("by_task", ["taskId"])
    .index("by_user", ["userId"])
    .index("by_user_stopped", ["userId", "stoppedAt"])
    .index("by_started", ["startedAt"]),

  // ─── TASK DAILY SUMMARIES ─────────────────────
  taskDailySummaries: defineTable({
    taskId: v.id("tasks"),
    userId: v.id("users"),
    date: v.string(),
    summary: v.string(),
    createdAt: v.number(),
  })
    .index("by_task", ["taskId"])
    .index("by_task_date", ["taskId", "date"]),

  // ─── BRIEF TEMPLATES ──────────────────────────
  briefTemplates: defineTable({
    name: v.string(),
    description: v.string(),
    tasks: v.array(
      v.object({
        title: v.string(),
        description: v.optional(v.string()),
        duration: v.optional(v.string()),
        durationMinutes: v.optional(v.number()),
      })
    ),
    createdBy: v.id("users"),
    createdAt: v.number(),
  }),

  // ─── NOTIFICATIONS ────────────────────────────
  notifications: defineTable({
    recipientId: v.id("users"),
    type: v.union(
      v.literal("task_assigned"),
      v.literal("task_status_changed"),
      v.literal("brief_assigned"),
      v.literal("deliverable_submitted"),
      v.literal("priority_changed"),
      v.literal("brief_completed"),
      v.literal("team_added"),
      v.literal("comment"),
      v.literal("deadline_reminder"),
      v.literal("deliverable_approved"),
      v.literal("deliverable_rejected"),
      v.literal("direct_message"),
      v.literal("jsr_task_added"),
      v.literal("client_approved"),
      v.literal("client_changes_requested"),
      v.literal("client_denied"),
      v.literal("client_input_requested"),
      v.literal("overdue_contact"),
      v.literal("deadline_extended"),
      v.literal("note_reminder"),
      v.literal("oversight_digest"),
      v.literal("deck_approved"),
      v.literal("deck_changes_requested"),
      v.literal("client_feedback"),
      v.literal("interview"),
      v.literal("meeting_invite"),
      v.literal("hrms")
    ),
    title: v.string(),
    message: v.string(),
    /** HRMS only (lib/hrNotify): which event this is, e.g. "leave.decided", and where it leads. */
    kind: v.optional(v.string()),
    href: v.optional(v.string()),
    briefId: v.optional(v.id("briefs")),
    taskId: v.optional(v.id("tasks")),
    triggeredBy: v.id("users"),
    read: v.boolean(),
    createdAt: v.number(),
  })
    .index("by_recipient", ["recipientId"])
    .index("by_recipient_read", ["recipientId", "read"])
    .index("by_recipient_time", ["recipientId", "createdAt"])
    .index("by_brief", ["briefId", "recipientId", "createdAt"])
    .index("by_task", ["taskId", "recipientId", "createdAt"]),

  // ─── USER AUDIT LOG ──────────────────────────
  // Who changed whose role / deleted whom. Readable only by the owner.
  userAuditLog: defineTable({
    actorId: v.id("users"),
    actorName: v.string(),
    targetName: v.string(),
    action: v.string(), // "role_changed" | "user_deleted"
    from: v.optional(v.string()),
    to: v.optional(v.string()),
    timestamp: v.number(),
  }).index("by_time", ["timestamp"]),

  // ─── ACTIVITY LOG ────────────────────────────
  activityLog: defineTable({
    briefId: v.id("briefs"),
    taskId: v.optional(v.id("tasks")),
    userId: v.id("users"),
    action: v.string(),
    details: v.optional(v.string()),
    timestamp: v.number(),
  })
    .index("by_brief", ["briefId"])
    .index("by_brief_time", ["briefId", "timestamp"])
    .index("by_time", ["timestamp"]),

  // ─── INVITES ─────────────────────────────────
  invites: defineTable({
    email: v.string(),
    name: v.string(),
    designation: v.optional(v.string()),
    role: v.union(
      v.literal("admin"),
      v.literal("employee")
    ),
    isFreelancer: v.optional(v.boolean()),
    /** Signing up with this invite makes a reviewer account (users.isReviewer). */
    isReviewer: v.optional(v.boolean()),
    teamId: v.optional(v.id("teams")),
    token: v.string(),
    createdBy: v.id("users"),
    createdAt: v.number(),
    used: v.boolean(),
  })
    .index("by_token", ["token"])
    .index("by_email", ["email"]),

  // ─── BRANDS ──────────────────────────────────
  brands: defineTable({
    name: v.string(),
    description: v.optional(v.string()),
    color: v.string(),
    logoId: v.optional(v.id("_storage")),
    createdBy: v.id("users"),
    createdAt: v.number(),
    /** On hold: all briefs archived and no new briefs can be created. */
    onHold: v.optional(v.boolean()),
  }),

  // ─── BRAND ↔ MANAGER (Many-to-Many) ─────────
  brandManagers: defineTable({
    brandId: v.id("brands"),
    managerId: v.id("users"),
  })
    .index("by_brand", ["brandId"])
    .index("by_manager", ["managerId"]),

  // ─── CHAT CONVERSATIONS ────────────────────
  chatConversations: defineTable({
    userId: v.id("users"),
    title: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_user", ["userId", "updatedAt"]),

  // ─── CHAT MESSAGES ─────────────────────────
  chatMessages: defineTable({
    userId: v.id("users"),
    conversationId: v.optional(v.id("chatConversations")),
    role: v.union(v.literal("user"), v.literal("assistant")),
    content: v.string(),
    fileId: v.optional(v.id("_storage")),
    fileName: v.optional(v.string()),
    toolSteps: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_user", ["userId", "createdAt"])
    .index("by_conversation", ["conversationId", "createdAt"]),

  // ─── SCHEDULE BLOCKS (Calendar Planner) ───
  scheduleBlocks: defineTable({
    userId: v.id("users"),
    date: v.string(),
    startTime: v.number(),
    endTime: v.number(),
    type: v.union(v.literal("brief_task"), v.literal("personal")),
    taskId: v.optional(v.id("tasks")),
    briefId: v.optional(v.id("briefs")),
    title: v.string(),
    description: v.optional(v.string()),
    color: v.optional(v.string()),
    completed: v.optional(v.boolean()),
    createdBy: v.optional(v.id("users")),
    createdAt: v.number(),
  })
    .index("by_user_date", ["userId", "date"])
    .index("by_task", ["taskId"])
    .index("by_date", ["date"]),

  // ─── DAILY NOTES (Calendar Planner) ───────
  dailyNotes: defineTable({
    userId: v.id("users"),
    date: v.string(),
    content: v.string(),
    updatedAt: v.number(),
  })
    .index("by_user_date", ["userId", "date"]),

  // ─── COMMENT READ RECEIPTS ────────────────
  commentReadReceipts: defineTable({
    userId: v.id("users"),
    briefId: v.id("briefs"),
    lastReadAt: v.number(),
  })
    .index("by_user_brief", ["userId", "briefId"])
    .index("by_user", ["userId"]),

  // ─── COMMENT REACTIONS ────────────────────
  commentReactions: defineTable({
    commentId: v.id("comments"),
    userId: v.id("users"),
    emoji: v.string(),
  })
    .index("by_comment", ["commentId"])
    .index("by_user_comment", ["userId", "commentId"]),

  // ─── TYPING INDICATORS ────────────────────
  typingIndicators: defineTable({
    userId: v.id("users"),
    briefId: v.id("briefs"),
    lastTypedAt: v.number(),
  })
    .index("by_brief", ["briefId"])
    .index("by_user_brief", ["userId", "briefId"]),

  // ─── DIRECT MESSAGES ────────────────────
  directMessages: defineTable({
    senderId: v.id("users"),
    recipientId: v.id("users"),
    content: v.string(),
    readAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_participants", ["senderId", "recipientId", "createdAt"])
    .index("by_recipient", ["recipientId", "createdAt"])
    .index("by_sender_recipient", ["senderId", "recipientId"])
    .index("by_recipient_read", ["recipientId", "readAt"]),

  // ─── BRAND DOCUMENTS ──────────────────
  brandDocuments: defineTable({
    brandId: v.id("brands"),
    fileId: v.id("_storage"),
    fileName: v.string(),
    fileType: v.optional(v.string()),
    visibility: v.union(v.literal("all"), v.literal("admin_only")),
    category: v.optional(v.string()),
    uploadedBy: v.id("users"),
    createdAt: v.number(),
  })
    .index("by_brand", ["brandId"])
    .index("by_brand_visibility", ["brandId", "visibility"]),

  // ─── BRAND CREDENTIALS ────────────────
  brandCredentials: defineTable({
    brandId: v.id("brands"),
    platform: v.string(),
    label: v.optional(v.string()),
    username: v.optional(v.string()),
    password: v.optional(v.string()),
    url: v.optional(v.string()),
    notes: v.optional(v.string()),
    createdBy: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_brand", ["brandId"]),

  // ─── BRAND IMPORTANT LINKS ─────────────
  brandLinks: defineTable({
    brandId: v.id("brands"),
    url: v.string(),
    label: v.string(),
    description: v.optional(v.string()),
    createdBy: v.id("users"),
    createdAt: v.number(),
  }).index("by_brand", ["brandId"]),

  // ─── CONTENT CALENDAR BREAK DAYS ──────────────
  contentCalendarBreakDays: defineTable({
    briefId: v.id("briefs"),
    date: v.string(), // "YYYY-MM-DD"
    createdBy: v.id("users"),
    createdAt: v.number(),
  })
    .index("by_brief", ["briefId"])
    .index("by_brief_date", ["briefId", "date"]),

  // ─── CONTENT CALENDAR SHEETS (month tabs) ───
  contentCalendarSheets: defineTable({
    briefId: v.id("briefs"),
    month: v.string(),
    label: v.optional(v.string()),
    sortOrder: v.number(),
    createdBy: v.id("users"),
    createdAt: v.number(),
  })
    .index("by_brief", ["briefId"]),

  // ─── MEETING MINUTES (MOM) ──────────────
  meetingMinutes: defineTable({
    brandId: v.id("brands"),
    title: v.string(),
    meetingDate: v.number(),
    startTime: v.optional(v.string()),   // e.g. "10:00"
    endTime: v.optional(v.string()),     // e.g. "11:30"
    attendees: v.optional(v.array(v.string())),
    content: v.string(),
    transcriptFileId: v.optional(v.id("_storage")),
    transcriptFileName: v.optional(v.string()),
    createdBy: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_brand", ["brandId"])
    .index("by_brand_date", ["brandId", "meetingDate"])
    .index("by_creator", ["createdBy"]),

  // ─── JSR LINKS ────────────────────────
  jsrLinks: defineTable({
    brandId: v.id("brands"),
    token: v.string(),
    createdBy: v.id("users"),
    createdAt: v.number(),
    isActive: v.boolean(),
    label: v.optional(v.string()),
    /** Sections hidden from the client-facing JSR page */
    hiddenSections: v.optional(v.array(v.string())),
    /** Which month to show on the client calendar (YYYY-MM format). Empty/unset = all months. */
    calendarMonth: v.optional(v.string()),
    /** "jsr" (full status report, default) or "intake" (client task-request page). */
    linkType: v.optional(v.union(v.literal("jsr"), v.literal("intake"))),
  })
    .index("by_token", ["token"])
    .index("by_brand", ["brandId"]),

  // ─── JSR CLIENT TASKS ─────────────────
  jsrClientTasks: defineTable({
    brandId: v.id("brands"),
    /** Set for legacy intake-link submissions; portal submissions use portalId instead. */
    jsrLinkId: v.optional(v.id("jsrLinks")),
    /** Set when submitted through the authenticated client portal. */
    portalId: v.optional(v.id("clientPortals")),
    /** Real identity of the portal client who submitted the request. */
    submittedByClientId: v.optional(v.id("users")),
    title: v.string(),
    description: v.optional(v.string()),
    proposedDeadline: v.optional(v.number()),
    finalDeadline: v.optional(v.number()),
    cumulativeDeadline: v.optional(v.number()),
    status: v.union(
      v.literal("pending_review"),
      v.literal("on_hold"),
      v.literal("accepted"),
      v.literal("in_progress"),
      v.literal("completed"),
      v.literal("declined")
    ),
    /** Where the request was routed when accepted. */
    acceptedDestination: v.optional(
      v.union(
        v.literal("campaign_brief"),
        v.literal("individual_task"),
        v.literal("calendar")
      )
    ),
    heldAt: v.optional(v.number()),
    heldBy: v.optional(v.id("users")),
    internalNotes: v.optional(v.string()),
    clientName: v.optional(v.string()),
    /** Client-supplied references: uploaded files (fileKey) or external links (url). */
    references: v.optional(
      v.array(
        v.object({
          kind: v.union(
            v.literal("image"),
            v.literal("document"),
            v.literal("video"),
            v.literal("link")
          ),
          name: v.optional(v.string()),
          url: v.optional(v.string()),
          fileKey: v.optional(v.string()),
          contentType: v.optional(v.string()),
        })
      )
    ),
    linkedTaskId: v.optional(v.id("tasks")),
    linkedBriefId: v.optional(v.id("briefs")),
    /** The user the accepted task has been assigned to (via Client Requests). */
    assignedTo: v.optional(v.id("users")),
    /** Snapshot of the linked task's status that the CLIENT sees. Internal
     *  status changes stay invisible on the portal until an admin publishes
     *  them (jsr.publishClientTaskStatus copies live status into this).
     *  Unset = legacy row → portal falls back to live status. */
    publishedTaskStatus: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_brand", ["brandId"])
    .index("by_jsr_link", ["jsrLinkId"])
    .index("by_status", ["status"]),

  // ─── JSR MESSAGES (brand manager <-> client) ──
  jsrMessages: defineTable({
    brandId: v.id("brands"),
    /** Set for legacy JSR-link threads; portal messages set portalId instead. */
    jsrLinkId: v.optional(v.id("jsrLinks")),
    /** Set when sent through the authenticated client portal. */
    portalId: v.optional(v.id("clientPortals")),
    senderType: v.union(v.literal("client"), v.literal("manager")),
    senderName: v.optional(v.string()),
    senderId: v.optional(v.id("users")),
    content: v.string(),
    createdAt: v.number(),
  })
    .index("by_brand", ["brandId"])
    .index("by_jsr_link", ["jsrLinkId"]),

  // ─── DELIVERABLE HANDOFFS (cross-team pipeline) ──
  deliverableHandoffs: defineTable({
    sourceDeliverableId: v.id("deliverables"),
    sourceTaskId: v.id("tasks"),
    sourceBriefId: v.id("briefs"),
    targetTaskId: v.id("tasks"),
    targetBriefId: v.id("briefs"),
    targetTeamId: v.id("teams"),
    handedOffBy: v.id("users"),
    handedOffAt: v.number(),
    note: v.optional(v.string()),
  })
    .index("by_source_deliverable", ["sourceDeliverableId"])
    .index("by_target_task", ["targetTaskId"])
    .index("by_source_task", ["sourceTaskId"]),

  // ─── SUGGESTIONS (Suggestion Box on Profile) ──
  suggestions: defineTable({
    userId: v.id("users"),
    title: v.optional(v.string()),
    content: v.string(),
    status: v.union(
      v.literal("new"),
      v.literal("reviewing"),
      v.literal("planned"),
      v.literal("done"),
      v.literal("declined")
    ),
    adminNote: v.optional(v.string()),
    // One screenshot or PDF, in Convex storage.
    fileId: v.optional(v.id("_storage")),
    fileName: v.optional(v.string()),
    reviewedBy: v.optional(v.id("users")),
    reviewedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_user_created", ["userId", "createdAt"])
    .index("by_createdAt", ["createdAt"])
    .index("by_status", ["status"]),

  // ─── JSR REMARKS (client comments on deliverables or tasks) ──
  jsrRemarks: defineTable({
    /** Set for deliverable-level threads; task-level threads set taskId instead. */
    deliverableId: v.optional(v.id("deliverables")),
    /** Set for task-level comment threads (portal). */
    taskId: v.optional(v.id("tasks")),
    /** Set for Client Deck item comment threads (portal). */
    deckItemId: v.optional(v.id("clientDeckItems")),
    brandId: v.id("brands"),
    senderType: v.union(v.literal("client"), v.literal("manager")),
    senderName: v.optional(v.string()),
    senderId: v.optional(v.id("users")),
    content: v.string(),
    createdAt: v.number(),
  })
    .index("by_deliverable", ["deliverableId"])
    .index("by_task", ["taskId"])
    .index("by_deck_item", ["deckItemId"])
    .index("by_brand", ["brandId"]),

  // ─── CLIENT PORTALS (one active authenticated portal link per brand) ──
  clientPortals: defineTable({
    brandId: v.id("brands"),
    token: v.string(),
    isActive: v.boolean(),
    /** Portal tabs hidden from clients: "calendar" | "deck" | "new-task" | "monthly-log" | "pending-client" | "pending-agency" | "feedback" */
    hiddenTabs: v.optional(v.array(v.string())),
    /** Restrict Content Calendar to one month ("YYYY-MM"); unset = all months. */
    calendarMonth: v.optional(v.string()),
    /** Months ("YYYY-MM") the client may see on the Content Calendar.
     *  Unset = every month; empty array = none. */
    visibleCalendarMonths: v.optional(v.array(v.string())),
    createdBy: v.id("users"),
    createdAt: v.number(),
    deactivatedAt: v.optional(v.number()),
  })
    .index("by_token", ["token"])
    .index("by_brand", ["brandId"])
    .index("by_brand_active", ["brandId", "isActive"]),

  // ─── CLIENT DECK ITEMS (shared links/files, optional client approval) ──
  clientDeckItems: defineTable({
    brandId: v.id("brands"),
    title: v.string(),
    /** External link. Client-uploaded files use fileKey instead. */
    url: v.optional(v.string()),
    /** R2 file key for client-uploaded documents (served via /api/r2-file). */
    fileKey: v.optional(v.string()),
    fileName: v.optional(v.string()),
    /** Set when a portal client added this item. */
    addedByClientId: v.optional(v.id("users")),
    description: v.optional(v.string()),
    /** "deck" | "gantt" | "doc" | freeform */
    category: v.optional(v.string()),
    requiresApproval: v.boolean(),
    approvalStatus: v.optional(
      v.union(
        v.literal("pending_client"),
        v.literal("client_approved"),
        v.literal("client_changes_requested")
      )
    ),
    approvalNote: v.optional(v.string()),
    reviewedByClientId: v.optional(v.id("users")),
    reviewedAt: v.optional(v.number()),
    isVisible: v.boolean(),
    sortOrder: v.optional(v.number()),
    createdBy: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_brand", ["brandId"]),

  // ─── CLIENT ACTIVITY (portal "who did what" audit trail) ──
  clientActivity: defineTable({
    brandId: v.id("brands"),
    clientUserId: v.id("users"),
    /** "login" | "view_tab" | "approve_deliverable" | "request_changes" | "deny_deliverable" |
     *  "add_remark" | "submit_request" | "approve_deck" | "request_deck_changes" | "submit_feedback" */
    action: v.string(),
    /** JSON payload: tab name, note excerpt, titles */
    details: v.optional(v.string()),
    taskId: v.optional(v.id("tasks")),
    deliverableId: v.optional(v.id("deliverables")),
    deckItemId: v.optional(v.id("clientDeckItems")),
    clientTaskId: v.optional(v.id("jsrClientTasks")),
    createdAt: v.number(),
  })
    .index("by_brand_time", ["brandId", "createdAt"])
    .index("by_user", ["clientUserId"]),

  // ─── CLIENT FEEDBACK (portal Feedback Log entries) ──
  clientFeedback: defineTable({
    brandId: v.id("brands"),
    clientUserId: v.id("users"),
    content: v.string(),
    taskId: v.optional(v.id("tasks")),
    createdAt: v.number(),
  }).index("by_brand", ["brandId"]),

  // ─── PERSONAL NOTES (private notepad / task manager) ──
  // Strictly private: only the author (an admin/super-admin) can ever read/write.
  personalNotes: defineTable({
    userId: v.id("users"),
    title: v.string(),
    content: v.string(),
    date: v.string(), // "YYYY-MM-DD" — day-wise bucket
    brandId: v.optional(v.id("brands")), // brand-wise (optional)
    tags: v.optional(v.array(v.string())),
    color: v.optional(v.string()),
    pinned: v.optional(v.boolean()),
    checklist: v.optional(
      v.array(v.object({ text: v.string(), done: v.boolean() }))
    ),
    remindAt: v.optional(v.number()), // "revisit later" timestamp
    reminderSentAt: v.optional(v.number()), // dedupe guard for note_reminder
    archived: v.optional(v.boolean()),
    convertedTo: v.optional(
      v.object({
        kind: v.union(
          v.literal("task"),
          v.literal("calendar"),
          v.literal("brief"),
          v.literal("mom"),
          v.literal("meeting")
        ),
        refId: v.string(),
        at: v.number(),
      })
    ),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_user_date", ["userId", "date"])
    .index("by_user_brand", ["userId", "brandId"])
    .index("by_user_remind", ["userId", "remindAt"]),

  // ─── MANAGER WORKLOG (brand-wise daily self-log, supervised) ──
  // Self-authored by a brand/account manager; readable by their team lead
  // (teams.leadId) and super-admins.
  managerWorklog: defineTable({
    userId: v.id("users"),
    brandId: v.id("brands"),
    date: v.string(), // "YYYY-MM-DD"
    content: v.string(),
    hoursSpent: v.optional(v.number()),
    taskRefs: v.optional(v.array(v.id("tasks"))),
    /** Whether the manager has checked this worklog item off as done. */
    done: v.optional(v.boolean()),
    /** Set when a plain line item was explicitly converted to a self task
     *  (convertEntryToTask). Legacy rows have it from the old auto-create. */
    linkedTaskId: v.optional(v.id("tasks")),
    /** Days this unticked line item has rolled forward to the next day.
     *  Only used for plain (non-task) items; task-backed items track
     *  carry-over on the task itself. */
    carriedOverDays: v.optional(v.number()),
    /** Deadline picked by the manager when adding the worklog item. The
     *  mirror task uses this as its deadline; if it's not completed by
     *  end-of-day, a daily cron rolls it forward and increments
     *  carryOverDays on the task. */
    deadline: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_user_date", ["userId", "date"])
    .index("by_user_brand", ["userId", "brandId"])
    .index("by_brand_date", ["brandId", "date"]),

  // ─── TASK OVERSIGHT TAG (silent, super-admin-only) ──
  // One row per created task; powers the oversight board + daily digest.
  taskOversight: defineTable({
    taskId: v.id("tasks"),
    briefId: v.id("briefs"),
    brandId: v.optional(v.id("brands")),
    assigneeId: v.id("users"),
    assignedBy: v.id("users"),
    source: v.union(
      v.literal("individual_task"),
      v.literal("master_brief"),
      v.literal("content_calendar"),
      v.literal("sub_task"),
      v.literal("employee_task")
    ),
    createdAt: v.number(),
    digestedAt: v.optional(v.number()),
  })
    .index("by_digested", ["digestedAt"])
    .index("by_task", ["taskId"])
    .index("by_created", ["createdAt"]),

  // ─── FINANCE (super-admin only) ────────────────
  // Agency identity + document numbering. Singleton — first row wins.
  agencyProfile: defineTable({
    name: v.string(),
    addressLines: v.array(v.string()),
    gstin: v.optional(v.string()),
    email: v.optional(v.string()),
    phone: v.optional(v.string()),
    bankName: v.optional(v.string()),
    accountName: v.optional(v.string()),
    accountNumber: v.optional(v.string()),
    ifsc: v.optional(v.string()),
    upiId: v.optional(v.string()),
    logoId: v.optional(v.id("_storage")),
    invoicePrefix: v.string(),
    nextInvoiceNumber: v.number(),
    quotePrefix: v.string(),
    nextQuoteNumber: v.number(),
    defaultGstPercent: v.number(),
    termsNote: v.optional(v.string()),
    updatedBy: v.id("users"),
    updatedAt: v.number(),
  }),

  // One quotation per project pitched to a brand (ongoing clients get many).
  quotations: defineTable({
    brandId: v.id("brands"),
    projectName: v.string(),
    quoteNumber: v.string(),
    status: v.union(
      v.literal("draft"),
      v.literal("sent"),
      v.literal("approved"),
      v.literal("rejected"),
      v.literal("invoiced")
    ),
    lineItems: v.array(
      v.object({
        description: v.string(),
        qty: v.number(),
        rate: v.number(),
        amount: v.number(),
      })
    ),
    gstPercent: v.number(),
    subtotal: v.number(),
    taxAmount: v.number(),
    total: v.number(),
    notes: v.optional(v.string()),
    validUntil: v.optional(v.number()),
    sentAt: v.optional(v.number()),
    approvedAt: v.optional(v.number()),
    rejectedAt: v.optional(v.number()),
    invoiceId: v.optional(v.id("invoices")),
    /** Set when this quotation was cloned from another via "Revise". */
    revisionOf: v.optional(v.id("quotations")),
    createdBy: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_brand", ["brandId"])
    .index("by_status", ["status"]),

  // Generated in-app (line items + GST) or tracked external (PDF attach).
  // "overdue" is DERIVED at read time from dueDate — never stored.
  invoices: defineTable({
    brandId: v.id("brands"),
    quotationId: v.optional(v.id("quotations")),
    briefIds: v.optional(v.array(v.id("briefs"))),
    invoiceNumber: v.string(),
    source: v.union(v.literal("generated"), v.literal("external")),
    status: v.union(
      v.literal("draft"),
      v.literal("unpaid"),
      v.literal("partially_paid"),
      v.literal("paid")
    ),
    lineItems: v.optional(
      v.array(
        v.object({
          description: v.string(),
          qty: v.number(),
          rate: v.number(),
          amount: v.number(),
        })
      )
    ),
    gstPercent: v.optional(v.number()),
    subtotal: v.optional(v.number()),
    taxAmount: v.optional(v.number()),
    total: v.number(),
    /** Denormalized sum of invoicePayments — recomputed on every change. */
    amountPaid: v.number(),
    issueDate: v.number(),
    dueDate: v.optional(v.number()),
    pdfStorageId: v.optional(v.id("_storage")),
    notes: v.optional(v.string()),
    createdBy: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_brand", ["brandId"])
    .index("by_status", ["status"])
    .index("by_quotation", ["quotationId"]),

  invoicePayments: defineTable({
    invoiceId: v.id("invoices"),
    amount: v.number(),
    paidOn: v.number(),
    method: v.optional(v.string()),
    reference: v.optional(v.string()),
    note: v.optional(v.string()),
    recordedBy: v.id("users"),
    createdAt: v.number(),
  }).index("by_invoice", ["invoiceId"]),

  // ─── RECRUITMENT ───────────────────────────────
  // Imported from the cultform MySQL app (u601050392_cf_jobdata). Rows keep
  // their original MySQL primary key as `sourceId` and reference each other by
  // it rather than by Convex Id — that's what lets the import run as flat
  // JSONL, and what lets the public form later dual-write into both systems
  // and still be reconcilable.
  recruitJobs: defineTable({
    sourceId: v.number(),
    name: v.string(),
    description: v.string(),
    formUrl: v.string(),
    /** Set when this is a sub-position; candidates file under the parent. */
    parentSourceId: v.optional(v.union(v.number(), v.null())),
    /** Closed roles drop off the website's application form. Missing = open. */
    status: v.optional(v.union(v.literal("open"), v.literal("closed"))),
    createdAt: v.number(),
    /** Last day to apply (YYYY-MM-DD, India). The role closes itself after it. */
    closesOn: v.optional(v.string()),
    /** Who shortlisted people go to, and who the hiring round is for. */
    hrOwner: v.optional(v.id("users")),
    hiringManager: v.optional(v.id("users")),
    /** Which pipeline its people go through: "standard" or a recruitPipelines id.
     *  Missing = the role above it's, or the standard one. */
    pipeline: v.optional(v.string()),
    /** The teams its people join. Missing = the role above it's. With several, each
     *  person joins one: HR picks, or with `divide` whichever has had fewest. */
    teams: v.optional(v.array(v.id("teams"))),
    divide: v.optional(v.boolean()),
    /** Removed positions keep their row: their ID is never given out again, the
     *  past still has a name, and they can be restored. */
    removedAt: v.optional(v.number()),
    removedBy: v.optional(v.id("users")),
  }).index("by_source", ["sourceId"]),

  /** Hiring pipelines (lib/hirePipeline.ts), picked by positions and hiring rounds. */
  recruitPipelines: defineTable({
    name: v.string(),
    /** The one for everyone who has not been given another. At most one row. */
    standard: v.optional(v.literal(true)),
    steps: v.array(
      v.object({
        id: v.string(),
        name: v.string(),
        kind: v.union(
          v.literal("sourcing"),
          v.literal("screening"),
          v.literal("interview"),
          v.literal("assignment"),
          v.literal("review"),
          v.literal("offer"),
          v.literal("joining"),
          v.literal("other")
        ),
        owner: v.optional(v.id("users")),
        days: v.optional(v.number()),
        note: v.optional(v.string()),
        link: v.optional(v.string()),
      })
    ),
    updatedAt: v.number(),
    updatedBy: v.id("users"),
  }),

  recruitCandidates: defineTable({
    sourceId: v.optional(v.number()),
    jobSourceId: v.number(),
    /** The hiring round whose application link they used, if any. */
    roundId: v.optional(v.id("hrRecords")),
    name: v.string(),
    number: v.string(),
    email: v.string(),
    age: v.optional(v.union(v.number(), v.null())),
    experience: v.string(),
    /** Absolute URL — WordPress media, Google Drive, Behance, etc. */
    resume: v.string(),
    portfolioLink: v.string(),
    /** The specific sub-position label chosen; blank on legacy rows. */
    position: v.string(),
    currentCtc: v.string(),
    expectedCtc: v.string(),
    noticePeriod: v.string(),
    status: v.union(
      v.literal("active"),
      v.literal("non_active"),
      v.literal("rejected"),
      v.literal("on_hold"),
      // Added in cultform after the first import.
      v.literal("shortlisted")
    ),
    statusUpdatedAt: v.optional(v.union(v.number(), v.null())),
    /** Where the candidate sits in the funnel. Optional only so the backfill
     *  could run against imported rows; treat a missing stage as "applied". */
    stage: v.optional(
      v.union(
        v.literal("applied"),
        v.literal("screened"),
        v.literal("interview"),
        v.literal("offer"),
        v.literal("hired"),
        v.literal("rejected"),
        v.literal("on_hold")
      )
    ),
    stageUpdatedAt: v.optional(v.number()),
    /** Null for ~1,100 legacy rows imported before the column existed. */
    createdAt: v.optional(v.union(v.number(), v.null())),
  })
    .index("by_job", ["jobSourceId"])
    .index("by_source", ["sourceId"])
    .index("by_email", ["email"])
    .index("by_created", ["createdAt"])
    .index("by_stage_updated", ["stageUpdatedAt"])
    .searchIndex("search_name", { searchField: "name", filterFields: ["jobSourceId"] })
    .index("by_status", ["status"])
    .index("by_stage", ["stage"]),

  recruitTemplates: defineTable({
    sourceId: v.optional(v.number()),
    jobSourceId: v.number(),
    name: v.string(),
    subject: v.string(),
    body: v.string(),
    createdAt: v.number(),
  }).index("by_job", ["jobSourceId"]),

  /** JDs and assignments HR keeps to pick from (recruitBank.ts). Picking one copies it. */
  recruitBank: defineTable({
    kind: v.union(v.literal("jd"), v.literal("assignment")),
    /** Assignments: AB-001 and on, never given out twice. */
    code: v.optional(v.string()),
    title: v.string(),
    text: v.string(),
    link: v.optional(v.string()),
    /** Assignments: the usual number of days to submit. */
    days: v.optional(v.number()),
    createdAt: v.number(),
    /** Deleted ones keep their row, so their ID is not given out again. */
    removedAt: v.optional(v.number()),
  }).index("by_kind", ["kind"]),

  recruitCampaigns: defineTable({
    sourceId: v.optional(v.number()),
    jobSourceId: v.number(),
    name: v.string(),
    startDate: v.number(),
    endDate: v.optional(v.union(v.number(), v.null())),
    createdAt: v.number(),
    source: v.union(v.literal("auto"), v.literal("manual")),
    /** Members, as Convex ids. Campaigns are tens of people, not thousands —
     *  an array beats a join table at this size and keeps the reads to one doc. */
    candidateIds: v.optional(v.array(v.id("recruitCandidates"))),
    /** Free-text note on what this round is for. */
    notes: v.optional(v.string()),
    createdBy: v.optional(v.id("users")),
  }).index("by_job", ["jobSourceId"]),

  recruitEmailLogs: defineTable({
    sourceId: v.optional(v.number()),
    jobSourceId: v.number(),
    jobName: v.string(),
    contactEmail: v.string(),
    contactName: v.string(),
    templateName: v.string(),
    smtpFrom: v.string(),
    status: v.union(v.literal("sent"), v.literal("failed")),
    error: v.string(),
    sentAt: v.number(),
    campaignSourceId: v.optional(v.union(v.number(), v.null())),
  })
    .index("by_job", ["jobSourceId"])
    .index("by_email", ["contactEmail"])
    .index("by_sent", ["sentAt"]),

  /** One timeline per candidate: notes HR writes, and every stage move.
   *  Sent emails live in recruitEmailLogs and get merged in at read time —
   *  duplicating them here would let the two disagree. */
  recruitActivity: defineTable({
    candidateId: v.id("recruitCandidates"),
    /** "move": to another position. */
    kind: v.union(v.literal("note"), v.literal("stage"), v.literal("move")),
    body: v.string(),
    fromStage: v.optional(v.string()),
    toStage: v.optional(v.string()),
    authorId: v.optional(v.id("users")),
    authorName: v.string(),
    createdAt: v.number(),
  }).index("by_candidate", ["candidateId", "createdAt"]),

  // ─── HR TRACKERS ───────────────────────────────
  // Every row of the HR operating system (open positions, pipeline candidates,
  // interviews, assignments, offers, onboarding, interns, campus, HR projects,
  // founder tasks, daily log). What a tracker's `fields` may hold is defined
  // once in convex/lib/hrTrackers.ts and checked on every save.
  // ponytail: one table, joins done in memory. Split a tracker into its own
  // table with indexes if it passes a few thousand rows.
  hrRecords: defineTable({
    tracker: v.string(),
    /** The workbook-style ID, e.g. REQ-26-013 or C-26-157. */
    code: v.string(),
    fields: v.record(v.string(), v.union(v.string(), v.number(), v.null())),
    createdBy: v.optional(v.id("users")),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_tracker", ["tracker", "code"]),

  // ─── HR REQUESTS ───────────────────────────────
  // Staff → HR asks (appraisal, reimbursement, …). HR accepts/declines, moves
  // the status along and attaches documents the requester can then download.
  hrRequests: defineTable({
    userId: v.id("users"),
    category: v.union(
      v.literal("appointment_letter"),
      v.literal("appraisal_letter"),
      v.literal("reimbursement_comp_off"),
      v.literal("attendance_regularization"),
      v.literal("other")
    ),
    subject: v.string(),
    details: v.optional(v.string()),
    status: v.union(
      v.literal("pending"),
      v.literal("accepted"),
      v.literal("in_progress"),
      v.literal("completed"),
      v.literal("declined")
    ),
    /** HR's free-text note on the current status — what the requester sees. */
    statusNote: v.optional(v.string()),
    documents: v.optional(
      v.array(
        v.object({
          fileId: v.id("_storage"),
          fileName: v.string(),
          fileType: v.optional(v.string()),
          uploadedAt: v.number(),
        })
      )
    ),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_status", ["status"]),

  // ─── ECHO MEETINGS ────────────────────
  // Notes pushed in by Echo, the meeting note-taker (convex/echo.ts): one row
  // per recorded meeting, owned by whoever recorded it.
  echoMeetings: defineTable({
    ownerId: v.id("users"),
    /** Echo's id for the recording; a re-run of the notes updates the same row. */
    sessionId: v.string(),
    title: v.string(),
    startedAt: v.number(),
    durationMs: v.number(),
    meetingUrl: v.optional(v.string()),
    attendees: v.array(
      v.object({ name: v.string(), email: v.optional(v.string()) })
    ),
    /** Names read off the meeting window, for people who were not on the invite. */
    seenNames: v.array(v.string()),
    summary: v.array(v.string()),
    actionItems: v.array(
      v.object({
        task: v.string(),
        ownerName: v.optional(v.string()),
        ownerEmail: v.optional(v.string()),
        dueDate: v.optional(v.string()),
        dueText: v.optional(v.string()),
        timestamp: v.optional(v.string()),
      })
    ),
    decisions: v.array(
      v.object({
        text: v.string(),
        by: v.optional(v.string()),
        timestamp: v.optional(v.string()),
      })
    ),
    openQuestions: v.array(v.string()),
    nextMeeting: v.optional(v.string()),
    /** Old rows only: new and re-run meetings keep it in echoTranscripts (echo.moveTranscripts moves the rest). */
    transcript: v.optional(v.string()),
    /** Echo has an MP3 of the call (played through a signed link, see echo.recordingUrl). */
    hasRecording: v.optional(v.boolean()),
    /** The brand this meeting is filed under: worked out from who was in it, or picked by its owner. */
    brandId: v.optional(v.id("brands")),
    brandSource: v.optional(v.union(v.literal("auto"), v.literal("manual"))),
    /** The copy of the notes in that brand's Meeting Minutes. */
    momId: v.optional(v.id("meetingMinutes")),
    /** Set when this recording carries on from another (its recorder left before the call ended). */
    continuesSessionId: v.optional(v.string()),
    /** The recruitment position (recruitJobs.sourceId) its recorder filed it under, if any:
     *  HR and the people hiring for that position can then read it under Recruitment. */
    recruitJobSourceId: v.optional(v.number()),
    /** The candidate (a Candidates row) it was found to be with (lib/echoFiling.ts linkCandidate). */
    recruitCandidateId: v.optional(v.id("hrRecords")),
    /** The last time its owner emailed the notes to the people in it (echo.emailNotes), and to how many. */
    notesEmailed: v.optional(v.object({ at: v.number(), count: v.number() })),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_owner_time", ["ownerId", "startedAt"])
    .index("by_session", ["sessionId"])
    .index("by_recruit_job", ["recruitJobSourceId", "startedAt"]),

  // A meeting's transcript, kept off echoMeetings so listing meetings stays light.
  echoTranscripts: defineTable({
    meetingId: v.id("echoMeetings"),
    transcript: v.string(),
  }).index("by_meeting", ["meetingId"]),

  // People from outside the company seen in meetings, and the brand they belong
  // to. Once someone is known here, a meeting they are in files itself.
  echoPeople: defineTable({
    name: v.string(),
    /** Lower-cased name: Meet shows names, not emails, so this is the usual match. */
    nameKey: v.string(),
    email: v.optional(v.string()),
    domain: v.optional(v.string()),
    brandId: v.optional(v.id("brands")),
    updatedAt: v.number(),
  })
    .index("by_name", ["nameKey"])
    .index("by_email", ["email"])
    .index("by_domain", ["domain"]),

  // Teammates who were in a meeting someone else's Echo recorded: one recording
  // per call, and everyone whose Echo was in it sees the same notes.
  echoMeetingViewers: defineTable({
    meetingId: v.id("echoMeetings"),
    userId: v.id("users"),
  })
    .index("by_user", ["userId"])
    .index("by_meeting_user", ["meetingId", "userId"]),

  // An action item from a meeting, offered to the staff member it was given to.
  // Accepting turns it into a real task; nothing becomes a task on its own.
  echoActionItems: defineTable({
    meetingId: v.id("echoMeetings"),
    assigneeId: v.id("users"),
    task: v.string(),
    dueDate: v.optional(v.string()),
    status: v.union(
      v.literal("suggested"),
      v.literal("accepted"),
      v.literal("dismissed")
    ),
    /** The task it became (echo.actionItemToTask), for its assignee or someone they gave it to. */
    taskId: v.optional(v.id("tasks")),
    createdAt: v.number(),
  })
    .index("by_assignee_status", ["assigneeId", "status"])
    .index("by_meeting", ["meetingId"]),

  // A person's connected Google Calendar (read-only), used to fill in who was
  // invited to a meeting. The refresh token is stored encrypted.
  echoCalendars: defineTable({
    userId: v.id("users"),
    googleEmail: v.string(),
    refreshTokenEnc: v.string(),
    /** What Google granted, space separated. Older rows have none: read only (lib/google.ts canWriteCalendar). */
    scope: v.optional(v.string()),
    connectedAt: v.number(),
    /** Google's sync token: where convex/calendarInvites.ts last stopped reading changes. */
    syncToken: v.optional(v.string()),
  }).index("by_user", ["userId"]),
  /** An outside meeting invite already told to its person (convex/calendarInvites.ts). Only the Google event id. */
  calendarInvites: defineTable({
    userId: v.id("users"),
    eventId: v.string(),
  }).index("by_user_event", ["userId", "eventId"]),

  // ─── INTERVIEW BOOKING (convex/booking.ts) ─────
  /** When someone takes interviews: weekly free times in India time, cut into slots of `minutes`. */
  interviewSlots: defineTable({
    userId: v.id("users"),
    windows: v.array(v.object({ day: v.number(), start: v.string(), end: v.string() })),
    minutes: v.number(),
    updatedAt: v.number(),
  }).index("by_user", ["userId"]),
  /** A link a candidate books their interview from. The random token is the only way in. */
  bookingInvites: defineTable({
    token: v.string(),
    candidateId: v.id("hrRecords"),
    interviewerId: v.id("users"),
    round: v.string(),
    createdBy: v.id("users"),
    createdAt: v.number(),
    expiresAt: v.number(),
    /** Once booked: the interview row, its start and length, and its Google Calendar event. */
    interviewId: v.optional(v.id("hrRecords")),
    start: v.optional(v.number()),
    minutes: v.optional(v.number()),
    eventId: v.optional(v.string()),
    /** Times the candidate changed the booked time, and when they last did (lib/slots.ts changeRefused). The first booking is not a change. */
    changes: v.optional(v.number()),
    changedAt: v.optional(v.number()),
    /** Times HR moved the booked time by hand (booking._handEdit). Kept apart from `changes`: they do not use up the candidate's own. */
    moves: v.optional(v.number()),
  })
    .index("by_token", ["token"])
    .index("by_candidate", ["candidateId"])
    .index("by_interviewer", ["interviewerId"])
    .index("by_interview", ["interviewId"]),

  // ─── OUR OWN MEETINGS (convex/meet.ts) ─────
  /** A meeting held on our own video server. `code` is its link (/meet/<code>) and its room on the server. */
  meetRooms: defineTable({
    code: v.string(),
    title: v.string(),
    hostId: v.id("users"),
    brandId: v.optional(v.id("brands")),
    startsAt: v.number(),
    minutes: v.number(),
    /** Team members invited. Any signed-in staff member with the link walks in; these see it on their calendar. */
    staffIds: v.array(v.id("users")),
    /** Outside people invited, for the calendar and the notes. */
    guests: v.array(v.object({ name: v.string(), email: v.optional(v.string()) })),
    /** Outside people wait until someone on the team lets them in. */
    lobby: v.boolean(),
    status: v.union(v.literal("planned"), v.literal("live"), v.literal("ended"), v.literal("cancelled")),
    startedAt: v.optional(v.number()),
    endedAt: v.optional(v.number()),
    /** Echo is taking notes: the host's browser is recording the call's sound. */
    recording: v.optional(v.boolean()),
    notes: v.optional(v.union(v.literal("writing"), v.literal("ready"), v.literal("failed"))),
    notesError: v.optional(v.string()),
    echoMeetingId: v.optional(v.id("echoMeetings")),
    /** The team members who actually came in. */
    joined: v.optional(v.array(v.id("users"))),
    /** The host's choice when ending: guests who were let in may read the transcript and what Echo heard. */
    shareNotes: v.optional(v.boolean()),
    /** How many of the notes' action items the team typed (they come first). Those are the team's own and never shown to guests. */
    typedPoints: v.optional(v.number()),
  })
    .index("by_code", ["code"])
    .index("by_start", ["startsAt"]),
  /** Someone from outside asking to come in. `key` is theirs alone and is what gets them a seat once let in. */
  meetKnocks: defineTable({
    roomId: v.id("meetRooms"),
    key: v.string(),
    name: v.string(),
    status: v.union(v.literal("waiting"), v.literal("admitted"), v.literal("denied")),
    at: v.number(),
    /** They said they are from the brand and asked for a portal login: asked once. */
    askedPortal: v.optional(v.boolean()),
  })
    .index("by_room", ["roomId", "status"])
    .index("by_key", ["key"]),
  /** The call's sound, a few minutes a piece, until the notes are written from it. */
  meetAudio: defineTable({
    roomId: v.id("meetRooms"),
    seq: v.number(),
    storageId: v.id("_storage"),
    /** When this piece began, and who was speaking when ("0:12 Asha" a line), to name the voices. */
    startedAt: v.number(),
    speakers: v.string(),
    text: v.optional(v.string()),
  }).index("by_room", ["roomId", "seq"]),
  /** An action point the team typed during the call. It goes into the notes with the ones Echo hears. */
  meetPoints: defineTable({
    roomId: v.id("meetRooms"),
    text: v.string(),
    ownerName: v.optional(v.string()),
    byId: v.id("users"),
    at: v.number(),
  }).index("by_room", ["roomId"]),

  // ─── HRMS ─────────────────────────────────────
  /** The HR side of a person: one row per staff account. Work access stays on
   *  `users`; HR facts live here, so they never ride along with a user record
   *  sent to the browser. Who someone is in HRMS is worked out, not stored
   *  (lib/hrmsRole). The row is made when HRMS is first opened (hrms.enter). */
  employees: defineTable({
    userId: v.id("users"),
    /** Reports to. Leave and other approvals go up this line. */
    managerId: v.optional(v.id("employees")),
    // All optional: a row starts as just the account. Missing status reads as
    // active, missing joiningDate as the day the row was made (lib/hrms joiningDateOf).
    shiftId: v.optional(v.id("hrShifts")),
    timezone: v.optional(v.string()), // IANA, e.g. "Asia/Kolkata"
    workMode: v.optional(workModeValidator),
    departmentId: v.optional(v.id("hrDepartments")),
    status: v.optional(employeeStatusValidator),
    joiningDate: v.optional(v.string()), // YYYY-MM-DD
    exitDate: v.optional(v.string()), // the last working day
    employmentType: v.optional(employmentTypeValidator),
    // The profile. Name, email, designation and photo stay on `users`.
    employeeCode: v.optional(v.string()),
    phone: v.optional(v.string()),
    dateOfBirth: v.optional(v.string()),
    gender: v.optional(v.string()),
    workLocation: v.optional(v.string()),
    address: v.optional(v.string()),
    emergencyContactName: v.optional(v.string()),
    emergencyContactPhone: v.optional(v.string()),
    bankName: v.optional(v.string()),
    bankAccountNumber: v.optional(v.string()),
    ifscCode: v.optional(v.string()),
    panNumber: v.optional(v.string()),
    probationEndDate: v.optional(v.string()), // YYYY-MM-DD
    noticePeriodDays: v.optional(v.number()),
    exitReason: v.optional(v.string()),
    internshipStart: v.optional(v.string()), // YYYY-MM-DD
    internshipEnd: v.optional(v.string()), // YYYY-MM-DD
    /** When they agreed to their location being kept at check-in and check-out (hrAttendance.agreeLocation). */
    locationConsentAt: v.optional(v.number()),
  })
    .index("by_user", ["userId"])
    .index("by_manager", ["managerId"])
    .index("by_employee_code", ["employeeCode"]),
  /** Who changed what in HRMS (lib/hrms logAudit). Same shape as the HRMS app's auditLog. */
  hrAuditLog: defineTable({
    actorId: v.optional(v.id("employees")),
    actorName: v.string(),
    action: v.string(), // "employee.manager", later "leave.approve", "salary.set" …
    entityTable: v.string(),
    entityId: v.string(),
    employeeId: v.optional(v.id("employees")),
    summary: v.string(),
    before: v.optional(v.any()),
    after: v.optional(v.any()),
    createdAt: v.number(),
  }),

  // Attendance, leave and shifts, brought across from the HRMS app with an
  // `hr` prefix. Same fields and indexes as there.
  hrDepartments: defineTable({
    name: v.string(),
    code: v.string(),
    description: v.optional(v.string()),
    headId: v.optional(v.id("employees")),
  }).index("by_code", ["code"]),

  // Profiles, documents, checklists and announcements, brought across the
  // same way. Documents are employee documents only: no candidates, no letter
  // templates.
  hrAnnouncements: defineTable({
    title: v.string(),
    body: v.string(),
    authorId: v.id("employees"),
    pinned: v.boolean(),
    departmentId: v.optional(v.id("hrDepartments")), // undefined = company wide
    publishedAt: v.number(),
  }).index("by_publishedAt", ["publishedAt"]),

  /**
   * Self-service edits that need HR's eyes before they land: address, bank,
   * emergency contact. `patch` holds only the changed employee fields.
   */
  hrChangeRequests: defineTable({
    employeeId: v.id("employees"),
    patch: v.any(),
    /**
     * Snapshot of the employee's previous values for the patched fields,
     * captured at approval so `undoDecision` can put them back.
     */
    before: v.optional(v.any()),
    reason: v.optional(v.string()),
    status: v.union(
      v.literal("pending"),
      v.literal("approved"),
      v.literal("rejected"),
      v.literal("cancelled"),
    ),
    decidedBy: v.optional(v.id("employees")),
    decidedAt: v.optional(v.number()),
    decisionNote: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_employee", ["employeeId", "createdAt"])
    .index("by_status", ["status"]),

  /** A stored file attached to a person. */
  hrDocuments: defineTable({
    employeeId: v.id("employees"),
    storageId: v.id("_storage"),
    name: v.string(),
    kind: documentKindValidator,
    mimeType: v.string(),
    size: v.number(),
    note: v.optional(v.string()),
    expiresOn: v.optional(v.string()), // YYYY-MM-DD, for ID documents
    uploadedBy: v.id("employees"),
    createdAt: v.number(),
    /** Last time an expiry reminder went out, so the job nags weekly, not daily. */
    lastNotifiedAt: v.optional(v.number()),
  })
    .index("by_employee", ["employeeId", "createdAt"])
    .index("by_expiry", ["expiresOn"])
    .index("by_storage", ["storageId"]),

  hrChecklistTemplates: defineTable({
    name: v.string(),
    kind: checklistKindValidator,
    departmentId: v.optional(v.id("hrDepartments")),
    items: v.array(
      v.object({
        title: v.string(),
        description: v.optional(v.string()),
        owner: checklistOwnerValidator,
        dueOffsetDays: v.number(), // relative to joining / exit date
      }),
    ),
    active: v.boolean(),
    updatedAt: v.number(),
  }).index("by_kind", ["kind"]),

  hrChecklists: defineTable({
    employeeId: v.id("employees"),
    templateId: v.optional(v.id("hrChecklistTemplates")),
    kind: checklistKindValidator,
    name: v.string(),
    anchorDate: v.string(), // joining or exit date the offsets hang off
    status: v.union(v.literal("open"), v.literal("done")),
    createdBy: v.optional(v.id("employees")),
    createdAt: v.number(),
    completedAt: v.optional(v.number()),
  })
    .index("by_employee", ["employeeId"])
    .index("by_status", ["status"]),

  hrChecklistItems: defineTable({
    checklistId: v.id("hrChecklists"),
    employeeId: v.id("employees"),
    title: v.string(),
    description: v.optional(v.string()),
    owner: checklistOwnerValidator,
    assigneeId: v.optional(v.id("employees")),
    dueDate: v.optional(v.string()),
    order: v.number(),
    done: v.boolean(),
    doneBy: v.optional(v.id("employees")),
    doneAt: v.optional(v.number()),
    lastRemindedDate: v.optional(v.string()),
  })
    .index("by_checklist", ["checklistId", "order"])
    .index("by_assignee_open", ["assigneeId", "done"]),

  hrAttendance: defineTable({
    employeeId: v.id("employees"),
    date: v.string(), // YYYY-MM-DD
    checkInAt: v.optional(v.number()),
    checkOutAt: v.optional(v.number()),
    workedMinutes: v.optional(v.number()),
    status: attendanceStatusValidator,
    leaveRequestId: v.optional(v.id("hrLeaveRequests")),
    beforeLeave: v.optional(
      v.object({
        status: attendanceStatusValidator,
        note: v.optional(v.string()),
      }),
    ),
    note: v.optional(v.string()),
    source: v.union(v.literal("web"), v.literal("manual")),
    ip: v.optional(v.string()),
    // Where they were at check-in and at check-out, only at those two moments,
    // never a trail. Who sees what: hrAttendance placeFor. The office, distance
    // and inside are worked out when the location mode is not off (lib/hrGeo).
    geo: v.optional(pointValidator),
    officeId: v.optional(v.id("hrOffices")),
    distanceMeters: v.optional(v.number()),
    inside: v.optional(v.boolean()),
    /** Checked in by the phone app on its own, not by a tap. */
    auto: v.optional(v.boolean()),
    checkOutGeo: v.optional(pointValidator),
    checkOutOfficeId: v.optional(v.id("hrOffices")),
    checkOutDistanceMeters: v.optional(v.number()),
    checkOutInside: v.optional(v.boolean()),
    checkOutAuto: v.optional(v.boolean()),
    /** Office or remote, worked out at check-in (hrAttendance.checkIn); older rows may say hybrid. */
    mode: v.optional(workModeValidator),
    lateMinutes: v.optional(v.number()),
    overtimeMinutes: v.optional(v.number()),
    /** A day set on leave by hand (HR's edit or an approved fix): who did it and the India date they did it. */
    markedBy: v.optional(v.id("employees")),
    markedOn: v.optional(v.string()),
  })
    .index("by_employee_and_date", ["employeeId", "date"])
    .index("by_date", ["date"]),

  /** Places people check in at (hrOffices). Switched off rather than deleted, so old rows keep their office. */
  hrOffices: defineTable({
    name: v.string(),
    lat: v.number(),
    lng: v.number(),
    radiusMeters: v.number(),
    active: v.boolean(),
  }),

  /** The one phone someone checks in from, when HR turns that on (hrSettings.oneDevice). */
  hrDevices: defineTable({
    employeeId: v.id("employees"),
    deviceId: v.string(),
    label: v.optional(v.string()),
    registeredAt: v.number(),
    lastUsedAt: v.number(),
  }).index("by_employee", ["employeeId"]),

  hrHolidays: defineTable({
    name: v.string(),
    date: v.string(), // YYYY-MM-DD
    year: v.number(),
    optional: v.boolean(),
  }).index("by_year", ["year"]),

  hrLeaveTypes: defineTable({
    name: v.string(),
    code: v.string(),
    annualQuota: v.number(),
    paid: v.boolean(),
    active: v.boolean(),
    // Year-end handling: how many unused days roll into the next year.
    carryForward: v.optional(v.boolean()),
    maxCarryForward: v.optional(v.number()),
    // Accrue quota/12 each month instead of granting it all on 1 Jan.
    accrueMonthly: v.optional(v.boolean()),
    // Comp-off style types are credited per event rather than by quota.
    creditBased: v.optional(v.boolean()),
    allowHalfDay: v.optional(v.boolean()),
  }).index("by_code", ["code"]),

  hrLeaveBalances: defineTable({
    employeeId: v.id("employees"),
    leaveTypeId: v.id("hrLeaveTypes"),
    year: v.number(),
    allocated: v.number(),
    used: v.number(),
    carriedForward: v.optional(v.number()),
  })
    .index("by_employee_and_year", ["employeeId", "year"])
    .index("by_employee_type_year", ["employeeId", "leaveTypeId", "year"]),

  hrLeaveRequests: defineTable({
    employeeId: v.id("employees"),
    leaveTypeId: v.id("hrLeaveTypes"),
    startDate: v.string(),
    endDate: v.string(),
    days: v.number(),
    reason: v.string(),
    status: leaveStatusValidator,
    halfDay: v.optional(halfDayValidator),
    appliedAt: v.number(),
    approverId: v.optional(v.id("employees")),
    decidedAt: v.optional(v.number()),
    decisionNote: v.optional(v.string()),
    /** Whose turn it is while pending (lib/hrmsRole leaveDecision). */
    stage: v.optional(v.union(v.literal("manager"), v.literal("hr"))),
    /** The reporting manager's approval that sent it on to HR. */
    managerApprovedBy: v.optional(v.id("employees")),
    managerApprovedAt: v.optional(v.number()),
    managerNote: v.optional(v.string()),
  })
    .index("by_employee", ["employeeId"])
    .index("by_status", ["status"])
    .index("by_startDate", ["startDate"]),
  /** HRMS settings: one row. */
  hrSettings: defineTable({
    /** 1 (the default): the reporting manager approves leave in one click and HR and the super admins are told. 2: HR approves after the manager. */
    leaveApprovalSteps: v.optional(v.number()),
    /** First India date (YYYY-MM-DD) the nightly attendance jobs act on. Unset: attendance has not started. */
    attendanceStartsOn: v.optional(v.string()),
    /** Payroll: organisation, pay day, statutory lines and windows (hrPayroll.settings). */
    payroll: v.optional(v.object(paySettingsFields)),
    /** Location at check-in and check-out. Unset: off. */
    locationMode: v.optional(locationModeValidator),
    /** The worst phone accuracy accepted in required mode. Unset: 150 m. */
    maxAccuracyMeters: v.optional(v.number()),
    /** Each person checks in from one registered phone (hrDevices). */
    oneDevice: v.optional(v.boolean()),
  }),

  /** "I forgot to check out": an employee's request to fix their own day. */
  hrRegularizations: defineTable({
    employeeId: v.id("employees"),
    date: v.string(),
    requestedCheckInAt: v.optional(v.number()),
    requestedCheckOutAt: v.optional(v.number()),
    requestedStatus: v.optional(v.string()),
    reason: v.string(),
    status: v.union(
      v.literal("pending"),
      v.literal("approved"),
      v.literal("rejected"),
      v.literal("cancelled"),
    ),
    decidedBy: v.optional(v.id("employees")),
    decidedAt: v.optional(v.number()),
    decisionNote: v.optional(v.string()),
    createdAt: v.number(),
    // Undo bookkeeping: the row as it was before approval patched it, or a
    // flag saying approval created the row from nothing.
    previous: v.optional(
      v.object({
        status: v.string(),
        checkInAt: v.optional(v.number()),
        checkOutAt: v.optional(v.number()),
        workedMinutes: v.optional(v.number()),
        lateMinutes: v.optional(v.number()),
        overtimeMinutes: v.optional(v.number()),
        note: v.optional(v.string()),
        source: v.optional(v.string()),
        markedBy: v.optional(v.id("employees")),
        markedOn: v.optional(v.string()),
      }),
    ),
    createdRow: v.optional(v.boolean()),
  })
    .index("by_employee", ["employeeId", "date"])
    .index("by_status", ["status"]),

  /**
   * Asking to work from home on a day or a run of days (India dates). HR or a
   * super admin approves; on an approved day check-in is remote and needs no
   * location (hrWorkFromHome).
   */
  hrWorkFromHome: defineTable({
    employeeId: v.id("employees"),
    startDate: v.string(), // YYYY-MM-DD
    endDate: v.string(), // YYYY-MM-DD, inclusive
    reason: v.string(),
    status: v.union(
      v.literal("pending"),
      v.literal("approved"),
      v.literal("rejected"),
      v.literal("cancelled"),
    ),
    decidedBy: v.optional(v.id("employees")),
    decidedAt: v.optional(v.number()),
    decisionNote: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_employee", ["employeeId", "startDate"])
    .index("by_status", ["status"]),

  /** Working pattern. Employees point at one through `employees.shiftId`. */
  hrShifts: defineTable({
    name: v.string(),
    startTime: v.string(), // "09:30"
    endTime: v.string(), // "18:30"
    graceMinutes: v.number(),
    fullDayMinutes: v.number(),
    halfDayMinutes: v.number(),
    workingDays: v.array(v.number()), // 0 = Sunday … 6 = Saturday
    timezone: v.string(),
    isDefault: v.boolean(),
    active: v.boolean(),
  }).index("by_default", ["isDefault"]),

  /** Extra leave granted per event (comp-off for a weekend worked, etc.). */
  hrLeaveCredits: defineTable({
    employeeId: v.id("employees"),
    leaveTypeId: v.id("hrLeaveTypes"),
    year: v.number(),
    days: v.number(),
    reason: v.string(),
    workedOn: v.optional(v.string()), // YYYY-MM-DD
    status: v.union(
      v.literal("pending"),
      v.literal("approved"),
      v.literal("rejected"),
    ),
    grantedBy: v.optional(v.id("employees")),
    createdAt: v.number(),
    decidedAt: v.optional(v.number()),
    decisionNote: v.optional(v.string()),
  })
    .index("by_employee_year", ["employeeId", "year"])
    .index("by_status", ["status"]),

  /** Which optional holidays a person picked for the year. */
  hrHolidayElections: defineTable({
    employeeId: v.id("employees"),
    holidayId: v.id("hrHolidays"),
    year: v.number(),
  })
    .index("by_employee_year", ["employeeId", "year"])
    .index("by_holiday", ["holidayId"]),

  // Payroll, brought across from the HRMS app the same way, then extended:
  // employer contributions, loans, revisions, templates.
  hrSalaryStructures: defineTable({
    employeeId: v.id("employees"),
    effectiveFrom: v.string(), // YYYY-MM-DD
    currency: v.string(),
    ...salaryParts,
    /** The latest decision. Older rows stay so old payslips still reconcile. */
    active: v.boolean(),
  })
    .index("by_employee", ["employeeId"])
    .index("by_employee_and_active", ["employeeId", "active"]),

  /** How a CTC is split when nobody types the parts in. */
  hrSalaryTemplates: defineTable({
    name: v.string(),
    basicPercent: v.number(), // of monthly CTC
    hraPercent: v.number(), // of basic
    conveyanceCap: v.number(), // a month; the rest goes to special allowance
    active: v.boolean(),
  }),

  /** A proposed salary change. A super admin's yes makes it the structure. */
  hrSalaryRevisions: defineTable({
    employeeId: v.id("employees"),
    ...salaryParts,
    effectiveFrom: v.string(), // YYYY-MM-DD
    reason: v.string(),
    status: v.union(
      v.literal("pending"),
      v.literal("approved"),
      v.literal("rejected"),
      v.literal("cancelled"),
    ),
    proposedBy: v.id("employees"),
    createdAt: v.number(),
    decidedBy: v.optional(v.id("employees")),
    decidedAt: v.optional(v.number()),
    decisionNote: v.optional(v.string()),
    /** Back pay for months already locked, added to this period as an adjustment. */
    arrears: v.optional(
      v.object({ periodKey: v.string(), months: v.number(), amount: v.number() }),
    ),
  })
    .index("by_employee", ["employeeId"])
    .index("by_status", ["status"]),

  hrPayrollRuns: defineTable({
    periodKey: v.string(), // YYYY-MM
    month: v.number(), // 1-12
    year: v.number(),
    status: v.union(
      v.literal("draft"),
      v.literal("approved"),
      v.literal("paid"),
    ),
    employeeCount: v.number(),
    totalGross: v.number(),
    totalDeductions: v.number(),
    totalNet: v.number(),
    /** Employer PF and ESI: a cost, not part of anyone's pay. */
    totalEmployer: v.optional(v.number()),
    currency: v.string(),
    /** Whoever generated it last. They do not approve it while someone else does payroll. */
    createdBy: v.id("employees"),
    createdAt: v.number(),
    approvedAt: v.optional(v.number()),
    paidAt: v.optional(v.number()),
    /** A draft whose salaries or adjustments changed after it was generated: generate again before approving. */
    stale: v.optional(v.boolean()),
  }).index("by_periodKey", ["periodKey"]),

  hrPayslips: defineTable({
    runId: v.id("hrPayrollRuns"),
    employeeId: v.id("employees"),
    periodKey: v.string(),
    month: v.number(),
    year: v.number(),
    /** The pay-day base the month was measured against (settings payDaysBasis). */
    workingDays: v.number(),
    paidDays: v.number(),
    lopDays: v.number(),
    earnings: v.array(payLineValidator),
    deductions: v.array(payLineValidator),
    employerContributions: v.optional(v.array(payLineValidator)),
    /** Which loan each loan deduction is for, so paying the run can record it. */
    loans: v.optional(
      v.array(v.object({ loanId: v.id("hrLoans"), amount: v.number() })),
    ),
    notes: v.optional(v.array(v.string())),
    gross: v.number(),
    totalDeductions: v.number(),
    net: v.number(),
    currency: v.string(),
  })
    .index("by_run", ["runId"])
    .index("by_employee", ["employeeId"])
    .index("by_employee_and_period", ["employeeId", "periodKey"]),

  /** One-off earnings or deductions folded into a specific month's payslip. */
  hrPayrollAdjustments: defineTable({
    employeeId: v.id("employees"),
    periodKey: v.string(), // YYYY-MM
    kind: v.union(v.literal("earning"), v.literal("deduction")),
    label: v.string(), // "Performance bonus", "Arrears"
    amount: v.number(),
    note: v.optional(v.string()),
    createdBy: v.id("employees"),
    createdAt: v.number(),
  })
    .index("by_period", ["periodKey"])
    .index("by_employee_period", ["employeeId", "periodKey"]),

  /** Expense claims with a receipt; paid out through a payroll run. */
  hrReimbursements: defineTable({
    employeeId: v.id("employees"),
    category: v.string(), // "travel", "meals", "software", "equipment", "other"
    amount: v.number(),
    currency: v.string(),
    spentOn: v.string(), // YYYY-MM-DD
    description: v.string(),
    receiptStorageId: v.optional(v.id("_storage")),
    status: v.union(
      v.literal("pending"),
      v.literal("approved"),
      v.literal("rejected"),
      v.literal("paid"),
    ),
    decidedBy: v.optional(v.id("employees")),
    decidedAt: v.optional(v.number()),
    decisionNote: v.optional(v.string()),
    paidInRunId: v.optional(v.id("hrPayrollRuns")),
    paidAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_employee", ["employeeId", "createdAt"])
    .index("by_status", ["status"]),

  /** Investment declarations for the financial year, used for TDS. */
  hrTaxDeclarations: defineTable({
    employeeId: v.id("employees"),
    financialYear: v.string(), // "2026-27"
    regime: v.union(v.literal("old"), v.literal("new")),
    sections: v.array(
      v.object({
        code: v.string(), // "80C", "80D", "HRA" …
        label: v.string(),
        declared: v.number(),
        proofStorageId: v.optional(v.id("_storage")),
        verified: v.optional(v.boolean()),
      }),
    ),
    status: v.union(
      v.literal("draft"),
      v.literal("submitted"),
      v.literal("verified"),
    ),
    submittedAt: v.optional(v.number()),
    verifiedBy: v.optional(v.id("employees")),
    verifiedAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_employee_year", ["employeeId", "financialYear"])
    .index("by_year_status", ["financialYear", "status"]),

  /** A loan or salary advance, recovered from pay month by month. */
  hrLoans: defineTable({
    employeeId: v.id("employees"),
    kind: v.union(v.literal("loan"), v.literal("advance")),
    principal: v.number(),
    instalment: v.number(), // a month
    startPeriod: v.string(), // YYYY-MM, the first run that deducts
    reason: v.string(),
    status: v.union(
      v.literal("pending"),
      v.literal("active"),
      v.literal("paused"),
      v.literal("closed"),
      v.literal("rejected"),
    ),
    requestedBy: v.id("employees"),
    createdAt: v.number(),
    decidedBy: v.optional(v.id("employees")),
    decidedAt: v.optional(v.number()),
    note: v.optional(v.string()),
    /** Paid back outside payroll when the loan was closed by hand. */
    settledAmount: v.optional(v.number()),
    closedAt: v.optional(v.number()),
  })
    .index("by_employee", ["employeeId"])
    .index("by_status", ["status"]),

  /** What a paid run recovered against a loan. Written when the run is marked paid. */
  hrLoanRepayments: defineTable({
    loanId: v.id("hrLoans"),
    runId: v.id("hrPayrollRuns"),
    periodKey: v.string(),
    amount: v.number(),
  })
    .index("by_loan", ["loanId"])
    .index("by_run", ["runId"]),
});
