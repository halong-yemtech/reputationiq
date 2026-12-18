import {
  BanknoteIcon,
  CalendarCheckIcon,
  CrosshairIcon,
  FolderOpenIcon,
  InboxIcon,
  LandmarkIcon,
  MailIcon,
  MegaphoneIcon,
  PhoneIcon,
  RadarIcon,
  ReceiptTextIcon,
  SearchIcon,
  SettingsIcon,
  UsersIcon,
  VaultIcon,
  WorkflowIcon,
  type LucideIcon,
} from "lucide-react";
import type { Permission } from "@/lib/auth/permissions";

/**
 * Navigation, following the order flow: what needs doing today; finding a
 * customer, their cases and the call list; money in (Finance) and new
 * business (Sales); settings at the foot. Only what the flow needs is here.
 *
 * - **Areas** group the sidebar's rows, separated by a rule; `system` is pinned
 *   to the foot.
 * - **Sections** are the sidebar's rows, always open with all their items.
 * - **Items** are the menus under a section: one job each. An item gathers the
 *   pages of that job as `tabs`, shown above the page when there are several
 *   (Invoices: the invoices, follow-up calls and the collection export). The
 *   item opens on the first tab the member can use.
 *
 * `permission` hides tabs the member cannot use, and items and sections left
 * without any. Saved views of one list (the case and call list views) are the
 * page's own tabs, not navigation.
 */
/**
 * A live red count beside an entry: "new_orders" = website orders waiting to be checked;
 * "google_emails" = Google's emails waiting for a person to confirm Google's decision;
 * "orders" = both (the Orders section in the sidebar).
 */
export type NavBadge = "orders" | "new_orders" | "google_emails";

export interface NavTab {
  title: string;
  href: string;
  permission?: Permission;
  /** A live count shown beside it (see NavBadge). */
  badge?: NavBadge;
}

export interface NavItem {
  title: string;
  icon: LucideIcon;
  /** A live count shown beside it in the sidebar (see NavBadge). */
  badge?: NavBadge;
  /** The item's pages, in order; never empty. */
  tabs: NavTab[];
}

export type NavArea = "main" | "work" | "revenue" | "system";

export interface NavGroup {
  key: string;
  title: string;
  /** Icon for the section row (and the rail when the sidebar is collapsed). */
  icon: LucideIcon;
  area: NavArea;
  items: NavItem[];
}

/** Sidebar groups, in order, separated by a rule; `system` is pinned to the foot. */
export const NAV_AREAS: readonly { key: NavArea; title?: string }[] = [
  { key: "main" },
  { key: "work", title: "Customers" },
  { key: "revenue", title: "Business" },
  { key: "system" },
];

const tab = (title: string, href: string, permission?: Permission): NavTab => ({ title, href, permission });

/** A section of one item, named like it (Today, Search, Cases, Call list). */
function single(key: string, area: NavArea, item: NavItem): NavGroup {
  return { key, title: item.title, icon: item.icon, area, items: [item] };
}

