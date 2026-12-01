"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

/**
 * Keep a piece of page state in the URL so a view is shareable and survives a
 * reload. State is a flat record of strings / string arrays; keys equal to
 * their default are dropped from the URL, arrays are comma-joined.
 *
 *   const [state, setState] = useUrlState({ q: "", dept: [] as string[] });
 *   setState({ q: "ana" });          // merges
 *   setState(DEFAULTS);              // reset
 *
 * Local state updates immediately (typing stays snappy); the URL is written
 * with `router.replace` after a short debounce so history is not polluted.
 * Back/forward and external pushes to the same route are adopted.
 */
export type UrlStateValue = string | string[];
export type UrlState = Record<string, UrlStateValue>;

function parse<T extends UrlState>(params: URLSearchParams, defaults: T): T {
  const out: UrlState = {};
  for (const [k, def] of Object.entries(defaults)) {
    const raw = params.get(k);
    if (raw === null) out[k] = def;
    else if (Array.isArray(def)) out[k] = raw === "" ? [] : raw.split(",");
    else out[k] = raw;
  }
  return out as T;
}

export function serializeUrlState<T extends UrlState>(state: T, defaults: T) {
  const params = new URLSearchParams();
  for (const [k, def] of Object.entries(defaults)) {
    const v = state[k];
    if (Array.isArray(v)) {
      const d = def as string[];
      if (
        v.length === 0 ||
        (v.length === d.length && v.every((x, i) => x === d[i]))
      )
        continue;
      params.set(k, v.join(","));
    } else if (v !== def && v !== "") {
      params.set(k, v);
    }
  }
  return params;
}

export function useUrlState<T extends UrlState>(
  defaults: T,
  options: { debounce?: number; preserve?: string[] } = {},
) {
  const { debounce = 250, preserve = [] } = options;
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  // `defaults` is usually a module constant; memo by identity to keep effects stable.
  const [initialDefaults] = useState(defaults);
  const defaultsRef = useRef(initialDefaults);
  const [state, setLocal] = useState<T>(() => parse(searchParams, defaults));
  const lastWritten = useRef<string>(
    serializeUrlState(parse(searchParams, defaults), defaults).toString(),
  );
  const timer = useRef<number | null>(null);

  // Adopt URL changes we did not write ourselves (back/forward, a push from
  // the palette such as `?new=1` alongside existing filters).
  const incoming = serializeUrlState(
    parse(searchParams, defaults),
    defaults,
  ).toString();
  useEffect(() => {
    if (incoming !== lastWritten.current) {
      lastWritten.current = incoming;
      setLocal(parse(searchParams, defaultsRef.current));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incoming]);

  const write = useCallback(
    (next: T) => {
      const params = serializeUrlState(next, defaultsRef.current);
      // Keep intent params (`new=1`) and anything the page asked us to leave alone.
      const current = new URLSearchParams(window.location.search);
      for (const k of preserve) {
        const v = current.get(k);
        if (v !== null) params.set(k, v);
      }
      const serialized = serializeUrlState(
        next,
        defaultsRef.current,
      ).toString();
      lastWritten.current = serialized;
      const qs = params.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [router, pathname, preserve],
  );

  const setState = useCallback(
    (patch: Partial<T> | ((prev: T) => T)) => {
      setLocal((prev) => {
        const next =
          typeof patch === "function" ? patch(prev) : { ...prev, ...patch };
        if (timer.current) window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => write(next), debounce);
        return next;
      });
    },
    [write, debounce],
  );

  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    [],
  );

  const isDefault = useMemo(
    () => serializeUrlState(state, initialDefaults).toString() === "",
    [state, initialDefaults],
  );

  return [
    state,
    setState,
    {
      isDefault,
      serialize: () => serializeUrlState(state, defaultsRef.current),
    },
  ] as const;
}

/** Read one intent param (`?new=1`) once and strip it from the URL. */
export function useIntentParam(
  name: string,
  onIntent: (value: string) => void,
) {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const value = searchParams.get(name);
  const handled = useRef<string | null>(null);
  useEffect(() => {
    if (value === null || handled.current === value) return;
    handled.current = value;
    onIntent(value);
    const params = new URLSearchParams(searchParams.toString());
    params.delete(name);
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
}
