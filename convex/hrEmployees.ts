import { startChecklistFor } from "./hrChecklists";
import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { Doc, Id } from "./_generated/dataModel";
import {
  diffFields,
  logAudit,
  nameOf,
  refuseOwn,
  requireCanViewEmployee,
  requireRole,
  requireViewer,
  setLoginOff,
  staffLine,
  staffOne,
  type StaffRow,
  type Viewer,
} from "./lib/hrms";
import { atLeast, hrmsRoleOf, maySetManager } from "./lib/hrmsRole";
import { indiaDate, parseDateKey, toDateKey } from "./lib/hrDates";
import {
  employeeStatusValidator,
  employmentTypeValidator,
} from "./lib/hrValidators";
import { QueryCtx } from "./_generated/server";

// Profiles. A person is their task tracker account (name, email, designation,
// photo) plus the HR record; accounts are made by invites and removed in
// Users & Teams, so there is no create or remove here. Who someone reports to
// is hrms.setManager's.

/** Every field optional, for partial updates. `name` and `designation` are written to the account. */
const patchFields = {
  name: v.optional(v.string()),
  phone: v.optional(v.string()),
  designation: v.optional(v.string()),
  departmentId: v.optional(v.id("hrDepartments")),
  employmentType: v.optional(employmentTypeValidator),
  status: v.optional(employeeStatusValidator),
  joiningDate: v.optional(v.string()),
  exitDate: v.optional(v.string()),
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
  employeeCode: v.optional(v.string()),
  probationEndDate: v.optional(v.string()),
  noticePeriodDays: v.optional(v.number()),
  internshipStart: v.optional(v.string()),
  internshipEnd: v.optional(v.string()),
};

/** What a person keeps current themselves. The rest is HR's, or a change request (hrChangeRequests). */
const CONTACT_FIELDS = new Set([
  "phone",
  "address",
  "emergencyContactName",
  "emergencyContactPhone",
]);

/** Someone marked as leaving or gone. Only markExit sets these and only reinstate clears them. */
const EXIT_STATUSES = new Set<Doc<"employees">["status"]>(["notice_period", "resigned", "terminated"]);

/**
 * Leaving and coming back go through markExit and reinstate, so the last
 * working day is always a real date and is cleared with the status.
 */
function refuseExitFields(
  patch: { status?: Doc<"employees">["status"]; exitDate?: string },
  current: Doc<"employees">["status"],
) {
  if (patch.exitDate !== undefined || EXIT_STATUSES.has(patch.status)) {
    throw new Error('To record that someone is leaving, use "Mark exit" with their last working day.');
  }
  if (patch.status && EXIT_STATUSES.has(current)) {
    throw new Error('This person is marked as leaving. Use "Reinstate" to bring them back.');
  }
}

export async function decorate(
  ctx: QueryCtx,
  { user, ...employee }: StaffRow,
  line: StaffRow[],
) {
  const department = employee.departmentId
    ? await ctx.db.get(employee.departmentId)
    : null;
  const manager = line.find((e) => e._id === employee.managerId);
  return {
    ...employee,
    status: employee.status ?? ("active" as const),
    // The date HR set, or null. joiningDateOf's fallback (the day the HR
    // record was made) is for attendance and leave sums, never for show.
    joiningDate: employee.joiningDate ?? null,
    avatarUrl: user.avatarUrl,
    name: nameOf(user),
    email: user.email,
    designation: user.designation ?? "",
    departmentName: department?.name ?? null,
    managerName: manager ? nameOf(manager.user) : null,
  };
}

export type DecoratedEmployee = Awaited<ReturnType<typeof decorate>>;

/** What everyone on staff sees of anyone. */
const DIRECTORY_FIELDS = [
  "_id",
  "name",
  "designation",
  "departmentId",
  "departmentName",
  "managerId",
  "managerName",
  "avatarUrl",
  "workLocation",
  // Work email is on show across the task tracker already.
  "email",
  "employeeCode",
] as const;