export const NAVIGATION: NavGroup[] = [
  single("today", "main", {
    title: "Today",
    icon: CalendarCheckIcon,
    tabs: [tab("Today", "/today", "orders.read"), tab("Analytics", "/analytics", "analytics.read")],
  }),
  // The customer file (/businesses/{id}) is reached by search, so it is under Search.
  single("search", "work", {
    title: "Search",
    icon: SearchIcon,
    tabs: [tab("Search", "/search", "businesses.read"), tab("All businesses", "/businesses", "businesses.read")],
  }),
  // Website orders, from the order page to Google's decision and the invoice (address /cases), and
  // Google's emails about the reports (owner decisions of 2026-12-17).
  single("cases", "work", {
    title: "Orders",
    icon: FolderOpenIcon,
    badge: "orders",
    tabs: [
      { ...tab("Orders", "/cases", "orders.read"), badge: "new_orders" },
      { ...tab("Google emails", "/cases/google-emails", "orders.read"), badge: "google_emails" },
    ],
  }),
  single("call-list", "work", {
    title: "Call list",
    icon: PhoneIcon,
    tabs: [tab("Call list", "/call-list", "opportunities.read")],
  }),
  {
    key: "finance",
    title: "Finance",
    icon: BanknoteIcon,
    area: "revenue",
    items: [
      {
        title: "Invoices",
        icon: ReceiptTextIcon,
        tabs: [
          tab("Invoices", "/invoices", "invoices.read"),
          tab("Follow-up calls", "/finance/follow-up", "invoices.read"),
          tab("Collection export", "/finance/collection", "invoices.read"),
        ],
      },
      {
        title: "Payments",
        icon: LandmarkIcon,
        tabs: [tab("Bank payments", "/payments", "payments.read"), tab("Match payments", "/reconciliation", "payments.read")],
      },
    ],
  },
  {
    key: "sales",
    title: "Sales",
    icon: MegaphoneIcon,
    area: "revenue",
    items: [
      {
        title: "Find leads",
        icon: RadarIcon,
        tabs: [
          tab("Find leads", "/discovery", "discovery.read"),
          tab("Imports", "/data-sources", "businesses.read"),
          tab("Data providers", "/admin/integrations", "providers.manage"),
        ],
      },
      {
        title: "Leads",
        icon: CrosshairIcon,
        tabs: [
          tab("Leads", "/opportunities", "opportunities.read"),
          tab("New reviews", "/sales/new-reviews", "reviews.read"),
          tab("Order link", "/sales/order-link", "opportunities.read"),
        ],
      },
      {
        title: "Campaigns",
        icon: MegaphoneIcon,
        tabs: [
          tab("Campaigns", "/email/campaigns", "campaigns.read"),
          tab("Offers", "/sales", "opportunities.read"),
          tab("Templates", "/email/templates", "templates.read"),
          tab("Email queue", "/email/queue", "campaigns.read"),
        ],
      },
      { title: "Replies", icon: InboxIcon, tabs: [tab("Replies", "/inbox", "inbox.read")] },
    ],
  },
  {
    key: "settings",
    title: "Settings",
    icon: SettingsIcon,
    area: "system",
    items: [
      {
        title: "Staff",
        icon: UsersIcon,
        tabs: [tab("Staff", "/admin/staff", "members.read"), tab("Audit logs", "/admin/audit-logs", "audit.read")],
      },
      {
        title: "Email",
        icon: MailIcon,
        tabs: [
          tab("Email", "/admin/email", "email.settings"),
          tab("Deliverability", "/email/deliverability", "campaigns.read"),
          tab("Compliance", "/admin/compliance", "contacts.read"),
        ],
      },
      { title: "Banking", icon: VaultIcon, tabs: [tab("Banking", "/admin/banking", "banking.manage")] },
      {
        title: "Automation",
        icon: WorkflowIcon,
        tabs: [
          tab("Automation", "/automation", "automation.read"),
          tab("System health", "/admin/system-health", "automation.read"),
          tab("Exceptions", "/exceptions", "exceptions.read"),
        ],
      },
    ],
  },
];

/** Keeps only the tabs the member may open, and the items and sections that still have one. */
export function visibleNavigation(permissions: readonly string[]): NavGroup[] {
  return NAVIGATION.map((group) => ({
    ...group,
    items: group.items
      .map((item) => ({ ...item, tabs: item.tabs.filter((t) => !t.permission || permissions.includes(t.permission)) }))
      .filter((item) => item.tabs.length > 0),
  })).filter((group) => group.items.length > 0);
}

/** Where an item (or a section) opens: its first tab. */
export function itemHref(item: NavItem): string {
  return item.tabs[0]!.href;
}

export function isActiveHref(pathname: string, href: string): boolean {
  const path = href.split("?")[0]!;
  return pathname === path || pathname.startsWith(`${path}/`);
}

/** The item and tab shown at a URL: the longest matching tab path wins (a query-string tab wins over its base page). */
export function activeItem(
  groups: readonly NavGroup[],
  pathname: string,
  search = "",
): { group: NavGroup; item: NavItem; tab: NavTab } | undefined {
  const params = new URLSearchParams(search);
  let best: { group: NavGroup; item: NavItem; tab: NavTab; score: number } | undefined;
  for (const group of groups) {
    for (const item of group.items) {
      for (const t of item.tabs) {
        if (!isActiveHref(pathname, t.href)) continue;
        const [path, query] = t.href.split("?");
        let score = path!.length * 10;
        if (query) {
          const want = new URLSearchParams(query);
          if ([...want].every(([k, v]) => params.get(k) === v)) score += 5;
          else continue;
        }
        if (!best || score > best.score) best = { group, item, tab: t, score };
      }
    }
  }
  return best ? { group: best.group, item: best.item, tab: best.tab } : undefined;
}

/** The section whose page is currently shown, if any (the most specific match). */
export function sectionForPath(groups: readonly NavGroup[], pathname: string): NavGroup | undefined {
  return activeItem(groups, pathname)?.group;
}

/** Where a section row sends you: its first item's first tab. */
export function sectionHref(group: NavGroup): string | undefined {
  const first = group.items[0];
  return first ? itemHref(first) : undefined;
}
