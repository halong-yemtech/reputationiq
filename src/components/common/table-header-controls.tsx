"use client";

import { ListFilterIcon, SearchIcon, XIcon } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Fragment, useEffect, useState, useTransition } from "react";
import { signalNavigationStart } from "@/components/app-shell/navigation-progress";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { PAGING_PARAMS } from "@/lib/paging";
import { cn } from "@/lib/utils";

/*
 * Search, filters and reset that live in a server-paged table's header
 * instead of a toolbar above it. Like ListToolbar, every change replaces the
 * URL (so results are shareable and the server filters every matching row)
 * and starts again at page one.
 */

const ANY = "any";

/** The list's URL parameters, and a way to change several at once. */
export function useListParams() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, startTransition] = useTransition();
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
  return { params, pending, apply };
}

/** A compact search box for a header cell; the URL follows after a short pause in typing. */
export function HeaderSearch({
  param = "q",
  placeholder,
  label,
  className,
}: {
  param?: string;
  placeholder: string;
  /** Accessible name, when the placeholder is too short to describe what is searched. */
  label?: string;
  className?: string;
}) {
  const { params, pending, apply } = useListParams();
  const urlQuery = params.get(param) ?? "";
  const [text, setText] = useState(urlQuery);
  const [seenUrl, setSeenUrl] = useState(urlQuery);
  const [pushed, setPushed] = useState(urlQuery);

  // Back/forward, a link or Clear filters changed the URL: show what it says.
  if (urlQuery !== seenUrl) {
    setSeenUrl(urlQuery);
    if (urlQuery !== pushed) {
      setPushed(urlQuery);
      setText(urlQuery);
    }
  }

  useEffect(() => {
    const value = text.trim();
    if (value === urlQuery.trim()) return;
    const timer = window.setTimeout(() => {
      setPushed(value);
      apply({ [param]: value || null });
    }, 350);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- apply reads the latest URL each time
  }, [text, param]);

  return (
    <div className={cn("relative min-w-0", className)}>
      <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-foreground-lighter" aria-hidden />
      <input
        type="search"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={placeholder}
        aria-label={label ?? placeholder}
        maxLength={200}
        className={cn(
          "h-7 w-full rounded-md border border-border-strong bg-card pr-7 pl-7 text-xs font-normal text-foreground outline-none placeholder:text-foreground-lighter focus-visible:border-brand-button-border focus-visible:ring-2 focus-visible:ring-ring/40 [&::-webkit-search-cancel-button]:hidden",
          urlQuery && "border-brand/50 bg-brand/5",
        )}
      />
      {pending ? (
        <Spinner className="absolute top-1/2 right-2 size-3.5 -translate-y-1/2" label="Loading results" />
      ) : text ? (
        <button
          type="button"
          onClick={() => setText("")}
          className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-foreground-lighter hover:text-foreground"
          aria-label="Clear search"
        >
          <XIcon className="size-3" />
        </button>
      ) : null}
    </div>
  );
}

export interface ColumnFilterOption {
  value: string;
  label: string;
  /** Shown at the right of the choice, e.g. how many rows have it. */
  hint?: string;
  /** A dot beside the label (a CSS colour); the label always carries the meaning. */
  color?: string;
  /** Starts a titled section of choices within the group, e.g. a pipeline phase. */
  section?: string;
}

export interface ColumnFilterGroup {
  /** URL parameter. */
  param: string;
  /** Group heading in the menu, e.g. "Status". */
  label: string;
  /** Option for "no filter", e.g. "All states"; not shown when the list has a default value. */
  allLabel: string;
  options: readonly ColumnFilterOption[];
  /** Value used when the parameter is absent, if the list has a default other than "all". */
  defaultValue?: string;
}

function OptionDot({ color }: { color: string | undefined }) {
  if (!color) return null;
  return <span aria-hidden className="size-2 shrink-0 rounded-full ring-2 ring-card" style={{ backgroundColor: color }} />;
}

/**
 * A header cell's filter menu: one or more groups of choices. With `showValue`
 * (one group), the chosen value appears beside the column name with a button
 * that clears it; otherwise the icon shows how many filters are on.
 */
