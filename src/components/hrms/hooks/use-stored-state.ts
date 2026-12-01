"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";

/**
 * Per-viewer UI preferences (column choices, density, sidebar state) that
 * should survive a reload but never need to reach the server.
 *
 * Built on `useSyncExternalStore` so the server render and the first client
 * render agree on the default; the stored value only takes over once hydrated,
 * with no mismatch warning and no flash from a `useEffect` set.
 */
const listeners = new Set<() => void>();

function subscribe(callback: () => void) {
  listeners.add(callback);
  window.addEventListener("storage", callback);
  return () => {
    listeners.delete(callback);
    window.removeEventListener("storage", callback);
  };
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, raw: string) {
  try {
    localStorage.setItem(key, raw);
  } catch {
    /* private mode or quota: the in-memory value still applies this session */
  }
  listeners.forEach((l) => l());
}

/** Read a stored value outside React (event handlers, plain functions). */
export function readStored<T>(key: string, fallback: T): T {
  const raw = read(key);
  if (raw === null) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** Write a stored value outside React; every `useStoredState(key)` re-renders. */
export function writeStored<T>(key: string, value: T) {
  write(key, JSON.stringify(value));
}

export function useStoredState<T>(key: string, initial: T) {
  const raw = useSyncExternalStore(
    subscribe,
    () => read(key),
    () => null,
  );

  const value = useMemo<T>(() => {
    if (raw === null) return initial;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return initial;
    }
  }, [raw, initial]);

  const set = useCallback(
    (next: T | ((prev: T) => T)) => {
      const current = readStored(key, initial);
      const resolved =
        typeof next === "function" ? (next as (prev: T) => T)(current) : next;
      write(key, JSON.stringify(resolved));
    },
    [key, initial],
  );

  return [value, set] as const;
}
