"use client";

import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTransition } from "react";
import { signalNavigationStart } from "@/components/app-shell/navigation-progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

/** Page numbers to show: the first, the last, and a window around the current page, with gaps as null. */
export function pageWindow(page: number, pageCount: number, around = 1): (number | null)[] {
  const pages = new Set<number>([1, pageCount]);
  for (let p = page - around; p <= page + around; p += 1) if (p >= 1 && p <= pageCount) pages.add(p);
  // Near either end, show a steady number of buttons instead of a gap of one page.
  if (page <= around + 3) for (let p = 2; p <= Math.min(pageCount, around * 2 + 3); p += 1) pages.add(p);
  if (page >= pageCount - around - 2) for (let p = Math.max(1, pageCount - around * 2 - 2); p < pageCount; p += 1) pages.add(p);
  const sorted = [...pages].sort((a, b) => a - b);
  const out: (number | null)[] = [];
  sorted.forEach((p, i) => {
    const prev = sorted[i - 1];
    if (prev !== undefined && p - prev > 1) out.push(p - prev === 2 ? prev + 1 : null);
    out.push(p);
  });
  return out;
}

const CIRCLE =
  "inline-flex size-8 shrink-0 items-center justify-center rounded-full text-[13px] font-medium tabular-nums transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50";

/**
 * Numbered paging for a server-paged list: round page buttons (first, last
 * and those around the current page), Previous and Next, and how many rows
 * a page shows. Everything is in the URL (`page`, `size`), so a page can be
 * shared or reloaded.
 */
export function PageNumberPager({
  page,
  pageCount,
  pageSize,
  sizes,
  total,
  capped = false,
  shown,
  noun = "results",
  tools,
  className,
}: {
  page: number;
  pageCount: number;
  pageSize: number;
  sizes: readonly number[];
  total: number | null | undefined;
  /** The list stopped counting at `total`. */
  capped?: boolean;
  /** Rows on this page. */
  shown: number;
  noun?: string;
  /** Controls after Rows per page, such as a table's Columns menu. */
  tools?: React.ReactNode;
  className?: string;
}) {
  const pathname = usePathname();
  const params = useSearchParams();
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  const href = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params.toString());
    next.delete("cursor");
    for (const [k, v] of Object.entries(changes)) {
      if (v === null) next.delete(k);
      else next.set(k, v);
    }
    const qs = next.toString();
    return qs ? `${pathname}?${qs}` : pathname;
  };
  const pageHref = (p: number) => href({ page: p === 1 ? null : String(p) });

  const changeSize = (value: string) => {
    const size = Number.parseInt(value, 10);
    if (!Number.isFinite(size) || size === pageSize) return;
    // Keep the first row on screen in view at the new size.
    const firstRow = (page - 1) * pageSize;
    const nextPage = Math.floor(firstRow / size) + 1;
    signalNavigationStart();
    startTransition(() => router.replace(href({ size: String(size), page: nextPage === 1 ? null : String(nextPage) }), { scroll: false }));
  };

  const start = shown === 0 ? 0 : (page - 1) * pageSize + 1;
  const end = shown === 0 ? 0 : start + shown - 1;
  const totalLabel = total === null || total === undefined ? null : `${total.toLocaleString("en-AU")}${capped ? "+" : ""}`;

  return (
    <div className={cn("flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between", className)}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <p className="text-[13px] text-foreground-lighter" aria-live="polite">
          {shown === 0 ? (
            `No ${noun} on this page`
          ) : (
            <>
              <span className="font-medium text-foreground tabular-nums">{start.toLocaleString("en-AU")}</span>–
              <span className="font-medium text-foreground tabular-nums">{end.toLocaleString("en-AU")}</span>
              {totalLabel ? (
                <>
                  {" "}
                  of <span className="font-medium text-foreground tabular-nums">{totalLabel}</span>
                </>
              ) : null}{" "}
              {noun}
            </>
          )}
        </p>
        <label className="flex items-center gap-2 text-[13px] text-foreground-lighter">
          Rows per page
          <Select value={String(pageSize)} onValueChange={changeSize}>
            <SelectTrigger size="sm" className="h-7 w-[4.5rem] text-[13px]" aria-label="Rows per page">
              <SelectValue>{pageSize}</SelectValue>
            </SelectTrigger>
            <SelectContent align="start">
              {sizes.map((s) => (
                <SelectItem key={s} value={String(s)}>
                  {s}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {pending ? <Spinner className="size-3.5" aria-label="Loading" /> : null}
        </label>
        {tools}
      </div>
      {pageCount > 1 ? (
        <nav aria-label="Pages" className="flex items-center gap-1">
          <PageLink href={page > 1 ? pageHref(page - 1) : null} label="Previous page">
            <ChevronLeftIcon className="size-4" aria-hidden />
          </PageLink>
          {pageWindow(page, pageCount).map((p, i) =>
            p === null ? (
              <span key={`gap-${i}`} aria-hidden className="inline-flex size-8 items-center justify-center text-foreground-lighter">
                …
              </span>
            ) : (
              <Link
                key={p}
                href={pageHref(p)}
                scroll={false}
                aria-label={`Page ${p}`}
                aria-current={p === page ? "page" : undefined}
                className={cn(
                  CIRCLE,
                  p === page
                    ? "bg-brand-button text-brand-button-foreground shadow-card"
                    : "text-foreground-light hover:bg-surface-200 hover:text-foreground",
                )}
              >
                {p.toLocaleString("en-AU")}
              </Link>
            ),
          )}
          <PageLink href={page < pageCount ? pageHref(page + 1) : null} label="Next page">
            <ChevronRightIcon className="size-4" aria-hidden />
          </PageLink>
        </nav>
      ) : null}
    </div>
  );
}

function PageLink({ href, label, children }: { href: string | null; label: string; children: React.ReactNode }) {
  if (!href) {
    return (
      <span aria-disabled="true" aria-label={label} className={cn(CIRCLE, "border text-foreground-lighter opacity-50")}>
        {children}
      </span>
    );
  }
  return (
    <Link
      href={href}
      scroll={false}
      aria-label={label}
      className={cn(CIRCLE, "border bg-card text-foreground-light hover:bg-surface-200 hover:text-foreground")}
    >
      {children}
    </Link>
  );
}