/** What a reporting manager also sees of their reports. The last three are today's attendance on the hover card. */
const WORK_FIELDS = [
  "employmentType",
  "status",
  "joiningDate",
  "exitDate",
  "probationEndDate",
  "noticePeriodDays",
  "internshipStart",
  "internshipEnd",
  "shiftId",
  "workMode",
  "todayStatus",
  "checkInAt",
  "checkOutAt",
] as const;

/**
 * What `viewer` may see of `person`: the one place a profile is cut down, so
 * every query that returns a person goes through here. HR and above, and the
 * person themselves, see all of it. A reporting manager sees the directory
 * and work fields of their reports. Everyone else sees the directory fields.
 * Anything not listed (phone, date of birth, gender, address, emergency
 * contact, bank, PAN, exit reason, and any field added later) stays with HR
 * and the person. `person.managerId` must come from staffLine.
 */
export function visibleTo<
  P extends { _id: Id<"employees">; managerId?: Id<"employees"> | null },
>(
  viewer: Pick<Viewer, "_id" | "role">,
  person: P,
): Pick<P, Extract<keyof P, (typeof DIRECTORY_FIELDS)[number]>> & Partial<P> {
  if (atLeast(viewer.role, "hr") || viewer._id === person._id) return person;
  const keep: readonly string[] =
    person.managerId === viewer._id
      ? [...DIRECTORY_FIELDS, ...WORK_FIELDS]
      : DIRECTORY_FIELDS;
  return Object.fromEntries(
    Object.entries(person).filter(([key]) => keep.includes(key)),
  ) as Pick<P, Extract<keyof P, (typeof DIRECTORY_FIELDS)[number]>> & Partial<P>;
}

/** HR and above change a person's HR-held details: only a super admin a super admin's, and HR never their own. */
function requireMayEdit(
  viewer: Viewer,
  person: { _id: Id<"employees">; user: Doc<"users"> },
) {
  if (!maySetManager(viewer.role, person.user)) {
    throw new Error("Only a super admin can change a super admin's record.");
  }
  refuseOwn(viewer, person._id, "HR details");
}

/** Reinstate's rule, also behind `former`'s canReinstate. */
function requireMayReinstate(viewer: Viewer, employee: Doc<"employees">, user: Doc<"users">) {
  if (!EXIT_STATUSES.has(employee.status)) throw new Error("This person has not left.");
  // Their account as it was before the login went off, so a super admin stays a super admin's to bring back.
  requireMayEdit(viewer, { _id: employee._id, user: { ...user, isDeactivated: undefined } });
}

/**
 * The profile of someone who left, for HR and above only. Read directly, the
 * same exception as `former`: they are no longer in staffLine. Null for
 * anyone else, and for anyone not marked as leaving.
 */
async function leaverFor(
  ctx: QueryCtx,
  viewer: Viewer,
  employeeId: Id<"employees">,
  line: StaffRow[],
) {
  if (!atLeast(viewer.role, "hr")) return null;
  const employee = await ctx.db.get(employeeId);
  if (!employee || !EXIT_STATUSES.has(employee.status)) return null;
  // The account is gone when Users & Teams removed it.
  const user = await ctx.db.get(employee.userId);
  const stand = { name: "Former employee" } as Doc<"users">;
  return {
    ...(await decorate(ctx, { ...employee, user: user ?? stand }, line)),
    hasLeft: true,
    loginOff: user?.isDeactivated === true,
  };
}

/** Directory listing of staff. Everyone can browse colleagues; each person is cut down to what the viewer may see. */
export const list = query({
  args: {
    search: v.optional(v.string()),
    departmentId: v.optional(v.id("hrDepartments")),
    status: v.optional(employeeStatusValidator),
  },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const line = await staffLine(ctx);

    // Cut down first: a filter or search then never answers from a field the viewer cannot see.
    let employees = await Promise.all(
      line.map(async (e) => visibleTo(viewer, await decorate(ctx, e, line))),
    );

    if (args.departmentId) {
      employees = employees.filter((e) => e.departmentId === args.departmentId);
    }

    if (args.status) {
      employees = employees.filter((e) => e.status === args.status);
    }

    const search = args.search?.trim().toLowerCase();
    if (search) {
      employees = employees.filter((e) =>
        [e.name, e.email, e.employeeCode, e.designation]
          .join(" ")
          .toLowerCase()
          .includes(search),
      );
    }

    return employees.sort((a, b) => a.name.localeCompare(b.name));
  },
});

