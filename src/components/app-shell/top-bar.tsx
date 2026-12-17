"use client";

import { ChevronRightIcon, MoonIcon, SunIcon } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useTheme } from "next-themes";
import { Fragment, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { activeItem, itemHref, visibleNavigation } from "./navigation";

/** Where the page sits: section, menu item, tab, and "Details" below a list page. */
export function Breadcrumbs({ permissions }: { permissions: string[] }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const groups = visibleNavigation(permissions);
  const current = activeItem(groups, pathname, search.toString());
  const crumbs: { label: string; href?: string }[] = [];
  if (current) {
    const { group, item, tab } = current;
    // A section of one item is named after it, so it is not repeated.
    if (group.items.length > 1) crumbs.push({ label: group.title });
    const base = tab.href.split("?")[0]!;
    const deeper = pathname !== base && pathname.startsWith(`${base}/`);
    if (tab.title !== item.title) crumbs.push({ label: item.title, href: itemHref(item) });
    crumbs.push({ label: tab.title, href: deeper ? tab.href : undefined });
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
              {/* The separator belongs to its crumb; on phones a long trail drops its first crumb and that crumb's separator. */}
              <li
                className={
                  i === 0 && crumbs.length > 2
                    ? "hidden min-w-0 items-center gap-1.5 sm:flex"
                    : "flex min-w-0 items-center gap-1.5"
                }
              >
                {i > 0 ? (
                  <ChevronRightIcon
                    className={i === 1 && crumbs.length > 2 ? "hidden size-3.5 shrink-0 text-foreground-muted sm:block" : "size-3.5 shrink-0 text-foreground-muted"}
                    aria-hidden
                  />
                ) : null}
                {crumb.href && !last ? (
                  <Link href={crumb.href} className="truncate text-foreground-lighter transition-colors hover:text-foreground">
                    {crumb.label}
                  </Link>
                ) : (
                  <span
                    className={cn("truncate", last ? "font-medium text-foreground" : "text-foreground-lighter")}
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

const subscribeNever = () => () => {};

/** False while the server renders and the page hydrates, true afterwards. */
function useHydrated(): boolean {
  return useSyncExternalStore(subscribeNever, () => true, () => false);
}

/**
 * The theme is known only in the browser (next-themes reads it from local
 * storage), so the server cannot render a theme-specific label. Until the
 * page has hydrated the label is neutral; the icon follows the theme by CSS.
 */
export function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  const hydrated = useHydrated();
  const dark = resolvedTheme !== "light";
  const label = !hydrated ? "Toggle theme" : dark ? "Switch to light theme" : "Switch to dark theme";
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
