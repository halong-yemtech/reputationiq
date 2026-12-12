"use client";

import { ChevronLeftIcon, ChevronRightIcon, ChevronsLeftIcon } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const PAGING_PARAMS = ["cursor", "page"];
const TRAIL_EVENT = "riq:pager-trail";

function subscribe(onChange: () => void) {
  window.addEventListener(TRAIL_EVENT, onChange);
  return () => window.removeEventListener(TRAIL_EVENT, onChange);
}

function readTrail(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * Paging for large server-side lists. Lists page with keyset cursors (fast at
 * any depth); the URLs of pages already visited are remembered for this tab,
 * so Previous works without the database counting skipped rows.
 */
export function Pager({
  total,
  capped = false,
  pageSize,
  shown,
  nextHref,
  noun = "results",
  className,
}: {
  /** Exact total, or the cap when `capped` (null when unknown). */
  total?: number | null;
  capped?: boolean;
  pageSize: number;
  /** Rows on this page. */
  shown: number;
  /** Link to the next page, or null on the last page. */
  nextHref: string | null;
  noun?: string;
  className?: string;
}) {
  const pathname = usePathname();
  const params = useSearchParams();
  const page = Math.max(1, Number.parseInt(params.get("page") ?? "1", 10) || 1);

  const base = new URLSearchParams(params.toString());
  for (const p of PAGING_PARAMS) base.delete(p);
  base.sort();
  const baseQs = base.toString();
  const firstHref = baseQs ? `${pathname}?${baseQs}` : pathname;
  const key = `riq.pager:${firstHref}`;
  const raw = useSyncExternalStore(subscribe, () => readTrail(key), () => null);
  let trail: string[] = [];
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) trail = parsed.filter((v): v is string => typeof v === "string");
  } catch {
    trail = [];
  }
  const prevHref = page === 2 ? firstHref : page > 2 ? (trail[page - 2] ?? null) : null;

  const rememberCurrent = () => {
    const current = params.toString() ? `${pathname}?${params.toString()}` : pathname;
    const next = trail.slice(0, page - 1);
    next[page - 1] = current;
    try {
      window.sessionStorage.setItem(key, JSON.stringify(next));
    } catch {
      // Storage unavailable: Previous falls back to First.
    }
    window.dispatchEvent(new Event(TRAIL_EVENT));
  };

  const start = shown === 0 ? 0 : (page - 1) * pageSize + 1;
  const end = start + Math.max(shown, 1) - 1;
  const totalLabel =
    total === null || total === undefined ? null : `${total.toLocaleString("en-AU")}${capped ? "+" : ""}`;
  const pages = total && !capped ? Math.max(1, Math.ceil(total / pageSize)) : null;

  return (
    <div className={cn("flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between", className)}>
      <p className="text-[13px] text-foreground-lighter" aria-live="polite">
        {shown === 0 ? (
          `No ${noun}`
        ) : (
          <>
            Showing <span className="font-medium text-foreground tabular-nums">{start.toLocaleString("en-AU")}</span>–
            <span className="font-medium text-foreground tabular-nums">{end.toLocaleString("en-AU")}</span>
            {totalLabel ? (
              <>
                {" "}
                of <span className="font-medium text-foreground tabular-nums">{totalLabel}</span>
              </>
            ) : null}{" "}
            {noun}
            {pages ? <span className="hidden sm:inline"> · page {page} of {pages.toLocaleString("en-AU")}</span> : null}
          </>
        )}
      </p>
      {page > 1 || nextHref ? (
        <div className="flex items-center gap-1.5">
          {page > 2 ? (
            <Button variant="outline" size="sm" asChild>
              <Link href={firstHref} scroll={false}>
                <ChevronsLeftIcon /> First
              </Link>
            </Button>
          ) : null}
          {prevHref ? (
            <Button variant="outline" size="sm" asChild>
              <Link href={prevHref} scroll={false}>
                <ChevronLeftIcon /> Previous
              </Link>
            </Button>
          ) : (
            <Button variant="outline" size="sm" disabled>
              <ChevronLeftIcon /> Previous
            </Button>
          )}
          {nextHref ? (
            <Button variant="outline" size="sm" asChild>
              <Link href={nextHref} onClick={rememberCurrent} scroll={false}>
                Next <ChevronRightIcon />
              </Link>
            </Button>
          ) : (
            <Button variant="outline" size="sm" disabled>
              Next <ChevronRightIcon />
            </Button>
          )}
        </div>
      ) : null}
    </div>
  );
}
