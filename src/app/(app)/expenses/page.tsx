import { CalendarDaysIcon, CreditCardIcon, FlaskConicalIcon, PlugZapIcon, ReceiptIcon, TagsIcon } from "lucide-react";
import type { Metadata } from "next";
import { AccessDenied } from "@/components/common/access-denied";
import { ChartCard } from "@/components/common/charts";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { SegmentedLinks } from "@/components/common/segmented-links";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge } from "@/components/common/status-badge";
import { MoneyBarList } from "@/components/finance/breakdown";
import { MoneyColumnsChart } from "@/components/finance/charts";
import { formatIsoDate } from "@/components/finance/format";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchExpenses, type Expenses } from "@/lib/data/queries";
import { formatAudMicros } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Expenses" };

const PERIODS = [7, 30, 90] as const;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const n = (v: number) => v.toLocaleString("en-AU");
const DAY_MS = 86_400_000;

/** Every day from the first to the last recorded day, so quiet days show as zero rather than vanishing from the chart. */
function dailySeries(byDay: Expenses["by_day"]): { period: string; amount: number }[] {
  if (byDay.length === 0) return [];
  const amounts = new Map(byDay.map((d) => [d.day.slice(0, 10), d.amount_micros]));
  const days = [...amounts.keys()].sort();
  const start = Date.parse(`${days[0]}T00:00:00Z`);
  const end = Date.parse(`${days[days.length - 1]}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return byDay.map((d) => ({ period: d.day, amount: d.amount_micros }));
  const out: { period: string; amount: number }[] = [];
  for (let t = start; t <= end && out.length <= 366; t += DAY_MS) {
    const day = new Date(t).toISOString().slice(0, 10);
    out.push({ period: day, amount: amounts.get(day) ?? 0 });
  }
  return out;
}

export default async function ExpensesPage(props: PageProps<"/expenses">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "costs.read")) return <AccessDenied permission="costs.read" />;
  const requested = Number(first((await props.searchParams).days));
  const days = (PERIODS as readonly number[]).includes(requested) ? requested : 30;
  const e = await fetchExpenses(await createClient(), org.organisation_id, days);

  // Integer micro-dollars throughout.
  const real = e.total_micros - e.synthetic_micros;
  const events = e.by_category.reduce((s, c) => s + c.events, 0);
  const dailyAverage = Math.round(e.total_micros / Math.max(1, e.days));
  const series = dailySeries(e.by_day);
  const topCategory = [...e.by_category].sort((a, b) => b.amount_micros - a.amount_micros)[0];

  return (
    <>
      <PageHeader
        title="Expenses"
        description="Operational costs recorded by the system (provider calls, AI usage, email). Costs are measured from each call, in AUD micro-dollars; simulated calls are recorded and labelled, not charged."
        actions={
          <SegmentedLinks
            label="Period"
            value={String(days)}
            options={PERIODS.map((p) => ({ value: String(p), label: `${p} days`, href: p === 30 ? "/expenses" : `/expenses?days=${p}` }))}
          />
        }
      />
      <StatCardGrid>
        <StatCard
          label={`Total, last ${e.days} days`}
          value={formatAudMicros(e.total_micros)}
          icon={CreditCardIcon}
          tone="brand"
          hint={`${n(events)} recorded event${events === 1 ? "" : "s"}`}
        />
        <StatCard label="Real costs" value={formatAudMicros(real)} icon={ReceiptIcon} hint="Excluding simulated calls" />
        <StatCard
          label="Of which simulated"
          value={formatAudMicros(e.synthetic_micros)}
          icon={FlaskConicalIcon}
          tone="info"
          hint="Recorded and labelled, not charged"
        />
        <StatCard
          label="Daily average"
          value={formatAudMicros(dailyAverage)}
          icon={CalendarDaysIcon}
          hint={topCategory ? `Largest: ${topCategory.name}` : "No costs in this period"}
        />
      </StatCardGrid>

      <ChartCard
        title="By day"
        description={`Each bar is one day's recorded cost, last ${e.days} days`}
        table={
          series.length > 0 ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Day</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {[...series].reverse().map((d) => (
                  <TableRow key={d.period}>
                    <TableCell className="tabular-nums">{formatIsoDate(d.period)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatAudMicros(d.amount)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : undefined
        }
      >
        {series.length === 0 ? (
          <EmptyState icon={CalendarDaysIcon} title="No costs recorded in this period" className="py-10" />
        ) : (
          <MoneyColumnsChart data={series} series={[{ key: "amount", label: "Recorded cost", slot: 0 }]} unit="aud_micros" period="day" />
        )}
      </ChartCard>

      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard
          title="By category"
          description="What the money was spent on"
          table={
            e.by_category.length > 0 ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Category</TableHead>
                    <TableHead className="text-right">Events</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {e.by_category.map((c) => (
                    <TableRow key={`${c.category_key}-${c.synthetic}`}>
                      <TableCell>
                        <span className="inline-flex flex-wrap items-center gap-2">
                          {c.name}
                          {c.synthetic ? <StatusBadge tone="info">Simulated</StatusBadge> : null}
                        </span>
                        {c.estimated_micros !== null && c.estimated_micros !== c.amount_micros ? (
                          <div className="text-xs text-foreground-lighter">Estimated {formatAudMicros(c.estimated_micros)}</div>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{n(c.events)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatAudMicros(c.amount_micros)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : undefined
          }
        >
          {e.by_category.length === 0 ? (
            <EmptyState icon={TagsIcon} title="No costs recorded in this period" className="py-10" />
          ) : (
            <MoneyBarList
              unit="aud_micros"
              slot={0}
              items={e.by_category.map((c) => ({
                key: `${c.category_key}-${c.synthetic}`,
                label: (
                  <>
                    <span className="truncate">{c.name}</span>
                    {c.synthetic ? <StatusBadge tone="info">Simulated</StatusBadge> : null}
                  </>
                ),
                value: c.amount_micros,
                hint:
                  c.estimated_micros !== null && c.estimated_micros !== c.amount_micros
                    ? `${n(c.events)} events · estimated ${formatAudMicros(c.estimated_micros)}`
                    : `${n(c.events)} event${c.events === 1 ? "" : "s"}`,
              }))}
            />
          )}
        </ChartCard>

        <ChartCard
          title="By provider"
          description="Licensed data providers called in this period"
          table={
            e.by_provider.length > 0 ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Provider</TableHead>
                    <TableHead className="text-right">Events</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {e.by_provider.map((p) => (
                    <TableRow key={p.provider_key}>
                      <TableCell>{p.provider_key}</TableCell>
                      <TableCell className="text-right tabular-nums">{n(p.events)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatAudMicros(p.amount_micros)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : undefined
          }
        >
          {e.by_provider.length === 0 ? (
            <EmptyState icon={PlugZapIcon} title="No provider costs in this period" className="py-10" />
          ) : (
            <MoneyBarList
              unit="aud_micros"
              slot={1}
              items={e.by_provider.map((p) => ({
                key: p.provider_key,
                label: <span className="truncate font-mono text-xs">{p.provider_key}</span>,
                value: p.amount_micros,
                hint: `${n(p.events)} call${p.events === 1 ? "" : "s"}`,
              }))}
            />
          )}
        </ChartCard>
      </div>
    </>
  );
}
