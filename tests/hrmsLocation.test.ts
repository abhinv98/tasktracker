/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";
import type { Doc, Id } from "../convex/_generated/dataModel";
import type { MutationCtx } from "../convex/_generated/server";
import { distanceMeters, locationVerdict, nearestOffice, officeError } from "../convex/lib/hrGeo";

// Check-in location: the pure rules (lib/hrGeo), then what the functions do
// with them: offices, settings, consent, one phone and who sees where.
const modules = import.meta.glob("../convex/**/*.{ts,js}");

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-15T10:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

type Account = Pick<Doc<"users">, "role" | "isSuperAdmin" | "isHR" | "isFreelancer" | "isReviewer">;

// person and setup as in tests/hrms.test.ts.
async function person(
  ctx: MutationCtx,
  name: string,
  account: Account = {},
  hrRecord: Partial<Doc<"employees">> = {},
) {
  const user = await ctx.db.insert("users", {
    name,
    email: `${name}@example.test`,
    role: "employee",
    ...account,
  });
  const employee = await ctx.db.insert("employees", { userId: user, joiningDate: "2026-01-01", ...hrRecord });
  return { user, employee };
}

async function setup() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const dept = await ctx.db.insert("hrDepartments", { name: "Design", code: "DES" });
    const hr = await person(ctx, "hr", { role: "admin", isHR: true }, { departmentId: dept });
    const manager = await person(ctx, "manager", {}, { departmentId: dept });
    const employee = await person(ctx, "employee", {}, { departmentId: dept, managerId: manager.employee });
    const other = await person(ctx, "other", {}, { departmentId: dept });
    const peer = await person(ctx, "peer", {}, { departmentId: dept, managerId: other.employee });
    const leaveType = await ctx.db.insert("hrLeaveTypes", {
      name: "Casual",
      code: "CL",
      annualQuota: 12,
      paid: true,
      active: true,
      allowHalfDay: true,
    });
    await ctx.db.insert("hrSettings", { leaveApprovalSteps: 2 });
    return { dept, hr, manager, employee, other, peer, leaveType };
  });
  const as = (p: { user: Id<"users"> }) => t.withIdentity({ subject: `${p.user}|session`, email: "test@example.test" });
  return {
    t,
    ids,
    as,
    hr: as(ids.hr),
    manager: as(ids.manager),
    employee: as(ids.employee),
    other: as(ids.other),
    peer: as(ids.peer),
  };
}

// ------------------------------------------------------------- geometry

const OFFICE = { lat: 19.076, lng: 72.8777 };
const PER_DEGREE = 111_195.08; // metres in one degree of latitude
/** A point `m` metres due north of the office. */
const north = (m: number, accuracy = 10) => ({ lat: OFFICE.lat + m / PER_DEGREE, lng: OFFICE.lng, accuracy });
const office = (o: Partial<{ _id: string; name: string; radiusMeters: number; active: boolean; lat: number; lng: number }> = {}) => ({
  _id: "hq",
  name: "Head office",
  radiusMeters: 100,
  active: true,
  ...OFFICE,
  ...o,
});
const verdict = (a: Partial<Parameters<typeof locationVerdict<string>>[0]>) =>
  locationVerdict<string>({
    mode: "required",
    workMode: "office",
    geo: north(20),
    offices: [office()],
    maxAccuracyMeters: 150,
    ...a,
  });

