import {
  ActivityIcon,
  ArrowLeftRightIcon,
  AtSignIcon,
  BanknoteIcon,
  BlocksIcon,
  Building2Icon,
  CalendarCheckIcon,
  ChartColumnIcon,
  CrosshairIcon,
  DatabaseIcon,
  FileDownIcon,
  FileSignatureIcon,
  FolderOpenIcon,
  HeartPulseIcon,
  InboxIcon,
  KeyRoundIcon,
  LandmarkIcon,
  LayoutTemplateIcon,
  Link2Icon,
  MapPinnedIcon,
  MailCheckIcon,
  MegaphoneIcon,
  PhoneCallIcon,
  PhoneIcon,
  RadarIcon,
  ReceiptTextIcon,
  ScrollTextIcon,
  SearchIcon,
  SendIcon,
  SettingsIcon,
  ShieldCheckIcon,
  StarIcon,
  TagIcon,
  TriangleAlertIcon,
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
 *
 * - **Areas** group the sidebar's rows, separated by a rule; `system` is pinned
 *   to the foot.
 * - **Sections** are the sidebar's rows. A section opens on its first page.
 * - **Pages** belong to one section. `essential` pages are listed under the
 *   open section in the sidebar; every page of the section is a tab in the
 *   section bar above the page (the rest under "More"), and every page is in
 *   the command palette. Nothing is reachable only by URL.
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
  /** Listed under the section in the sidebar; the rest are in the section bar's "More". */
  essential?: boolean;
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
    items: [{ title: "Today", href: "/today", icon: CalendarCheckIcon, permission: "orders.read", essential: true }],
  },
  {
    key: "analytics",
    title: "Analytics",
    icon: ChartColumnIcon,
    area: "main",
    items: [{ title: "Analytics", href: "/analytics", icon: ChartColumnIcon, permission: "analytics.read", essential: true }],
  },
  {
    key: "search",
    title: "Search",
    icon: SearchIcon,
    area: "work",
    items: [{ title: "Search", href: "/search", icon: SearchIcon, permission: "businesses.read", essential: true }],
  },
  {
    key: "cases",
    title: "Cases",
    icon: FolderOpenIcon,
    area: "work",
    items: [{ title: "Cases", href: "/cases", icon: FolderOpenIcon, permission: "orders.read", essential: true }],
  },
  {
    key: "authorizations",
    title: "Google authorisations",
    icon: FileSignatureIcon,
    area: "work",
    items: [
      { title: "Google authorisations", href: "/authorizations", icon: FileSignatureIcon, permission: "orders.read", essential: true },
    ],
  },
  {
    key: "call-list",
    title: "Call list",
    icon: PhoneIcon,
    area: "work",
    items: [{ title: "Call list", href: "/call-list", icon: PhoneIcon, permission: "opportunities.read", essential: true }],
  },
  {
    key: "finance",
    title: "Finance",
    icon: BanknoteIcon,
    area: "revenue",
    items: [
      { title: "Invoices", href: "/invoices", icon: ReceiptTextIcon, permission: "invoices.read", essential: true },
      { title: "Follow-up calls", href: "/finance/follow-up", icon: PhoneCallIcon, permission: "invoices.read", essential: true },
      { title: "Bank payments", href: "/payments", icon: LandmarkIcon, permission: "payments.read", essential: true },
      { title: "Match payments", href: "/reconciliation", icon: ArrowLeftRightIcon, permission: "payments.read", essential: true },
      { title: "Collection export", href: "/finance/collection", icon: FileDownIcon, permission: "invoices.read" },
    ],
  },
  {
    key: "sales",
    title: "Sales",
    icon: MegaphoneIcon,
    area: "revenue",
    items: [
      { title: "Offers", href: "/sales", icon: TagIcon, permission: "opportunities.read", essential: true },
      { title: "Campaigns", href: "/email/campaigns", icon: MegaphoneIcon, permission: "campaigns.read", essential: true },
      { title: "Replies", href: "/inbox", icon: InboxIcon, permission: "inbox.read", essential: true },
      { title: "Find leads", href: "/discovery", icon: RadarIcon, permission: "discovery.read", essential: true },
      { title: "Leads", href: "/opportunities", icon: CrosshairIcon, permission: "opportunities.read" },
      { title: "Order link", href: "/sales/order-link", icon: Link2Icon, permission: "opportunities.read" },
      { title: "New reviews", href: "/sales/new-reviews", icon: StarIcon, permission: "reviews.read" },
      { title: "Businesses", href: "/businesses", icon: Building2Icon, permission: "businesses.read" },
      { title: "Discovery runs", href: "/acquisition-jobs", icon: ActivityIcon, permission: "discovery.read" },
      { title: "Coverage", href: "/coverage", icon: MapPinnedIcon, permission: "discovery.read" },
      { title: "Imports", href: "/data-sources", icon: DatabaseIcon, permission: "businesses.read" },
      { title: "Templates", href: "/email/templates", icon: LayoutTemplateIcon, permission: "templates.read" },
      { title: "Email queue", href: "/email/queue", icon: SendIcon, permission: "campaigns.read" },
      { title: "Delivery", href: "/email/delivery", icon: MailCheckIcon, permission: "campaigns.read" },
      { title: "Deliverability", href: "/email/deliverability", icon: ShieldCheckIcon, permission: "campaigns.read" },
    ],
  },
  {
    key: "settings",
    title: "Settings",
    icon: SettingsIcon,
    area: "system",
    items: [
      { title: "Staff", href: "/admin/staff", icon: UsersIcon, permission: "members.read", essential: true },
      { title: "Email", href: "/admin/email", icon: AtSignIcon, permission: "email.settings", essential: true },
      { title: "Banking", href: "/admin/banking", icon: VaultIcon, permission: "banking.manage", essential: true },
      { title: "Automation", href: "/automation", icon: WorkflowIcon, permission: "automation.read", essential: true },
      { title: "Integrations", href: "/admin/integrations", icon: BlocksIcon, permission: "providers.manage" },
      { title: "Compliance", href: "/admin/compliance", icon: ShieldCheckIcon, permission: "contacts.read" },
      { title: "System health", href: "/admin/system-health", icon: HeartPulseIcon, permission: "automation.read" },
      { title: "Exceptions", href: "/exceptions", icon: TriangleAlertIcon, permission: "exceptions.read" },
      { title: "Audit logs", href: "/admin/audit-logs", icon: ScrollTextIcon, permission: "audit.read" },
      { title: "Permissions", href: "/admin/permissions", icon: KeyRoundIcon, permission: "members.read" },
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

/** The most specific item for a URL: the longest matching path wins (a query-string item wins over its base page). */
export function activeItem(groups: readonly NavGroup[], pathname: string, search = ""): { group: NavGroup; item: NavItem } | undefined {
  const params = new URLSearchParams(search);
  let best: { group: NavGroup; item: NavItem; score: number } | undefined;
  for (const group of groups) {
    for (const item of group.items) {
      if (!item.href || !isActiveHref(pathname, item.href)) continue;
      const [path, query] = item.href.split("?");
      let score = path!.length * 10;
      if (query) {
        const want = new URLSearchParams(query);
        if ([...want].every(([k, v]) => params.get(k) === v)) score += 5;
        else continue;
      }
      if (!best || score > best.score) best = { group, item, score };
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

/**
 * A section's pages split for display: `primary` are the essential pages
 * (plus the current page if it is not one, so it is always visible), `more`
 * the rest in their order.
 */
export function splitSection(group: NavGroup, current?: NavItem): { primary: NavItem[]; more: NavItem[] } {
  const primary = group.items.filter((i) => i.essential || i === current);
  const more = group.items.filter((i) => !primary.includes(i));
  // A section with no essential page shows its first page.
  if (primary.length === 0 && more.length > 0) return { primary: [more[0]!], more: more.slice(1) };
  return { primary, more };
}
