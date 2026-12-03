import { v } from "convex/values";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { Doc, Id } from "./_generated/dataModel";
import {
  diffFields,
  displayPerson,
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
  type StaffRow,
  type Viewer,
} from "./lib/hrms";
import { atLeast, maySetManager } from "./lib/hrmsRole";
import { markDayStale } from "./hrPayroll";
import {
  attendanceStatusValidator,
  locationModeValidator,
  pointValidator,
} from "./lib/hrValidators";
import { DEFAULT_MAX_ACCURACY, locationVerdict, type Point } from "./lib/hrGeo";
import { dateLabel, eachDay, indiaDate, isWeekend, monthRange, parseDateKey, toDateKey } from "./lib/hrDates";
import { remoteDay } from "./hrWorkFromHome";
import {
  ensureDefaultShift,
  isWorkingDayOn,
  lateMinutesFor,
  overtimeMinutesFor,
  resolveShift,
  type ShiftLike,
} from "./hrShifts";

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
    const day = await remoteDay(ctx, viewer, date);
    return {
      date,
      record: record ? withPlace(viewer, record, await officeNames(ctx)) : null,
      // What check-in will record: never the person's pick (checkIn).
      workMode: {
        mode: day.remote ? ("remote" as const) : ("office" as const),
        approvedBy: day.request?.decidedBy ? (await displayPerson(ctx, new Map(), day.request.decidedBy)).name : null,
      },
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

/** Where check-in and check-out stand for the caller: HR's settings, their own agreement and their phone. */
export const locationSettings = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireViewer(ctx);
    const settings = await readSettings(ctx);
    const device = await ctx.db
      .query("hrDevices")
      .withIndex("by_employee", (q) => q.eq("employeeId", viewer._id))
      .first();
    return {
      mode: settings?.locationMode ?? "off",
      maxAccuracyMeters: settings?.maxAccuracyMeters ?? DEFAULT_MAX_ACCURACY,
      oneDevice: settings?.oneDevice ?? false,
      agreedAt: viewer.locationConsentAt ?? null,
      // Never the id itself: that would let anyone signed in as them send it from another phone.
      device: device
        ? {
            label: device.label ?? null,
            registeredAt: device.registeredAt,
            lastUsedAt: device.lastUsedAt,
          }
        : null,
    };
  },
});

/** HR sets the location mode, the worst accuracy accepted and one phone per person. Leave a field out to keep it. */
export const setLocationSettings = mutation({
  args: {
    mode: v.optional(locationModeValidator),
    maxAccuracyMeters: v.optional(v.number()),
    oneDevice: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const viewer = await requireRole(ctx, "hr");
    if (args.maxAccuracyMeters !== undefined && !(args.maxAccuracyMeters >= 10 && args.maxAccuracyMeters <= 1000)) {
      throw new Error("Max accuracy must be between 10 and 1000 metres.");
    }
    const settings = await readSettings(ctx);
    const { before, after, changed } = diffFields(
      {
        locationMode: settings?.locationMode ?? "off",
        maxAccuracyMeters: settings?.maxAccuracyMeters ?? DEFAULT_MAX_ACCURACY,
        oneDevice: settings?.oneDevice ?? false,
      },
      { locationMode: args.mode, maxAccuracyMeters: args.maxAccuracyMeters, oneDevice: args.oneDevice },
    );
    if (changed.length === 0) return;
    await writeSettings(ctx, after);
    const said = [
      after.locationMode && `location ${after.locationMode}`,
      after.maxAccuracyMeters !== undefined && `max accuracy ${after.maxAccuracyMeters} m`,
      after.oneDevice !== undefined && `one phone per person ${after.oneDevice ? "on" : "off"}`,
    ].filter(Boolean);
    await logAudit(ctx, viewer, {
      action: "attendance.location",
      entityTable: "hrSettings",
      entityId: "location",
      summary: `Check-in settings: ${said.join(", ")}`,
      before,
      after,
    });
  },
});

/** The caller agrees to their location being kept at check-in and check-out. */
export const agreeLocation = mutation({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireViewer(ctx);
    if (!viewer.locationConsentAt) await ctx.db.patch(viewer._id, { locationConsentAt: Date.now() });
  },
});

