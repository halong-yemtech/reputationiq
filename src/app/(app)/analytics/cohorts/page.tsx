import { CalendarCheckIcon, Grid3x3Icon, HourglassIcon, ListChecksIcon, TargetIcon, TimerIcon, UsersIcon } from "lucide-react";
import type { Metadata } from "next";
import { AnalyticsToolbar, OptionLinks } from "@/components/analytics/common";
import { RateIntervalChart } from "@/components/analytics/charts";
import { AccessDenied } from "@/components/common/access-denied";
import { BarList, ChartCard } from "@/components/common/charts";
import { SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { FUNNEL_METRIC_INFO, monthLabel, pct, rateText, rateWithInterval } from "@/lib/analytics/labels";
import { FUNNEL_METRICS, fetchCohorts, type FunnelMetric } from "@/lib/data/queries";
import { isLowEvidence } from "@/lib/statistics/beta";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Cohort Analysis" };

const PERIODS = [6, 12, 24] as const;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const n = (v: number) => v.toLocaleString("en-AU");

export default async function CohortsPage(props: PageProps<"/analytics/cohorts">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "analytics.read")) return <AccessDenied permission="analytics.read" />;
  const [sp, client] = await Promise.all([props.searchParams, createClient()]);
  const metric: FunnelMetric = (FUNNEL_METRICS as readonly string[]).includes(first(sp.metric) ?? "") ? (first(sp.metric) as FunnelMetric) : "reply";
  const requested = Number(first(sp.months));
  const months = (PERIODS as readonly number[]).includes(requested) ? requested : 12;
  const c = await fetchCohorts(client, org.organisation_id, metric, months);
  const href = (over: { metric?: string; months?: number }) =>
    `/analytics/cohorts?${new URLSearchParams({ metric: over.metric ?? metric, months: String(over.months ?? months) }).toString()}`;
  const info = FUNNEL_METRIC_INFO[metric];
  const mature = c.cohorts.filter((g) => g.mature);
  const chartRows = mature.flatMap((g) => {
    const r = rateWithInterval(g.successes_within_horizon, g.units);
    return r ? [{ label: monthLabel(g.cohort), mean: r.mean, low: r.interval.low, high: r.interval.high, n: g.units }] : [];
  });

  const totalUnits = c.cohorts.reduce((s, g) => s + g.units, 0);
  // Every mature cohort has had the full horizon, so their within-horizon counts can be pooled.
  const pooledUnits = mature.reduce((s, g) => s + g.units, 0);
  const pooledSuccesses = mature.reduce((s, g) => s + g.successes_within_horizon, 0);
  const pooled = rateWithInterval(pooledSuccesses, pooledUnits);
  const pooledLow = pooled ? isLowEvidence(pooledUnits, pooled.interval) : false;

  return (
    <>
      <PageHeader
        title="Cohort Analysis"
        description="Units grouped by the month they entered a stage. A cohort is compared on successes within the same horizon, so older cohorts do not look better just for having had more time. Cohorts are mature once every unit has had the full horizon."
      />
      <AnalyticsToolbar aside={<SyntheticBadge synthetic={c.is_synthetic} />}>
        <OptionLinks
          label="Stage"
          options={FUNNEL_METRICS.map((m) => ({ value: m, label: FUNNEL_METRIC_INFO[m].label }))}
          current={metric}
          href={(v) => href({ metric: v })}
        />
        <OptionLinks label="Period" options={PERIODS.map((m) => ({ value: m, label: `${m} months` }))} current={months} href={(v) => href({ months: v })} />
      </AnalyticsToolbar>

      <StatCardGrid>
        <StatCard label="Units entered" value={n(totalUnits)} icon={UsersIcon} tone="brand" hint={`${info.label} stage, last ${months} months`} />
        <StatCard
          label="Mature cohorts"
          value={`${n(mature.length)} of ${n(c.cohorts.length)}`}
          icon={CalendarCheckIcon}
          tone="info"
          hint={`${n(c.cohorts.length - mature.length)} still maturing`}
        />
        <StatCard
          label={`Within ${c.horizon_days} days, mature cohorts pooled`}
          value={pooled ? pct(pooled.mean) : "—"}
          icon={TargetIcon}
          tone={!pooled ? "default" : pooledLow ? "warning" : "brand"}
          hint={
            pooled
              ? `95% interval ${pct(pooled.interval.low)}–${pct(pooled.interval.high)} · n = ${n(pooledUnits)}${pooledLow ? " · low evidence" : ""}`
              : "No mature cohort yet"
          }
        />
        <StatCard
          label="Horizon"
          value={`${n(c.horizon_days)} days`}
          icon={TimerIcon}
          hint="A month becomes comparable this long after it ends"
        />
      </StatCardGrid>

      <div className="grid gap-4 xl:grid-cols-3">
        <ChartCard
          className="xl:col-span-2"
          title={`${info.label} by entry month`}
          description={`${info.definition}, within ${c.horizon_days} days of entering the stage. Mature cohorts only; whiskers show the 95% interval.`}
          table={
            chartRows.length > 0 ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Cohort</TableHead>
                    <TableHead className="text-right">Units</TableHead>
                    <TableHead className="text-right">Within {c.horizon_days} days</TableHead>
                    <TableHead className="text-right">95% interval</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {[...chartRows].reverse().map((r) => (
                    <TableRow key={r.label}>
                      <TableCell>{r.label}</TableCell>
                      <TableCell className="text-right tabular-nums">{n(r.n)}</TableCell>
                      <TableCell className="text-right tabular-nums">{pct(r.mean)}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {pct(r.low)}–{pct(r.high)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : undefined
          }
        >
          {chartRows.length > 0 ? (
            <RateIntervalChart rows={chartRows} labelWidth={90} />
          ) : (
            <EmptyState
              icon={HourglassIcon}
              title="No mature cohort yet"
              description={`A month becomes comparable ${c.horizon_days} days after it ends.`}
            />
          )}
        </ChartCard>
        <ChartCard
          title="Cohort size"
          description="Units that entered the stage each month"
          table={
            c.cohorts.length > 0 ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Cohort</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Units</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {[...c.cohorts].reverse().map((g) => (
                    <TableRow key={g.cohort}>
                      <TableCell>{monthLabel(g.cohort)}</TableCell>
                      <TableCell>{g.mature ? "Mature" : "Maturing"}</TableCell>
                      <TableCell className="text-right tabular-nums">{n(g.units)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : undefined
          }
        >
          <BarList
            items={[...c.cohorts].reverse().map((g) => ({ label: monthLabel(g.cohort), value: g.units, hint: g.mature ? undefined : "maturing" }))}
            empty="No units entered this stage in the period."
          />
        </ChartCard>
      </div>

      {c.cohorts.length === 0 ? (
        <Card>
          <CardContent>
            <EmptyState
              icon={Grid3x3Icon}
              title="No cohorts in this period"
              description="No units entered this stage in the period. Try a longer period or another stage."
            />
          </CardContent>
        </Card>
      ) : (
        <SectionCard
          title="All cohorts"
          icon={ListChecksIcon}
          description="Maturing cohorts are still inside the horizon: their counts so far are shown but not compared."
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Cohort</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Units</TableHead>
                <TableHead>Within {c.horizon_days} days (95% interval)</TableHead>
                <TableHead className="text-right">Succeeded (any time)</TableHead>
                <TableHead className="text-right">Failed</TableHead>
                <TableHead className="text-right">Pending</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {[...c.cohorts].reverse().map((g) => (
                <TableRow key={g.cohort}>
                  <TableCell className="font-medium text-foreground">{monthLabel(g.cohort)}</TableCell>
                  <TableCell>{g.mature ? <StatusBadge tone="ok">Mature</StatusBadge> : <StatusBadge tone="info">Maturing</StatusBadge>}</TableCell>
                  <TableCell className="text-right tabular-nums">{n(g.units)}</TableCell>
                  <TableCell className="tabular-nums">
                    {g.mature ? rateText(g.successes_within_horizon, g.units) : `${g.successes_within_horizon} so far (not comparable yet)`}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{n(g.successes)}</TableCell>
                  <TableCell className="text-right tabular-nums">{n(g.failures)}</TableCell>
                  <TableCell className="text-right tabular-nums">{n(g.pending)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </SectionCard>
      )}
    </>
  );
}