/** Lightweight list for pickers (manager, interviewer, department head). */
export const options = query({
  args: {},
  handler: async (ctx) => {
    await requireViewer(ctx);
    const employees = await staffLine(ctx);
    return employees
      .map((e) => ({
        _id: e._id,
        name: nameOf(e.user),
        designation: e.user.designation ?? "",
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  },
});

export const get = query({
  args: { employeeId: v.id("employees") },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const line = await staffLine(ctx);
    const employee = line.find((e) => e._id === args.employeeId);
    if (!employee) {
      const leaver = await leaverFor(ctx, viewer, args.employeeId, line);
      return leaver && { ...leaver, canEdit: false, isSelf: false, reports: [] };
    }

    const isSelf = viewer._id === employee._id;

    return {
      ...visibleTo(viewer, await decorate(ctx, employee, line)),
      hasLeft: false,
      loginOff: false,
      // What update would let this viewer do to the HR-held fields.
      canEdit:
        maySetManager(viewer.role, employee.user) &&
        (!isSelf || viewer.role === "admin"),
      isSelf,
      reports: line
        .filter((r) => r.managerId === args.employeeId)
        .map((r) => ({
          _id: r._id,
          name: nameOf(r.user),
          designation: r.user.designation ?? "",
        })),
    };
  },
});

export const update = mutation({
  args: {
    employeeId: v.id("employees"),
    patch: v.object(patchFields),
  },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    // Strip keys the client left undefined so we never blank a stored value.
    const patch = Object.fromEntries(
      Object.entries(args.patch).filter(([, value]) => value !== undefined),
    ) as typeof args.patch;
    const isSelf = viewer._id === args.employeeId;
    const hrHeld = Object.keys(patch).filter((key) => !CONTACT_FIELDS.has(key));

    if (!atLeast(viewer.role, "hr")) {
      if (!isSelf) throw new Error("Only HR can edit other employees.");
      // Employees may only maintain their own contact details.
      if (hrHeld.length) {
        throw new Error(`You cannot change "${hrHeld[0]}" on your own profile.`);
      }
    }

    const previous = await staffOne(ctx, args.employeeId);
    if (!previous) throw new Error("Employee not found.");
    // HR keeps their own contact details current like anyone else.
    if (atLeast(viewer.role, "hr") && (!isSelf || hrHeld.length)) {
      requireMayEdit(viewer, previous);
    }
    refuseExitFields(patch, previous.status);
    if (patch.employeeCode !== undefined) {
      patch.employeeCode = patch.employeeCode.trim();
      const holders = patch.employeeCode
        ? await ctx.db
            .query("employees")
            .withIndex("by_employee_code", (q) => q.eq("employeeCode", patch.employeeCode))
            .collect()
        : [];
      if (holders.some((e) => e._id !== args.employeeId)) {
        throw new Error(`Employee code ${patch.employeeCode} is already someone else's.`);
      }
    }

    // Name and designation live on the account.
    if (patch.name !== undefined) {
      patch.name = patch.name.trim();
      if (!patch.name) throw new Error("A person needs a name.");
    }
    const { name, designation, ...hrFields } = patch;
    if (name !== undefined) await ctx.db.patch(previous.userId, { name });
    if (designation !== undefined) {
      await ctx.db.patch(previous.userId, { designation });
    }
    await ctx.db.patch(args.employeeId, hrFields);
    const diff = diffFields(
      {
        ...previous,
        name: previous.user.name,
        designation: previous.user.designation,
      },
      patch,
    );
    if (diff.changed.length)
      await logAudit(ctx, viewer, {
        action: "employee.update",
        entityTable: "employees",
        entityId: args.employeeId,
        employeeId: args.employeeId,
        summary: `Updated ${diff.changed.join(", ")}`,
        before: diff.before,
        after: diff.after,
      });
  },
});

export const profileFor = query({
  args: { employeeId: v.id("employees") },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    await requireCanViewEmployee(ctx, viewer, args.employeeId);
    const line = await staffLine(ctx);
    const employee = line.find((e) => e._id === args.employeeId);
    return employee
      ? { ...visibleTo(viewer, await decorate(ctx, employee, line)), hasLeft: false, loginOff: false }
      : await leaverFor(ctx, viewer, args.employeeId, line);
  },
});