export function ColumnFilter({
  label,
  groups,
  showValue = false,
  text,
}: {
  label: string;
  groups: ColumnFilterGroup[];
  showValue?: boolean;
  /** Show this word on the button (for toolbars), not just the icon (for header cells). */
  text?: string;
}) {
  const { params, pending, apply } = useListParams();
  const current = groups.map((g) => params.get(g.param) ?? g.defaultValue ?? ANY);
  const active = groups
    .map((g, i) => ({ g, value: current[i]! }))
    .filter(({ g, value }) => value !== (g.defaultValue ?? ANY));
  const shown = showValue && active[0] ? active[0] : null;
  const shownOption = shown ? shown.g.options.find((o) => o.value === shown.value) : undefined;
  const shownLabel = shown ? (shownOption?.label ?? shown.value) : null;
  const wide = groups.some((g) => g.options.some((o) => o.hint !== undefined));

  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      {shown ? (
        <span className="inline-flex max-w-44 min-w-0 items-center gap-1 rounded-md border border-brand/40 bg-brand/10 py-0.5 pr-0.5 pl-1.5 text-[11px] font-medium tracking-normal normal-case text-brand-link">
          <OptionDot color={shownOption?.color} />
          <span className="truncate">{shownLabel}</span>
          <button
            type="button"
            onClick={() => apply({ [shown.g.param]: null })}
            className="rounded p-0.5 hover:bg-brand/15"
            aria-label={`Clear ${shown.g.label.toLowerCase()} filter (${shownLabel})`}
          >
            <XIcon className="size-3" />
          </button>
        </span>
      ) : null}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`Filter ${label}${active.length ? `, ${active.length} on` : ""}`}
            className={cn(
              "relative inline-flex shrink-0 items-center justify-center rounded text-foreground-lighter hover:bg-surface-200 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none data-[state=open]:bg-surface-200",
              text ? "h-7 gap-1.5 rounded-md border bg-card px-2 text-xs font-medium tracking-normal normal-case text-foreground-light" : "size-6",
              active.length > 0 && "text-brand-link",
            )}
          >
            {pending ? <Spinner className="size-3.5" label="Loading results" /> : <ListFilterIcon className="size-3.5" aria-hidden />}
            {text ? <span aria-hidden>{text}</span> : null}
            {active.length > 0 && !shown ? (
              <span
                aria-hidden
                className="absolute -top-1 -right-1 flex size-3.5 items-center justify-center rounded-full bg-brand-button text-[9px] font-semibold text-brand-button-foreground"
              >
                {active.length}
              </span>
            ) : null}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className={cn("scrollbar-thin max-h-96 overflow-y-auto", wide ? "w-64" : "w-56")}>
          {groups.map((g, i) => (
            <Fragment key={g.param}>
              {i > 0 ? <DropdownMenuSeparator /> : null}
              <DropdownMenuLabel className="text-xs text-foreground-lighter">{g.label}</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={current[i]}
                onValueChange={(v) => apply({ [g.param]: v === (g.defaultValue ?? ANY) ? null : v })}
              >
                {g.defaultValue === undefined ? <DropdownMenuRadioItem value={ANY}>{g.allLabel}</DropdownMenuRadioItem> : null}
                {g.options.map((o, j) => (
                  <Fragment key={o.value}>
                    {o.section && o.section !== g.options[j - 1]?.section ? (
                      <div className="px-2 pt-2 pb-0.5 text-[10px] font-semibold tracking-wide text-foreground-lighter uppercase">{o.section}</div>
                    ) : null}
                    <DropdownMenuRadioItem value={o.value} className="gap-2">
                      <OptionDot color={o.color} />
                      <span className="min-w-0 flex-1 truncate">{o.label}</span>
                      {o.hint !== undefined ? (
                        <span className="ml-2 shrink-0 text-[11px] text-foreground-lighter tabular-nums">{o.hint}</span>
                      ) : null}
                    </DropdownMenuRadioItem>
                  </Fragment>
                ))}
              </DropdownMenuRadioGroup>
            </Fragment>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  );
}

/** Clears the search, filters and order; shown only when one of them is set. */
export function ClearListFilters({ params: names }: { params: string[] }) {
  const { params, pending, apply } = useListParams();
  const on = names.filter((n) => params.has(n));
  if (on.length === 0) return null;
  return (
    <Button
      variant="ghost"
      size="sm"
      className="text-foreground-lighter"
      onClick={() => apply(Object.fromEntries(names.map((n) => [n, null])))}
      disabled={pending} loading={pending}
    >
      {pending ? <Spinner /> : <XIcon />} Clear filters
    </Button>
  );
}
