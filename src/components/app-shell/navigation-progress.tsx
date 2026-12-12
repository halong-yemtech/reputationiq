"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

export const NAVIGATION_START_EVENT = "riq:navigate";

/** Call before router.push/replace so the progress bar shows immediately. */
export function signalNavigationStart() {
  window.dispatchEvent(new Event(NAVIGATION_START_EVENT));
}

function locationKey(pathname: string, search: string) {
  return `${pathname}?${new URLSearchParams(search).toString()}`;
}

/**
 * Thin bar at the top of the window from the moment a link is clicked until
 * the new page has rendered, so every navigation gives instant feedback. It
 * is shown while the URL is still the one the click happened on.
 */
export function NavigationProgress() {
  const pathname = usePathname();
  const search = useSearchParams();
  const current = locationKey(pathname, search.toString());
  const [startedOn, setStartedOn] = useState<string | null>(null);
  const active = startedOn === current;

  useEffect(() => {
    const start = () => setStartedOn(locationKey(window.location.pathname, window.location.search));
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const anchor = (e.target as Element | null)?.closest?.("a");
      if (!anchor || anchor.target === "_blank" || anchor.hasAttribute("download")) return;
      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      start();
    };
    document.addEventListener("click", onClick, true);
    window.addEventListener(NAVIGATION_START_EVENT, start);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener(NAVIGATION_START_EVENT, start);
    };
  }, []);

  // Never leave the bar running if a navigation is abandoned.
  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(() => setStartedOn(null), 15_000);
    return () => window.clearTimeout(timer);
  }, [active]);

  if (!active) return null;
  return (
    <div role="progressbar" aria-label="Loading page" className="pointer-events-none fixed inset-x-0 top-0 z-[100] h-0.5 overflow-hidden">
      <div className="animate-nav-progress h-full w-full origin-left bg-brand" />
    </div>
  );
}
