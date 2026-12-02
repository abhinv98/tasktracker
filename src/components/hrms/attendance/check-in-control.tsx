"use client";
import {
  Toolbox,
  ToolboxBody,
  ToolboxItem,
  ToolboxSeparator,
} from "@/components/hrms/toolbox";
import { Button } from "@/components/hrms/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/hrms/ui/dialog";
import { useStoredState } from "@/components/hrms/hooks/use-stored-state";
import { formatDuration } from "@/lib/hrms/format";
import { errorText } from "@/lib/hrms/utils";
import { useMutation, useQuery } from "convex/react";
import { Building2, ChevronDown, House } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";

type Geo = { lat: number; lng: number; accuracy: number };
type Step = "in" | "out";

/** The phone's position now, or why there is none. */
function locate(): Promise<{ geo: Geo } | { error: string }> {
  return new Promise((resolve) => {
    if (!("geolocation" in navigator)) {
      resolve({ error: "This browser cannot share your location. Open the page in your phone's browser." });
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) =>
        resolve({
          geo: {
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            accuracy: pos.coords.accuracy,
          },
        }),
      (err) =>
        resolve({
          error:
            err.code === err.PERMISSION_DENIED
              ? "Location is blocked for this site. Allow it in your browser's site settings, then try again."
              : "Could not find your location. Turn on location on your phone and try again.",
        }),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    );
  });
}

/** This phone's random id, kept in the browser, and what kind of device it is. */
function device() {
  let deviceId: string | undefined;
  try {
    deviceId = localStorage.getItem("hrms-device") ?? undefined;
    if (!deviceId) {
      const fresh = crypto.randomUUID();
      localStorage.setItem("hrms-device", fresh);
      deviceId = fresh;
    }
  } catch {
    // Storage blocked: send no id rather than a new one each time.
    deviceId = undefined;
  }
  const ua = navigator.userAgent;
  const deviceLabel =
    ["iPhone", "iPad", "Android", "Mac", "Windows", "Linux"].find((p) =>
      ua.includes(p),
    ) ?? "Browser";
  return { deviceId, deviceLabel };
}

