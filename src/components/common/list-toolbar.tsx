"use client";

import { SearchIcon, XIcon } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, useTransition, type ReactNode } from "react";
import { signalNavigationStart } from "@/components/app-shell/navigation-progress";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

const ANY = "any";

export interface ToolbarFilter {
  /** URL parameter. */
  param: string;
  /** Accessible label, e.g. "State". */
  label: string;
  /** Option shown for "no filter", e.g. "All states". */
  allLabel: string;
  options: readonly { value: string; label: string }[];
  /** Value used when the parameter is absent, if the list has a default other than "all". */
  defaultValue?: string;
  className?: string;
}

/** Parameters that belong to paging; any filter change starts again at the first page. */
const PAGING_PARAMS = ["cursor", "page"];
/** The list order (set by sortable column headers); Reset restores the default order too. */
const ORDER_PARAMS = ["sort", "dir"];

/**
 * Search and filters for a server-rendered list. Every change updates the URL
 * at once (search after a short pause while typing), so results are
 * shareable, the back button works and the server does the filtering. A
 * spinner shows while the new results load.
 */
export function ListToolbar({
  searchParam = "q",
  searchPlaceholder,
  filters = [],
  summary,
  actions,
  className,
}: {
  searchParam?: string | null;
  searchPlaceholder?: string;
  filters?: ToolbarFilter[];
  summary?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, startTransition] = useTransition();
  const urlQuery = searchParam ? (params.get(searchParam) ?? "") : "";
  const [text, setText] = useState(urlQuery);
  const [seenUrl, setSeenUrl] = useState(urlQuery);
  const [pushed, setPushed] = useState(urlQuery);

  // Back/forward or a link changed the search in the URL: show what it says.
  // (Our own debounced push is not echoed back into the box.)
  if (urlQuery !== seenUrl) {
    setSeenUrl(urlQuery);
    if (urlQuery !== pushed) {
      setPushed(urlQuery);
      setText(urlQuery);
    }
  }

  const apply = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params.toString());
    for (const p of PAGING_PARAMS) next.delete(p);
    for (const [key, value] of Object.entries(changes)) {
      if (value === null || value === "") next.delete(key);
      else next.set(key, value);
    }
    const qs = next.toString();
    signalNavigationStart();
    startTransition(() => router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false }));
  };

  // Debounced search while typing.
  useEffect(() => {
    if (!searchParam) return;
    const value = text.trim();
    if (value === urlQuery.trim()) return;
    const timer = window.setTimeout(() => {
      setPushed(value);
      apply({ [searchParam]: value || null });
    }, 350);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- apply reads the latest URL each time
  }, [text, searchParam]);

  const active =
    filters.some((f) => params.has(f.param)) ||
    ORDER_PARAMS.some((p) => params.has(p)) ||
    (searchParam ? urlQuery !== "" : false);

  return (
    <div className={cn("flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between", className)}>
      <div className="flex flex-1 flex-wrap items-center gap-2">
        {searchParam ? (
          <div className="relative w-full sm:w-64">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-foreground-lighter" aria-hidden />
            <Input
              type="search"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={searchPlaceholder ?? "Search"}
              aria-label={searchPlaceholder ?? "Search"}
              className={cn("h-8 pr-8 pl-8 text-[13px]", urlQuery && "border-brand/50 bg-brand/5")}
              maxLength={200}
            />
            {pending ? (
              <Spinner className="absolute top-1/2 right-2.5 -translate-y-1/2" label="Loading results" />
            ) : text ? (
              <button
                type="button"
                onClick={() => setText("")}
                className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-foreground-lighter hover:text-foreground"
                aria-label="Clear search"
              >
                <XIcon className="size-3.5" />
              </button>
            ) : null}
          </div>
        ) : pending ? (
          <Spinner label="Loading results" />
        ) : null}
        {filters.map((f) => {
          const value = params.get(f.param) ?? f.defaultValue ?? ANY;
          return (
            <Select
              key={f.param}
              value={value}
              onValueChange={(v) => apply({ [f.param]: v === (f.defaultValue ?? ANY) ? null : v })}
            >
              <SelectTrigger
                aria-label={f.label}
                className={cn("w-auto min-w-36 text-[13px]", value !== (f.defaultValue ?? ANY) && "border-brand/50 bg-brand/5 text-brand-link", f.className)}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {f.defaultValue === undefined ? <SelectItem value={ANY}>{f.allLabel}</SelectItem> : null}
                {f.options.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          );
        })}
        {active ? (
          <Button
            variant="ghost"
            size="sm"
            className="h-8 text-foreground-lighter"
            onClick={() => {
              setText("");
              setPushed("");
              const reset: Record<string, null> = {};
              for (const f of filters) reset[f.param] = null;
              for (const p of ORDER_PARAMS) reset[p] = null;
              if (searchParam) reset[searchParam] = null;
              apply(reset);
            }}
          >
            <XIcon /> Reset
          </Button>
        ) : null}
      </div>
      {summary || actions ? (
        <div className="flex shrink-0 items-center gap-3 text-[13px] text-foreground-lighter">
          {summary}
          {actions}
        </div>
      ) : null}
    </div>
  );
}
