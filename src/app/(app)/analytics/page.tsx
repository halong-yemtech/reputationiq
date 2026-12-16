import { ChartColumnIcon } from "lucide-react";
import type { Metadata } from "next";
import { formatMetric, METRICS, SalesStatCards, type MetricKey } from "@/components/analytics/sales-metrics";
import { AccessDenied } from "@/components/common/access-denied";
import { ChartCard, TrendChart } from "@/components/common/charts";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { ViewTabs } from "@/components/common/view-tabs";
import { SERIES_COLORS } from "@/lib/chart-colors";
import { dateInZone, fetchSalesStats, sumBuckets, type SalesBucketSize } from "@/lib/data/orders";
import { averageOrderCents, bucketLabel, fetchOrgTimeZone, historyRange, previousRange } from "@/lib/data/today";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Analytics" };

const VIEWS: Record<SalesBucketSize, { label: string; period: string; previous: string }> = {
  day: { label: "By day", period: "the last 30 days", previous: "the 30 days before" },
  week: { label: "By week", period: "the last 12 weeks", previous: "the 12 weeks before" },
  month: { label: "By month", period: "the last 12 months", previous: "the 12 months before" },
};

const CARD_METRICS: readonly MetricKey[] = [
  "order_value",
  "orders",
  "avg_order",
  "reviews_ordered",
  "link_clicks",
  "removed",
  "removed_value",
  "offers",
  "emails_sent",
  "charged",
  "paid",
  "removed_unpaid",
];

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * Sales history: offers, order-page visits, orders, removals and money, by
 * day, week or month, from public.get_sales_stats (company time zone, money in
 * integer cents). The period's totals are compared with the same length of
 * time just before it.
 */
