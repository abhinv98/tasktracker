import { v } from "convex/values";
import { query } from "./_generated/server";
import { requireViewer, staffLine } from "./lib/hrms";
import { hrmsRoleOf } from "./lib/hrmsRole";
import { indiaDate } from "./lib/hrDates";
import { decorate, visibleTo } from "./hrEmployees";
import { isWorkingDayOn, resolveShift } from "./hrShifts";

/**
 * Org chart and the person hover card. Both are read-only views over the
 * staff line, each person cut down to what the viewer may see
 * (hrEmployees.visibleTo); a field they may not see reads as null.
 */

/** Every current employee with the fields the chart needs to draw and filter. */
export const chart = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireViewer(ctx);
    const employees = await staffLine(ctx);
    const reportCounts = new Map<string, number>();
    for (const e of employees) {
      if (e.managerId)
        reportCounts.set(e.managerId, (reportCounts.get(e.managerId) ?? 0) + 1);
    }
    const people = (
      await Promise.all(
        employees
          // People who have left drop off the chart; their reports show as unassigned
          // until someone reassigns them.
          .filter((e) => e.status !== "resigned" && e.status !== "terminated")
          .map(async (e) => {
            const reportCount = reportCounts.get(e._id) ?? 0;
            const seen = visibleTo(viewer, {
              ...(await decorate(ctx, e, employees)),
              role: hrmsRoleOf(e.user, reportCount > 0),
            });
            return {
              _id: seen._id,
              name: seen.name,
              designation: seen.designation,
              email: seen.email ?? null,
              role: seen.role ?? null,
              status: seen.status ?? null,
              managerId: seen.managerId ?? null,
              departmentId: seen.departmentId ?? null,
              departmentName: seen.departmentName,
              avatarUrl: seen.avatarUrl ?? null,
              reportCount,
            };
          }),
      )
    ).sort((a, b) => a.name.localeCompare(b.name));
    return {
      people,
      viewer: {
        _id: viewer._id,
        managerId: viewer.managerId ?? null,
        departmentId: viewer.departmentId ?? null,
      },
    };
  },
});

/** Light card for the hover preview: who they are, who they report to, and whether they are in today. */
export const cardFor = query({
  args: { employeeId: v.id("employees") },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const line = await staffLine(ctx);
    const e = line.find((p) => p._id === args.employeeId);
    if (!e) return null;

    const date = indiaDate();
    const record = await ctx.db
      .query("hrAttendance")
      .withIndex("by_employee_and_date", (q) =>
        q.eq("employeeId", e._id).eq("date", date),
      )
      .unique();
    let todayStatus = record?.status ?? null;
    // Their shift's days off, as in the attendance views; Monday to Friday without one.
    if (!todayStatus && !isWorkingDayOn(await resolveShift(ctx, e), date)) todayStatus = "weekend";
    if (!todayStatus) {
      const holidays = await ctx.db
        .query("hrHolidays")
        .withIndex("by_year", (q) => q.eq("year", Number(date.slice(0, 4))))
        .collect();
      if (holidays.some((h) => h.date === date && !h.optional))
        todayStatus = "holiday";
    }

    const seen = visibleTo(viewer, {
      ...(await decorate(ctx, e, line)),
      todayStatus,
      checkInAt: record?.checkInAt ?? null,
      checkOutAt: record?.checkOutAt ?? null,
    });
    return {
      _id: seen._id,
      name: seen.name,
      designation: seen.designation,
      department: seen.departmentName,
      managerId: seen.managerId ?? null,
      managerName: seen.managerName,
      email: seen.email ?? null,
      phone: seen.phone ?? null,
      avatarUrl: seen.avatarUrl ?? null,
      status: seen.status ?? null,
      workMode: seen.workMode ?? null,
      /** null on a working day means "not checked in yet". Also null for a viewer who may not see it. */
      todayStatus: seen.todayStatus ?? null,
      checkInAt: seen.checkInAt ?? null,
      checkOutAt: seen.checkOutAt ?? null,
    };
  },
});
