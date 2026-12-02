import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { closesLoop, hrmsRoleOf } from "./lib/hrmsRole";
import { employmentTypeValidator } from "./lib/hrValidators";
import { DEFAULT_SHIFT } from "./hrShifts";

// Moving what is worth keeping from the old HRMS app (hrms.ecultify.com):
// departments and who is in which, who reports to whom, employment type, work
// location, employee codes, leave types, holidays and the shift. Its
// attendance, balances and joining dates are placeholders and stay behind.
//
// Run from the CLI with the payload scripts/hrms-import-payload.py builds:
//   npx convex run hrImport:fromHrmsApp "$(cat payload.json)"
// It only fills what is empty here, so it can be run again and nothing
// doubles or overwrites what HR has since set. With dryRun it does the whole
// move, reports, and saves nothing.

const opt = v.optional(v.string());

export const fromHrmsApp = internalMutation({
  args: {
    dryRun: v.boolean(),
    departments: v.array(v.object({ key: v.string(), name: v.string(), code: v.string(), description: opt, headKey: opt })),
    people: v.array(
      v.object({
        /** Their id in the old app, which managerKey and headKey point at. */
        key: v.string(),
        /** Their task tracker users id, as the old app recorded it. */
        userId: opt,
        email: v.string(),
        name: v.string(),
        departmentKey: opt,
        managerKey: opt,
        employmentType: v.optional(employmentTypeValidator),
        workLocation: opt,
        employeeCode: opt,
        designation: opt,
      }),
    ),
    leaveTypes: v.array(
      v.object({
        name: v.string(),
        code: v.string(),
        annualQuota: v.number(),
        paid: v.boolean(),
        carryForward: v.optional(v.boolean()),
        maxCarryForward: v.optional(v.number()),
        accrueMonthly: v.optional(v.boolean()),
        creditBased: v.optional(v.boolean()),
        allowHalfDay: v.optional(v.boolean()),
      }),
    ),
    holidays: v.array(v.object({ name: v.string(), date: v.string(), optional: v.boolean() })),
    shift: v.optional(
      v.object({
        name: v.string(),
        startTime: v.string(),
        endTime: v.string(),
        graceMinutes: v.number(),
        fullDayMinutes: v.number(),
        halfDayMinutes: v.number(),
        workingDays: v.array(v.number()),
        timezone: v.string(),
      }),
    ),
  },
  handler: async (ctx, args) => {
    const report = {
      matched: 0,
      notMatched: [] as string[],
      hrRecordsMade: 0,
      departmentsMade: [] as string[],
      departmentSet: 0,
      reportsToSet: 0,
      reportsToSkipped: [] as string[],
      employmentTypeSet: 0,
      workLocationSet: 0,
      employeeCodeSet: 0,
      designationSet: 0,
      departmentHeadsSet: 0,
      leaveTypesMade: [] as string[],
      holidaysMade: [] as string[],
      shift: "none" as "none" | "made" | "updated" | "same" | "kept",
    };
    const same = (a: string, b: string) => a.replace(/\s+/g, "").toLowerCase() === b.replace(/\s+/g, "").toLowerCase();

    // People: by the task tracker id the old app kept, else by email. Staff only.
    const users = (await ctx.db.query("users").collect()).filter((u) => hrmsRoleOf(u, false));
    const rows = new Map<Id<"users">, Doc<"employees">>((await ctx.db.query("employees").collect()).map((e) => [e.userId, e]));
    const employeeOf = new Map<string, Id<"employees">>();
    for (const p of args.people) {
      const id = p.userId ? ctx.db.normalizeId("users", p.userId) : null;
      const byEmail = users.filter((u) => u.email?.toLowerCase() === p.email.trim().toLowerCase());
      const user = users.find((u) => u._id === id) ?? (byEmail.length === 1 ? byEmail[0] : undefined);
      if (!user) {
        report.notMatched.push(p.name);
        continue;
      }
      report.matched++;
      let row = rows.get(user._id);
      if (!row) {
        row = (await ctx.db.get(await ctx.db.insert("employees", { userId: user._id })))!;
        rows.set(user._id, row);
        report.hrRecordsMade++;
      }
      employeeOf.set(p.key, row._id);
      if (p.designation && !user.designation?.trim()) {
        await ctx.db.patch(user._id, { designation: p.designation });
        report.designationSet++;
      }
    }

    // Departments, by code.
    const departments = await ctx.db.query("hrDepartments").collect();
    const departmentOf = new Map<string, Id<"hrDepartments">>();
    for (const d of args.departments) {
      let have = departments.find((x) => same(x.code, d.code) || same(x.name, d.name));
      if (!have) {
        const id = await ctx.db.insert("hrDepartments", { name: d.name, code: d.code.toUpperCase(), description: d.description });
        have = (await ctx.db.get(id))!;
        departments.push(have);
        report.departmentsMade.push(d.name);
      }
      departmentOf.set(d.key, have._id);
      const head = d.headKey ? employeeOf.get(d.headKey) : undefined;
      if (head && !have.headId) {
        await ctx.db.patch(have._id, { headId: head });
        report.departmentHeadsSet++;
      }
    }

    // Each person's HR facts: only where ours are still empty.
    const codes = new Set([...rows.values()].map((e) => e.employeeCode).filter(Boolean));
    for (const p of args.people) {
      const employeeId = employeeOf.get(p.key);
      const row = employeeId ? await ctx.db.get(employeeId) : null;
      if (!row) continue;
      const patch: Partial<Doc<"employees">> = {};
      const departmentId = p.departmentKey ? departmentOf.get(p.departmentKey) : undefined;
      if (departmentId && !row.departmentId) {
        patch.departmentId = departmentId;
        report.departmentSet++;
      }
      if (p.employmentType && !row.employmentType) {
        patch.employmentType = p.employmentType;
        report.employmentTypeSet++;
      }
      if (p.workLocation && !row.workLocation) {
        patch.workLocation = p.workLocation;
        report.workLocationSet++;
      }
      if (p.employeeCode && !row.employeeCode && !codes.has(p.employeeCode)) {
        patch.employeeCode = p.employeeCode;
        codes.add(p.employeeCode);
        report.employeeCodeSet++;
      }
      if (Object.keys(patch).length) await ctx.db.patch(row._id, patch);
    }

    // Who reports to whom, one at a time so a loop in the old data is caught.
    const line = new Map<Id<"employees">, Id<"employees"> | undefined>(
      (await ctx.db.query("employees").collect()).map((e) => [e._id, e.managerId]),
    );
    for (const p of args.people) {
      const employeeId = employeeOf.get(p.key);
      if (!employeeId || !p.managerKey || line.get(employeeId)) continue;
      const managerId = employeeOf.get(p.managerKey);
      if (!managerId || closesLoop(line, employeeId, managerId)) {
        report.reportsToSkipped.push(p.name);
        continue;
      }
      await ctx.db.patch(employeeId, { managerId });
      line.set(employeeId, managerId);
      report.reportsToSet++;
    }

    // Each one made joins the list, so a code or date repeated in the old data goes in once.
    const types = await ctx.db.query("hrLeaveTypes").collect();
    for (const t of args.leaveTypes) {
      if (types.some((x) => same(x.code, t.code) || same(x.name, t.name))) continue;
      types.push((await ctx.db.get(await ctx.db.insert("hrLeaveTypes", { ...t, active: true })))!);
      report.leaveTypesMade.push(t.name);
    }

    const holidays = await ctx.db.query("hrHolidays").collect();
    for (const h of args.holidays) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(h.date) || holidays.some((x) => x.date === h.date)) continue;
      holidays.push((await ctx.db.get(await ctx.db.insert("hrHolidays", { ...h, year: Number(h.date.slice(0, 4)) })))!);
      report.holidaysMade.push(`${h.date} ${h.name}`);
    }

    if (args.shift) {
      const shifts = await ctx.db.query("hrShifts").collect();
      const mine = shifts.find((s) => same(s.name, args.shift!.name));
      const hours = (s: { startTime: string; endTime: string; workingDays: number[] }) =>
        `${s.startTime}-${s.endTime}-${s.workingDays.join()}`;
      if (!mine) {
        await ctx.db.insert("hrShifts", { ...args.shift, isDefault: !shifts.some((s) => s.isDefault), active: true });
        report.shift = "made";
      } else if (hours(mine) === hours(args.shift)) {
        report.shift = "same";
      } else if (hours(mine) === hours(DEFAULT_SHIFT)) {
        // The office's hours, which a shift made here by default does not know.
        // ponytail: a shift still on the seeded hours reads as never set; HR
        // setting exactly those hours by hand would be corrected too.
        await ctx.db.patch(mine._id, { startTime: args.shift.startTime, endTime: args.shift.endTime, workingDays: args.shift.workingDays });
        report.shift = "updated";
      } else report.shift = "kept"; // HR has set its hours here since.
    }

    // Throwing undoes every write above: one path for the trial and the real move.
    if (args.dryRun) throw new Error(`DRY RUN, nothing saved:\n${JSON.stringify(report, null, 2)}`);
    return report;
  },
});
