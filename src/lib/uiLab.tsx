"use client";

import { useEffect, useSyncExternalStore } from "react";

// The UI lab: on the staging copy only, the dashboard can be shown in one of
// three trial versions (src/components/ui-lab/README.md). Anywhere else the
// app is always the current one.

export type UiLab = "current" | "v1" | "v2" | "v3";

/** The name each trial version goes by in the switcher. Each version's owner fills in their own. */
export const LAB_NAMES: Record<Exclude<UiLab, "current">, string> = {
  v1: "Morning brief",
  v2: "Triage desk",
  v3: "Control room",
};

const LAB_ON = process.env.NEXT_PUBLIC_STAGING === "1";
const KEY = "ui-lab";
const CHANGED = "ui-lab-change";

function isLab(v: string | null): v is UiLab {
  return v === "current" || v === "v1" || v === "v2" || v === "v3";
}

function read(): UiLab {
  try {
    const v = localStorage.getItem(KEY);
    return isLab(v) ? v : "current";
  } catch {
    return "current";
  }
}

function subscribe(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(CHANGED, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(CHANGED, onChange);
  };
}

/** The version to show. The server and the first paint always say "current". */
export function useUiLab(): UiLab {
  const lab = useSyncExternalStore(subscribe, read, () => "current" as const);
  return LAB_ON ? lab : "current";
}

export function setUiLab(lab: UiLab) {
  if (!LAB_ON) return;
  try {
    localStorage.setItem(KEY, lab);
  } catch {
    // Storage blocked (private mode): the choice lasts until the page reloads at most.
  }
  window.dispatchEvent(new Event(CHANGED));
}

const OPTIONS: { lab: UiLab; label: string }[] = [
  { lab: "current", label: "Current" },
  { lab: "v1", label: "1" },
  { lab: "v2", label: "2" },
  { lab: "v3", label: "3" },
];

/** The four-way switch shown above the "Staging copy" label. Renders nothing outside staging. */
export function UiLabSwitcher() {
  const lab = useUiLab();

  // ?ui=v2 in the address picks a version once, handy for screenshots.
  useEffect(() => {
    const asked = new URLSearchParams(window.location.search).get("ui");
    if (isLab(asked)) setUiLab(asked);
  }, []);

  if (!LAB_ON) return null;
  return (
    <div
      role="group"
      aria-label="UI lab version"
      className="pointer-events-auto absolute bottom-full left-1/2 mb-1.5 flex -translate-x-1/2 rounded-full bg-[#171717] p-0.5 text-xs text-white"
    >
      {OPTIONS.map((o) => (
        <button
          key={o.lab}
          type="button"
          aria-pressed={lab === o.lab}
          title={o.lab === "current" ? "Current" : LAB_NAMES[o.lab]}
          aria-label={o.lab === "current" ? "Current" : LAB_NAMES[o.lab]}
          onClick={() => setUiLab(o.lab)}
          className={`rounded-full px-2.5 py-0.5 ${lab === o.lab ? "bg-white text-[#171717]" : "hover:bg-white/15"}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