export function CheckInControl() {
  const today = useQuery(api.hrAttendance.today);
  const settings = useQuery(api.hrAttendance.locationSettings);
  const checkIn = useMutation(api.hrAttendance.checkIn);
  const checkOut = useMutation(api.hrAttendance.checkOut);
  const agree = useMutation(api.hrAttendance.agreeLocation);
  const [mode, setMode] = useStoredState<"office" | "remote">(
    "hrms.check-in.mode",
    "office",
  );
  const [location, setLocation] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [asking, setAsking] = useState<Step | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(t);
  }, []);
  if (!today || !settings) return null;
  const record = today.record;
  const checked = settings.mode !== "off";
  const required = settings.mode === "required";

  /** Check in or out; at the office with location on, with where they are. */
  async function go(step: Step, withLocation: boolean, unrecorded = "") {
    setBusy(true);
    setNote(null);
    let geo: Geo | undefined;
    if (withLocation) {
      setNote("Finding your location...");
      const found = await locate();
      if ("geo" in found) geo = found.geo;
      else if (required) {
        setNote(found.error);
        setBusy(false);
        return;
      } else unrecorded = " Location was not recorded.";
    }
    try {
      if (step === "in") await checkIn({ mode, geo, ...device() });
      else await checkOut({ geo, ...device() });
      setNote(null);
      toast.success(
        (step === "in" ? "Checked in. Have a good day." : "Checked out.") +
          unrecorded,
      );
    } catch (e) {
      setNote(errorText(e, "Could not save. Please try again."));
    }
    setBusy(false);
  }

  function start(step: Step) {
    // The office the day started at, for check-out; off sends a point only when they ask.
    const atOffice =
      (step === "in" ? mode : (record?.mode ?? "office")) !== "remote";
    if (!checked) return void go(step, step === "in" && location);
    if (atOffice && !settings?.agreedAt) return setAsking(step);
    void go(step, atOffice);
  }

  const place = record?.place?.checkIn;
  const where =
    place?.officeName && place.distanceMeters !== null
      ? place.inside
        ? `At ${place.officeName}, about ${place.distanceMeters} m away`
        : `About ${place.distanceMeters} m from ${place.officeName}`
      : null;

  return (
    <div className="flex flex-wrap items-center gap-2" aria-live="polite">
      {!record?.checkInAt ? (
        <>
          <Button disabled={busy} onClick={() => start("in")}>
            {busy ? "Checking in…" : "Check in"}
          </Button>
          <Toolbox
            title="Work location"
            width="w-60"
            align="end"
            trigger={
              <Button
                variant="outline"
                aria-label={`Work location: ${mode === "office" ? "Office" : "Remote"}`}
              >
                {mode === "office" ? (
                  <Building2 data-icon="inline-start" aria-hidden />
                ) : (
                  <House data-icon="inline-start" aria-hidden />
                )}
                {mode === "office" ? "Office" : "Remote"}
                <ChevronDown
                  data-icon="inline-end"
                  className="text-muted-foreground"
                  aria-hidden
                />
              </Button>
            }
          >
            <ToolboxItem
              icon={Building2}
              label="Office"
              active={mode === "office"}
              onSelect={() => setMode("office")}
            />
            <ToolboxItem
              icon={House}
              label="Remote"
              active={mode === "remote"}
              onSelect={() => setMode("remote")}
            />
            {checked ? (
              <ToolboxBody className="pt-0">
                <p className="text-xs text-muted-foreground">
                  {required
                    ? "At the office, your location is checked when you check in and out."
                    : "At the office, your location is noted when you check in and out."}
                </p>
              </ToolboxBody>
            ) : (
              <>
                <ToolboxSeparator />
                <ToolboxItem
                  label="Share device location"
                  checked={location}
                  closeOnSelect={false}
                  onSelect={() => setLocation((v) => !v)}
                />
                <ToolboxBody className="pt-0">
                  <p className="text-xs text-muted-foreground">
                    Optional. Location never blocks check-in.
                  </p>
                </ToolboxBody>
              </>
            )}
          </Toolbox>
        </>
      ) : !record.checkOutAt ? (
        <>
          <div className="animate-scaleIn rounded-full bg-success-surface px-3 py-2 text-sm text-success-ink">
            <span className="mr-2 inline-block size-1.5 rounded-full bg-current" />
            Working ·{" "}
            <span className="font-medium tabular-nums">
              {formatDuration(
                Math.max(0, Math.floor((now - record.checkInAt) / 60000)),
              )}
            </span>
          </div>
          {!!record.lateMinutes && (
            <span className="text-xs text-warning-ink">
              {formatDuration(record.lateMinutes)} late
            </span>
          )}
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => start("out")}
          >
            {busy ? "Checking out…" : "Check out"}
          </Button>
        </>
      ) : (
        <div className="animate-fadeIn rounded-md border bg-muted/40 px-3 py-2 text-sm">
          Worked{" "}
          <span className="font-medium tabular-nums">
            {formatDuration(record.workedMinutes)}
          </span>{" "}
          today
          {!!record.overtimeMinutes && (
            <span className="ml-2 text-xs text-muted-foreground">
              +{formatDuration(record.overtimeMinutes)} overtime
            </span>
          )}
        </div>
      )}
      {(note ?? (record?.checkInAt && !record.checkOutAt ? where : null)) && (
        <p className="max-w-xs basis-full text-xs text-muted-foreground">
          {note ?? where}
        </p>
      )}
      <Dialog open={asking !== null} onOpenChange={(open) => !open && setAsking(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Use your location for check-in?</DialogTitle>
            <DialogDescription>
              When you check in or out at the office, your phone&apos;s location
              at that moment is saved. Nothing is recorded in between, so
              there is never a trail of where you go. You and HR can see it.
              Your reporting manager only sees whether you were at the office.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                const step = asking;
                setAsking(null);
                if (!step) return;
                if (required) {
                  setNote(
                    "Location is needed to check in at the office. Choose Remote if you are working from elsewhere.",
                  );
                } else void go(step, false, " Location was not recorded.");
              }}
            >
              Not now
            </Button>
            <Button
              onClick={async () => {
                const step = asking;
                setAsking(null);
                if (!step) return;
                try {
                  await agree({});
                } catch (e) {
                  setNote(errorText(e, "Could not save. Please try again."));
                  return;
                }
                void go(step, true);
              }}
            >
              Agree
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