/** Who has a registered phone and when it was last used, and whether this viewer may reset it. HR and above. */
export const devices = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireRole(ctx, "hr");
    const staff = new Map((await staffLine(ctx)).map((e) => [e._id, e]));
    return (await ctx.db.query("hrDevices").collect())
      .filter((d) => staff.has(d.employeeId))
      .map((d) => {
        const person = staff.get(d.employeeId)!;
        return {
          employeeId: d.employeeId,
          name: nameOf(person.user),
          label: d.label ?? null,
          registeredAt: d.registeredAt,
          lastUsedAt: d.lastUsedAt,
          // resetDevice's rules: not their own unless a super admin, and only a super admin resets a super admin's.
          canReset: (viewer.role === "admin" || d.employeeId !== viewer._id) && maySetManager(viewer.role, person.user),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  },
});

/**
 * HR forgets someone's phone; their next check-in registers the one they use
 * then. Not their own, unless a super admin, and only a super admin resets a
 * super admin's.
 */
export const resetDevice = mutation({
  args: { employeeId: v.id("employees") },
  handler: async (ctx, args) => {
    const viewer = await requireRole(ctx, "hr");
    refuseOwn(viewer, args.employeeId, "registered phone");
    const employee = await staffOne(ctx, args.employeeId);
    if (!employee) throw new Error("Employee not found.");
    if (!maySetManager(viewer.role, employee.user)) {
      throw new Error("Only a super admin can reset a super admin's phone.");
    }
    const rows = await ctx.db
      .query("hrDevices")
      .withIndex("by_employee", (q) => q.eq("employeeId", args.employeeId))
      .collect();
    if (rows.length === 0) return;
    for (const row of rows) await ctx.db.delete(row._id);
    await logAudit(ctx, viewer, {
      action: "attendance.resetPhone",
      entityTable: "hrDevices",
      entityId: args.employeeId,
      employeeId: args.employeeId,
      summary: `Reset ${nameOf(employee.user)}'s phone`,
      before: rows.map((r) => ({ label: r.label ?? null, registeredAt: r.registeredAt })),
    });
  },
});

const deviceArgs = {
  /** A random id the phone keeps (8 to 100 characters). */
  deviceId: v.optional(v.string()),
  /** What the phone is, e.g. "iPhone", for HR's list. */
  deviceLabel: v.optional(v.string()),
};

/**
 * The location and phone rules for one check-in or check-out: throws the
 * refusal, else gives the office, distance and inside to keep (lib/hrGeo).
 */
async function placeCheck(
  ctx: MutationCtx,
  viewer: Viewer,
  a: {
    workMode: Doc<"hrAttendance">["mode"];
    geo?: Point;
    deviceId?: string;
    deviceLabel?: string;
    checkIn: boolean;
  },
) {
  const settings = await readSettings(ctx);
  const mode = settings?.locationMode ?? "off";
  if (a.deviceId !== undefined && (a.deviceId.length < 8 || a.deviceId.length > 100)) {
    throw new Error("This phone's id is not valid. Reload the page and try again.");
  }
  if (settings?.oneDevice) await onePhone(ctx, viewer, a);
  if (mode !== "off" && a.geo && !viewer.locationConsentAt) {
    throw new Error("Agree to location use first.");
  }
  const verdict = locationVerdict({
    mode,
    workMode: a.workMode,
    geo: a.geo,
    offices: mode === "off" ? [] : await ctx.db.query("hrOffices").collect(),
    maxAccuracyMeters: settings?.maxAccuracyMeters ?? DEFAULT_MAX_ACCURACY,
  });
  if (!verdict.ok) throw new Error(verdict.reason);
  return verdict;
}

/**
 * One phone per person, in any location mode: the first check-in from a phone
 * registers it, any other phone is refused, and so is a check-in or check-out
 * that names no phone (it could come from anywhere).
 */
