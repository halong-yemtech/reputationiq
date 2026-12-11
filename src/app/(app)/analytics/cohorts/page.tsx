import type { Metadata } from "next";
import { OptionLinks } from "@/components/analytics/common";
import { RateIntervalChart } from "@/components/analytics/charts";
import { AccessDenied } from "@/components/common/access-denied";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { FUNNEL_METRIC_INFO, monthLabel, rateText, rateWithInterval } from "@/lib/analytics/labels";
import { FUNNEL_METRICS, fetchCohorts, type FunnelMetric } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Cohort Analysis" };

const PERIODS = [6, 12, 24] as const;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function CohortsPage(props: PageProps<"/analytics/cohorts">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "analytics.read")) return <AccessDenied permission="analytics.read" />;
  const sp = await props.searchParams;
  const metric: FunnelMetric = (FUNNEL_METRICS as readonly string[]).includes(first(sp.metric) ?? "") ? (first(sp.metric) as FunnelMetric) : "reply";
  const requested = Number(first(sp.months));
  const months = (PERIODS as readonly number[]).includes(requested) ? requested : 12;
  const c = await fetchCohorts(await createClient(), org.organisation_id, metric, months);
  const href = (over: { metric?: string; months?: number }) =>
    `/analytics/cohorts?${new URLSearchParams({ metric: over.metric ?? metric, months: String(over.months ?? months) }).toString()}`;
  const mature = c.cohorts.filter((g) => g.mature);
  const chartRows = mature.flatMap((g) => {
    const r = rateWithInterval(g.successes_within_horizon, g.units);
    return r ? [{ label: monthLabel(g.cohort), mean: r.mean, low: r.interval.low, high: r.interval.high, n: g.units }] : [];
  });

  return (
    <>
      <PageHeader
        title="Cohort Analysis"
        description="Units grouped by the month they entered a stage. A cohort is compared on successes within the same horizon, so older cohorts do not look better just for having had more time. Cohorts are mature once every unit has had the full horizon."
      />
      <div className="flex flex-wrap items-center gap-4">
        <OptionLinks
          label="Stage"
          options={FUNNEL_METRICS.map((m) => ({ value: m, label: FUNNEL_METRIC_INFO[m].label }))}
          current={metric}
          href={(v) => href({ metric: v })}
        />
        <OptionLinks label="Period" options={PERIODS.map((m) => ({ value: m, label: `${m} months` }))} current={months} href={(v) => href({ months: v })} />
        <SyntheticBadge synthetic={c.is_synthetic} />
      </div>
      <Card>
        <CardHeader>
          <CardTitle>{FUNNEL_METRIC_INFO[metric].label} by entry month</CardTitle>
          <CardDescription>
            {FUNNEL_METRIC_INFO[metric].definition}, within {c.horizon_days} days of entering the stage.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {chartRows.length > 0 ? (
            <RateIntervalChart rows={chartRows} caption={`Success within ${c.horizon_days} days, mature cohorts only; whiskers show the 95% interval`} />
          ) : (
            <p className="text-sm text-foreground-light">
              No mature cohort yet: a month becomes comparable {c.horizon_days} days after it ends.
            </p>
          )}
          {c.cohorts.length === 0 ? (
            <p className="text-sm text-foreground-light">No units entered this stage in the period.</p>
          ) : (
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
                    <TableCell>{monthLabel(g.cohort)}</TableCell>
                    <TableCell>{g.mature ? <StatusBadge tone="ok">Mature</StatusBadge> : <StatusBadge tone="info">Maturing</StatusBadge>}</TableCell>
                    <TableCell className="text-right tabular-nums">{g.units}</TableCell>
                    <TableCell className="tabular-nums">
                      {g.mature ? rateText(g.successes_within_horizon, g.units) : `${g.successes_within_horizon} so far (not comparable yet)`}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{g.successes}</TableCell>
                    <TableCell className="text-right tabular-nums">{g.failures}</TableCell>
                    <TableCell className="text-right tabular-nums">{g.pending}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </>
  );
}
