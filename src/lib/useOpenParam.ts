"use client";

import { useEffect, useRef } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

/**
 * `?open=<id>` on a page's address: the one thing a search result (or any link) wants shown there. Once the
 * page has its data (`ready`), `onOpen` gets the id and the address's other values, to pick the tab the thing
 * is on or open its panel; then the element marked `data-open-id="<id>"` is scrolled to and marked for a
 * moment, and `open` (with `task`, the fallback some links carry) leaves the address so going back or
 * reloading does not do it again.
 */
export function useOpenParam(ready: boolean, onOpen?: (id: string, params: URLSearchParams) => void) {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const id = params.get("open");
  const done = useRef<string | null>(null);
  useEffect(() => {
    // Gone from the address: the same id asked for again later is done again.
    if (!id) {
      done.current = null;
      return;
    }
    if (!ready || done.current === id) return;
    done.current = id;
    const rest = new URLSearchParams(params.toString());
    onOpen?.(id, rest);
    rest.delete("open");
    rest.delete("task");
    // The rest of the address stays (?tab=teams, ?tab=mom). Not URLSearchParams.size: Safari before 17 has none.
    const left = rest.toString();
    router.replace(left ? `${pathname}?${left}` : pathname, { scroll: false });
    markWhenShown(id);
    // Once per id, when the page is ready: not again when the page re-renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, ready]);
}

/** Scroll to the element for `id` and mark it for a moment, waiting up to three seconds for it to be drawn. */
export function markWhenShown(id: string) {
  let tries = 0;
  const look = () => {
    const el = document.querySelector<HTMLElement>(`[data-open-id="${CSS.escape(id)}"]`);
    if (!el) {
      if (++tries < 180) requestAnimationFrame(look);
      return;
    }
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    el.classList.remove("open-mark");
    void el.offsetWidth; // so the mark plays again on a second visit
    el.classList.add("open-mark");
    setTimeout(() => el.classList.remove("open-mark"), 2600);
  };
  requestAnimationFrame(look);
}
