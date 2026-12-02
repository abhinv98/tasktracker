"use client";

import { useMutation, useQuery } from "convex/react";
import { LocateFixed } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { AppSelect } from "@/components/hrms/app-select";
import { Button } from "@/components/hrms/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/hrms/ui/card";
import { Input } from "@/components/hrms/ui/input";
import { Label } from "@/components/hrms/ui/label";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import { Switch } from "@/components/hrms/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/hrms/ui/table";
import {
  ActionButton,
  Editor,
  Field,
  perform,
} from "@/components/hrms/workflows/shared";
import { formatDateTime } from "@/lib/hrms/format";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";

const MODES = [
  { value: "off", label: "Off", line: "No location is asked for. Check-in works as it always has." },
  {
    value: "record",
    label: "Record",
    line: "At the office, location is asked for and kept with the distance to the nearest office. It never stops a check-in.",
  },
  {
    value: "required",
    label: "Required",
    line: "An office check-in or check-out works only from inside an office below. Remote is never stopped.",
  },
] as const;

/** Location mode, how accurate a phone must be, and one phone per person. */
export function LocationSettings() {
  const current = useQuery(api.hrAttendance.locationSettings);
  const offices = useQuery(api.hrOffices.list);
  const save = useMutation(api.hrAttendance.setLocationSettings);
  const [accuracy, setAccuracy] = useState<string | null>(null);
  if (current === undefined) return <Skeleton className="mb-6 h-48" />;
  const accuracyValue = accuracy ?? String(current.maxAccuracyMeters);
  const noOffice = offices !== undefined && !offices.some((o) => o.active);

  return (
    <Card className="mb-6">
      <CardHeader>
        <CardTitle className="text-base">Location at check-in</CardTitle>
        <CardDescription>
          Only the location at the moment of check-in and check-out is kept,
          never a trail. Each person is asked to agree the first time. HR and
          the person see it; a reporting manager sees only whether they were at
          the office.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="space-y-2">
          <Label htmlFor="location-mode">Location mode</Label>
          <AppSelect
            id="location-mode"
            className="sm:w-72"
            value={current.mode}
            onChange={(v) =>
              void perform(
                () => save({ mode: v as (typeof MODES)[number]["value"] }),
                `Location mode is now ${MODES.find((m) => m.value === v)?.label ?? v}.`,
              )
            }
            options={MODES.map((m) => ({ value: m.value, label: m.label }))}
          />
          <ul className="space-y-1 text-xs text-muted-foreground">
            {MODES.map((m) => (
              <li key={m.value}>
                <span className="font-medium text-foreground">{m.label}:</span>{" "}
                {m.line}
              </li>
            ))}
          </ul>
          {current.mode === "required" && noOffice && (
            <p className="text-xs text-warning-ink">
              No office is switched on, so nobody can check in at the office.
              Add one below.
            </p>
          )}
        </div>

        <div className="space-y-2">
          <Label htmlFor="location-accuracy">Max accuracy (metres)</Label>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              id="location-accuracy"
              type="number"
              min={10}
              max={1000}
              className="w-28"
              value={accuracyValue}
              onChange={(e) => setAccuracy(e.target.value)}
            />
            <Button
              size="sm"
              disabled={!accuracyValue || Number(accuracyValue) === current.maxAccuracyMeters}
              onClick={() =>
                void perform(
                  () => save({ maxAccuracyMeters: Number(accuracyValue) }),
                  `Max accuracy is ${accuracyValue} m.`,
                ).then((ok) => ok && setAccuracy(null))
              }
            >
              Save
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            In Required mode, a phone less sure of where it is than this is
            asked to wait a moment and try again.
          </p>
        </div>

        <div className="space-y-2">
          <div className="flex items-center gap-3">
            <Switch
              id="one-phone"
              checked={current.oneDevice}
              onCheckedChange={(checked) =>
                void perform(
                  () => save({ oneDevice: Boolean(checked) }),
                  checked ? "One phone per person is on." : "One phone per person is off.",
                )
              }
            />
            <Label htmlFor="one-phone" className="font-normal">
              One phone per person
            </Label>
          </div>
          <p className="text-xs text-muted-foreground">
            The first phone someone checks in from is theirs. Any other phone
            is refused until you reset it under Registered phones.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}

type Office = {
  _id: Id<"hrOffices">;
  name: string;
  lat: number | null;
  lng: number | null;
  radiusMeters: number;
  active: boolean;
};

/** The offices people check in at: add, edit, switch off. */
export function OfficesPanel() {
  const offices = useQuery(api.hrOffices.list);
  const setActive = useMutation(api.hrOffices.setActive);
  const [editing, setEditing] = useState<Office | null | undefined>(undefined);
  return (
    <div className="mb-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          Offices people check in at, and how far around each one counts.
        </p>
        <Button onClick={() => setEditing(null)}>Add office</Button>
      </div>
      {offices === undefined ? (
        <Skeleton className="h-24" />
      ) : offices.length === 0 ? (
        <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
          No offices yet. Add the first one.
        </p>
      ) : (
        offices.map((o) => (
          <div
            key={o._id}
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-4"
          >
            <div className="min-w-0">
              <p className="font-medium">
                {o.name}
                {o.active ? "" : " · Switched off"}
              </p>
              <p className="text-xs text-muted-foreground tabular-nums">
                {o.lat}, {o.lng} · {o.radiusMeters} m around
              </p>
            </div>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => setEditing(o)}>
                Edit
              </Button>
              <ActionButton
                action={() => setActive({ officeId: o._id, active: !o.active })}
                message={o.active ? "Office switched off." : "Office switched on."}
              >
                {o.active ? "Switch off" : "Switch on"}
              </ActionButton>
            </div>
          </div>
        ))
      )}
      <Editor
        title={editing ? "Edit office" : "Add office"}
        description="Stand in the office and use where you are now, or type the latitude and longitude."
        open={editing !== undefined}
        onOpenChange={(o) => !o && setEditing(undefined)}
      >
        {editing !== undefined && (
          <OfficeForm
            key={editing?._id ?? "new"}
            row={editing}
            close={() => setEditing(undefined)}
          />
        )}
      </Editor>
    </div>
  );
}

