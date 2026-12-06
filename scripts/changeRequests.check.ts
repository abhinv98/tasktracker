// Self-check for "changes requested and not yet answered" (convex/lib/autoApproveDeliverables.ts).
// Run: npx tsx scripts/changeRequests.check.ts
import assert from "node:assert/strict";
import { changeRequestOf, isDeliverableSettled, openChangeRequest, reworkerIds } from "../convex/lib/autoApproveDeliverables.ts";

type Any = never;
const task = (o: Record<string, unknown> = {}) => ({ _id: "t1", assigneeId: "u1", status: "in-progress", ...o }) as Any;
let n = 0;
const del = (o: Record<string, unknown> = {}) =>
  ({ _id: `d${++n}`, taskId: "t1", submittedBy: "u1", submittedAt: 100, status: "pending", ...o }) as Any;

// Every gate that sends work back is a request, with who, when and what.
assert.equal(changeRequestOf(del()), null);
assert.equal(changeRequestOf(del({ status: "approved" })), null);
assert.deepEqual(
  changeRequestOf(del({ _id: "x", status: "rejected", reviewedBy: "bm", reviewedAt: 200, reviewNote: "Line one\nLine two" })),
  { deliverableId: "x", by: "bm", fromClient: false, at: 200, note: "Line one\nLine two" }
);
assert.equal(changeRequestOf(del({ teamLeadStatus: "changes_requested", teamLeadReviewedBy: "tl", teamLeadReviewedAt: 150 }))!.by, "tl");
assert.equal(changeRequestOf(del({ mainAssigneeStatus: "changes_requested", mainAssigneeReviewedAt: 160 }))!.at, 160);
const client = changeRequestOf(del({ clientStatus: "client_changes_requested", clientNote: "Bigger logo", clientReviewedAt: 300 }))!;
assert.equal(client.fromClient, true);
assert.equal(client.note, "Bigger logo");
// Sent back to the team after client feedback: the client's words, the client's time.
const sentBack = changeRequestOf(del({ status: "rejected", clientNote: "Too dark", clientReviewedAt: 300, reviewedAt: 120, reviewNote: "Approved" }))!;
assert.equal(sentBack.fromClient, true);
assert.equal(sentBack.note, "Too dark");
// A redo after the client had approved carries the reviewer's note.
const redo = changeRequestOf(del({ status: "rejected", clientNote: "Approved by client", clientReviewedAt: 300, reviewedBy: "bm", reviewedAt: 400, reviewNote: "Redo the copy" }))!;
assert.equal(redo.fromClient, false);
assert.equal(redo.note, "Redo the copy");

// Open until something is submitted after the request, or the task is done.
const rejected = del({ status: "rejected", reviewedBy: "bm", reviewedAt: 200, reviewNote: "Fix it" });
assert.equal(openChangeRequest(task(), [rejected])!.note, "Fix it");
assert.equal(openChangeRequest(task({ status: "done" }), [rejected]), null);
assert.equal(openChangeRequest(null, [rejected]), null);
assert.equal(openChangeRequest(task(), [rejected, del({ submittedAt: 250 })]), null);
// A creative handed in before the request does not answer it.
assert.notEqual(openChangeRequest(task(), [rejected, del({ submittedAt: 150 })]), null);
// Two open requests on one task: the newer one is shown.
const newer = del({ teamLeadStatus: "changes_requested", teamLeadReviewedAt: 220, teamLeadReviewNote: "Newer" });
assert.equal(openChangeRequest(task(), [rejected, newer])!.note, "Newer");

// Who reworks: the assignee, plus a different submitter still on the task.
assert.deepEqual(reworkerIds(task(), del()), ["u1"]);
assert.deepEqual(reworkerIds(task({ assignedAt: 50 }), del({ submittedBy: "bm" })), ["u1", "bm"]);
// Forwarded or reassigned after the submission: only the new assignee.
assert.deepEqual(reworkerIds(task({ assignedAt: 500 }), del({ submittedBy: "old" })), ["u1"]);

