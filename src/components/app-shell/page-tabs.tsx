"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { IntentLink } from "@/components/common/intent-link";
import { NewOrdersBadge } from "@/components/orders/order-signals";
import { cn } from "@/lib/utils";
import { activeItem, visibleNavigation, type NavTab } from "./navigation";

const TAB = cn(
  "relative inline-flex h-10 shrink-0 items-center gap-1.5 px-2.5 text-[13px] font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
  "after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full",
);

/**
 * The current menu item's pages as tabs, under the top bar (Invoices:
 * invoices, follow-up calls, collection export). Hidden for an item of one
 * page and outside the navigation.
 */
export function PageTabs({ permissions }: { permissions: string[] }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const current = activeItem(visibleNavigation(permissions), pathname, search.toString());
  if (!current || current.item.tabs.length < 2) return null;
  const { item, tab } = current;

  return (
    <div data-page-tabs className="shrink-0 border-b bg-card px-1.5 md:px-3.5">
      <nav aria-label={`${item.title} pages`} className="scrollbar-thin -mb-px flex items-center overflow-x-auto">
        {item.tabs.map((t) => (
          <Tab key={t.href} tab={t} active={t === tab} exact={t === tab && pathname === t.href.split("?")[0]} />
        ))}
      </nav>
    </div>
  );
}

/** `exact`: this tab's page itself is shown (not one of its records). */
function Tab({ tab, active, exact }: { tab: NavTab; active: boolean; exact: boolean }) {
  return (
    <IntentLink
      href={tab.href}
      aria-current={active ? (exact ? "page" : "true") : undefined}
      className={cn(TAB, active ? "text-foreground after:bg-brand" : "text-foreground-lighter after:bg-transparent hover:text-foreground")}
    >
      {tab.title}
      {tab.badge === "new_orders" ? <NewOrdersBadge /> : null}
    </IntentLink>
  );
}
