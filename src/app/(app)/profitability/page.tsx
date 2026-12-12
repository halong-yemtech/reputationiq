import { CalendarRangeIcon, CreditCardIcon, LandmarkIcon, ReceiptTextIcon, TrendingDownIcon, TrendingUpIcon } from "lucide-react";
import type { Metadata } from "next";
import { AccessDenied } from "@/components/common/access-denied";
import { ChartCard, Sparkline } from "@/components/common/charts";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader, SectionHeading } from "@/components/common/page-header";
import { SegmentedLinks } from "@/components/common/segmented-links";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { MoneyBarList } from "@/components/finance/breakdown";
import { MoneyColumnsChart } from "@/components/finance/charts";
import { formatMonth } from "@/components/finance/format";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SERIES_COLORS } from "@/lib/chart-colors";
import { fetchProfitability } from "@/lib/data/queries";
import { formatAudCents, formatAudMicros } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { cn } from "@/lib/utils";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Profitability" };

const PERIODS = [6, 12, 24] as const;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
/** Micro-dollars to cents, rounded half up: costs and revenue compared in one unit (display only). */
const microsToCents = (m: number) => Math.round(m / 10_000);

export default async function ProfitabilityPage(props: PageProps<"/profitability">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "analytics.read")) return <AccessDenied permission="analytics.read" />;
  const requested = Number(first((await props.searchParams).months));
  const months = (PERIODS as readonly number[]).includes(requested) ? requested : 12;
  const p = await fetchProfitability(await createClient(), org.organisation_id, months);
  const total = p.months.reduce(
    (t, m) => ({
      invoiced: t.invoiced + m.invoiced_ex_gst_cents,
      collected: t.collected + m.collected_ex_gst_cents,
      gst: t.gst + m.gst_cents,
      costs: t.costs + m.costs_micros,
      acquisition: t.acquisition + m.acquisition_micros,
      ai: t.ai + m.ai_micros,
      labour: t.labour + m.labour_micros,
    }),
    { invoiced: 0, collected: 0, gst: 0, costs: 0, acquisition: 0, ai: 0, labour: 0 },
  );
  const contribution = total.collected - microsToCents(total.costs);
  const otherCosts = Math.max(0, total.costs - total.acquisition - total.ai - total.labour);
  const costMix = [
    { label: "Acquisition", micros: total.acquisition },
    { label: "AI", micros: total.ai },
    { label: "Staff time", micros: total.labour },
    { label: "Other", micros: otherCosts },
  ].filter((c) => c.micros > 0);
  const chartData = p.months.map((m) => ({ period: m.month, collected: m.collected_ex_gst_cents, costs: microsToCents(m.costs_micros) }));
  const hasActivity = p.months.some((m) => m.invoiced_ex_gst_cents !== 0 || m.collected_ex_gst_cents !== 0 || m.costs_micros !== 0);
  const collectedShare = total.invoiced > 0 ? Math.round((total.collected / total.invoiced) * 100) : null;

  const monthRows: DataRow[] = p.months.map((m) => {
    const c = m.collected_ex_gst_cents - microsToCents(m.costs_micros);
    return {
      id: m.month,
      search: `${formatMonth(m.month)} ${m.month}`,
      sort: {
        month: m.month,
        invoiced: m.invoiced_ex_gst_cents,
        gst: m.gst_cents,
        collected: m.collected_ex_gst_cents,
        acquisition: m.acquisition_micros,
        ai: m.ai_micros,
        labour: m.labour_micros,
        costs: m.costs_micros,
        contribution: c,
      },
      export: { month: m.month.slice(0, 7) },
      cells: {
        month: formatMonth(m.month),
        invoiced: <span className="tabular-nums">{formatAudCents(m.invoiced_ex_gst_cents)}</span>,
        gst: <span className="tabular-nums">{formatAudCents(m.gst_cents)}</span>,
        collected: <span className="tabular-nums">{formatAudCents(m.collected_ex_gst_cents)}</span>,
        acquisition: <span className="tabular-nums">{formatAudMicros(m.acquisition_micros)}</span>,
        ai: <span className="tabular-nums">{formatAudMicros(m.ai_micros)}</span>,
        labour: <span className="tabular-nums">{formatAudMicros(m.labour_micros)}</span>,
        costs: <span className="tabular-nums">{formatAudMicros(m.costs_micros)}</span>,
        contribution: <span className={cn("font-medium tabular-nums", c < 0 && "text-destructive")}>{formatAudCents(c)}</span>,
      },
    };
  });

  return (
    <>
      <PageHeader
        title="Profitability"
        description="Revenue is recognised ex GST when invoiced; cash when a bank transfer is matched. Costs are the operational costs the system measured (provider calls, AI, email and recorded staff time). GST collected is a liability, not income."
        actions={
          <SegmentedLinks
            label="Period"
            value={String(months)}
            options={PERIODS.map((m) => ({ value: String(m), label: `${m} months`, href: m === 12 ? "/profitability" : `/profitability?months=${m}` }))}
          />
        }
      >
        <StatCardGrid>
          <StatCard
            label="Invoiced (ex GST)"
            value={formatAudCents(total.invoiced)}
            icon={ReceiptTextIcon}
            tone="brand"
            hint={`GST ${formatAudCents(total.gst)}, held as a liability`}
            chart={<Sparkline values={p.months.map((m) => m.invoiced_ex_gst_cents)} slot={2} />}
          />
          <StatCard
            label="Collected (ex GST)"
            value={formatAudCents(total.collected)}
            icon={LandmarkIcon}
            tone="info"
            hint={collectedShare === null ? "Nothing invoiced in this period" : `${collectedShare}% of the amount invoiced`}
            chart={<Sparkline values={p.months.map((m) => m.collected_ex_gst_cents)} slot={0} />}
          />
          <StatCard
            label="Measured costs"
            value={formatAudMicros(total.costs)}
            icon={CreditCardIcon}
            hint="Provider calls, AI, email and staff time"
            chart={<Sparkline values={p.months.map((m) => m.costs_micros)} slot={1} />}
          />
          <StatCard
            label="Cash contribution"
            value={<span className={cn(contribution < 0 && "text-destructive")}>{formatAudCents(contribution)}</span>}
            icon={contribution < 0 ? TrendingDownIcon : TrendingUpIcon}
            tone={contribution < 0 ? "critical" : "brand"}
            hint={contribution < 0 ? "Loss: collected ex GST − measured costs" : "Collected ex GST − measured costs"}
          />
        </StatCardGrid>
      </PageHeader>

      <div className="grid gap-4 xl:grid-cols-3">
        <ChartCard
          className="xl:col-span-2"
          title="Collected cash and costs by month"
          description={`Ex GST, AUD, last ${months} months. Costs are converted to cents for comparison; months without activity show zero.`}
          legend={[
            { label: "Collected ex GST", color: SERIES_COLORS[0] },
            { label: "Measured costs", color: SERIES_COLORS[1] },
          ]}
          table={
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Month</TableHead>
                  <TableHead className="text-right">Collected ex GST</TableHead>
                  <TableHead className="text-right">Costs</TableHead>
                  <TableHead className="text-right">Contribution</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {[...p.months].reverse().map((m) => {
                  const c = m.collected_ex_gst_cents - microsToCents(m.costs_micros);
                  return (
                    <TableRow key={m.month}>
                      <TableCell>{formatMonth(m.month)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatAudCents(m.collected_ex_gst_cents)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatAudMicros(m.costs_micros)}</TableCell>
                      <TableCell className={cn("text-right tabular-nums", c < 0 && "text-destructive")}>{formatAudCents(c)}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          }
        >
          {hasActivity ? (
            <MoneyColumnsChart
              data={chartData}
              series={[
                { key: "collected", label: "Collected ex GST", slot: 0 },
                { key: "costs", label: "Measured costs", slot: 1 },
              ]}
              unit="aud_cents"
              period="month"
            />
          ) : (
            <EmptyState icon={CalendarRangeIcon} title="No activity in this period" description="Invoices, payments and measured costs appear here by month." className="py-10" />
          )}
        </ChartCard>
        <ChartCard title="Cost mix" description={`Measured costs by kind, last ${months} months`}>
          {costMix.length === 0 ? (
            <EmptyState icon={CreditCardIcon} title="No measured costs in this period" className="py-10" />
          ) : (
            <MoneyBarList
              unit="aud_micros"
              slot={1}
              items={costMix.map((c) => ({ key: c.label, label: c.label, value: c.micros }))}
            />
          )}
        </ChartCard>
      </div>

      <section className="space-y-3">
        <SectionHeading title="By month" description="Revenue ex GST, GST and each measured cost, newest month first." />
        <DataTable
          noun="months"
          searchPlaceholder="Month"
          columns={[
            { key: "month", header: "Month", format: "date" },
            { key: "invoiced", header: "Invoiced ex GST", align: "right", format: "aud_cents", summary: "sum" },
            { key: "gst", header: "GST", align: "right", format: "aud_cents", summary: "sum" },
            { key: "collected", header: "Collected ex GST", align: "right", format: "aud_cents", summary: "sum" },
            { key: "acquisition", header: "Acquisition", align: "right", format: "aud_micros", summary: "sum" },
            { key: "ai", header: "AI", align: "right", format: "aud_micros", summary: "sum" },
            { key: "labour", header: "Staff time", align: "right", format: "aud_micros", summary: "sum" },
            { key: "costs", header: "All costs", align: "right", format: "aud_micros", summary: "sum" },
            { key: "contribution", header: "Contribution", align: "right", format: "aud_cents", summary: "sum" },
          ]}
          rows={monthRows}
          defaultSort={{ key: "month", dir: "desc" }}
          empty={<EmptyState icon={CalendarRangeIcon} title="No months in this period" className="py-10" />}
        />
      </section>
    </>
  );
}
