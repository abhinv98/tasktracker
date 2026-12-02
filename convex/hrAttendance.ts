import { v } from "convex/values";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { Doc } from "./_generated/dataModel";
import {
  diffFields,
  joiningDateOf,
  logAudit,
  nameOf,
  readSettings,
  refuseOwn,
  requireRole,
  requireViewer,
  staffLine,
  staffOne,
  visibleEmployeeIds,
  writeSettings,
} from "./lib/hrms";
import { atLeast } from "./lib/hrmsRole";
import {
  attendanceStatusValidator,
  workModeValidator,
} from "./lib/hrValidators";
import { eachDay, isWeekend, monthRange, parseDateKey, toDateKey } from "./lib/hrDates";
import {
  ensureDefaultShift,
  isWorkingDayOn,
  lateMinutesFor,
  overtimeMinutesFor,
  resolveShift,
  type ShiftLike,
} from "./hrShifts";

const geoValidator = v.object({
  lat: v.number(),
  lng: v.number(),
  accuracy: v.optional(v.number()),
});

/** Today's record for the signed-in employee, plus the shift it is measured against. */
export const today = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireViewer(ctx);
    const date = toDateKey(Date.now() + 19_800_000);
    const record = await ctx.db
      .query("hrAttendance")
      .withIndex("by_employee_and_date", (q) =>
        q.eq("employeeId", viewer._id).eq("date", date),
      )
      .unique();
    const shift = await resolveShift(ctx, viewer);
    return {
      date,
      record,
      shift: {
        name: shift.name,
        startTime: shift.startTime,
        endTime: shift.endTime,
        graceMinutes: shift.graceMinutes,
        fullDayMinutes: shift.fullDayMinutes,
        halfDayMinutes: shift.halfDayMinutes,
        timezone: shift.timezone,
        workingToday: isWorkingDayOn(shift, date),
      },
    };
  },
});

/** The first India date the nightly jobs mark absence on; null until HR starts attendance. */
export const startDate = query({
  args: {},
  handler: async (ctx) => {
    await requireViewer(ctx);
    return { startsOn: (await readSettings(ctx))?.attendanceStartsOn ?? null };
  },
});

/** HR starts attendance from a date (YYYY-MM-DD, India), or stops it with null. */
export const setStartDate = mutation({
  args: { startsOn: v.union(v.string(), v.null()) },
  handler: async (ctx, { startsOn }) => {
    const viewer = await requireRole(ctx, "hr");
    if (startsOn !== null) {
      const ms = parseDateKey(startsOn).getTime();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(startsOn) || Number.isNaN(ms) || toDateKey(ms) !== startsOn) {
        throw new Error("Give the start date as YYYY-MM-DD.");
      }
    }
    const before = (await readSettings(ctx))?.attendanceStartsOn ?? null;
    if (before === startsOn) return;
    await writeSettings(ctx, { attendanceStartsOn: startsOn ?? undefined });
    await logAudit(ctx, viewer, {
      action: "attendance.startDate",
      entityTable: "hrSettings",
      entityId: "attendanceStartsOn",
      summary: startsOn ? `Attendance is counted from ${startsOn}` : "Attendance is not counted yet",
      before: { startsOn: before },
      after: { startsOn },
    });
  },
});

export const checkIn = mutation({
  args: {
    mode: v.optional(workModeValidator),
    geo: v.optional(geoValidator),
  },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const now = Date.now();
    const date = toDateKey(now + 19_800_000);
    const existing = await ctx.db
      .query("hrAttendance")
      .withIndex("by_employee_and_date", (q) =>
        q.eq("employeeId", viewer._id).eq("date", date),
      )
      .unique();

    if (existing?.checkInAt) throw new Error("You already checked in today.");

    // First check-in ever seeds the default shift so lateness has a baseline.
    await ensureDefaultShift(ctx);
    const shift = await resolveShift(ctx, viewer);
    const lateMinutes = isWorkingDayOn(shift, date)
      ? lateMinutesFor(now, shift)
      : 0;
    // Client IP is not available inside a mutation; geo/mode are the soft
    // signals we can record. Neither is ever used to block.
    const signals = {
      mode: args.mode ?? viewer.workMode,
      geo: args.geo,
      lateMinutes,
    };

    if (existing) {
      await ctx.db.patch(existing._id, {
        checkInAt: now,
        status: existing.leaveRequestId ? existing.status : "present",
        source: "web",
        ...signals,
      });
      return existing._id;
    }
    return await ctx.db.insert("hrAttendance", {
      employeeId: viewer._id,
      date,
      checkInAt: now,
      status: "present",
      source: "web",
      ...signals,
    });
  },
});

