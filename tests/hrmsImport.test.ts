/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { describe, it, expect } from "vitest";
import schema from "../convex/schema";
import { internal } from "../convex/_generated/api";

// Moving the old HRMS app's data across (convex/hrImport.ts).
const modules = import.meta.glob("../convex/**/*.{ts,js}");

async function setup() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const user = (name: string, extra: Record<string, unknown> = {}) =>
      ctx.db.insert("users", { name, email: `${name}@example.test`, role: "employee", ...extra });
    const lead = await user("lead", { designation: "Design Lead" });
    const asha = await user("asha");
    const ravi = await user("ravi");
    const freelancer = await user("freelancer", { isFreelancer: true });
    // Asha already has an HR record with a location HR typed in; that must survive.
    const ashaRow = await ctx.db.insert("employees", { userId: asha, workLocation: "Pune" });
    return { lead, asha, ravi, freelancer, ashaRow };
  });
  const payload = (dryRun: boolean) => ({
    dryRun,
    departments: [{ key: "d1", name: "Design", code: "des", headKey: "e-lead" }],
    people: [
      { key: "e-lead", userId: ids.lead, email: "lead@example.test", name: "lead", departmentKey: "d1", employmentType: "partner" as const, employeeCode: "ECU-0001", designation: "Founder", managerKey: "e-asha" },
      { key: "e-asha", userId: ids.asha, email: "asha@example.test", name: "asha", departmentKey: "d1", managerKey: "e-lead", employmentType: "full_time" as const, workLocation: "Mumbai", employeeCode: "ECU-0002", designation: "Designer" },
      // No task tracker id on this one: matched by email.
      { key: "e-ravi", email: "RAVI@example.test", name: "ravi", departmentKey: "d1", managerKey: "e-gone", employeeCode: "ECU-0002" },
      { key: "e-free", userId: ids.freelancer, email: "freelancer@example.test", name: "freelancer" },
      { key: "e-gone", email: "nobody@example.test", name: "Nobody Here" },
    ],
    leaveTypes: [{ name: "Casual leave", code: "CL", annualQuota: 12, paid: true }],
    holidays: [
      { name: "Christmas", date: "2026-12-25", optional: false },
      { name: "Bad date", date: "25/12/2026", optional: false },
    ],
    shift: { name: "General", startTime: "10:30", endTime: "19:30", graceMinutes: 15, fullDayMinutes: 480, halfDayMinutes: 240, workingDays: [1, 2, 3, 4, 5], timezone: "Asia/Kolkata" },
  });
  return { t, ids, payload };
}

