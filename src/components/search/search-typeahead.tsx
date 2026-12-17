"use client";

import { Building2Icon, CornerDownLeftIcon, FolderOpenIcon, ReceiptTextIcon, SearchIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState, useTransition, type KeyboardEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import type { SearchResults } from "@/lib/data/queries";
import { industryName } from "@/lib/discovery/reference";
import { formatAudCents } from "@/lib/money";
import { cn } from "@/lib/utils";
import { searchRecords } from "@/server/actions/search";

const MIN_CHARS = 2;
const DEBOUNCE_MS = 200;

interface Option {
  key: string;
  group: "Businesses" | "Orders" | "Invoices";
  href: string;
  title: string;
  meta: string;
  icon: typeof Building2Icon;
}

/** Splits `text` around the first case-insensitive match of `query`, so it can be shown in bold. */
function Highlight({ text, query }: { text: string; query: string }): ReactNode {
  const i = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1;
  if (i < 0) return text;
  return (
    <>
      {text.slice(0, i)}
      <mark className="bg-transparent font-semibold text-foreground">{text.slice(i, i + query.length)}</mark>
      {text.slice(i + query.length)}
    </>
  );
}

function toOptions(data: SearchResults): Option[] {
  return [
    ...data.businesses.map((b) => ({
      key: `b:${b.id}`,
      group: "Businesses" as const,
      href: `/businesses/${b.id}`,
      title: b.display_name,
      meta: [[b.suburb, b.state].filter(Boolean).join(" "), b.industry_key ? industryName(b.industry_key) : null, b.status !== "active" ? b.status : null]
        .filter(Boolean)
        .join(" · "),
      icon: Building2Icon,
    })),
    ...data.orders.map((o) => ({
      key: `o:${o.id}`,
      group: "Orders" as const,
      href: `/businesses/${o.business_id}?order=${o.id}`,
      title: o.label,
      meta: [o.business_name, o.contact_name, o.is_test ? "test" : null].filter(Boolean).join(" · "),
      icon: FolderOpenIcon,
    })),
    ...data.invoices.map((i) => ({
      key: `i:${i.id}`,
      group: "Invoices" as const,
      href: `/invoices/${i.id}`,
      title: i.label ?? "Draft invoice",
      meta: [i.business_name, formatAudCents(i.total_cents), i.status].filter(Boolean).join(" · "),
      icon: ReceiptTextIcon,
    })),
  ];
}

/**
 * The Search page's box: as you type, matching businesses (then orders and invoices) appear in a
 * list under it. Arrow keys move through the list, Enter opens the highlighted record, and Enter
 * with nothing highlighted (or the Search button) shows every result on the page. The database
 * returns only what the member may see (search_records), as for the command palette.
 */
export function SearchTypeahead({ initialQuery }: { initialQuery: string }) {
  const router = useRouter();
  const listId = useId();
  const [query, setQuery] = useState(initialQuery);
  const [open, setOpen] = useState(false);
  const [results, setResults] = useState<{ query: string; data: SearchResults } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState(-1);
  const [pending, startTransition] = useTransition();
  const latest = useRef("");
  const wrapper = useRef<HTMLDivElement>(null);

  const text = query.trim();
  // Results for an older query are not shown for a newer one.
  const options = useMemo(() => (results && results.query === text ? toOptions(results.data) : []), [results, text]);
  const searched = results?.query === text;

  useEffect(() => {
    latest.current = text;
    if (text.length < MIN_CHARS) return;
    const timer = window.setTimeout(() => {
      startTransition(async () => {
        const result = await searchRecords(text);
        if (latest.current !== text) return;
        if (result.ok) {
          setResults({ query: text, data: result.data });
          setError(null);
        } else {
          setError(result.error);
        }
        setActive(-1);
      });
    }, DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [text]);

  // A click outside the box and its list closes the list.
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (wrapper.current && !wrapper.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  const showList = open && text.length >= MIN_CHARS;

  const submitAll = () => {
    setOpen(false);
    router.push(text ? `/search?q=${encodeURIComponent(text)}` : "/search");
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      setActive((i) => (options.length === 0 ? -1 : (i + 1) % options.length));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (options.length === 0 ? -1 : i <= 0 ? options.length - 1 : i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (showList && active >= 0 && options[active]) {
        setOpen(false);
        router.push(options[active].href);
      } else {
        submitAll();
      }
    } else if (e.key === "Escape") {
      if (showList) {
        e.preventDefault();
        setOpen(false);
        setActive(-1);
      }
    }
  };

  let index = -1;
  return (
    <div ref={wrapper} className="relative max-w-2xl">
      <form
        role="search"
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          submitAll();
        }}
      >
        <label htmlFor="search-q" className="sr-only">
          Search
        </label>
        <div className="relative min-w-0 flex-1">
          <Input
            id="search-q"
            name="q"
            type="search"
            autoComplete="off"
            role="combobox"
            aria-expanded={showList}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={showList && active >= 0 ? `${listId}-${active}` : undefined}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setOpen(true);
              setActive(-1);
            }}
            onFocus={() => setOpen(true)}
            onKeyDown={onKeyDown}
            placeholder="Name, email, phone, ORD2026-105, INV-2026-001…"
            maxLength={100}
            className="pr-9"
          />
          {pending && text.length >= MIN_CHARS ? (
            <Spinner className="absolute top-1/2 right-3 -translate-y-1/2" label="Searching" />
          ) : null}
        </div>
        <Button type="submit">
          <SearchIcon /> Search
        </Button>
      </form>

      {showList ? (
        <div
          id={listId}
          role="listbox"
          aria-label="Matching records"
          className="absolute inset-x-0 top-full z-30 mt-1.5 overflow-hidden rounded-lg border bg-popover shadow-raised sm:right-[6.5rem]"
        >
          {error ? (
            <p className="px-3 py-3 text-[13px] text-destructive">{error}</p>
          ) : !searched ? (
            <p className="flex items-center gap-2 px-3 py-3 text-[13px] text-foreground-lighter">
              <Spinner className="size-3.5" /> Searching…
            </p>
          ) : options.length === 0 ? (
            <p className="px-3 py-3 text-[13px] text-foreground-lighter">No business, order or invoice matches “{text}”.</p>
          ) : (
            <div className="max-h-[min(24rem,60vh)] overflow-y-auto py-1">
              {(["Businesses", "Orders", "Invoices"] as const).map((group) => {
                const items = options.filter((o) => o.group === group);
                if (items.length === 0) return null;
                return (
                  <div key={group} role="group" aria-label={group}>
                    <p className="px-3 pt-2 pb-1 text-xs font-medium text-foreground-lighter">{group}</p>
                    {items.map((o) => {
                      index += 1;
                      const i = index;
                      const Icon = o.icon;
                      return (
                        <Link
                          key={o.key}
                          id={`${listId}-${i}`}
                          role="option"
                          aria-selected={i === active}
                          href={o.href}
                          onMouseEnter={() => setActive(i)}
                          onClick={() => setOpen(false)}
                          className={cn(
                            "flex items-center gap-3 px-3 py-2 text-[13px] outline-none",
                            i === active ? "bg-accent" : "hover:bg-accent",
                          )}
                        >
                          <Icon className="size-4 shrink-0 text-foreground-lighter" aria-hidden />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-foreground">
                              <Highlight text={o.title} query={text} />
                            </span>
                            {o.meta ? <span className="block truncate text-xs text-foreground-lighter">{o.meta}</span> : null}
                          </span>
                          {i === active ? <CornerDownLeftIcon className="size-3.5 shrink-0 text-foreground-muted" aria-hidden /> : null}
                        </Link>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          )}
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={submitAll}
            className="flex w-full items-center gap-2 border-t px-3 py-2 text-left text-[13px] text-brand-link hover:bg-accent"
          >
            <SearchIcon className="size-3.5" aria-hidden /> See all results for “{text}”
          </button>
        </div>
      ) : null}
    </div>
  );
}