export const checkOut = mutation({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireViewer(ctx);
    const date = toDateKey(Date.now() + 19_800_000);
    const existing = await ctx.db
      .query("hrAttendance")
      .withIndex("by_employee_and_date", (q) =>
        q.eq("employeeId", viewer._id).eq("date", date),
      )
      .unique();

    if (!existing?.checkInAt) throw new Error("You have not checked in today.");
    if (existing.checkOutAt) throw new Error("You already checked out today.");

    const shift = await resolveShift(ctx, viewer);
    const checkOutAt = Date.now();
    const workedMinutes = Math.round(
      (checkOutAt - existing.checkInAt) / 60_000,
    );
    await ctx.db.patch(existing._id, {
      checkOutAt,
      workedMinutes,
      overtimeMinutes: overtimeMinutesFor(workedMinutes, shift),
      status: existing.leaveRequestId
        ? existing.status
        : workedMinutes < shift.halfDayMinutes
          ? "half_day"
          : "present",
    });
  },
});

/** Month grid for one employee (self, a report, or anyone if HR). */
export const forEmployeeMonth = query({
  args: {
    employeeId: v.optional(v.id("employees")),
    year: v.number(),
    month: v.number(),
  },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const employeeId = args.employeeId ?? viewer._id;

    const scope = await visibleEmployeeIds(ctx, viewer);
    if (scope !== "all" && !scope.includes(employeeId)) {
      throw new Error("You do not have access to these attendance records.");
    }

    const { start, end } = monthRange(args.year, args.month);
    const records = await ctx.db
      .query("hrAttendance")
      .withIndex("by_employee_and_date", (q) =>
        q.eq("employeeId", employeeId).gte("date", start).lte("date", end),
      )
      .collect();

    const holidays = await ctx.db
      .query("hrHolidays")
      .withIndex("by_year", (q) => q.eq("year", args.year))
      .collect();
    const holidayByDate = new Map(holidays.map((h) => [h.date, h.name]));
    const byDate = new Map(records.map((r) => [r.date, r]));
    const todayKey = toDateKey(Date.now() + 19_800_000);
    const employee = await staffOne(ctx, employeeId);
    // Their shift says which days they work; Saturday and Sunday when they left.
    const shift = employee ? await resolveShift(ctx, employee) : null;

    const days = eachDay(start, end).map((date) => {
      const record = byDate.get(date);
      const holiday = holidayByDate.get(date);
      // Days outside their tenure aren't theirs to account for.
      const employed =
        !!employee &&
        date >= joiningDateOf(employee) &&
        (!employee.exitDate || date <= employee.exitDate);

      let status = record?.status;
      if (!status) {
        if (!workingOn(shift, date)) status = "weekend";
        else if (holiday) status = "holiday";
        else if (date <= todayKey && employed) status = "absent";
      }
      return {
        date,
        status: status ?? null,
        holidayName: holiday ?? null,
        checkInAt: record?.checkInAt ?? null,
        checkOutAt: record?.checkOutAt ?? null,
        workedMinutes: record?.workedMinutes ?? null,
        lateMinutes: record?.lateMinutes ?? null,
        overtimeMinutes: record?.overtimeMinutes ?? null,
        mode: record?.mode ?? null,
        note: record?.note ?? null,
        source: record?.source ?? null,
        isFuture: date > todayKey,
        outsideTenure: !employed,
      };
    });

    const present = days.filter((d) => d.status === "present").length;
    const halfDays = days.filter((d) => d.status === "half_day").length;
    const absent = days.filter((d) => d.status === "absent").length;
    const onLeave = days.filter((d) => d.status === "on_leave").length;
    const totalMinutes = days.reduce((s, d) => s + (d.workedMinutes ?? 0), 0);

    return {
      days,
      summary: {
        present,
        halfDays,
        absent,
        onLeave,
        totalHours: Math.round((totalMinutes / 60) * 10) / 10,
      },
    };
  },
});

type AttendanceStatus = Doc<"hrAttendance">["status"];

/** A working day on this shift; with no shift, Monday to Friday. */
export function workingOn(shift: ShiftLike | null | undefined, date: string) {
  return shift ? isWorkingDayOn(shift, date) : !isWeekend(date);
}

