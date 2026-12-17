"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { cn } from "@/lib/utils";
import { activeItem, visibleNavigation, type NavItem } from "./navigation";

const TAB = cn(
  "relative inline-flex h-10 shrink-0 items-center gap-1.5 px-2.5 text-[13px] font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
  "after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full",
);

/**
 * The open section's pages as tabs, under the top bar: every page of the
 * section, as in the sidebar. Hidden for a section with a single page and
 * outside any section.
 */
export function SectionBar({ permissions }: { permissions: string[] }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const current = activeItem(visibleNavigation(permissions), pathname, search.toString());
  if (!current) return null;
  const { group, item } = current;
  if (group.items.filter((i) => i.href).length < 2) return null;

  return (
    <div className="shrink-0 border-b bg-background/85 px-2 backdrop-blur md:px-4">
      <nav aria-label={`${group.title} pages`} className="scrollbar-thin -mb-px flex items-center overflow-x-auto">
        {group.items.map((page) => (
          <Tab key={page.title} page={page} active={page === item} exact={page === item && pathname === page.href?.split("?")[0]} />
        ))}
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
