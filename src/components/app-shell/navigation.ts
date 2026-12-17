import {
  ArrowLeftRightIcon,
  AtSignIcon,
  BanknoteIcon,
  BlocksIcon,
  CalendarCheckIcon,
  ChartColumnIcon,
  CrosshairIcon,
  FileDownIcon,
  FileSignatureIcon,
  FolderOpenIcon,
  InboxIcon,
  LandmarkIcon,
  Link2Icon,
  MegaphoneIcon,
  PhoneCallIcon,
  PhoneIcon,
  RadarIcon,
  ReceiptTextIcon,
  ScrollTextIcon,
  SearchIcon,
  SettingsIcon,
  ShieldCheckIcon,
  StarIcon,
  TagIcon,
  UsersIcon,
  VaultIcon,
  WorkflowIcon,
  type LucideIcon,
} from "lucide-react";
import type { Permission } from "@/lib/auth/permissions";

/**
 * Navigation, following the order flow: what needs doing today and how sales
 * are going; finding a customer, their cases, Google authorisations and the
 * call list; money in (Finance) and new business (Sales); settings at the foot.
 * Only the pages the flow needs are here, and the sidebar shows all of them.
 *
 * - **Areas** group the sidebar's rows, separated by a rule; `system` is pinned
 *   to the foot.
 * - **Sections** are the sidebar's rows, always open. A section opens on its
 *   first page; its pages are also the tabs above the page.
 * - **Pages** belong to one section. A page that supports another (templates
 *   for campaigns, imports for finding leads) is not listed: it opens from that
 *   page, which names it in `related` so the sidebar still shows where you are.
 *
 * `permission` hides items the member cannot use. Saved views of one list
 * (the case and call list tabs) are the page's own tabs, not navigation items.
 */
