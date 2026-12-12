"use client";

import { ChevronRightIcon, MoonIcon, SearchIcon, SunIcon } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useTheme } from "next-themes";
import { Fragment } from "react";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { activeItem, visibleNavigation } from "./navigation";
import { openCommandPalette } from "./command-palette";

/** Where the page sits: section, page, and "Details" below a list page. */
export function Breadcrumbs({ permissions }: { permissions: string[] }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const groups = visibleNavigation(permissions);
  const current = activeItem(groups, pathname, search.toString());
  const crumbs: { label: string; href?: string }[] = [];
  if (current) {
    crumbs.push({ label: current.group.title });
    const base = current.item.href!.split("?")[0]!;
    const deeper = pathname !== base && pathname.startsWith(`${base}/`);
    crumbs.push({ label: current.item.title, href: deeper ? current.item.href : undefined });
    if (deeper) crumbs.push({ label: detailLabel(pathname.slice(base.length + 1)) });
  } else {
    crumbs.push({ label: humanisePath(pathname) });
  }

  return (
    <nav aria-label="Breadcrumb" className="min-w-0">
      <ol className="flex min-w-0 items-center gap-1.5 text-[13px]">
        {crumbs.map((crumb, i) => {
          const last = i === crumbs.length - 1;
          return (
            <Fragment key={`${crumb.label}-${i}`}>
              {i > 0 ? <ChevronRightIcon className="size-3.5 shrink-0 text-foreground-muted" aria-hidden /> : null}
              <li className={i === 0 && crumbs.length > 2 ? "hidden truncate sm:block" : "truncate"}>
                {crumb.href && !last ? (
                  <Link href={crumb.href} className="text-foreground-lighter transition-colors hover:text-foreground">
                    {crumb.label}
                  </Link>
                ) : (
                  <span
                    className={last ? "font-medium text-foreground" : "text-foreground-lighter"}
                    aria-current={last ? "page" : undefined}
                  >
                    {crumb.label}
                  </span>
                )}
              </li>
            </Fragment>
          );
        })}
      </ol>
    </nav>
  );
}

function detailLabel(rest: string): string {
  const first = rest.split("/")[0] ?? "";
  // Record ids are UUIDs; named sub-pages get their own label.
  if (/^[0-9a-f-]{36}$/i.test(first)) return "Details";
  return humanisePath(first);
}

function humanisePath(path: string): string {
  const last = path.split("/").filter(Boolean).pop() ?? "Home";
  const text = last.replace(/[-_]/g, " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Opens the command palette; shows the shortcut on wider screens. */
export function SearchTrigger() {
  return (
    <button
      type="button"
      onClick={openCommandPalette}
      className="flex h-8 w-full max-w-sm min-w-0 items-center gap-2 rounded-lg border border-border bg-control px-2.5 text-[13px] text-foreground-lighter transition-colors outline-none hover:border-border-strong hover:text-foreground-light focus-visible:ring-2 focus-visible:ring-ring/50"
      aria-label="Search pages and records"
    >
      <SearchIcon className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate">Search businesses, cases, invoices…</span>
      <Kbd className="ml-auto hidden sm:inline-flex">⌘K</Kbd>
    </button>
  );
}

export function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  const dark = resolvedTheme !== "light";
  const label = dark ? "Switch to light theme" : "Switch to dark theme";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-sm" onClick={() => setTheme(dark ? "light" : "dark")} aria-label={label}>
          <SunIcon className="hidden dark:block" />
          <MoonIcon className="dark:hidden" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
