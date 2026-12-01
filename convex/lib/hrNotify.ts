import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { staffLine } from "./hrms";
import { hrmsRoleOf } from "./hrmsRole";

/**
 * Create an in-app notification for an HRMS event, in the task tracker's own
 * notifications (type "hrms"). Safe to call from any mutation. No email and
 * no per-person muting here.
 *
 * Kinds are dotted strings ("leave.requested", "leave.decided",
 * "attendance.regularization", …). Use the same kind for the same event
 * everywhere.
 */
export async function notify(
  ctx: MutationCtx,
  input: {
    recipientId: Id<"employees">;
    kind: string;
    title: string;
    body?: string;
    href?: string;
    actorId?: Id<"employees">;
  },
) {
  // Never notify someone about their own action.
  if (input.actorId && input.actorId === input.recipientId) return null;

  // Someone who is no longer staff hears nothing.
  const recipient = await ctx.db.get(input.recipientId);
  const user = recipient ? await ctx.db.get(recipient.userId) : null;
  if (!recipient || !hrmsRoleOf(user, false)) return null;
  const actor = input.actorId ? await ctx.db.get(input.actorId) : null;

  return await ctx.db.insert("notifications", {
    recipientId: recipient.userId,
    type: "hrms",
    kind: input.kind,
    title: input.title,
    message: input.body ?? "",
    href: input.href,
    // The table needs someone here; a job has no actor, so it is the person themselves.
    triggeredBy: actor?.userId ?? recipient.userId,
    read: false,
    createdAt: Date.now(),
  });
}

/** Fan one event out to several people. */
export async function notifyMany(
  ctx: MutationCtx,
  recipientIds: Id<"employees">[],
  input: Omit<Parameters<typeof notify>[1], "recipientId">,
) {
  const unique = Array.from(new Set(recipientIds));
  for (const recipientId of unique) {
    await notify(ctx, { ...input, recipientId });
  }
}

/** HR and admins: the people who get "someone needs a decision" events. */
export async function hrRecipients(
  ctx: MutationCtx,
): Promise<Id<"employees">[]> {
  const all = await staffLine(ctx);
  return all
    .filter((e) => {
      const role = hrmsRoleOf(e.user, false);
      return (
        (role === "hr" || role === "admin") &&
        e.status !== "resigned" &&
        e.status !== "terminated"
      );
    })
    .map((e) => e._id);
}
