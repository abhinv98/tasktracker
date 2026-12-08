// Who reviews an assignment: its reviewer, else its next step owner, else nobody.
import assert from "node:assert/strict";
import { reviewerOf } from "../convex/lib/hrTrackers";

assert.equal(reviewerOf({ reviewer: "a", nextStepOwner: "b" }), "a");
assert.equal(reviewerOf({ nextStepOwner: "b" }), "b");
assert.equal(reviewerOf({ reviewer: "", nextStepOwner: "b" }), "b");
assert.equal(reviewerOf({ reviewer: null, nextStepOwner: null }), "");
assert.equal(reviewerOf({}), "");
console.log("recruitReview ok");