/** HR bulk edit from the directory's selection bar. */
export const bulkUpdate = mutation({
  args: {
    employeeIds: v.array(v.id("employees")),
    patch: v.object({
      status: v.optional(employeeStatusValidator),
      departmentId: v.optional(v.id("hrDepartments")),
      employmentType: v.optional(employmentTypeValidator),
      exitDate: v.optional(v.string()),
    }),
  },
  handler: async (ctx, args) => {
    const viewer = await requireRole(ctx, "hr");
    const patch = Object.fromEntries(
      Object.entries(args.patch).filter(([, value]) => value !== undefined),
    ) as typeof args.patch;
    if (Object.keys(patch).length === 0) {
      throw new Error("Nothing to change.");
    }
    const ids = [...new Set(args.employeeIds)];
    if (ids.length === 0) throw new Error("Select at least one person.");
    const line = await staffLine(ctx);
    let changed = 0;
    for (const id of ids) {
      const before = line.find((e) => e._id === id);
      if (!before) throw new Error("Employee not found.");
      requireMayEdit(viewer, before);
      // Someone marked as leaving keeps that status until Mark exit or
      // Reinstate: skipped, so the rest of the batch still goes through.
      if (patch.status && EXIT_STATUSES.has(before.status) && !EXIT_STATUSES.has(patch.status)) continue;
      refuseExitFields(patch, before.status);
      await ctx.db.patch(id, patch);
      changed++;
      const diff = diffFields(before, patch);
      await logAudit(ctx, viewer, {
        action: "employee.bulk_update",
        entityTable: "employees",
        entityId: id,
        employeeId: id,
        summary: `Updated ${diff.changed.join(", ")}`,
        before: diff.before,
        after: diff.after,
      });
    }
    // How many were changed; the rest of `employeeIds` were skipped.
    return changed;
  },
});

// ---------------------------------------------------------------- leaving

/**
 * Someone is leaving. Sets how, their last working day and why, and starts
 * the offboarding checklist. The login goes off once the last day has passed:
 * now when it already has, else by the nightly hrJobs.processExits. Run again
 * to correct the day or the reason, also once the login is off; the login
 * then follows the corrected day.
 */
export const markExit = mutation({
  args: {
    employeeId: v.id("employees"),
    status: v.union(
      v.literal("notice_period"),
      v.literal("resigned"),
      v.literal("terminated"),
    ),
    exitDate: v.string(),
    exitReason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const viewer = await requireRole(ctx, "hr");
    // Not even a super admin: a sole super admin would lock themselves out.
    if (viewer._id === args.employeeId) {
      throw new Error("You cannot mark your own exit. Ask HR or another super admin.");
    }
    // Read directly, as reinstate does: someone already marked may be out of
    // staffLine with their login off. Anyone else must be on staff.
    const employee = await ctx.db.get(args.employeeId);
    const user = employee ? await ctx.db.get(employee.userId) : null;
    const marked = !!employee && EXIT_STATUSES.has(employee.status);
    const account = user && { ...user, isDeactivated: undefined };
    if (!employee || !account || !hrmsRoleOf(account, false) || (user.isDeactivated && !marked)) {
      throw new Error("Employee not found.");
    }
    requireMayEdit(viewer, { _id: employee._id, user: account });
    const ms = parseDateKey(args.exitDate).getTime();
    if (Number.isNaN(ms) || toDateKey(ms) !== args.exitDate) {
      throw new Error("Give the last working day as YYYY-MM-DD.");
    }
    const passed = args.exitDate < indiaDate();
    // Someone whose last day is still ahead is still working: that is a notice
    // period. Resigned and terminated mean gone, here and in every list.
    if (args.exitDate > indiaDate() && args.status !== "notice_period") {
      throw new Error(
        "Their last working day is still to come, so mark them as on notice period. They become resigned once that day has passed.",
      );
    }

    const after = {
      // A notice period whose last day has passed is over, as processExits would make it tonight.
      status: args.status === "notice_period" && passed ? ("resigned" as const) : args.status,
      exitDate: args.exitDate,
      exitReason: args.exitReason?.trim() || undefined,
    };
    await ctx.db.patch(args.employeeId, after);
    await logAudit(ctx, viewer, {
      action: "employee.exit",
      entityTable: "employees",
      entityId: args.employeeId,
      employeeId: args.employeeId,
      summary: `Marked ${nameOf(user)} as ${after.status.replace("_", " ")}, last working day ${args.exitDate}`,
      before: {
        status: employee.status,
        exitDate: employee.exitDate,
        exitReason: employee.exitReason,
      },
      after,
    });
    // One checklist per departure: a correction does not start another, even once the first is done.
    if (!marked) await startChecklistFor(ctx, viewer, args.employeeId, "offboarding");
    await setLoginOff(ctx, employee.userId, passed);
  },
});