export interface NavItem {
  title: string;
  href?: string;
  icon: LucideIcon;
  permission?: Permission;
  phase?: number;
  /** Paths of the pages opened from this one; on them this item is the current page. */
  related?: readonly string[];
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

export const NAVIGATION: NavGroup[] = [
  {
    key: "today",
    title: "Today",
    icon: CalendarCheckIcon,
    area: "main",
    items: [{ title: "Today", href: "/today", icon: CalendarCheckIcon, permission: "orders.read" }],
  },
  {
    key: "analytics",
    title: "Analytics",
    icon: ChartColumnIcon,
    area: "main",
    items: [{ title: "Analytics", href: "/analytics", icon: ChartColumnIcon, permission: "analytics.read" }],
  },
  {
    key: "search",
    title: "Search",
    icon: SearchIcon,
    area: "work",
    // Search opens the customer file (/businesses/{id}); the list of every business opens from Find leads.
    items: [{ title: "Search", href: "/search", icon: SearchIcon, permission: "businesses.read", related: ["/businesses"] }],
  },
  {
    key: "cases",
    title: "Cases",
    icon: FolderOpenIcon,
    area: "work",
    items: [{ title: "Cases", href: "/cases", icon: FolderOpenIcon, permission: "orders.read" }],
  },
  {
    key: "authorizations",
    title: "Google authorisations",
    icon: FileSignatureIcon,
    area: "work",
    items: [{ title: "Google authorisations", href: "/authorizations", icon: FileSignatureIcon, permission: "orders.read" }],
  },
  {
    key: "call-list",
    title: "Call list",
    icon: PhoneIcon,
    area: "work",
    items: [{ title: "Call list", href: "/call-list", icon: PhoneIcon, permission: "opportunities.read" }],
  },
  {
    key: "finance",
    title: "Finance",
    icon: BanknoteIcon,
    area: "revenue",
    items: [
      { title: "Invoices", href: "/invoices", icon: ReceiptTextIcon, permission: "invoices.read" },
      { title: "Follow-up calls", href: "/finance/follow-up", icon: PhoneCallIcon, permission: "invoices.read" },
      { title: "Bank payments", href: "/payments", icon: LandmarkIcon, permission: "payments.read" },
      { title: "Match payments", href: "/reconciliation", icon: ArrowLeftRightIcon, permission: "payments.read" },
      { title: "Collection export", href: "/finance/collection", icon: FileDownIcon, permission: "invoices.read" },
    ],
  },
  {
    key: "sales",
    title: "Sales",
    icon: MegaphoneIcon,
    area: "revenue",
    items: [
      { title: "Offers", href: "/sales", icon: TagIcon, permission: "opportunities.read" },
      {
        title: "Campaigns",
        href: "/email/campaigns",
        icon: MegaphoneIcon,
        permission: "campaigns.read",
        related: ["/email/templates", "/email/queue"],
      },
      { title: "Replies", href: "/inbox", icon: InboxIcon, permission: "inbox.read" },
      { title: "Find leads", href: "/discovery", icon: RadarIcon, permission: "discovery.read", related: ["/data-sources"] },
      { title: "Leads", href: "/opportunities", icon: CrosshairIcon, permission: "opportunities.read" },
      { title: "Order link", href: "/sales/order-link", icon: Link2Icon, permission: "opportunities.read" },
      { title: "New reviews", href: "/sales/new-reviews", icon: StarIcon, permission: "reviews.read" },
    ],
  },
  {
    key: "settings",
    title: "Settings",
    icon: SettingsIcon,
    area: "system",
    items: [
      { title: "Staff", href: "/admin/staff", icon: UsersIcon, permission: "members.read" },
      { title: "Email", href: "/admin/email", icon: AtSignIcon, permission: "email.settings", related: ["/email/deliverability"] },
      { title: "Banking", href: "/admin/banking", icon: VaultIcon, permission: "banking.manage" },
      { title: "Integrations", href: "/admin/integrations", icon: BlocksIcon, permission: "providers.manage" },
      { title: "Compliance", href: "/admin/compliance", icon: ShieldCheckIcon, permission: "contacts.read" },
      {
        title: "Automation",
        href: "/automation",
        icon: WorkflowIcon,
        permission: "automation.read",
        related: ["/admin/system-health", "/exceptions"],
      },
      { title: "Audit logs", href: "/admin/audit-logs", icon: ScrollTextIcon, permission: "audit.read" },
    ],
  },
];

/** Filters out items the member lacks permission for; keeps planned items. */
export function visibleNavigation(permissions: readonly string[]): NavGroup[] {
  return NAVIGATION.map((group) => ({
    ...group,
    items: group.items.filter((item) => !item.permission || permissions.includes(item.permission)),
  })).filter((group) => group.items.length > 0);
}

export function isActiveHref(pathname: string, href: string): boolean {
  const path = href.split("?")[0]!;
  return pathname === path || pathname.startsWith(`${path}/`);
}

/** The most specific item for a URL, its own page or a related one: the longest matching path wins (a query-string item wins over its base page). */
export function activeItem(groups: readonly NavGroup[], pathname: string, search = ""): { group: NavGroup; item: NavItem } | undefined {
  const params = new URLSearchParams(search);
  let best: { group: NavGroup; item: NavItem; score: number } | undefined;
  for (const group of groups) {
    for (const item of group.items) {
      if (!item.href) continue;
      for (const href of [item.href, ...(item.related ?? [])]) {
        if (!isActiveHref(pathname, href)) continue;
        const [path, query] = href.split("?");
        let score = path!.length * 10;
        if (query) {
          const want = new URLSearchParams(query);
          if ([...want].every(([k, v]) => params.get(k) === v)) score += 5;
          else continue;
        }
        if (!best || score > best.score) best = { group, item, score };
      }
    }
  }
  return best ? { group: best.group, item: best.item } : undefined;
}

/** The section whose page is currently shown, if any (the most specific match). */
export function sectionForPath(groups: readonly NavGroup[], pathname: string): NavGroup | undefined {
  return activeItem(groups, pathname)?.group;
}

/** Where a section row sends you: its first available page. */
export function sectionHref(group: NavGroup): string | undefined {
  return group.items.find((i) => i.href)?.href;
}

/** Earliest phase in which a section with no available page gets one. */
export function sectionPhase(group: NavGroup): number | undefined {
  const phases = group.items.flatMap((i) => (i.phase ? [i.phase] : []));
  return phases.length > 0 ? Math.min(...phases) : undefined;
}
