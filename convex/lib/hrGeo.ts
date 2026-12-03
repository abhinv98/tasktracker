// Where someone is when they check in or out, against the offices. Pure: no
// ctx, so the rules are unit tested on their own (tests/hrmsLocation.test.ts).

export type LocationMode = "off" | "record" | "required";
export type Point = { lat: number; lng: number; accuracy?: number; mocked?: boolean };
type Office<Id> = { _id: Id; name: string; lat: number; lng: number; radiusMeters: number; active: boolean };

export const DEFAULT_MAX_ACCURACY = 150;

/** Great-circle distance in metres (haversine, mean Earth radius). */
export function distanceMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * The office whose edge is nearest the point, so being inside a big office
 * beats being near a small one's centre. Null when there are no offices.
 */
export function nearestOffice<O extends { lat: number; lng: number; radiusMeters: number }>(point: Point, offices: O[]) {
  let best: { office: O; distanceMeters: number } | null = null;
  for (const office of offices) {
    const d = distanceMeters(point, office);
    if (!best || d - office.radiusMeters < best.distanceMeters - best.office.radiusMeters) {
      best = { office, distanceMeters: d };
    }
  }
  return best;
}

const validPoint = (p: Point) =>
  p.lat >= -90 &&
  p.lat <= 90 &&
  p.lng >= -180 &&
  p.lng <= 180 &&
  (p.accuracy === undefined || (Number.isFinite(p.accuracy) && p.accuracy >= 0));

export type Verdict<Id> =
  | { ok: true; officeId?: Id; distanceMeters?: number; inside?: boolean }
  | { ok: false; reason: string };

/**
 * May this check-in or check-out go ahead, and where was it? Off: always,
 * nothing worked out. Remote: always, with an office only when the point is
 * inside one (check-in then records the day as office). Record: always, with the
 * nearest active office when there is a point. Required, at the office: only
 * from inside an active office, with a good enough, real fix. Inside means
 * within the radius plus the phone's reported accuracy, and only for a real
 * fix within the accuracy HR accepts: record mode keeps a mocked or coarse
 * point and its distance, but never calls it inside.
 */
export function locationVerdict<Id>(a: {
  mode: LocationMode;
  workMode: "office" | "remote" | "hybrid" | undefined;
  geo: Point | undefined;
  offices: Office<Id>[];
  maxAccuracyMeters: number;
}): Verdict<Id> {
  if (a.mode === "off") return { ok: true };
  if (a.geo && !validPoint(a.geo)) return { ok: false, reason: "That location is not valid." };
  if (a.workMode === "remote") {
    if (!a.geo) return { ok: true };
    const there = locationVerdict({ ...a, mode: "record", workMode: "office" });
    return there.ok && there.inside ? there : { ok: true };
  }
  const required = a.mode === "required";
  if (!a.geo) return required ? { ok: false, reason: "Turn on location to check in at the office." } : { ok: true };
  if (required && a.geo.mocked) return { ok: false, reason: "A mock location app is on. Turn it off to check in." };
  // Written as !(a <= b) so a missing or NaN accuracy is refused too.
  const coarse = !((a.geo.accuracy ?? NaN) <= a.maxAccuracyMeters);
  if (required && coarse) {
    return { ok: false, reason: "Your phone's location is not accurate enough yet. Wait a moment and try again." };
  }
  const near = nearestOffice(a.geo, a.offices.filter((o) => o.active));
  if (!near) {
    return required
      ? { ok: false, reason: "No office has been set up for check-in yet. HR must add one in HRMS settings." }
      : { ok: true };
  }
  const accuracy = a.geo.accuracy ?? 0;
  const inside = !a.geo.mocked && !coarse && near.distanceMeters <= near.office.radiusMeters + accuracy;
  const distance = Math.round(near.distanceMeters);
  if (required && !inside) {
    return {
      ok: false,
      reason: `You are about ${distance} m from ${near.office.name}. Check in when you are there, or ask HR to let you work from home.`,
    };
  }
  return { ok: true, officeId: near.office._id, distanceMeters: distance, inside };
}

/** What is wrong with an office as HR typed it, or null. */
export function officeError(o: { name: string; lat: number; lng: number; radiusMeters: number }) {
  if (!o.name.trim()) return "Give the office a name.";
  if (!(o.lat >= -90 && o.lat <= 90)) return "Latitude must be between -90 and 90.";
  if (!(o.lng >= -180 && o.lng <= 180)) return "Longitude must be between -180 and 180.";
  if (!(o.radiusMeters >= 30 && o.radiusMeters <= 2000)) return "The radius must be between 30 and 2000 metres.";
  return null;
}
