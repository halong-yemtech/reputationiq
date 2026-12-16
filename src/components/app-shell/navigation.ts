import {
  ActivityIcon,
  ArrowLeftRightIcon,
  AtSignIcon,
  BadgeDollarSignIcon,
  BanknoteIcon,
  BlocksIcon,
  BotMessageSquareIcon,
  BrainCircuitIcon,
  Building2Icon,
  CalculatorIcon,
  ChartColumnIcon,
  ChartPieIcon,
  ChartSplineIcon,
  CreditCardIcon,
  CrosshairIcon,
  DatabaseIcon,
  DatabaseZapIcon,
  DicesIcon,
  FactoryIcon,
  FileChartColumnIcon,
  FileSignatureIcon,
  FolderOpenIcon,
  FunnelIcon,
  GaugeIcon,
  Grid3x3Icon,
  HandCoinsIcon,
  HandshakeIcon,
  HeartPulseIcon,
  HouseIcon,
  InboxIcon,
  KeyRoundIcon,
  LandmarkIcon,
  LayoutDashboardIcon,
  LayoutTemplateIcon,
  LocateFixedIcon,
  MailCheckIcon,
  MapIcon,
  MapPinnedIcon,
  MegaphoneIcon,
  PaperclipIcon,
  PlugZapIcon,
  RadarIcon,
  ReceiptTextIcon,
  RocketIcon,
  RouteIcon,
  ScanSearchIcon,
  ScrollTextIcon,
  SendIcon,
  SettingsIcon,
  ShieldCheckIcon,
  ShoppingCartIcon,
  SigmaIcon,
  SplitIcon,
  SquareKanbanIcon,
  StarIcon,
  TagsIcon,
  TriangleAlertIcon,
  TrophyIcon,
  UserPlusIcon,
  UsersIcon,
  UsersRoundIcon,
  VaultIcon,
  WorkflowIcon,
  type LucideIcon,
} from "lucide-react";
import type { Permission } from "@/lib/auth/permissions";

/**
 * Navigation (specification section 34), in three levels:
 *
 * - **Areas** group the sections in the sidebar (Grow, Revenue, Insight); the
 *   first area has no heading and the system area sits at the foot.
 * - **Sections** are the sidebar's rows. A section opens on its first page.
 * - **Pages** belong to one section. `essential` pages are listed under the
 *   open section in the sidebar; every page of the section is a tab in the
 *   section bar above the page (the rest under "More"), and every page is in
 *   the command palette. Nothing is reachable only by URL.
 *
 * Items without an `href` are planned for a later phase: shown disabled with
 * their phase, never linked to placeholder pages. `permission` hides items the
 * member cannot use. Saved views of one list (case views, the inbox's
 * taken-over view) are the page's own tabs, not navigation items.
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

export type NavArea = "main" | "grow" | "revenue" | "insight" | "system";

export interface NavGroup {
  key: string;
  title: string;
  /** Icon for the section row (and the rail when the sidebar is collapsed). */
  icon: LucideIcon;
  area: NavArea;
  items: NavItem[];
}

/** Sidebar headings, in order; `main` has none and `system` is pinned to the foot. */
export const NAV_AREAS: readonly { key: NavArea; title?: string }[] = [
  { key: "main" },
  { key: "grow", title: "Grow" },
  { key: "revenue", title: "Revenue" },
  { key: "insight", title: "Insight" },
  { key: "system" },
];

