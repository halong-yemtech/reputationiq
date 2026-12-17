"use client";

import { Command } from "cmdk";
import { Building2Icon, CornerDownLeftIcon, FolderOpenIcon, ReceiptTextIcon, SearchIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { humanise } from "@/components/common/status-badge";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { Spinner } from "@/components/ui/spinner";
import type { SearchResults } from "@/lib/data/queries";
import { industryName } from "@/lib/discovery/reference";
import { formatAudCents } from "@/lib/money";
import { searchRecords } from "@/server/actions/search";
import { visibleNavigation, type NavItem, type NavTab } from "./navigation";

const OPEN_EVENT = "riq:command-palette";

/** Opens the palette from anywhere (the top-bar search button uses this). */
export function openCommandPalette() {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

const EMPTY: SearchResults = { businesses: [], orders: [], invoices: [] };

/**
 * ⌘K / Ctrl+K: jump to any page, or find a business (name, phone, website,
 * postcode), a case (number) or an invoice (number, reference, customer).
 * Record search runs in the database with the member's own permissions.
 */
export function CommandPalette({ permissions }: { permissions: string[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<{ query: string; data: SearchResults } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const latest = useRef("");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    const onOpen = () => setOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(OPEN_EVENT, onOpen);
    };
  }, []);

  // Debounced record search; results for an older query are ignored.
  useEffect(() => {
    const text = query.trim();
    latest.current = text;
    if (text.length < 2) return;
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
      });
    }, 220);
    return () => window.clearTimeout(timer);
  }, [query]);

  const text = query.trim();
  const records = text.length >= 2 && results?.query === text ? results.data : EMPTY;
  // Every page the member can open: each menu item's tabs, under the item's name.
  const pages = visibleNavigation(permissions)
    .flatMap((group) =>
      group.items.flatMap((item) => item.tabs.map((tab) => ({ group: tab.title === item.title ? group.title : item.title, item, tab }))),
    )
    .filter(({ group, tab }) => !text || `${tab.title} ${group}`.toLowerCase().includes(text.toLowerCase()))
    .slice(0, text ? 8 : 12);

  const go = (href: string) => {
    setOpen(false);
    setQuery("");
    router.push(href);
  };

  const recordCount = records.businesses.length + records.orders.length + records.invoices.length;
  const searching = pending && text.length >= 2;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent showCloseButton={false} className="top-[18%] translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-xl">
        <DialogTitle className="sr-only">Search</DialogTitle>
        <DialogDescription className="sr-only">Go to a page or find a business, case or invoice.</DialogDescription>
        <Command shouldFilter={false} loop className="flex flex-col">
          <div className="flex items-center gap-2.5 border-b px-4">
            <SearchIcon className="size-4 shrink-0 text-foreground-lighter" aria-hidden />
            <Command.Input
              value={query}
              onValueChange={setQuery}
              placeholder="Search pages, businesses, case numbers, invoices…"
              className="h-12 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-foreground-lighter"
            />
            {searching ? <Spinner label="Searching" /> : <Kbd>Esc</Kbd>}
          </div>
          <Command.List className="scrollbar-thin max-h-[min(60vh,440px)] overflow-y-auto p-2">
            {text.length >= 2 && !searching && recordCount === 0 && pages.length === 0 ? (
              <Command.Empty className="px-3 py-8 text-center text-sm text-foreground-lighter">
                {error ?? `Nothing matches “${text}”.`}
              </Command.Empty>
            ) : null}

            {records.businesses.length > 0 ? (
              <Group heading="Businesses">
                {records.businesses.map((b) => (
                  <Item key={b.id} value={`b-${b.id}`} onSelect={() => go(`/businesses/${b.id}`)} icon={<Building2Icon />}>
                    <span className="truncate font-medium text-foreground">{b.display_name}</span>
                    <span className="truncate text-foreground-lighter">
                      {[b.suburb, b.state].filter(Boolean).join(" ")}
                      {b.industry_key ? ` · ${industryName(b.industry_key)}` : ""}
                    </span>
                  </Item>
                ))}
              </Group>
            ) : null}
            {records.orders.length > 0 ? (
              <Group heading="Orders">
                {records.orders.map((o) => (
                  <Item
                    key={o.id}
                    value={`o-${o.id}`}
                    onSelect={() => go(`/businesses/${o.business_id}?order=${o.id}`)}
                    icon={<FolderOpenIcon />}
                  >
                    <span className="font-medium text-foreground tabular-nums">{o.label}</span>
                    <span className="truncate text-foreground-lighter">
                      {o.business_name}
                      {o.contact_name ? ` · ${o.contact_name}` : ""} · {humanise(o.status)}
                      {o.is_test ? " · test" : ""}
                    </span>
                  </Item>
                ))}
              </Group>
            ) : null}
            {records.invoices.length > 0 ? (
              <Group heading="Invoices">
                {records.invoices.map((i) => (
                  <Item key={i.id} value={`i-${i.id}`} onSelect={() => go(`/invoices/${i.id}`)} icon={<ReceiptTextIcon />}>
                    <span className="font-medium text-foreground">{i.label ?? "Draft invoice"}</span>
                    <span className="truncate text-foreground-lighter">
                      {i.business_name ?? "Unknown customer"} · {formatAudCents(i.total_cents)} · {humanise(i.status)}
                    </span>
                  </Item>
                ))}
              </Group>
            ) : null}
            {pages.length > 0 ? (
              <Group heading={text ? "Pages" : "Go to"}>
                {pages.map(({ group, item, tab }) => (
                  <PageItem key={tab.href} group={group} item={item} tab={tab} onSelect={() => go(tab.href)} />
                ))}
              </Group>
            ) : null}
          </Command.List>
          <div className="flex items-center gap-3 border-t bg-surface-100 px-4 py-2 text-[11px] text-foreground-lighter">
            <span className="flex items-center gap-1">
              <Kbd>↑</Kbd>
              <Kbd>↓</Kbd> to move
            </span>
            <span className="flex items-center gap-1">
              <Kbd>
                <CornerDownLeftIcon className="size-3" aria-hidden />
              </Kbd>{" "}
              to open
            </span>
            <span className="ml-auto">Search covers what your role can see</span>
          </div>
        </Command>
      </DialogContent>
    </Dialog>
  );
}

function Group({ heading, children }: { heading: string; children: React.ReactNode }) {
  return (
    <Command.Group
      heading={heading}
      className="mb-1 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-foreground-lighter"
    >
      {children}
    </Command.Group>
  );
}

function Item({
  value,
  onSelect,
  icon,
  children,
}: {
  value: string;
  onSelect: () => void;
  icon: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <Command.Item
      value={value}
      onSelect={onSelect}
      className="flex cursor-pointer items-center gap-3 rounded-md px-2 py-2 text-[13px] data-[selected=true]:bg-accent [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-foreground-lighter"
    >
      {icon}
      <span className="flex min-w-0 flex-1 items-baseline gap-2">{children}</span>
    </Command.Item>
  );
}

function PageItem({ group, item, tab, onSelect }: { group: string; item: NavItem; tab: NavTab; onSelect: () => void }) {
  const Icon = item.icon;
  return (
    <Command.Item
      value={`p-${tab.href}`}
      onSelect={onSelect}
      className="flex cursor-pointer items-center gap-3 rounded-md px-2 py-2 text-[13px] data-[selected=true]:bg-accent"
    >
      <Icon className="size-4 shrink-0 text-foreground-lighter" aria-hidden />
      <span className="truncate text-foreground">{tab.title}</span>
      <span className="ml-auto truncate text-xs text-foreground-lighter">{group}</span>
    </Command.Item>
  );
}
