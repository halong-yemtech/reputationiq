import {
  CalendarRangeIcon,
  ClipboardCheckIcon,
  FlagIcon,
  HourglassIcon,
  ListTodoIcon,
  PhoneCallIcon,
  PhoneForwardedIcon,
  PhoneIcon,
  ReceiptTextIcon,
} from "lucide-react";
import type { Metadata } from "next";
import { PeriodComparisonTable, SalesStatCards, type MetricKey } from "@/components/analytics/sales-metrics";
import { AccessDenied } from "@/components/common/access-denied";
import { SectionCard } from "@/components/common/detail";
import { PageHeader } from "@/components/common/page-header";
import { TodoList, type TodoItem } from "@/components/today/todo-list";
import {
  addDays,
  dateInZone,
  fetchLeadCalls,
  fetchOrders,
  fetchSalesStats,
  fetchUnpaidInvoices,
  fetchVisits,
  OPEN_ORDER_STATUSES,
  sumBuckets,
} from "@/lib/data/orders";
import {
  bucketOn,
  callbacksDue,
  fetchOrgTimeZone,
  monthStart,
  orderTodo,
  overdueInvoices,
  peopleToCall,
  weekdayName,
} from "@/lib/data/today";
import { formatAudCents } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Today" };

const TODAY_METRICS: readonly MetricKey[] = [
  "order_value",
  "orders",
  "avg_order",
  "reviews_ordered",
  "link_clicks",
  "removed",
  "offers",
  "charged",
];

const PERIOD_METRICS: readonly MetricKey[] = [
  "order_value",
  "orders",
  "avg_order",
  "reviews_ordered",
  "link_clicks",
  "removed",
  "offers",
  "charged",
  "paid",
];

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-AU")} ${n === 1 ? one : many}`;
const reviewsIn = (t: { orders: number; reviews: number }) => `${plural(t.reviews, "review")} in ${plural(t.orders, "order")}`;

/**
 * Today: how the day is going against the same weekday last week, and the
 * day's work (orders to check, reports to make, decisions to record, invoices,
 * follow-up calls and callbacks), each linked to the list where it is done.
 */
