import {
  ActivityIcon,
  ArrowLeftRightIcon,
  BanknoteIcon,
  BarChart3Icon,
  BotIcon,
  BriefcaseIcon,
  Building2Icon,
  CalculatorIcon,
  ClipboardCheckIcon,
  CoinsIcon,
  CpuIcon,
  DicesIcon,
  FileSearchIcon,
  FileSignatureIcon,
  FileTextIcon,
  FilterIcon,
  FlaskConicalIcon,
  GaugeIcon,
  Grid3x3Icon,
  HandIcon,
  HeartPulseIcon,
  HouseIcon,
  InboxIcon,
  KeyRoundIcon,
  LandmarkIcon,
  LayoutDashboardIcon,
  ListChecksIcon,
  MailIcon,
  MapIcon,
  MegaphoneIcon,
  MessagesSquareIcon,
  ReceiptTextIcon,
  RocketIcon,
  ScaleIcon,
  ScrollTextIcon,
  SearchIcon,
  ServerCogIcon,
  SettingsIcon,
  ShieldCheckIcon,
  SigmaIcon,
  SirenIcon,
  TargetIcon,
  TimerIcon,
  TrendingUpIcon,
  UsersIcon,
  WalletIcon,
  WorkflowIcon,
  WrenchIcon,
  type LucideIcon,
} from "lucide-react";
import type { Permission } from "@/lib/auth/permissions";

/**
 * Navigation (specification section 34). Each group is a section in the icon
 * rail; its items appear in the section menu. Items without an `href` are
 * planned for a later phase: shown disabled with their phase, never linked to
 * placeholder pages. `permission` hides items the member cannot use.
 */
export interface NavItem {
  title: string;
  href?: string;
  icon: LucideIcon;
  permission?: Permission;
  phase?: number;
}

export interface NavGroup {
  key: string;
  title: string;
  /** Rail icon for the section. */
  icon: LucideIcon;
  items: NavItem[];
}