// History side of the Deliverables page.
assert.equal(isDeliverableSettled(del(), task(), []), false); // waiting on a review
assert.equal(isDeliverableSettled(del({ status: "approved" }), task(), []), true); // approved, internal task
assert.equal(isDeliverableSettled(del({ status: "approved" }), task({ clientFacing: true }), []), false); // with the client
assert.equal(isDeliverableSettled(del({ status: "approved", clientStatus: "pending_client" }), task({ clientFacing: true }), []), false);
assert.equal(isDeliverableSettled(del({ status: "approved", clientStatus: "client_denied" }), task({ clientFacing: true }), []), false);
assert.equal(isDeliverableSettled(del({ status: "approved", clientStatus: "client_approved" }), task({ clientFacing: true }), []), true);
assert.equal(isDeliverableSettled(rejected, task(), [rejected]), false); // changes asked, not answered
assert.equal(isDeliverableSettled(rejected, task(), [rejected, del({ submittedAt: 260 })]), true); // answered
assert.equal(isDeliverableSettled(del(), task({ status: "done" }), []), true); // task done
assert.equal(isDeliverableSettled(del(), null, []), true); // task gone
// Sent back and given to someone else: settled for the earlier submitter, open for the new assignee.
const forwarded = del({ submittedBy: "old", status: "rejected", reviewedAt: 200 });
assert.equal(isDeliverableSettled(forwarded, task({ assignedAt: 300 }), [forwarded], "old" as Any), true);
assert.equal(isDeliverableSettled(forwarded, task({ assignedAt: 300 }), [forwarded], "u1" as Any), false);
// An archived or deleted brief settles it, as the Deliverables page sorts it.
assert.equal(isDeliverableSettled(rejected, task(), [rejected], "u1" as Any, { status: "archived" } as Any), true);
assert.equal(isDeliverableSettled(rejected, task(), [rejected], "u1" as Any, null), true);
assert.equal(isDeliverableSettled(rejected, task(), [rejected], "u1" as Any, { status: "active" } as Any), false);

// Several creatives: one resubmission answers one request, not all of them.
const c4 = del({ submittedAt: 100, status: "rejected", reviewedAt: 200, reviewNote: "Fix #4" });
const c5 = del({ submittedAt: 110, status: "rejected", reviewedAt: 210, reviewNote: "Fix #5" });
const again = del({ submittedAt: 250 });
assert.equal(openChangeRequest(task(), [c4, c5, again])!.note, "Fix #5");
// Oldest request takes the earliest submission after it: #4 is answered, #5 still open.
assert.equal(isDeliverableSettled(c4, task(), [c4, c5, again]), true);
assert.equal(isDeliverableSettled(c5, task(), [c4, c5, again]), false);
// A second resubmission answers the other one.
const againToo = del({ submittedAt: 260 });
assert.equal(openChangeRequest(task(), [c4, c5, again, againToo]), null);
assert.equal(isDeliverableSettled(c5, task(), [c4, c5, again, againToo]), true);
// A submission made between the two requests answers only the first.
const between = del({ submittedAt: 205 });
assert.equal(openChangeRequest(task(), [c4, c5, between])!.note, "Fix #5");
// A resubmission that was itself sent back answers the earlier request and opens its own.
const reworkedThenRejected = del({ submittedAt: 250, teamLeadStatus: "changes_requested", teamLeadReviewedAt: 300, teamLeadReviewNote: "Still off" });
assert.equal(openChangeRequest(task(), [c4, reworkedThenRejected])!.note, "Still off");
assert.equal(isDeliverableSettled(c4, task(), [c4, reworkedThenRejected]), true);

// The client asks for changes (the row goes back to "pending"), the assignee reworks it, the reworked
// version is approved. The client's row is a request, so it never counts as work still to approve
// (approvals.finalizeApprovedDeliverable), and the resubmission answers it, so the brand manager's
// send-back control goes (approvals.openClientFeedback).
const fromClient = del({ submittedAt: 100, status: "pending", clientStatus: "client_changes_requested", clientNote: "Bigger logo", clientReviewedAt: 300 });
const reworked = del({ submittedAt: 400, status: "approved", teamLeadStatus: "approved" });
assert.notEqual(changeRequestOf(fromClient), null);
assert.deepEqual([fromClient, reworked].filter((d) => !changeRequestOf(d)), [reworked]);
assert.equal(isDeliverableSettled(fromClient, task({ clientFacing: true }), [fromClient]), false);
assert.equal(isDeliverableSettled(fromClient, task({ clientFacing: true }), [fromClient, reworked]), true);

console.log("changeRequests: ok");
