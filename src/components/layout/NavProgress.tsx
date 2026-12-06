"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";

const START = "nav-progress-start";

/** Say a move to another page has begun (a link clicked, router.push), so the line can show if it takes a moment. */
export function navStarting(href: string) {
  const to = new URL(href, window.location.href);
  if (to.origin === window.location.origin && to.pathname !== window.location.pathname) window.dispatchEvent(new Event(START));
}

/**
 * A thin line across the top of the page panel while the next page is on its way. It starts when a link to
 * another page is clicked (or navStarting is called), shows only if the page has not changed 150 ms later,
 * finishes when the address's path changes, and gives up after 10 s, so it never stays on.
 */
export function NavProgress() {
  const pathname = usePathname();
  // The page being left, and whether the line is showing yet.
  const [nav, setNav] = useState<{ from: string; shown: boolean } | null>(null);

  useEffect(() => {
    let wait: ReturnType<typeof setTimeout> | undefined;
    let giveUp: ReturnType<typeof setTimeout> | undefined;
    const start = () => {
      const from = window.location.pathname;
      clearTimeout(wait);
      clearTimeout(giveUp);
      setNav({ from, shown: false });
      wait = setTimeout(() => setNav((n) => (n && n.from === window.location.pathname ? { ...n, shown: true } : n)), 150);
      giveUp = setTimeout(() => setNav(null), 10_000);
    };
    const click = (e: MouseEvent) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]");
      if (!(a instanceof HTMLAnchorElement) || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
      navStarting(a.href);
    };
    window.addEventListener(START, start);
    document.addEventListener("click", click, true);
    return () => {
      window.removeEventListener(START, start);
      document.removeEventListener("click", click, true);
      clearTimeout(wait);
      clearTimeout(giveUp);
    };
  }, []);

  const arrived = nav !== null && nav.from !== pathname;
  return (
    <div aria-hidden className="pointer-events-none sticky top-0 z-30 h-0">
      {nav?.shown && (
        <div
          key={arrived ? "done" : "going"}
          className={`absolute left-0 top-0 h-0.5 bg-[var(--accent-admin)] ${arrived ? "nav-progress-done" : "nav-progress"}`}
          onAnimationEnd={() => arrived && setNav(null)}
        />
      )}
    </div>
  );
}
