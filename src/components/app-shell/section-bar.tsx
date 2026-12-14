"use client";

import { ChevronDownIcon } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { activeItem, splitSection, visibleNavigation, type NavItem } from "./navigation";

const TAB = cn(
  "relative inline-flex h-10 shrink-0 items-center gap-1.5 px-2.5 text-[13px] font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
  "after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full",
);

/**
 * The open section's pages as tabs, under the top bar: the essential pages
 * (and the current one) as tabs, the rest under "More". Hidden for a section
 * with a single page and outside any section.
 */
export function SectionBar({ permissions }: { permissions: string[] }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const current = activeItem(visibleNavigation(permissions), pathname, search.toString());
  if (!current) return null;
  const { group, item } = current;
  if (group.items.filter((i) => i.href).length < 2) return null;
  const { primary, more } = splitSection(group, item);

  return (
    <div className="shrink-0 border-b bg-background/85 px-2 backdrop-blur md:px-4">
      <nav aria-label={`${group.title} pages`} className="scrollbar-thin -mb-px flex items-center overflow-x-auto">
        {primary.map((page) => (
          <Tab key={page.title} page={page} active={page === item} exact={page === item && pathname === page.href?.split("?")[0]} />
        ))}
        {more.length > 0 ? (
          <DropdownMenu>
            <DropdownMenuTrigger className={cn(TAB, "text-foreground-lighter after:bg-transparent hover:text-foreground data-[state=open]:text-foreground")}>
              More
              <ChevronDownIcon aria-hidden className="size-3.5" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-52">
              {more.map((page) => {
                const Icon = page.icon;
                return page.href ? (
                  <DropdownMenuItem key={page.title} asChild>
                    <Link href={page.href}>
                      <Icon aria-hidden className="text-foreground-lighter" />
                      {page.title}
                    </Link>
                  </DropdownMenuItem>
                ) : (
                  <DropdownMenuItem key={page.title} disabled>
                    <Icon aria-hidden />
                    {page.title}
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </nav>
    </div>
  );
}

/** `exact`: this tab's page itself is shown (not one of its records). */
function Tab({ page, active, exact }: { page: NavItem; active: boolean; exact: boolean }) {
  if (!page.href) {
    return (
      <span className={cn(TAB, "cursor-default text-foreground-muted after:bg-transparent")} title={`Planned for phase ${page.phase}`}>
        {page.title}
      </span>
    );
  }
  return (
    <Link
      href={page.href}
      aria-current={active ? (exact ? "page" : "true") : undefined}
      className={cn(TAB, active ? "text-foreground after:bg-brand" : "text-foreground-lighter after:bg-transparent hover:text-foreground")}
    >
      {page.title}
    </Link>
  );
}