async function onePhone(
  ctx: MutationCtx,
  viewer: Viewer,
  a: { deviceId?: string; deviceLabel?: string; checkIn: boolean },
) {
  if (!a.deviceId) throw new Error("This phone could not be identified. Reload the page and try again.");
  const now = Date.now();
  const mine = await ctx.db
    .query("hrDevices")
    .withIndex("by_employee", (q) => q.eq("employeeId", viewer._id))
    .collect();
  if (mine.length === 0) {
    if (a.checkIn) {
      await ctx.db.insert("hrDevices", {
        employeeId: viewer._id,
        deviceId: a.deviceId,
        label: a.deviceLabel?.trim().slice(0, 60) || undefined,
        registeredAt: now,
        lastUsedAt: now,
      });
    }
    return;
  }
  const same = mine.find((d) => d.deviceId === a.deviceId);
  if (!same) throw new Error("This is not the phone you checked in from before. Ask HR to reset your phone.");
  await ctx.db.patch(same._id, { lastUsedAt: now });
}

/**
 * Check in. The person never picks office or remote: the day is remote only
 * when HR set them remote or approved working from home today
 * (hrWorkFromHome), and then needs no location. Every other day, hybrid
 * included, is office, under HR's location rules. A remote day checked in from
 * inside an office is recorded as office.
 */