export const NAVIGATION: NavGroup[] = [
  {
    key: "home",
    title: "Home",
    icon: HouseIcon,
    area: "main",
    items: [
      { title: "Dashboard", href: "/dashboard", icon: LayoutDashboardIcon, permission: "analytics.read", essential: true },
      { title: "Live activity", href: "/activity", icon: ActivityIcon, permission: "events.read", essential: true },
      { title: "Exceptions", href: "/exceptions", icon: TriangleAlertIcon, permission: "exceptions.read", essential: true },
    ],
  },
  {
    key: "inbox",
    title: "Inbox",
    icon: InboxIcon,
    area: "main",
    items: [
      { title: "Conversations", href: "/inbox", icon: InboxIcon, permission: "inbox.read", essential: true },
      { title: "AI decisions", href: "/negotiations/decisions", icon: BotMessageSquareIcon, permission: "negotiations.read", essential: true },
    ],
  },
  {
    key: "prospects",
    title: "Prospects",
    icon: Building2Icon,
    area: "grow",
    items: [
      { title: "Businesses", href: "/businesses", icon: Building2Icon, permission: "businesses.read", essential: true },
      { title: "Discovery", href: "/discovery", icon: RadarIcon, permission: "discovery.read", essential: true },
      { title: "Market map", href: "/market-map", icon: MapIcon, permission: "discovery.read", essential: true },
      { title: "Place sweeps", href: "/place-sweeps", icon: LocateFixedIcon, permission: "discovery.read", essential: true },
      { title: "Data sources", href: "/data-sources", icon: DatabaseIcon, permission: "businesses.read" },
      { title: "Industries", href: "/industries", icon: FactoryIcon, permission: "discovery.read" },
      { title: "Coverage", href: "/coverage", icon: MapPinnedIcon, permission: "discovery.read" },
      { title: "Acquisition jobs", href: "/acquisition-jobs", icon: DatabaseZapIcon, permission: "discovery.read" },
      { title: "API providers", href: "/providers", icon: PlugZapIcon, permission: "discovery.read" },
    ],
  },
  {
    key: "opportunities",
    title: "Opportunities",
    icon: CrosshairIcon,
    area: "grow",
    items: [
      { title: "Opportunities", href: "/opportunities", icon: CrosshairIcon, permission: "opportunities.read", essential: true },
      { title: "Assessments", href: "/reviews/assessments", icon: StarIcon, permission: "reviews.read", essential: true },
      { title: "Analysis queue", href: "/reviews/queue", icon: ScanSearchIcon, permission: "reviews.read", essential: true },
    ],
  },
  {
    key: "outreach",
    title: "Outreach",
    icon: MegaphoneIcon,
    area: "grow",
    items: [
      { title: "Leads", href: "/leads", icon: UserPlusIcon, permission: "opportunities.read", essential: true },
      { title: "Campaigns", href: "/email/campaigns", icon: MegaphoneIcon, permission: "campaigns.read", essential: true },
      { title: "Templates", href: "/email/templates", icon: LayoutTemplateIcon, permission: "templates.read", essential: true },
      { title: "Email queue", href: "/email/queue", icon: SendIcon, permission: "campaigns.read" },
      { title: "Delivery", href: "/email/delivery", icon: MailCheckIcon, permission: "campaigns.read" },
      { title: "Deliverability", href: "/email/deliverability", icon: ShieldCheckIcon, permission: "campaigns.read" },
    ],
  },
  {
    key: "pipeline",
    title: "Pipeline",
    icon: SquareKanbanIcon,
    area: "revenue",
    items: [
      { title: "Overview", href: "/pipeline", icon: SquareKanbanIcon, permission: "negotiations.read", essential: true },
      { title: "Orders", href: "/orders", icon: ShoppingCartIcon, permission: "orders.read", essential: true },
      { title: "Deal tracker", href: "/pipeline/journey", icon: RouteIcon, permission: "negotiations.read" },
      { title: "Negotiations", href: "/negotiations", icon: HandshakeIcon, permission: "negotiations.read", essential: true },
      { title: "Quotations", href: "/quotations", icon: BadgeDollarSignIcon, permission: "pricing.read" },
      { title: "Agreements", href: "/agreements", icon: FileSignatureIcon, permission: "agreements.read", essential: true },
      { title: "Clients", href: "/clients", icon: UsersRoundIcon, permission: "agreements.read" },
      { title: "Pricing rules", href: "/pricing", icon: TagsIcon, permission: "pricing.read" },
    ],
  },
  {
    key: "cases",
    title: "Cases",
    icon: FolderOpenIcon,
    area: "revenue",
    items: [
      { title: "Review cases", href: "/cases", icon: FolderOpenIcon, permission: "cases.read", essential: true },
      { title: "Evidence", href: "/cases/evidence", icon: PaperclipIcon, permission: "cases.read", essential: true },
      { title: "Outcomes", href: "/outcomes", icon: TrophyIcon, permission: "cases.read", essential: true },
    ],
  },
  {
    key: "finance",
    title: "Finance",
    icon: BanknoteIcon,
    area: "revenue",
    items: [
      { title: "Invoices", href: "/invoices", icon: ReceiptTextIcon, permission: "invoices.read", essential: true },
      { title: "Bank transfers", href: "/payments", icon: LandmarkIcon, permission: "payments.read", essential: true },
      { title: "Receivables", href: "/receivables", icon: HandCoinsIcon, permission: "invoices.read", essential: true },
      { title: "Reconciliation", href: "/reconciliation", icon: ArrowLeftRightIcon, permission: "payments.read" },
      { title: "Expenses", href: "/expenses", icon: CreditCardIcon, permission: "costs.read" },
      { title: "Profitability", href: "/profitability", icon: ChartPieIcon, permission: "analytics.read" },
    ],
  },
  {
    key: "analytics",
    title: "Analytics",
    icon: ChartColumnIcon,
    area: "insight",
    items: [
      { title: "Funnel", href: "/analytics/funnel", icon: FunnelIcon, permission: "analytics.read", essential: true },
      { title: "Cohorts", href: "/analytics/cohorts", icon: Grid3x3Icon, permission: "analytics.read", essential: true },
      { title: "Forecasting", href: "/analytics/forecasting", icon: ChartSplineIcon, permission: "analytics.read", essential: true },
      { title: "Unit economics", href: "/analytics/unit-economics", icon: CalculatorIcon, permission: "analytics.read", essential: true },
      { title: "Probability models", href: "/analytics/probabilities", icon: SigmaIcon, permission: "analytics.read" },
      { title: "A/B tests", href: "/analytics/experiments", icon: SplitIcon, permission: "analytics.read" },
      { title: "Monte Carlo", href: "/analytics/monte-carlo", icon: DicesIcon, permission: "analytics.read" },
      { title: "Reports", href: "/analytics/reports", icon: FileChartColumnIcon, permission: "analytics.read" },
    ],
  },
  {
    key: "automation",
    title: "Automation",
    icon: GaugeIcon,
    area: "system",
    items: [
      { title: "Control centre", href: "/automation", icon: WorkflowIcon, permission: "automation.read", essential: true },
      { title: "System health", href: "/admin/system-health", icon: HeartPulseIcon, permission: "automation.read", essential: true },
    ],
  },
  {
    key: "settings",
    title: "Settings",
    icon: SettingsIcon,
    area: "system",
    items: [
      { title: "Integrations", href: "/admin/integrations", icon: BlocksIcon, permission: "providers.manage", essential: true },
      { title: "Staff", href: "/admin/staff", icon: UsersIcon, permission: "members.read", essential: true },
      { title: "Audit logs", href: "/admin/audit-logs", icon: ScrollTextIcon, permission: "audit.read", essential: true },
      { title: "Go-live readiness", href: "/admin/readiness", icon: RocketIcon, permission: "organisation.manage", essential: true },
      { title: "Email", href: "/admin/email", icon: AtSignIcon, permission: "email.settings" },
      { title: "Banking", href: "/admin/banking", icon: VaultIcon, permission: "banking.manage" },
      { title: "AI", href: "/admin/ai", icon: BrainCircuitIcon, permission: "negotiations.read" },
      { title: "Permissions", href: "/admin/permissions", icon: KeyRoundIcon, permission: "members.read" },
      { title: "Compliance", href: "/admin/compliance", icon: ShieldCheckIcon, permission: "contacts.read" },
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

/** The section whose page is currently shown, if any (the most specific match, so /negotiations/decisions is in Inbox). */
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
