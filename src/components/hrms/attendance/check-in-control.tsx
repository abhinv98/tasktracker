"use client";
import {
  Toolbox,
  ToolboxBody,
  ToolboxItem,
  ToolboxSeparator,
} from "@/components/hrms/toolbox";
import { Button } from "@/components/hrms/ui/button";
import { perform } from "@/components/hrms/workflows/shared";
import { useStoredState } from "@/components/hrms/hooks/use-stored-state";
import { formatDuration } from "@/lib/hrms/format";
import { useMutation, useQuery } from "convex/react";
import { Building2, ChevronDown, House } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
export function CheckInControl() {
  const today = useQuery(api.hrAttendance.today);
  const checkIn = useMutation(api.hrAttendance.checkIn);
  const checkOut = useMutation(api.hrAttendance.checkOut);
  const [mode, setMode] = useStoredState<"office" | "remote">(
    "hrms.check-in.mode",
    "office",
  );
  const [location, setLocation] = useState(false);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(t);
  }, []);
  if (!today) return null;
  const record = today.record;
  async function start() {
    setBusy(true);
    let geo: { lat: number; lng: number; accuracy: number } | undefined;
    if (location && "geolocation" in navigator) {
      try {
        const pos = await new Promise<GeolocationPosition>((resolve, reject) =>
          navigator.geolocation.getCurrentPosition(resolve, reject, {
            timeout: 5000,
            maximumAge: 60000,
          }),
        );
        geo = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
        };
      } catch {
        toast.message("Location unavailable. Checking in without it.");
      }
    }
    await perform(() => checkIn({ mode, geo }), "Checked in. Have a good day.");
    setBusy(false);
  }
  return (
    <div className="flex flex-wrap items-center gap-2" aria-live="polite">
      {!record?.checkInAt ? (
        <>
          <Button disabled={busy} onClick={() => void start()}>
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
            onClick={async () => {
              setBusy(true);
              await perform(() => checkOut({}), "Checked out.");
              setBusy(false);
            }}
          >
            Check out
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
    </div>
  );
}