/** Each person's shift, for working out their off days. */
async function shiftsOf(ctx: QueryCtx, people: Doc<"employees">[]) {
  return new Map(await Promise.all(people.map(async (e) => [e._id, await resolveShift(ctx, e)] as const)));
}

/**
 * Whether someone should appear on the roster for a given day. Tenure decides,
 * not status: a person on notice is still expected in until their last day,
 * and a leaver with no exit date recorded is treated as gone.
 */
export function employedOn(employee: Doc<"employees">, date: string) {
  if (joiningDateOf(employee) > date) return false;
  if (employee.exitDate) return employee.exitDate >= date;
  return employee.status !== "resigned" && employee.status !== "terminated";
}

/**
 * Who is in on a given day, with department, note and the day's own context.
 * Replaces `dayRoster` below; that one stays until the frontend using it is gone.
 */
export const rosterForDay = query({
  args: {
    date: v.optional(v.string()),
    departmentId: v.optional(v.id("hrDepartments")),
  },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const date = args.date ?? toDateKey(Date.now() + 19_800_000);
    const scope = await visibleEmployeeIds(ctx, viewer);

    const [records, employees, departments, holidays] = await Promise.all([
      ctx.db
        .query("hrAttendance")
        .withIndex("by_date", (q) => q.eq("date", date))
        .collect(),
      staffLine(ctx),
      ctx.db.query("hrDepartments").collect(),
      ctx.db
        .query("hrHolidays")
        .withIndex("by_year", (q) => q.eq("year", Number(date.slice(0, 4))))
        .collect(),
    ]);
    const byEmployee = new Map(records.map((r) => [r.employeeId, r]));
    const deptById = new Map(departments.map((d) => [d._id, d.name]));
    const holiday = holidays.find((h) => h.date === date) ?? null;
    const weekend = isWeekend(date);
    const todayKey = toDateKey(Date.now() + 19_800_000);

    const people = employees.filter(
      (e) =>
        (scope === "all" || scope.includes(e._id)) &&
        (!args.departmentId || e.departmentId === args.departmentId) &&
        employedOn(e, date),
    );
    const shiftOf = await shiftsOf(ctx, people);
    const rows = people
      .map((e) => {
        const record = byEmployee.get(e._id);
        let status: AttendanceStatus | null = record?.status ?? null;
        if (!status) {
          if (!workingOn(shiftOf.get(e._id), date)) status = "weekend";
          else if (holiday) status = "holiday";
          else if (date <= todayKey) status = "absent";
        }
        return {
          employeeId: e._id,
          name: nameOf(e.user),
          designation: e.user.designation ?? "",
          departmentId: e.departmentId ?? null,
          departmentName: e.departmentId
            ? (deptById.get(e.departmentId) ?? null)
            : null,
          avatarUrl: e.user.avatarUrl ?? null,
          status,
          checkInAt: record?.checkInAt ?? null,
          checkOutAt: record?.checkOutAt ?? null,
          workedMinutes: record?.workedMinutes ?? null,
          lateMinutes: record?.lateMinutes ?? null,
          overtimeMinutes: record?.overtimeMinutes ?? null,
          mode: record?.mode ?? null,
          note: record?.note ?? null,
          source: record?.source ?? null,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));

    return {
      date,
      isWeekend: weekend,
      holidayName: holiday?.name ?? null,
      isFuture: date > todayKey,
      rows,
    };
  },
});

/**
 * Every visible employee's status for every day in a range: the week and
 * month team views. Capped at six weeks so a mistyped range cannot pull the
 * whole table.
 */