describe("moving the old HRMS app's data", () => {
  it("a dry run reports and saves nothing", async () => {
    const { t, payload } = await setup();
    await expect(t.mutation(internal.hrImport.fromHrmsApp, payload(true))).rejects.toThrow(/DRY RUN, nothing saved[\s\S]*"matched": 3/);
    expect(await t.run((ctx) => ctx.db.query("hrDepartments").collect())).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("employees").collect())).toHaveLength(1);
    expect(await t.run((ctx) => ctx.db.query("hrShifts").collect())).toEqual([]);
  });

  it("fills what is empty, reports what it could not place, and changes nothing the second time", async () => {
    const { t, ids, payload } = await setup();
    const first = await t.mutation(internal.hrImport.fromHrmsApp, payload(false));
    expect(first).toMatchObject({
      matched: 3,
      // The freelancer has no HRMS, and one person is not in the task tracker at all.
      notMatched: ["freelancer", "Nobody Here"],
      hrRecordsMade: 2,
      departmentsMade: ["Design"],
      departmentSet: 3,
      departmentHeadsSet: 1,
      // The old data has a loop (the lead under Asha, Asha under the lead): the first link is kept,
      // the one that would close it is skipped and named. Ravi's manager is unknown.
      reportsToSet: 1,
      reportsToSkipped: ["asha", "ravi"],
      employmentTypeSet: 2,
      // Asha's location was already set by HR; Ravi's code is a duplicate of Asha's.
      workLocationSet: 0,
      employeeCodeSet: 2,
      // The lead already had a designation; Asha had none.
      designationSet: 1,
      leaveTypesMade: ["Casual leave"],
      holidaysMade: ["2026-12-25 Christmas"],
      shift: "made",
    });
    const state = await t.run(async (ctx) => {
      const rows = await ctx.db.query("employees").collect();
      const of = (u: string) => rows.find((r) => r.userId === u)!;
      return {
        lead: of(ids.lead),
        asha: of(ids.asha),
        ravi: of(ids.ravi),
        leadUser: await ctx.db.get(ids.lead),
        ashaUser: await ctx.db.get(ids.asha),
        dept: (await ctx.db.query("hrDepartments").collect())[0],
        shift: (await ctx.db.query("hrShifts").collect())[0],
        freelancerRows: rows.filter((r) => r.userId === ids.freelancer).length,
      };
    });
    expect(state.lead.managerId).toBe(state.asha._id);
    expect(state.asha.managerId).toBeUndefined();
    expect(state.asha).toMatchObject({ workLocation: "Pune", employmentType: "full_time", employeeCode: "ECU-0002", departmentId: state.dept._id });
    expect(state.lead).toMatchObject({ employmentType: "partner", employeeCode: "ECU-0001" });
    expect(state.ravi.employeeCode).toBeUndefined();
    expect(state.ravi.managerId).toBeUndefined();
    expect(state.leadUser?.designation).toBe("Design Lead");
    expect(state.ashaUser?.designation).toBe("Designer");
    expect(state.dept).toMatchObject({ code: "DES", headId: state.lead._id });
    expect(state.shift).toMatchObject({ startTime: "10:30", isDefault: true, active: true });
    expect(state.freelancerRows).toBe(0);

    const second = await t.mutation(internal.hrImport.fromHrmsApp, payload(false));
    expect(second).toMatchObject({
      matched: 3,
      hrRecordsMade: 0,
      departmentsMade: [],
      departmentSet: 0,
      departmentHeadsSet: 0,
      reportsToSet: 0,
      employmentTypeSet: 0,
      employeeCodeSet: 0,
      designationSet: 0,
      leaveTypesMade: [],
      holidaysMade: [],
      shift: "same",
    });
    expect(await t.run((ctx) => ctx.db.query("employees").collect())).toHaveLength(3);
    expect(await t.run((ctx) => ctx.db.query("hrLeaveTypes").collect())).toHaveLength(1);
  });

  it("corrects the hours of a shift of the same name made here by default", async () => {
    const { t, payload } = await setup();
    await t.run((ctx) =>
      ctx.db.insert("hrShifts", { name: "General", startTime: "09:30", endTime: "18:30", graceMinutes: 15, fullDayMinutes: 480, halfDayMinutes: 240, workingDays: [1, 2, 3, 4, 5], timezone: "Asia/Kolkata", isDefault: true, active: true }),
    );
    expect(await t.mutation(internal.hrImport.fromHrmsApp, payload(false))).toMatchObject({ shift: "updated" });
    expect(await t.run((ctx) => ctx.db.query("hrShifts").collect())).toMatchObject([{ startTime: "10:30", endTime: "19:30", isDefault: true }]);
  });

  it("a leave type code or a holiday date repeated in the old data goes in once", async () => {
    const { t, payload } = await setup();
    const p = payload(false);
    p.leaveTypes.push({ name: "Casual Leave (old)", code: "cl", annualQuota: 10, paid: true });
    p.holidays.push({ name: "Xmas", date: "2026-12-25", optional: true });
    expect(await t.mutation(internal.hrImport.fromHrmsApp, p)).toMatchObject({
      leaveTypesMade: ["Casual leave"],
      holidaysMade: ["2026-12-25 Christmas"],
    });
    expect(await t.run((ctx) => ctx.db.query("hrLeaveTypes").collect())).toHaveLength(1);
    expect(await t.run((ctx) => ctx.db.query("hrHolidays").collect())).toHaveLength(1);
  });

  it("leaves a shift's hours alone once HR has set them here", async () => {
    const { t, payload } = await setup();
    await t.mutation(internal.hrImport.fromHrmsApp, payload(false));
    // HR moves the office to 10:00 after the move; running it again must not undo that.
    await t.run(async (ctx) => {
      const shift = (await ctx.db.query("hrShifts").first())!;
      await ctx.db.patch(shift._id, { startTime: "10:00", endTime: "19:00" });
    });
    expect(await t.mutation(internal.hrImport.fromHrmsApp, payload(false))).toMatchObject({ shift: "kept" });
    expect(await t.run((ctx) => ctx.db.query("hrShifts").collect())).toMatchObject([{ startTime: "10:00", endTime: "19:00" }]);
  });
});
