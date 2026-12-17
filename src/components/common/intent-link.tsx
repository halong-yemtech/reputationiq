"use client";

import Link from "next/link";
import { useState, type ComponentProps } from "react";

/**
 * A link that starts loading its page, data included, as soon as the pointer
 * or keyboard focus reaches it, so the click usually lands on a page that is
 * already there. Until then it prefetches only the page's loading skeleton,
 * like any link. Use it for navigation people use all day (the sidebar, page
 * tabs); a prefetched page is kept for `staleTimes.static` (next.config.ts).
 */
export function IntentLink({ onPointerEnter, onFocus, onTouchStart, ...props }: ComponentProps<typeof Link>) {
  const [intent, setIntent] = useState(false);
  return (
    <Link
      {...props}
      prefetch={intent ? true : null}
      onPointerEnter={(e) => {
        setIntent(true);
        onPointerEnter?.(e);
      }}
      onFocus={(e) => {
        setIntent(true);
        onFocus?.(e);
      }}
      onTouchStart={(e) => {
        setIntent(true);
        onTouchStart?.(e);
      }}
    />
  );
}