export default async function AnalyticsPage(props: PageProps<"/analytics">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "analytics.read")) return <AccessDenied permission="analytics.read" />;
  const param = first((await props.searchParams).by) ?? "day";
  const by: SalesBucketSize = param === "week" || param === "month" ? param : "day";
  const orgId = org.organisation_id;
  const client = await createClient();

  const timeZone = await fetchOrgTimeZone(client, orgId);
  const today = dateInZone(new Date(), timeZone);
  const range = historyRange(by, today);
  const before = previousRange(by, today);
  const [rows, earlier] = await Promise.all([
    fetchSalesStats(client, orgId, range.from, range.to, by),
    fetchSalesStats(client, orgId, before.from, before.to, by),
  ]);
  const totals = sumBuckets(rows);
  const previous = sumBuckets(earlier);
  const view = VIEWS[by];
  const anything = rows.some((r) => r.link_clicks + r.orders + r.offers + r.emails_sent + r.removed + r.charged_cents + r.paid_cents > 0);

  const chartData = rows.map((r) => ({
    date: r.start,
    link_clicks: r.link_clicks,
    orders: r.orders,
    removed: r.removed,
    order_value_cents: r.order_value_cents,
    charged_cents: r.charged_cents,
    paid_cents: r.paid_cents,
  }));

  const tableRows: DataRow[] = [...rows].reverse().map((r) => {
    const label = bucketLabel(by, r.start);
    const avg = averageOrderCents(r);
    return {
      id: r.start,
      search: label,
      sort: {
        period: r.start,
        link_clicks: r.link_clicks,
        orders: r.orders,
        reviews_ordered: r.reviews_ordered,
        order_value: r.order_value_cents,
        avg_order: avg,
        removed: r.removed,
        removed_value: r.removed_value_cents,
        offers: r.offers,
        emails_sent: r.emails_sent,
        charged: r.charged_cents,
        paid: r.paid_cents,
      },
      export: { period: label },
      cells: {
        period: <span className="font-medium whitespace-nowrap text-foreground">{label}</span>,
        link_clicks: <span className="tabular-nums">{r.link_clicks.toLocaleString("en-AU")}</span>,
        orders: <span className="tabular-nums">{r.orders.toLocaleString("en-AU")}</span>,
        reviews_ordered: <span className="tabular-nums">{r.reviews_ordered.toLocaleString("en-AU")}</span>,
        order_value: <span className="tabular-nums">{formatMetric(METRICS.order_value, r.order_value_cents)}</span>,
        avg_order: <span className="tabular-nums">{formatMetric(METRICS.avg_order, avg)}</span>,
        removed: <span className="tabular-nums">{r.removed.toLocaleString("en-AU")}</span>,
        removed_value: <span className="tabular-nums">{formatMetric(METRICS.removed_value, r.removed_value_cents)}</span>,
        offers: <span className="tabular-nums">{r.offers.toLocaleString("en-AU")}</span>,
        emails_sent: <span className="tabular-nums">{r.emails_sent.toLocaleString("en-AU")}</span>,
        charged: <span className="tabular-nums">{formatMetric(METRICS.charged, r.charged_cents)}</span>,
        paid: <span className="tabular-nums">{formatMetric(METRICS.paid, r.paid_cents)}</span>,
      },
    };
  });

  const testHint = org.execution_mode !== "live" ? " The company is not live yet, so test orders, visits and emails are included." : "";

  return (
    <>
      <PageHeader
        title="Analytics"
        description={`Sales over ${view.period}, compared with ${view.previous}. The latest ${by} is so far; weeks start on Monday.${testHint}`}
      >
        <SalesStatCards metrics={CARD_METRICS} figures={totals} compare={previous} compareLabel={view.previous} />
      </PageHeader>
      <ViewTabs
        label="Analytics periods"
        value={by}
        tabs={(Object.keys(VIEWS) as SalesBucketSize[]).map((v) => ({
          value: v,
          label: VIEWS[v].label,
          href: v === "day" ? "/analytics" : `/analytics?by=${v}`,
        }))}
      />
      {anything ? (
        <div className="grid gap-4 xl:grid-cols-2">
          <ChartCard
            title="Visits, orders and removals"
            description={`Per ${by}`}
            legend={[
              { label: "Order links opened", color: SERIES_COLORS[0] },
              { label: "Orders", color: SERIES_COLORS[1] },
              { label: "Reviews removed", color: SERIES_COLORS[2] },
            ]}
          >
            <TrendChart
              data={chartData}
              kind={by === "day" ? "area" : "bar"}
              series={[
                { key: "link_clicks", label: "Order links opened", slot: 0 },
                { key: "orders", label: "Orders", slot: 1 },
                { key: "removed", label: "Reviews removed", slot: 2 },
              ]}
            />
          </ChartCard>
          <ChartCard
            title="Order value, charged and paid"
            description={`Per ${by}, in Australian dollars`}
            legend={[
              { label: "Order value", color: SERIES_COLORS[0] },
              { label: "Charged", color: SERIES_COLORS[1] },
              { label: "Paid", color: SERIES_COLORS[2] },
            ]}
          >
            <TrendChart
              data={chartData}
              format="aud_cents"
              kind={by === "day" ? "area" : "bar"}
              series={[
                { key: "order_value_cents", label: "Order value", slot: 0 },
                { key: "charged_cents", label: "Charged", slot: 1 },
                { key: "paid_cents", label: "Paid", slot: 2 },
              ]}
            />
          </ChartCard>
        </div>
      ) : null}
      <DataTable
        noun="periods"
        searchPlaceholder={null}
        defaultSort={{ key: "period", dir: "desc" }}
        pageSize={by === "day" ? 31 : 12}
        columns={[
          { key: "period", header: by === "day" ? "Day" : by === "week" ? "Week" : "Month", sortable: true },
          { key: "link_clicks", header: "Links opened", align: "right", sortable: true, format: "count", summary: "sum" },
          { key: "orders", header: "Orders", align: "right", sortable: true, format: "count", summary: "sum" },
          { key: "reviews_ordered", header: "Reviews ordered", align: "right", sortable: true, format: "count", summary: "sum", hideBelow: "md" },
          { key: "order_value", header: "Order value", align: "right", sortable: true, format: "aud_cents", summary: "sum" },
          { key: "avg_order", header: "Avg order", align: "right", sortable: true, format: "aud_cents", hideBelow: "lg" },
          { key: "removed", header: "Removed", align: "right", sortable: true, format: "count", summary: "sum" },
          { key: "removed_value", header: "Removed value", align: "right", sortable: true, format: "aud_cents", summary: "sum", hideBelow: "lg" },
          { key: "offers", header: "Offers", align: "right", sortable: true, format: "count", summary: "sum", hideBelow: "md" },
          { key: "emails_sent", header: "Emails", align: "right", sortable: true, format: "count", summary: "sum", hidden: true },
          { key: "charged", header: "Charged", align: "right", sortable: true, format: "aud_cents", summary: "sum" },
          { key: "paid", header: "Paid", align: "right", sortable: true, format: "aud_cents", summary: "sum", hideBelow: "md" },
        ]}
        rows={tableRows}
        empty={
          <EmptyState
            icon={ChartColumnIcon}
            title="No figures yet"
            description="Figures appear once offers go out and people open their order pages."
          />
        }
      />
    </>
  );
}