/** Someone who left is back, or was marked by mistake: active again, with their login on. */
export const reinstate = mutation({
  args: { employeeId: v.id("employees") },
  handler: async (ctx, args) => {
    const viewer = await requireRole(ctx, "hr");
    // Read directly, as `former` does: someone whose login is off is not in staffLine.
    const employee = await ctx.db.get(args.employeeId);
    const user = employee ? await ctx.db.get(employee.userId) : null;
    if (!employee || !user) throw new Error("Employee not found.");
    requireMayReinstate(viewer, employee, user);

    await ctx.db.patch(args.employeeId, {
      status: "active",
      exitDate: undefined,
      exitReason: undefined,
    });
    await setLoginOff(ctx, employee.userId, false);
    await logAudit(ctx, viewer, {
      action: "employee.reinstate",
      entityTable: "employees",
      entityId: args.employeeId,
      employeeId: args.employeeId,
      summary: `Reinstated ${nameOf(user)}`,
      before: {
        status: employee.status,
        exitDate: employee.exitDate,
        exitReason: employee.exitReason,
      },
      after: { status: "active" },
    });
  },
});

/** The ex-employee list: everyone who resigned or was terminated, newest exit first. */
export const former = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireRole(ctx, "hr");
    // People who left are no longer in staffLine, so this reads `employees`
    // directly. Only here, in markExit, reinstate and leaverFor above, the
    // employee code check in update, and hrJobs.processExits; everything
    // about current staff goes through staffLine.
    const rows = (await ctx.db.query("employees").collect()).filter(
      (e) => e.status === "resigned" || e.status === "terminated",
    );
    const departments = new Map(
      (await ctx.db.query("hrDepartments").collect()).map((d) => [d._id, d.name]),
    );
    const out = await Promise.all(
      rows.map(async (e) => {
        // The account is gone when Users & Teams removed it.
        const user = await ctx.db.get(e.userId);
        // Exactly what reinstate would allow this viewer, so the button shows only where it works.
        let canReinstate = !!user;
        try {
          if (user) requireMayReinstate(viewer, e, user);
        } catch {
          canReinstate = false;
        }
        return {
          _id: e._id,
          canReinstate,
          name: user ? nameOf(user) : "Former employee",
          designation: user?.designation ?? "",
          avatarUrl: user?.avatarUrl ?? null,
          departmentName: e.departmentId
            ? (departments.get(e.departmentId) ?? null)
            : null,
          employmentType: e.employmentType ?? null,
          status: e.status,
          joiningDate: e.joiningDate ?? null,
          exitDate: e.exitDate ?? null,
          exitReason: e.exitReason ?? null,
          loginOff: user?.isDeactivated === true,
        };
      }),
    );
    return out.sort((a, b) =>
      (b.exitDate ?? "").localeCompare(a.exitDate ?? ""),
    );
  },
});