export default async function TodayPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "orders.read")) return <AccessDenied permission="orders.read" />;
  const orgId = org.organisation_id;
  const client = await createClient();

  const timeZone = await fetchOrgTimeZone(client, orgId);
  const today = dateInZone(new Date(), timeZone);
  const sameDayLastWeek = addDays(today, -7);
  const canStats = can(org, "analytics.read");
  const canCalls = can(org, "businesses.read");
  const canCallList = canCalls && can(org, "opportunities.read");
  const canInvoices = can(org, "invoices.read");

  const [days, weeks, months, orders, visits, calls, invoices] = await Promise.all([
    canStats ? fetchSalesStats(client, orgId, sameDayLastWeek, today, "day") : null,
    canStats ? fetchSalesStats(client, orgId, addDays(today, -7), today, "week") : null,
    canStats ? fetchSalesStats(client, orgId, monthStart(today, -1), today, "month") : null,
    fetchOrders(client, orgId, { statuses: OPEN_ORDER_STATUSES }),
    canCallList ? fetchVisits(client, orgId, { since: addDays(today, -30) }) : null,
    canCalls ? fetchLeadCalls(client, orgId, { since: addDays(today, -90) }) : null,
    canInvoices ? fetchUnpaidInvoices(client, orgId) : null,
  ]);

  const todo = orderTodo(orders);
  const items: TodoItem[] = [
    {
      key: "check",
      title: "Check new orders",
      detail: `${reviewsIn(todo.toCheck)} to approve or decline`,
      count: todo.toCheck.reviews,
      href: "/cases",
      icon: ClipboardCheckIcon,
      tone: "warning",
    },
    {
      key: "report",
      title: "Report to Google",
      detail: `${reviewsIn(todo.toReport)} approved, not yet reported`,
      count: todo.toReport.reviews,
      href: "/cases",
      icon: FlagIcon,
      tone: "warning",
    },
    {
      key: "google",
      title: "Waiting for Google's decision",
      detail: `${reviewsIn(todo.awaitingGoogle)} reported; record each decision when Google replies`,
      count: todo.awaitingGoogle.reviews,
      href: "/cases?view=reported",
      icon: HourglassIcon,
      tone: "info",
    },
    {
      key: "invoice",
      title: "Invoice removed reviews",
      detail: `${reviewsIn(todo.toInvoice)} removed and not yet invoiced`,
      count: todo.toInvoice.reviews,
      href: "/cases?view=invoice",
      icon: ReceiptTextIcon,
      tone: "warning",
    },
  ];
  if (invoices) {
    const overdue = overdueInvoices(invoices, today);
    items.push({
      key: "overdue",
      title: "Follow up overdue invoices",
      detail: `${formatAudCents(overdue.owingCents)} owing${overdue.finalNotices > 0 ? ` · ${plural(overdue.finalNotices, "invoice")} past the final notice` : ""}`,
      count: overdue.count,
      href: "/finance/follow-up",
      icon: PhoneCallIcon,
      tone: "critical",
    });
  }
  if (calls) {
    const due = callbacksDue(calls, today, timeZone);
    items.push({
      key: "callbacks",
      title: "Callbacks due",
      detail: `${plural(due, "business", "businesses")} asked to be called back by today`,
      count: due,
      href: "/call-list?view=callbacks",
      icon: PhoneForwardedIcon,
      tone: "warning",
    });
  }
  if (visits && calls) {
    const toCall = peopleToCall(visits, calls);
    items.push({
      key: "call",
      title: "People to call",
      detail: `${plural(toCall, "business", "businesses")} opened their order page in the last 30 days without ordering`,
      count: toCall,
      href: "/call-list",
      icon: PhoneIcon,
      tone: "info",
    });
  }
  const open = items.reduce((s, i) => s + (i.count > 0 ? 1 : 0), 0);

  const dayName = weekdayName(today);
  const todayLabel = new Date(`${today}T00:00:00Z`).toLocaleDateString("en-AU", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });
  const testHint = org.execution_mode !== "live" ? " The company is not live yet, so test orders and visits are included." : "";

  return (
    <>
      <PageHeader
        title="Today"
        description={`${todayLabel}. Figures so far today against last ${dayName}, and the work waiting.${testHint}`}
      >
        {days ? (
          <SalesStatCards
            metrics={TODAY_METRICS}
            figures={bucketOn(days, today)}
            compare={bucketOn(days, sameDayLastWeek)}
            compareLabel={`last ${dayName}`}
          />
        ) : null}
      </PageHeader>
      <div className="grid gap-4 xl:grid-cols-2">
        <SectionCard
          title="To do"
          icon={ListTodoIcon}
          description={open === 0 ? "Nothing is waiting." : `${plural(open, "kind")} of work waiting. Open a row to do it.`}
        >
          <TodoList items={items} />
        </SectionCard>
        {weeks && months ? (
          <SectionCard
            title="This week and month"
            icon={CalendarRangeIcon}
            description="Weeks start on Monday. The current week and month are so far; the earlier ones are complete."
          >
            <PeriodComparisonTable
              metrics={PERIOD_METRICS}
              periods={[
                { label: "This week", figures: periodAt(weeks, 1) },
                { label: "Last week", figures: periodAt(weeks, 2) },
                { label: "This month", figures: periodAt(months, 1) },
                { label: "Last month", figures: periodAt(months, 2) },
              ]}
            />
          </SectionCard>
        ) : null}
      </div>
    </>
  );
}

/** The figures of the n-th bucket from the end (1 = the current period), or zeros. */
function periodAt(rows: Parameters<typeof sumBuckets>[0], fromEnd: number) {
  const row = rows[rows.length - fromEnd];
  return sumBuckets(row ? [row] : []);
}