export const rangeMatrix = query({
  args: {
    start: v.string(),
    end: v.string(),
    departmentId: v.optional(v.id("hrDepartments")),
    /** Narrow to one person (must be within the viewer's scope). */
    employeeId: v.optional(v.id("employees")),
  },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const scope = await visibleEmployeeIds(ctx, viewer);
    if (
      args.employeeId &&
      scope !== "all" &&
      !scope.includes(args.employeeId)
    ) {
      throw new Error("You do not have access to these attendance records.");
    }
    const dates = eachDay(args.start, args.end);
    if (dates.length === 0 || dates.length > 42) {
      throw new Error("Pick a range of up to six weeks.");
    }

    const years = [...new Set(dates.map((d) => Number(d.slice(0, 4))))];
    const [records, employees, departments, holidayLists] = await Promise.all([
      ctx.db
        .query("hrAttendance")
        .withIndex("by_date", (q) =>
          q.gte("date", args.start).lte("date", args.end),
        )
        .collect(),
      staffLine(ctx),
      ctx.db.query("hrDepartments").collect(),
      Promise.all(
        years.map((year) =>
          ctx.db
            .query("hrHolidays")
            .withIndex("by_year", (q) => q.eq("year", year))
            .collect(),
        ),
      ),
    ]);
    const holidayByDate = new Map(
      holidayLists.flat().map((h) => [h.date, h.name]),
    );
    const deptById = new Map(departments.map((d) => [d._id, d.name]));
    const byKey = new Map(records.map((r) => [`${r.employeeId}:${r.date}`, r]));
    const todayKey = toDateKey(Date.now() + 19_800_000);

    const days = dates.map((date) => ({
      date,
      isWeekend: isWeekend(date),
      holidayName: holidayByDate.get(date) ?? null,
      isToday: date === todayKey,
      isFuture: date > todayKey,
    }));

    const people = employees.filter(
      (e) =>
        (scope === "all" || scope.includes(e._id)) &&
        (!args.employeeId || e._id === args.employeeId) &&
        (!args.departmentId || e.departmentId === args.departmentId) &&
        // Show anyone employed on at least one day of the range.
        dates.some((d) => employedOn(e, d)),
    );
    const shiftOf = await shiftsOf(ctx, people);
    const rows = people
      .sort((a, b) => nameOf(a.user).localeCompare(nameOf(b.user)))
      .map((e) => {
        const cells = dates.map((date) => {
          const record = byKey.get(`${e._id}:${date}`);
          const employed = employedOn(e, date);
          let status: AttendanceStatus | null = record?.status ?? null;
          if (!status) {
            if (!workingOn(shiftOf.get(e._id), date)) status = "weekend";
            else if (holidayByDate.has(date)) status = "holiday";
            else if (date <= todayKey && employed) status = "absent";
          }
          return {
            date,
            status,
            checkInAt: record?.checkInAt ?? null,
            checkOutAt: record?.checkOutAt ?? null,
            workedMinutes: record?.workedMinutes ?? null,
            lateMinutes: record?.lateMinutes ?? null,
            overtimeMinutes: record?.overtimeMinutes ?? null,
            mode: record?.mode ?? null,
            note: record?.note ?? null,
            source: record?.source ?? null,
            outsideTenure: !employed,
          };
        });
        const count = (s: AttendanceStatus) =>
          cells.filter((c) => c.status === s).length;
        const minutes = cells.reduce(
          (sum, c) => sum + (c.workedMinutes ?? 0),
          0,
        );
        return {
          employeeId: e._id,
          name: nameOf(e.user),
          designation: e.user.designation ?? "",
          departmentName: e.departmentId
            ? (deptById.get(e.departmentId) ?? null)
            : null,
          avatarUrl: e.user.avatarUrl ?? null,
          cells,
          summary: {
            present: count("present"),
            halfDays: count("half_day"),
            absent: count("absent"),
            onLeave: count("on_leave"),
            late: cells.filter((c) => (c.lateMinutes ?? 0) > 0).length,
            totalHours: Math.round((minutes / 60) * 10) / 10,
          },
        };
      });

    const totals = days.map((day, i) => {
      const column = rows.map((r) => r.cells[i]);
      const count = (s: AttendanceStatus) =>
        column.filter((c) => c.status === s).length;
      return {
        date: day.date,
        present: count("present"),
        halfDay: count("half_day"),
        absent: count("absent"),
        onLeave: count("on_leave"),
      };
    });

    return {
      days,
      rows,
      totals,
      workingDays: days.filter((d) => !d.isWeekend && !d.holidayName).length,
      canEdit: atLeast(viewer.role, "hr"),
    };
  },
});