export const NAVIGATION: NavGroup[] = [
  {
    key: "overview",
    title: "Overview",
    icon: HouseIcon,
    items: [
      { title: "Executive Dashboard", href: "/dashboard", icon: LayoutDashboardIcon, permission: "analytics.read" },
      { title: "Live Activity", href: "/activity", icon: ActivityIcon, permission: "events.read" },
      { title: "Automation Control Centre", href: "/automation", icon: GaugeIcon, permission: "automation.read" },
      { title: "Exceptions", href: "/exceptions", icon: SirenIcon, permission: "exceptions.read" },
    ],
  },
  {
    key: "business",
    title: "Business Intelligence",
    icon: Building2Icon,
    items: [
      { title: "Business Discovery", href: "/discovery", icon: SearchIcon, permission: "discovery.read" },
      { title: "All Businesses", href: "/businesses", icon: Building2Icon, permission: "businesses.read" },
      { title: "Industries", href: "/industries", icon: BriefcaseIcon, permission: "discovery.read" },
      { title: "Geographic Coverage", href: "/coverage", icon: MapIcon, permission: "discovery.read" },
      { title: "API Providers", href: "/providers", icon: ServerCogIcon, permission: "discovery.read" },
      { title: "Data Acquisition Jobs", href: "/acquisition-jobs", icon: CpuIcon, permission: "discovery.read" },
    ],
  },
  {
    key: "reviews",
    title: "Review Intelligence",
    icon: FileSearchIcon,
    items: [
      { title: "Review Assessments", href: "/reviews/assessments", icon: FileSearchIcon, permission: "reviews.read" },
      { title: "Potential Opportunities", href: "/opportunities", icon: TargetIcon, permission: "opportunities.read" },
      { title: "Review Analysis Queue", href: "/reviews/queue", icon: ListChecksIcon, permission: "reviews.read" },
    ],
  },
  {
    key: "acquisition",
    title: "Customer Acquisition",
    icon: MegaphoneIcon,
    items: [
      { title: "Leads", href: "/leads", icon: UsersIcon, permission: "opportunities.read" },
      { title: "Campaigns", href: "/email/campaigns", icon: MegaphoneIcon, permission: "campaigns.read" },
      { title: "Email Templates", href: "/email/templates", icon: FileTextIcon, permission: "templates.read" },
      { title: "Email Queue", href: "/email/queue", icon: MailIcon, permission: "campaigns.read" },
      { title: "Delivery Monitoring", href: "/email/delivery", icon: GaugeIcon, permission: "campaigns.read" },
    ],
  },
  {
    key: "communication",
    title: "Communication",
    icon: MessagesSquareIcon,
    items: [
      { title: "Unified Inbox", href: "/inbox", icon: InboxIcon, permission: "inbox.read" },
      { title: "AI Conversations", href: "/negotiations/decisions", icon: BotIcon, permission: "negotiations.read" },
      { title: "Active Negotiations", href: "/negotiations", icon: MessagesSquareIcon, permission: "negotiations.read" },
      { title: "Human Takeover", href: "/inbox?view=taken_over", icon: HandIcon, permission: "inbox.read" },
    ],
  },
  {
    key: "commercial",
    title: "Commercial",
    icon: BriefcaseIcon,
    items: [
      { title: "Sales Pipeline", href: "/pipeline", icon: BriefcaseIcon, permission: "negotiations.read" },
      { title: "Quotations", href: "/quotations", icon: FileTextIcon, permission: "pricing.read" },
      { title: "Agreements", href: "/agreements", icon: FileSignatureIcon, permission: "agreements.read" },
      { title: "Pricing Rules", href: "/pricing", icon: CalculatorIcon, permission: "pricing.read" },
      { title: "Clients", href: "/clients", icon: Building2Icon, permission: "agreements.read" },
    ],
  },
  {
    key: "operations",
    title: "Service Operations",
    icon: WrenchIcon,
    items: [
      { title: "Review Cases", href: "/cases", icon: ClipboardCheckIcon, permission: "cases.read" },
      { title: "Evidence Management", href: "/cases/evidence", icon: FileSearchIcon, permission: "cases.read" },
      { title: "Reporting Queue", href: "/cases?view=reporting", icon: ListChecksIcon, permission: "cases.read" },
      { title: "Outcome Monitoring", href: "/cases?view=monitoring", icon: ActivityIcon, permission: "cases.read" },
      { title: "Appeals", href: "/cases?view=appeals", icon: ScaleIcon, permission: "cases.read" },
    ],
  },
  {
    key: "finance",
    title: "Finance",
    icon: BanknoteIcon,
    items: [
      { title: "Successful Outcomes", href: "/outcomes", icon: BanknoteIcon, permission: "cases.read" },
      { title: "Invoices", href: "/invoices", icon: ReceiptTextIcon, permission: "invoices.read" },
      { title: "Bank Transfers", href: "/payments", icon: LandmarkIcon, permission: "payments.read" },
      { title: "Reconciliation", href: "/reconciliation", icon: ArrowLeftRightIcon, permission: "payments.read" },
      { title: "Accounts Receivable", href: "/receivables", icon: WalletIcon, permission: "invoices.read" },
      { title: "Expenses", href: "/expenses", icon: CoinsIcon, permission: "costs.read" },
      { title: "Profitability", href: "/profitability", icon: BarChart3Icon, permission: "analytics.read" },
    ],
  },
  {
    key: "analytics",
    title: "Quantitative Analytics",
    icon: BarChart3Icon,
    items: [
      { title: "Conversion Funnels", href: "/analytics/funnel", icon: FilterIcon, permission: "analytics.read" },
      { title: "Cohort Analysis", href: "/analytics/cohorts", icon: Grid3x3Icon, permission: "analytics.read" },
      { title: "Probability Models", href: "/analytics/probabilities", icon: SigmaIcon, permission: "analytics.read" },
      { title: "A/B Testing", href: "/analytics/experiments", icon: FlaskConicalIcon, permission: "analytics.read" },
      { title: "Forecasting", href: "/analytics/forecasting", icon: TrendingUpIcon, permission: "analytics.read" },
      { title: "Monte Carlo Simulation", href: "/analytics/monte-carlo", icon: DicesIcon, permission: "analytics.read" },
      { title: "Unit Economics", href: "/analytics/unit-economics", icon: CalculatorIcon, permission: "analytics.read" },
      { title: "Statistical Reports", href: "/analytics/reports", icon: TimerIcon, permission: "analytics.read" },
    ],
  },
  {
    key: "admin",
    title: "Administration",
    icon: SettingsIcon,
    items: [
      { title: "Automation Workflows", href: "/automation", icon: WorkflowIcon, permission: "automation.read" },
      { title: "Integration Settings", href: "/admin/integrations", icon: ServerCogIcon, permission: "providers.manage" },
      { title: "Email Settings", href: "/admin/email", icon: MailIcon, permission: "email.settings" },
      { title: "Banking Settings", href: "/admin/banking", icon: LandmarkIcon, permission: "banking.manage" },
      { title: "AI Settings", href: "/admin/ai", icon: BotIcon, permission: "negotiations.read" },
      { title: "Staff", href: "/admin/staff", icon: UsersIcon, permission: "members.read" },
      { title: "Permissions", href: "/admin/permissions", icon: KeyRoundIcon, permission: "members.read" },
      { title: "Compliance", href: "/admin/compliance", icon: ShieldCheckIcon, permission: "contacts.read" },
      { title: "Audit Logs", href: "/admin/audit-logs", icon: ScrollTextIcon, permission: "audit.read" },
      { title: "System Health", href: "/admin/system-health", icon: HeartPulseIcon, permission: "automation.read" },
      { title: "Go-live Readiness", href: "/admin/readiness", icon: RocketIcon, permission: "organisation.manage" },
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
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** The section whose page is currently shown, if any. */
export function sectionForPath(groups: readonly NavGroup[], pathname: string): NavGroup | undefined {
  return groups.find((g) => g.items.some((i) => i.href && isActiveHref(pathname, i.href)));
}

/** Where the rail sends you for a section: its first available page. */
export function sectionHref(group: NavGroup): string | undefined {
  return group.items.find((i) => i.href)?.href;
}

/** Earliest phase in which a section with no available page gets one. */
export function sectionPhase(group: NavGroup): number | undefined {
  const phases = group.items.flatMap((i) => (i.phase ? [i.phase] : []));
  return phases.length > 0 ? Math.min(...phases) : undefined;
}