function OfficeForm({ row, close }: { row: Office | null; close: () => void }) {
  const create = useMutation(api.hrOffices.create);
  const update = useMutation(api.hrOffices.update);
  const [form, setForm] = useState({
    name: row?.name ?? "",
    lat: row?.lat?.toString() ?? "",
    lng: row?.lng?.toString() ?? "",
    radiusMeters: String(row?.radiusMeters ?? 100),
  });
  const [busy, setBusy] = useState(false);
  const [finding, setFinding] = useState(false);
  const set = (k: keyof typeof form) => (v: string) => setForm((f) => ({ ...f, [k]: v }));

  function fillHere() {
    if (!("geolocation" in navigator)) {
      toast.error("This browser cannot share your location.");
      return;
    }
    setFinding(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setFinding(false);
        setForm((f) => ({
          ...f,
          lat: pos.coords.latitude.toFixed(6),
          lng: pos.coords.longitude.toFixed(6),
        }));
        toast.success(`Filled in from where you are, to about ${Math.round(pos.coords.accuracy)} m.`);
      },
      (err) => {
        setFinding(false);
        toast.error(
          err.code === err.PERMISSION_DENIED
            ? "Location is blocked for this site. Allow it in your browser's site settings, then try again."
            : "Could not find your location. Try again, or type it in.",
        );
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    );
  }

  return (
    <form
      className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const value = {
          name: form.name,
          lat: Number(form.lat),
          lng: Number(form.lng),
          radiusMeters: Number(form.radiusMeters),
        };
        if (
          await perform(
            () => (row ? update({ officeId: row._id, ...value }) : create(value)),
            row ? "Office saved." : "Office added.",
          )
        )
          close();
        setBusy(false);
      }}
    >
      <Field label="Name" value={form.name} onChange={set("name")} required />
      <div className="grid grid-cols-2 gap-3">
        <Field label="Latitude" type="number" step="any" min={-90} max={90} value={form.lat} onChange={set("lat")} required />
        <Field label="Longitude" type="number" step="any" min={-180} max={180} value={form.lng} onChange={set("lng")} required />
      </div>
      <Button type="button" variant="outline" size="sm" disabled={finding} onClick={fillHere}>
        <LocateFixed data-icon="inline-start" aria-hidden />
        {finding ? "Finding your location..." : "Use where I am now"}
      </Button>
      <Field
        label="Counts within (metres, 30 to 2000)"
        type="number"
        min={30}
        max={2000}
        value={form.radiusMeters}
        onChange={set("radiusMeters")}
        required
      />
      <Button type="submit" disabled={busy}>
        Save office
      </Button>
    </form>
  );
}

/** Who has a registered phone; Reset lets their next check-in register a new one. */
export function PhonesPanel() {
  const phones = useQuery(api.hrAttendance.devices);
  const me = useQuery(api.hrms.me);
  const reset = useMutation(api.hrAttendance.resetDevice);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Registered phones</CardTitle>
        <CardDescription>
          With one phone per person on, each person&apos;s first check-in
          registers their phone. Reset it when they change phones; their next
          check-in registers the new one. Your own is reset by another HR
          person or a super admin.
        </CardDescription>
      </CardHeader>
      <CardContent className="px-0">
        {phones === undefined ? (
          <Skeleton className="mx-6 h-24" />
        ) : phones.length === 0 ? (
          <p className="px-6 text-sm text-muted-foreground">No phones registered yet.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Person</TableHead>
                <TableHead>Phone</TableHead>
                <TableHead>Registered</TableHead>
                <TableHead>Last used</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {phones.map((p) => (
                <TableRow key={p.employeeId}>
                  <TableCell className="font-medium">{p.name}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">{p.label ?? "Unknown"}</TableCell>
                  <TableCell className="text-sm">{formatDateTime(p.registeredAt)}</TableCell>
                  <TableCell className="text-sm">{formatDateTime(p.lastUsedAt)}</TableCell>
                  <TableCell className="text-right">
                    {(me?.role === "admin" || p.employeeId !== me?.employeeId) && (
                      <ActionButton
                        action={() => reset({ employeeId: p.employeeId })}
                        message={`${p.name}'s phone is reset.`}
                      >
                        Reset
                      </ActionButton>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