describe("lib/hrGeo", () => {
  it("measures distances against known pairs of points", () => {
    expect(distanceMeters(OFFICE, OFFICE)).toBe(0);
    expect(distanceMeters({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(111_195.08, 1);
    expect(distanceMeters({ lat: 0, lng: 0 }, { lat: 0, lng: 1 })).toBeCloseTo(111_195.08, 1);
    // London to Paris about 343.6 km, Delhi to Mumbai about 1,148 km, half the world about 20,015 km.
    expect(Math.abs(distanceMeters({ lat: 51.5074, lng: -0.1278 }, { lat: 48.8566, lng: 2.3522 }) - 343_557)).toBeLessThan(500);
    expect(Math.abs(distanceMeters({ lat: 28.6139, lng: 77.209 }, { lat: 19.076, lng: 72.8777 }) - 1_148_100)).toBeLessThan(1000);
    expect(Math.abs(distanceMeters({ lat: 0, lng: 0 }, { lat: 0, lng: 180 }) - 20_015_115)).toBeLessThan(10);
    expect(distanceMeters(OFFICE, north(115))).toBeCloseTo(115, 3);
  });

  it("finds the office whose edge is nearest, so being inside a big one beats a small one close by", () => {
    expect(nearestOffice(north(0), [])).toBeNull();
    const small = office({ _id: "small", radiusMeters: 50, ...north(100) });
    const far = office({ _id: "far", radiusMeters: 50, ...north(900) });
    expect(nearestOffice(north(0), [far, small])?.office._id).toBe("small");
    expect(nearestOffice(north(0), [far, small])?.distanceMeters).toBeCloseTo(100, 3);
    // 500 m away but 2 km wide: they are inside it, and not inside the small one.
    const campus = office({ _id: "campus", radiusMeters: 2000, ...north(-500) });
    expect(nearestOffice(north(0), [small, campus])?.office._id).toBe("campus");
  });

  it("mode off allows anything and works nothing out", () => {
    expect(verdict({ mode: "off", geo: { ...north(5000, 900), mocked: true } })).toEqual({ ok: true });
    expect(verdict({ mode: "off", geo: undefined, offices: [] })).toEqual({ ok: true });
    expect(verdict({ mode: "off", geo: { lat: 500, lng: 0 } })).toEqual({ ok: true });
  });

  it("remote is never blocked, and gets an office only from a real point inside one", () => {
    for (const mode of ["record", "required"] as const) {
      expect(verdict({ mode, workMode: "remote", geo: undefined })).toEqual({ ok: true });
      expect(verdict({ mode, workMode: "remote", geo: { ...north(5000, 900), mocked: true }, offices: [] })).toEqual({ ok: true });
      expect(verdict({ mode, workMode: "remote", geo: north(300) })).toEqual({ ok: true });
      expect(verdict({ mode, workMode: "remote", geo: { ...north(20), mocked: true } })).toEqual({ ok: true });
      expect(verdict({ mode, workMode: "remote", geo: north(20, 151) })).toEqual({ ok: true });
      expect(verdict({ mode, workMode: "remote", geo: north(20) })).toEqual({ ok: true, officeId: "hq", distanceMeters: 20, inside: true });
    }
  });

  it("refuses a point that cannot be real once the mode is on", () => {
    for (const geo of [{ lat: 91, lng: 0 }, { lat: 0, lng: -181 }, { lat: NaN, lng: 0 }, { ...north(0), accuracy: -1 }, { ...north(0), accuracy: Infinity }]) {
      expect(verdict({ mode: "record", geo })).toEqual({ ok: false, reason: "That location is not valid." });
    }
  });

  it("record mode never blocks, and keeps the nearest active office, the distance and inside", () => {
    expect(verdict({ mode: "record", geo: undefined })).toEqual({ ok: true });
    expect(verdict({ mode: "record", offices: [] })).toEqual({ ok: true });
    expect(verdict({ mode: "record", offices: [office({ active: false })] })).toEqual({ ok: true });
    // A mocked, coarse fix is kept with its distance but is never inside, however wide its error.
    expect(verdict({ mode: "record", geo: { ...north(800, 900), mocked: true } })).toEqual({
      ok: true,
      officeId: "hq",
      distanceMeters: 800,
      inside: false,
    });
    expect(verdict({ mode: "record", geo: north(800) })).toEqual({ ok: true, officeId: "hq", distanceMeters: 800, inside: false });
    expect(verdict({ mode: "record", geo: north(80) })).toMatchObject({ inside: true });
  });

  it("record mode calls a point inside only when it is real and as accurate as HR asks", () => {
    // 40 m from a 100 m office: inside with a good fix.
    expect(verdict({ mode: "record", geo: north(40, 150) })).toEqual({ ok: true, officeId: "hq", distanceMeters: 40, inside: true });
    // The same place with a mock location app, or a fix coarser than the 150 m HR accepts: kept, not inside.
    expect(verdict({ mode: "record", geo: { ...north(40, 10), mocked: true } })).toEqual({
      ok: true,
      officeId: "hq",
      distanceMeters: 40,
      inside: false,
    });
    expect(verdict({ mode: "record", geo: north(40, 151) })).toEqual({ ok: true, officeId: "hq", distanceMeters: 40, inside: false });
    expect(verdict({ mode: "record", geo: north(40, 151), maxAccuracyMeters: 200 })).toMatchObject({ inside: true });
    // No accuracy at all reads as not accurate enough, as in required mode.
    expect(verdict({ mode: "record", geo: { lat: north(40).lat, lng: OFFICE.lng } })).toMatchObject({ distanceMeters: 40, inside: false });
  });

  it("required mode at the office refuses five ways, for office, hybrid and an unset work mode", () => {
    for (const workMode of ["office", "hybrid", undefined] as const) {
      const refused = (a: Parameters<typeof verdict>[0]) => verdict({ workMode, ...a });
      expect(refused({ geo: undefined })).toEqual({ ok: false, reason: "Turn on location to check in at the office." });
      expect(refused({ geo: north(20, 151) })).toEqual({
        ok: false,
        reason: "Your phone's location is not accurate enough yet. Wait a moment and try again.",
      });
      expect(refused({ geo: { lat: OFFICE.lat, lng: OFFICE.lng } })).toMatchObject({ ok: false, reason: expect.stringContaining("not accurate enough") });
      expect(refused({ geo: north(20, 150) })).toMatchObject({ ok: true });
      expect(refused({ offices: [office({ active: false })] })).toEqual({
        ok: false,
        reason: "No office has been set up for check-in yet. HR must add one in HRMS settings.",
      });
      expect(refused({ geo: { ...north(0), mocked: true } })).toEqual({
        ok: false,
        reason: "A mock location app is on. Turn it off to check in.",
      });
      expect(refused({ geo: north(300, 20) })).toEqual({
        ok: false,
        reason: "You are about 300 m from Head office. Check in when you are there, or ask HR to let you work from home.",
      });
      expect(refused({ geo: north(20) })).toEqual({ ok: true, officeId: "hq", distanceMeters: 20, inside: true });
    }
  });

  it("inside is within the radius plus the phone's accuracy, to the centimetre", () => {
    const d = distanceMeters(OFFICE, north(130, 0));
    const at = (radiusMeters: number) => verdict({ geo: north(130, 25), offices: [office({ radiusMeters })] });
    expect(at(d - 25 + 0.01)).toEqual({ ok: true, officeId: "hq", distanceMeters: 130, inside: true });
    expect(at(d - 25 - 0.01)).toMatchObject({ ok: false, reason: expect.stringContaining("about 130 m from Head office") });
    expect(verdict({ mode: "record", geo: north(130, 25), offices: [office({ radiusMeters: d - 25 - 0.01 })] })).toMatchObject({
      ok: true,
      inside: false,
    });
  });

  it("validates an office", () => {
    const good = { name: "HQ", lat: 19, lng: 72, radiusMeters: 100 };
    expect(officeError(good)).toBeNull();
    expect(officeError({ ...good, radiusMeters: 30 })).toBeNull();
    expect(officeError({ ...good, radiusMeters: 2000 })).toBeNull();
    expect(officeError({ ...good, name: "  " })).toBe("Give the office a name.");
    for (const lat of [90.01, -90.01, NaN]) expect(officeError({ ...good, lat })).toBe("Latitude must be between -90 and 90.");
    for (const lng of [180.01, -180.01, NaN]) expect(officeError({ ...good, lng })).toBe("Longitude must be between -180 and 180.");
    for (const radiusMeters of [29.9, 2000.1, NaN]) {
      expect(officeError({ ...good, radiusMeters })).toBe("The radius must be between 30 and 2000 metres.");
    }
  });
});

// ------------------------------------------------------------ functions

type Env = Awaited<ReturnType<typeof setup>>;

/** HR adds the head office and sets the location mode. */
async function locate(env: Env, mode: "off" | "record" | "required", radiusMeters = 100) {
  const officeId = await env.hr.mutation(api.hrOffices.create, { name: "Head office", ...OFFICE, radiusMeters });
  if (mode !== "off") await env.hr.mutation(api.hrAttendance.setLocationSettings, { mode });
  return officeId;
}
const rows = (env: Env) => env.t.run((ctx) => ctx.db.query("hrAttendance").collect());
const rowOf = async (env: Env, employeeId: Id<"employees">) => (await rows(env)).find((r) => r.employeeId === employeeId);
const nextDay = () => vi.advanceTimersByTime(24 * 60 * 60 * 1000);
const DEVICE_A = "phone-a-0001";
const DEVICE_B = "phone-b-0002";

describe("check-in with the location mode off", () => {
  it("keeps today's behaviour and row: the point as given, nothing worked out, nothing refused", async () => {
    const env = await setup();
    await locate(env, "off");
    // No agreement, far away, mocked: off asks nothing.
    const geo = { ...north(5000, 900), mocked: true };
    await env.employee.mutation(api.hrAttendance.checkIn, { geo, deviceId: DEVICE_A });
    vi.advanceTimersByTime(5 * 60 * 60 * 1000); // 20:30 in India, the same day
    await env.employee.mutation(api.hrAttendance.checkOut, {});
    const row = (await rowOf(env, env.ids.employee.employee))!;
    expect(Object.keys(row).sort()).toEqual(
      [
        "_creationTime",
        "_id",
        "checkInAt",
        "checkOutAt",
        "date",
        "employeeId",
        "geo",
        "lateMinutes",
        "mode",
        "overtimeMinutes",
        "source",
        "status",
        "workedMinutes",
      ].sort(),
    );
    expect(row.geo).toEqual(geo);
    // And with no settings row at all, the bare call works as it always did.
    await env.t.run(async (ctx) => {
      for (const s of await ctx.db.query("hrSettings").collect()) await ctx.db.delete(s._id);
    });
    await env.other.mutation(api.hrAttendance.checkIn, {});
    expect(await env.t.run((ctx) => ctx.db.query("hrDevices").collect())).toHaveLength(0);
    expect(await env.other.query(api.hrAttendance.locationSettings, {})).toEqual({
      mode: "off",
      maxAccuracyMeters: 150,
      oneDevice: false,
      agreedAt: null,
      device: null,
    });
  });
});

describe("consent", () => {
  it("refuses a point until the person agrees, lets a check-in without one through, and keeps the first agreement", async () => {
    const env = await setup();
    await locate(env, "record");
    await expect(env.employee.mutation(api.hrAttendance.checkIn, { geo: north(10) })).rejects.toThrow(
      "Agree to location use first.",
    );
    // A remote day carrying a point needs it too.
    await env.t.run((ctx) => ctx.db.patch(env.ids.peer.employee, { workMode: "remote" }));
    await expect(env.peer.mutation(api.hrAttendance.checkIn, { geo: north(10) })).rejects.toThrow(
      "Agree to location use first.",
    );
    expect(await rows(env)).toHaveLength(0);
    await env.other.mutation(api.hrAttendance.checkIn, {});
    expect(await rowOf(env, env.ids.other.employee)).toBeDefined();

    await env.employee.mutation(api.hrAttendance.agreeLocation, {});
    const agreedAt = (await env.employee.query(api.hrAttendance.locationSettings, {})).agreedAt;
    expect(agreedAt).toBe(Date.now());
    vi.advanceTimersByTime(60_000);
    await env.employee.mutation(api.hrAttendance.agreeLocation, {});
    expect((await env.employee.query(api.hrAttendance.locationSettings, {})).agreedAt).toBe(agreedAt);
    // Only for themselves: someone else's agreement is not theirs.
    expect((await env.manager.query(api.hrAttendance.locationSettings, {})).agreedAt).toBeNull();
    await env.employee.mutation(api.hrAttendance.checkIn, { geo: north(10) });

    // A check-out carrying a point needs it too.
    await expect(env.other.mutation(api.hrAttendance.checkOut, { geo: north(10) })).rejects.toThrow(
      "Agree to location use first.",
    );
  });
});

describe("record mode", () => {
  it("never blocks, and keeps the office, distance and inside for check-in and check-out", async () => {
    const env = await setup();
    const officeId = await locate(env, "record");
    await env.employee.mutation(api.hrAttendance.agreeLocation, {});
    await env.employee.mutation(api.hrAttendance.checkIn, { geo: { ...north(800, 500), mocked: true } });
    vi.advanceTimersByTime(5 * 60 * 60 * 1000); // 20:30 in India, the same day
    await env.employee.mutation(api.hrAttendance.checkOut, { geo: north(40, 20), auto: true });
    expect(await rowOf(env, env.ids.employee.employee)).toMatchObject({
      geo: { ...north(800, 500), mocked: true },
      officeId,
      distanceMeters: 800,
      inside: false,
      checkOutGeo: north(40, 20),
      checkOutOfficeId: officeId,
      checkOutDistanceMeters: 40,
      checkOutInside: true,
      checkOutAuto: true,
      status: "present",
    });
    // A check-in without a point, and one that says it was automatic.
    await env.other.mutation(api.hrAttendance.checkIn, { auto: true });
    expect(await rowOf(env, env.ids.other.employee)).toMatchObject({ auto: true });
    expect((await rowOf(env, env.ids.other.employee))?.officeId).toBeUndefined();
    // A fix coarser than HR accepts, from right by the office: kept with its distance, never inside.
    await env.peer.mutation(api.hrAttendance.agreeLocation, {});
    await env.peer.mutation(api.hrAttendance.checkIn, { geo: north(30, 400) });
    expect(await rowOf(env, env.ids.peer.employee)).toMatchObject({ geo: north(30, 400), officeId, distanceMeters: 30, inside: false });
  });
});

describe("required mode", () => {
  it("refuses office check-ins five ways and lets one from inside through", async () => {
    const env = await setup();
    const officeId = await locate(env, "required");
    await env.employee.mutation(api.hrAttendance.agreeLocation, {});
    const tryIn = (geo?: { lat: number; lng: number; accuracy?: number; mocked?: boolean }) =>
      env.employee.mutation(api.hrAttendance.checkIn, { geo });

    await expect(tryIn()).rejects.toThrow("Turn on location to check in at the office.");
    await expect(tryIn(north(20, 151))).rejects.toThrow("not accurate enough yet");
    await expect(tryIn({ ...north(20), mocked: true })).rejects.toThrow("A mock location app is on.");
    // The edge: 115 m away, 100 m radius, 20 m accuracy is inside; 125 m is not.
    await expect(tryIn(north(125, 20))).rejects.toThrow(
      "You are about 125 m from Head office. Check in when you are there, or ask HR to let you work from home.",
    );
    await env.hr.mutation(api.hrOffices.setActive, { officeId, active: false });
    await expect(tryIn(north(20))).rejects.toThrow("No office has been set up for check-in yet. HR must add one");
    expect(await rows(env)).toHaveLength(0);

    await env.hr.mutation(api.hrOffices.setActive, { officeId, active: true });
    await tryIn(north(115, 20));
    expect(await rowOf(env, env.ids.employee.employee)).toMatchObject({ officeId, distanceMeters: 115, inside: true });

    // Check-out from the office the same way; from outside it is refused.
    await expect(env.employee.mutation(api.hrAttendance.checkOut, { geo: north(400) })).rejects.toThrow("about 400 m");
    await expect(env.employee.mutation(api.hrAttendance.checkOut, {})).rejects.toThrow("Turn on location");
    await env.employee.mutation(api.hrAttendance.checkOut, { geo: north(30) });
    expect(await rowOf(env, env.ids.employee.employee)).toMatchObject({ checkOutInside: true, checkOutDistanceMeters: 30 });
  });

  it("never blocks someone HR set remote, and keeps a remote point with no office", async () => {
    const env = await setup();
    await locate(env, "required");
    await env.t.run(async (ctx) => {
      await ctx.db.patch(env.ids.other.employee, { workMode: "remote" });
      await ctx.db.patch(env.ids.employee.employee, { workMode: "remote" });
    });
    await env.other.mutation(api.hrAttendance.checkIn, {});
    await env.other.mutation(api.hrAttendance.checkOut, {});
    await env.employee.mutation(api.hrAttendance.agreeLocation, {});
    await env.employee.mutation(api.hrAttendance.checkIn, { geo: north(50_000) });
    const row = await rowOf(env, env.ids.employee.employee);
    expect(row).toMatchObject({ mode: "remote", geo: north(50_000) });
    expect(row?.officeId).toBeUndefined();
    expect(row?.inside).toBeUndefined();
  });
});

describe("one phone per person", () => {
  it("registers the first phone, refuses another or none until HR resets it, in any location mode", async () => {
    const env = await setup();
    await locate(env, "record");
    await env.hr.mutation(api.hrAttendance.setLocationSettings, { oneDevice: true });
    const checkIn = (deviceId?: string) =>
      env.employee.mutation(api.hrAttendance.checkIn, { deviceId, deviceLabel: "iPhone" });
    const registered = async () =>
      (await env.t.run((ctx) => ctx.db.query("hrDevices").collect())).find((d) => d.employeeId === env.ids.employee.employee)?.deviceId;

    await expect(checkIn("short")).rejects.toThrow("This phone's id is not valid.");
    await checkIn(DEVICE_A);
    // The person sees which phone and when, never its id: anyone with the id could check in from elsewhere.
    const mine = await env.employee.query(api.hrAttendance.locationSettings, {});
    expect(mine.device).toEqual({ label: "iPhone", registeredAt: Date.now(), lastUsedAt: Date.now() });
    expect(JSON.stringify(mine)).not.toContain(DEVICE_A);
    expect(await registered()).toBe(DEVICE_A);
    await expect(env.employee.mutation(api.hrAttendance.checkOut, { deviceId: DEVICE_B })).rejects.toThrow(
      "This is not the phone you checked in from before. Ask HR to reset your phone.",
    );
    vi.advanceTimersByTime(60_000);
    await env.employee.mutation(api.hrAttendance.checkOut, { deviceId: DEVICE_A });
    expect((await env.hr.query(api.hrAttendance.devices, {}))[0]).toMatchObject({
      employeeId: env.ids.employee.employee,
      name: "employee",
      label: "iPhone",
      lastUsedAt: Date.now(),
    });

    nextDay();
    await expect(checkIn(DEVICE_B)).rejects.toThrow("This is not the phone you checked in from before.");
    // Without an id: refused in every mode, check-in and check-out alike, or one phone means nothing.
    for (const mode of ["off", "record", "required"] as const) {
      await env.hr.mutation(api.hrAttendance.setLocationSettings, { mode });
      await expect(checkIn(undefined)).rejects.toThrow("This phone could not be identified.");
    }
    await env.hr.mutation(api.hrAttendance.setLocationSettings, { mode: "record" });
    await checkIn(DEVICE_A);
    await expect(env.employee.mutation(api.hrAttendance.checkOut, {})).rejects.toThrow("This phone could not be identified.");
    await env.employee.mutation(api.hrAttendance.checkOut, { deviceId: DEVICE_A });
    // With the rule off, no id is needed.
    nextDay();
    await env.hr.mutation(api.hrAttendance.setLocationSettings, { oneDevice: false });
    await checkIn(undefined);
    await env.hr.mutation(api.hrAttendance.setLocationSettings, { oneDevice: true });

    // Only HR and above see or reset phones, and never their own unless a super admin.
    await expect(env.employee.query(api.hrAttendance.devices, {})).rejects.toThrow("Not authorized");
    await expect(env.manager.mutation(api.hrAttendance.resetDevice, { employeeId: env.ids.employee.employee })).rejects.toThrow(
      "Not authorized",
    );
    await env.hr.mutation(api.hrAttendance.resetDevice, { employeeId: env.ids.employee.employee });
    expect(await env.hr.query(api.hrAttendance.devices, {})).toEqual([]);
    expect(await env.t.run((ctx) => ctx.db.query("hrAuditLog").filter((q) => q.eq(q.field("action"), "attendance.resetPhone")).collect())).toMatchObject([
      { employeeId: env.ids.employee.employee, summary: "Reset employee's phone" },
    ]);
    nextDay();
    await checkIn(DEVICE_B);
    expect(await registered()).toBe(DEVICE_B);

    await env.hr.mutation(api.hrAttendance.checkIn, { deviceId: DEVICE_A });
    await expect(env.hr.mutation(api.hrAttendance.resetDevice, { employeeId: env.ids.hr.employee })).rejects.toThrow(
      "You cannot change your own registered phone.",
    );
    const boss = await env.t.run((ctx) => person(ctx, "boss", { role: "admin", isSuperAdmin: true }));
    await env.as(boss).mutation(api.hrAttendance.checkIn, { deviceId: DEVICE_A });
    await env.as(boss).mutation(api.hrAttendance.resetDevice, { employeeId: boss.employee });
    expect((await env.hr.query(api.hrAttendance.devices, {})).map((d) => d.name)).toEqual(["employee", "hr"]);
  });

  it("leaves a super admin's phone to a super admin, and the list offers Reset only where it would work", async () => {
    const env = await setup();
    await env.hr.mutation(api.hrAttendance.setLocationSettings, { oneDevice: true });
    const boss = await env.t.run((ctx) => person(ctx, "boss", { role: "admin", isSuperAdmin: true }));
    const boss2 = await env.t.run((ctx) => person(ctx, "boss2", { role: "admin", isSuperAdmin: true }));
    await env.as(boss).mutation(api.hrAttendance.checkIn, { deviceId: DEVICE_A });
    await env.employee.mutation(api.hrAttendance.checkIn, { deviceId: DEVICE_B });
    await env.hr.mutation(api.hrAttendance.checkIn, { deviceId: DEVICE_A });
    const offered = async (who: Env["hr"]) =>
      Object.fromEntries((await who.query(api.hrAttendance.devices, {})).map((d) => [d.name, d.canReset]));

    expect(await offered(env.hr)).toEqual({ boss: false, employee: true, hr: false });
    expect(await offered(env.as(boss2))).toEqual({ boss: true, employee: true, hr: true });
    expect(await offered(env.as(boss))).toEqual({ boss: true, employee: true, hr: true });

    await expect(env.hr.mutation(api.hrAttendance.resetDevice, { employeeId: boss.employee })).rejects.toThrow(
      "Only a super admin can reset a super admin's phone.",
    );
    expect((await env.hr.query(api.hrAttendance.devices, {})).map((d) => d.name)).toContain("boss");
    await env.as(boss2).mutation(api.hrAttendance.resetDevice, { employeeId: boss.employee });
    expect((await env.hr.query(api.hrAttendance.devices, {})).map((d) => d.name)).toEqual(["employee", "hr"]);
  });
});

describe("who sees where someone checked in", () => {
  it("gives the points to HR and the person, inside and the office to the manager, nothing to anyone else", async () => {
    const env = await setup();
    await locate(env, "record");
    await env.employee.mutation(api.hrAttendance.agreeLocation, {});
    const geo = north(40, 12);
    await env.employee.mutation(api.hrAttendance.checkIn, { geo });
    const full = { officeName: "Head office", inside: true, auto: false, point: geo, distanceMeters: 40 };
    const month = { employeeId: env.ids.employee.employee, year: 2026, month: 9 };
    const dayOf = (r: { days: { date: string; place: unknown }[] }) => r.days.find((d) => d.date === "2026-09-15")?.place;
    const rosterRow = async (who: Env["hr"]) =>
      (await who.query(api.hrAttendance.rosterForDay, {})).rows.find((r) => r.employeeId === env.ids.employee.employee);

    // The person.
    const today = await env.employee.query(api.hrAttendance.today, {});
    expect(today.record?.place).toEqual({ checkIn: full, checkOut: null });
    expect(today.record && "geo" in today.record).toBe(false);
    expect(dayOf(await env.employee.query(api.hrAttendance.forEmployeeMonth, month))).toEqual({ checkIn: full, checkOut: null });
    // HR.
    expect((await rosterRow(env.hr))?.place).toEqual({ checkIn: full, checkOut: null });
    expect(dayOf(await env.hr.query(api.hrAttendance.forEmployeeMonth, month))).toEqual({ checkIn: full, checkOut: null });
    // Their reporting manager: in or out, and where, never the point or the distance.
    const managerSees = { checkIn: { ...full, point: null, distanceMeters: null }, checkOut: null };
    expect((await rosterRow(env.manager))?.place).toEqual(managerSees);
    expect(dayOf(await env.manager.query(api.hrAttendance.forEmployeeMonth, month))).toEqual(managerSees);
    // Someone else: not the row at all.
    expect(await rosterRow(env.other)).toBeUndefined();
    await expect(env.other.query(api.hrAttendance.forEmployeeMonth, month)).rejects.toThrow("You do not have access");
    // And no other attendance query hands the coordinates to the manager or anyone else.
    for (const who of [env.manager, env.other]) {
      for (const result of [
        await who.query(api.hrAttendance.rosterForDay, {}),
        await who.query(api.hrAttendance.rangeMatrix, { start: "2026-09-14", end: "2026-09-20" }),
        await who.query(api.hrAttendance.dayRoster, {}),
        await who.query(api.hrAttendance.departmentSummary, { year: 2026, month: 9 }),
      ]) {
        expect(JSON.stringify(result)).not.toContain(String(geo.lat));
      }
    }
  });

  it("keeps where they checked in when a regularization is undone", async () => {
    const env = await setup();
    const officeId = await locate(env, "record");
    await env.employee.mutation(api.hrAttendance.agreeLocation, {});
    await env.employee.mutation(api.hrAttendance.checkIn, { geo: north(40) });
    const requestId = await env.employee.mutation(api.hrRegularizations.request, {
      date: "2026-09-15",
      requestedCheckOutAt: Date.parse("2026-09-15T13:00:00Z"),
      reason: "Forgot to check out",
    });
    await env.manager.mutation(api.hrRegularizations.decide, { requestId, approve: true });
    await env.manager.mutation(api.hrRegularizations.undoDecision, { requestId });
    const row = await rowOf(env, env.ids.employee.employee);
    expect(row).toMatchObject({ geo: north(40), officeId, inside: true, distanceMeters: 40, source: "web", mode: "office" });
    expect(row?.checkOutAt).toBeUndefined();
  });
});

describe("offices and settings", () => {
  it("HR adds, edits and switches off offices, validated and logged; others see no coordinates", async () => {
    const env = await setup();
    await expect(env.manager.mutation(api.hrOffices.create, { name: "HQ", ...OFFICE, radiusMeters: 100 })).rejects.toThrow(
      "Not authorized",
    );
    await expect(env.hr.mutation(api.hrOffices.create, { name: " ", ...OFFICE, radiusMeters: 100 })).rejects.toThrow(
      "Give the office a name.",
    );
    await expect(env.hr.mutation(api.hrOffices.create, { name: "HQ", lat: 95, lng: 0, radiusMeters: 100 })).rejects.toThrow(
      "Latitude must be between -90 and 90.",
    );
    await expect(env.hr.mutation(api.hrOffices.create, { name: "HQ", lat: 0, lng: 190, radiusMeters: 100 })).rejects.toThrow(
      "Longitude must be between -180 and 180.",
    );
    await expect(env.hr.mutation(api.hrOffices.create, { name: "HQ", ...OFFICE, radiusMeters: 10 })).rejects.toThrow(
      "The radius must be between 30 and 2000 metres.",
    );
    const officeId = await env.hr.mutation(api.hrOffices.create, { name: " HQ ", ...OFFICE, radiusMeters: 100 });
    await expect(env.hr.mutation(api.hrOffices.update, { officeId, radiusMeters: 5000 })).rejects.toThrow("The radius must be");
    await expect(env.employee.mutation(api.hrOffices.update, { officeId, name: "Mine" })).rejects.toThrow("Not authorized");
    await env.hr.mutation(api.hrOffices.update, { officeId, name: "Head office", radiusMeters: 150 });
    await expect(env.employee.mutation(api.hrOffices.setActive, { officeId, active: false })).rejects.toThrow("Not authorized");

    expect(await env.hr.query(api.hrOffices.list, {})).toMatchObject([{ name: "Head office", ...OFFICE, radiusMeters: 150, active: true }]);
    expect(await env.employee.query(api.hrOffices.list, {})).toEqual([
      { _id: officeId, name: "Head office", radiusMeters: 150, active: true, lat: null, lng: null },
    ]);
    await env.hr.mutation(api.hrOffices.setActive, { officeId, active: false });
    expect(await env.employee.query(api.hrOffices.list, {})).toEqual([]);
    expect((await env.hr.query(api.hrOffices.list, {}))[0].active).toBe(false);

    const audit = await env.t.run((ctx) => ctx.db.query("hrAuditLog").collect());
    expect(audit.map((a) => [a.action, a.summary])).toEqual([
      ["office.create", "Added office HQ (100 m)"],
      ["office.update", "Updated office Head office"],
      ["office.off", "Switched off office Head office"],
    ]);
  });

  it("HR sets the mode, accuracy and one phone; everyone reads them", async () => {
    const env = await setup();
    await expect(env.manager.mutation(api.hrAttendance.setLocationSettings, { mode: "required" })).rejects.toThrow(
      "Not authorized",
    );
    for (const maxAccuracyMeters of [5, 1500, NaN]) {
      await expect(env.hr.mutation(api.hrAttendance.setLocationSettings, { maxAccuracyMeters })).rejects.toThrow(
        "Max accuracy must be between 10 and 1000 metres.",
      );
    }
    await env.hr.mutation(api.hrAttendance.setLocationSettings, { mode: "required", maxAccuracyMeters: 60, oneDevice: true });
    expect(await env.employee.query(api.hrAttendance.locationSettings, {})).toMatchObject({
      mode: "required",
      maxAccuracyMeters: 60,
      oneDevice: true,
    });
    // The accuracy HR set is the one applied.
    await locate(env, "required");
    await env.employee.mutation(api.hrAttendance.agreeLocation, {});
    await expect(
      env.employee.mutation(api.hrAttendance.checkIn, { geo: north(10, 61), deviceId: DEVICE_A }),
    ).rejects.toThrow("not accurate enough");
    await env.hr.mutation(api.hrAttendance.setLocationSettings, { mode: "required" }); // no change, no line
    const audit = (await env.t.run((ctx) => ctx.db.query("hrAuditLog").collect())).filter((a) => a.action === "attendance.location");
    expect(audit.map((a) => a.summary)).toEqual([
      "Check-in settings: location required, max accuracy 60 m, one phone per person on",
    ]);
    // Leave approval and the rest of the settings row are untouched.
    expect((await env.t.run((ctx) => ctx.db.query("hrSettings").collect()))[0]).toMatchObject({ leaveApprovalSteps: 2 });
  });
});