export const checkIn = mutation({
  args: {
    geo: v.optional(pointValidator),
    /** Set by the phone app when it checks in on its own. */
    auto: v.optional(v.boolean()),
    ...deviceArgs,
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
    const { remote } = await remoteDay(ctx, viewer, date);
    const place = await placeCheck(ctx, viewer, { ...args, workMode: remote ? "remote" : "office", checkIn: true });
    const mode = remote && !place.inside ? ("remote" as const) : ("office" as const);

    // First check-in ever seeds the default shift so lateness has a baseline.
    await ensureDefaultShift(ctx);
    const shift = await resolveShift(ctx, viewer);
    const lateMinutes = isWorkingDayOn(shift, date)
      ? lateMinutesFor(now, shift)
      : 0;
    // Client IP is not available inside a mutation. With the location mode
    // off, the point is kept as given and nothing blocks (placeCheck).
    const signals = {
      mode,
      geo: args.geo,
      officeId: place.officeId,
      distanceMeters: place.distanceMeters,
      inside: place.inside,
      auto: args.auto,
      lateMinutes,
    };

    if (existing) {
      const status = existing.leaveRequestId ? existing.status : "present";
      await ctx.db.patch(existing._id, { checkInAt: now, status, source: "web", ...signals });
      // A day HR had marked absent is now worked.
      await markDayStale(ctx, date, existing, { ...existing, status });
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
  args: {
    geo: v.optional(pointValidator),
    auto: v.optional(v.boolean()),
    ...deviceArgs,
  },
  handler: async (ctx, args) => {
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
    // Checked in remote, or allowed to work from home today: no location needed to leave.
    const remote = existing.mode === "remote" || (await remoteDay(ctx, viewer, date)).remote;
    const place = await placeCheck(ctx, viewer, { ...args, workMode: remote ? "remote" : "office", checkIn: false });

    const shift = await resolveShift(ctx, viewer);
    const checkOutAt = Date.now();
    const workedMinutes = Math.round(
      (checkOutAt - existing.checkInAt) / 60_000,
    );
    const status = existing.leaveRequestId
      ? existing.status
      : workedMinutes < shift.halfDayMinutes
        ? "half_day"
        : "present";
    // A short day costs half a day's pay.
    await markDayStale(ctx, date, existing, { ...existing, status });
    await ctx.db.patch(existing._id, {
      checkOutAt,
      workedMinutes,
      overtimeMinutes: overtimeMinutesFor(workedMinutes, shift),
      status,
      checkOutGeo: args.geo,
      checkOutOfficeId: place.officeId,
      checkOutDistanceMeters: place.distanceMeters,
      checkOutInside: place.inside,
      checkOutAuto: args.auto,
    });
  },
});

/** Office names by id, for placeFor. */
async function officeNames(ctx: QueryCtx) {
  return new Map((await ctx.db.query("hrOffices").collect()).map((o) => [o._id, o.name]));
}

/**
 * An attendance row without its raw location fields, plus `place`: where the
 * check-in and check-out were, as this viewer may see it. The points and the
 * distances are for HR and above and for the person; anyone else who can see
 * the row (their reporting manager) gets only the office and whether they
 * were inside. Every query that returns where someone was goes through here.
 */
export function withPlace(
  viewer: Pick<Viewer, "_id" | "role">,
  row: Doc<"hrAttendance">,
  offices: Map<Id<"hrOffices">, string>,
) {
  const {
    geo,
    officeId,
    distanceMeters,
    inside,
    auto,
    checkOutGeo,
    checkOutOfficeId,
    checkOutDistanceMeters,
    checkOutInside,
    checkOutAuto,
    ...rest
  } = row;
  const full = atLeast(viewer.role, "hr") || row.employeeId === viewer._id;
  const side = (
    point: Point | undefined,
    office: Id<"hrOffices"> | undefined,
    distance: number | undefined,
    isInside: boolean | undefined,
    isAuto: boolean | undefined,
  ) => {
    const shown = {
      officeName: office ? (offices.get(office) ?? null) : null,
      inside: isInside ?? null,
      auto: isAuto ?? false,
      point: full && point ? point : null,
      distanceMeters: full ? (distance ?? null) : null,
    };
    return shown.officeName || shown.inside !== null || shown.auto || shown.point ? shown : null;
  };
  return {
    ...rest,
    place: {
      checkIn: side(geo, officeId, distanceMeters, inside, auto),
      checkOut: side(checkOutGeo, checkOutOfficeId, checkOutDistanceMeters, checkOutInside, checkOutAuto),
    },
  };
}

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
    const offices = await officeNames(ctx);
    const todayKey = toDateKey(Date.now() + 19_800_000);
    const staff = await staffLine(ctx);
    const employee = staff.find((e) => e._id === employeeId) ?? null;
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
        marked: markedNote(record, staff),
        place: record ? withPlace(viewer, record, offices).place : null,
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

/**
 * A day set on leave by hand, by HR's edit (upsertManual) or an approved fix
 * (hrRegularizations): who did it and the India date they did it go on the
 * row; any other status set by hand clears them. No leave balance is drawn.
 */
export function markedFields(viewer: Pick<Viewer, "_id">, status: AttendanceStatus) {
  return status === "on_leave"
    ? { markedBy: viewer._id, markedOn: indiaDate() }
    : { markedBy: undefined, markedOn: undefined };
}

/** Its audit line: "Mayur marked 28 Nov 2026 as on leave for Sakshi, on 3 Dec 2026". */
export async function logMarkedLeave(
  ctx: MutationCtx,
  viewer: Viewer,
  rowId: Id<"hrAttendance">,
  employee: StaffRow,
  date: string,
) {
  const on = indiaDate();
  await logAudit(ctx, viewer, {
    action: "attendance.markLeave",
    entityTable: "hrAttendance",
    entityId: rowId,
    employeeId: employee._id,
    summary: `${viewer.name} marked ${dateLabel(date)} as on leave for ${nameOf(employee.user)}, on ${dateLabel(on)}`,
    after: { date, status: "on_leave", markedOn: on },
  });
}

/** "Marked on leave by Mayur on 3 Dec 2026" for a day set on leave by hand, else null. */
function markedNote(row: Doc<"hrAttendance"> | undefined, staff: StaffRow[]) {
  if (!row?.markedBy || !row.markedOn || row.status !== "on_leave" || row.leaveRequestId) return null;
  const by = staff.find((e) => e._id === row.markedBy);
  return `Marked on leave by ${by ? nameOf(by.user) : "a former employee"} on ${dateLabel(row.markedOn)}`;
}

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

    const [records, employees, departments, holidays, offices] = await Promise.all([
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
      officeNames(ctx),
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
          marked: markedNote(record, employees),
          place: record ? withPlace(viewer, record, offices).place : null,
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
            marked: markedNote(record, employees),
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

/** HR override for corrections and back-dated entries. A day set on leave here is marked (markedFields). */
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
      ...markedFields(viewer, args.status),
    };
    const summary = `Set ${nameOf(employee.user)}'s ${args.date} to ${args.status}`;

    // A draft run for the month counts the day as it was.
    await markDayStale(ctx, args.date, existing, { ...existing, ...patch });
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
      if (args.status === "on_leave") await logMarkedLeave(ctx, viewer, existing._id, employee, args.date);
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
    if (args.status === "on_leave") await logMarkedLeave(ctx, viewer, id, employee, args.date);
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