/** @deprecated Superseded by `rosterForDay`; remove once no client calls it. */
export const dayRoster = query({
  args: { date: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const date = args.date ?? toDateKey(Date.now() + 19_800_000);
    const scope = await visibleEmployeeIds(ctx, viewer);

    const records = await ctx.db
      .query("hrAttendance")
      .withIndex("by_date", (q) => q.eq("date", date))
      .collect();
    const byEmployee = new Map(records.map((r) => [r.employeeId, r]));

    let employees = await staffLine(ctx);
    employees = employees.filter(
      (e) =>
        e.status !== "resigned" &&
        e.status !== "terminated" &&
        (scope === "all" || scope.includes(e._id)),
    );
    const shiftOf = await shiftsOf(ctx, employees);

    return employees
      .map((e) => {
        const record = byEmployee.get(e._id);
        return {
          employeeId: e._id,
          name: nameOf(e.user),
          designation: e.user.designation ?? "",
          avatarUrl: e.user.avatarUrl ?? null,
          status: record?.status ?? (workingOn(shiftOf.get(e._id), date) ? "absent" : "weekend"),
          checkInAt: record?.checkInAt ?? null,
          checkOutAt: record?.checkOutAt ?? null,
          workedMinutes: record?.workedMinutes ?? null,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  },
});

/** HR override for corrections and back-dated entries. */
export const upsertManual = mutation({
  args: {
    employeeId: v.id("employees"),
    date: v.string(),
    status: attendanceStatusValidator,
    checkInAt: v.optional(v.number()),
    checkOutAt: v.optional(v.number()),
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const viewer = await requireRole(ctx, "hr");
    refuseOwn(viewer, args.employeeId, "attendance");
    if (args.checkInAt && args.checkOutAt && args.checkOutAt <= args.checkInAt) {
      throw new Error("Check-out must be after check-in.");
    }
    const employee = await staffOne(ctx, args.employeeId);
    if (!employee) throw new Error("Employee not found.");
    const shift = await resolveShift(ctx, employee);
    const workedMinutes =
      args.checkInAt && args.checkOutAt
        ? Math.round((args.checkOutAt - args.checkInAt) / 60_000)
        : undefined;
    const derived = {
      workedMinutes,
      lateMinutes:
        args.checkInAt && isWorkingDayOn(shift, args.date)
          ? lateMinutesFor(args.checkInAt, shift)
          : undefined,
      overtimeMinutes:
        workedMinutes !== undefined
          ? overtimeMinutesFor(workedMinutes, shift)
          : undefined,
    };

    const existing = await ctx.db
      .query("hrAttendance")
      .withIndex("by_employee_and_date", (q) =>
        q.eq("employeeId", args.employeeId).eq("date", args.date),
      )
      .unique();

    const patch = {
      status: args.status,
      checkInAt: args.checkInAt,
      checkOutAt: args.checkOutAt,
      note: args.note,
      source: "manual" as const,
      ...derived,
    };
    const summary = `Set ${nameOf(employee.user)}'s ${args.date} to ${args.status}`;

    if (existing) {
      const { before, after } = diffFields(existing, patch);
      await ctx.db.patch(existing._id, patch);
      await logAudit(ctx, viewer, {
        action: "attendance.edit",
        entityTable: "hrAttendance",
        entityId: existing._id,
        employeeId: args.employeeId,
        summary,
        before,
        after,
      });
      return existing._id;
    }
    const id = await ctx.db.insert("hrAttendance", {
      employeeId: args.employeeId,
      date: args.date,
      ...patch,
    });
    await logAudit(ctx, viewer, {
      action: "attendance.edit",
      entityTable: "hrAttendance",
      entityId: id,
      employeeId: args.employeeId,
      summary,
      after: patch,
    });
    return id;
  },
});

/** Company-wide attendance percentage per department for the current month. */
export const departmentSummary = query({
  args: { year: v.number(), month: v.number() },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    if (!atLeast(viewer.role, "manager")) return [];

    const { start, end } = monthRange(args.year, args.month);
    const workingDays = eachDay(start, end).filter((d) => !isWeekend(d)).length;

    const employees = await staffLine(ctx);
    const departments = await ctx.db.query("hrDepartments").collect();
    const records = await ctx.db.query("hrAttendance").collect();
    const inRange = records.filter((r) => r.date >= start && r.date <= end);

    return departments.map((d) => {
      const members = employees.filter((e) => e.departmentId === d._id);
      const memberIds = new Set(members.map((m) => m._id));
      const presentCount = inRange.filter(
        (r) =>
          memberIds.has(r.employeeId) &&
          (r.status === "present" || r.status === "half_day"),
      ).length;
      const expected = members.length * workingDays;
      return {
        departmentId: d._id,
        name: d.name,
        headcount: members.length,
        attendanceRate:
          expected === 0 ? 0 : Math.round((presentCount / expected) * 100),
      };
    });
  },
});
