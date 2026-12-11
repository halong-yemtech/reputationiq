import type { Metadata } from "next";
import { OptionLinks } from "@/components/analytics/common";
import { RateIntervalChart } from "@/components/analytics/charts";
import { AccessDenied } from "@/components/common/access-denied";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { FUNNEL_METRIC_INFO, rateText, rateWithInterval } from "@/lib/analytics/labels";
import { FUNNEL_METRICS, fetchFunnel, type FunnelMetric } from "@/lib/data/queries";
import { industryName, stateName } from "@/lib/discovery/reference";
import { isLowEvidence } from "@/lib/statistics/beta";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Conversion Funnels" };

const SEGMENTS = [
  { value: "none", label: "Whole organisation" },
  { value: "industry", label: "By industry" },
  { value: "state", label: "By state" },
] as const;
type Segment = (typeof SEGMENTS)[number]["value"];

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const isoDate = (v: string | undefined) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);

export default async function FunnelPage(props: PageProps<"/analytics/funnel">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "analytics.read")) return <AccessDenied permission="analytics.read" />;
  const sp = await props.searchParams;
  const segment: Segment = SEGMENTS.some((s) => s.value === first(sp.segment)) ? (first(sp.segment) as Segment) : "none";
  const metric: FunnelMetric = (FUNNEL_METRICS as readonly string[]).includes(first(sp.metric) ?? "") ? (first(sp.metric) as FunnelMetric) : "reply";
  const funnel = await fetchFunnel(await createClient(), org.organisation_id, {
    from: isoDate(first(sp.from)),
    to: isoDate(first(sp.to)),
    segment,
  });
  const query = (over: Record<string, string>) => {
    const q = new URLSearchParams({ from: funnel.from, to: funnel.to, segment, metric, ...over });
    return `/analytics/funnel?${q.toString()}`;
  };
  const resolved = (m: { successes: number; failures: number }) => m.successes + m.failures;
  const chartRows = funnel.metrics.flatMap((m) => {
    const r = rateWithInterval(m.successes, resolved(m));
    return r ? [{ label: FUNNEL_METRIC_INFO[m.metric].label, mean: r.mean, low: r.interval.low, high: r.interval.high, n: resolved(m) }] : [];
  });
  const selected = funnel.metrics.find((m) => m.metric === metric);
  const segmentName = (key: string) => (segment === "industry" ? industryName(key) || key : stateName(key) || key);

  return (
    <>
      <PageHeader
        title="Conversion Funnels"
        description="Each stage is a separate conditional rate: of the units that reached the stage in the period, how many succeeded within its horizon. Units still inside their horizon are pending and excluded from the rate, never counted as failures."
      />
      <form className="flex flex-wrap items-end gap-2" action="/analytics/funnel">
        <label className="space-y-1 text-xs text-foreground-lighter">
          <span>From</span>
          <Input type="date" name="from" defaultValue={funnel.from} className="w-40" />
        </label>
        <label className="space-y-1 text-xs text-foreground-lighter">
          <span>To</span>
          <Input type="date" name="to" defaultValue={funnel.to} className="w-40" />
        </label>
        <input type="hidden" name="segment" value={segment} />
        <input type="hidden" name="metric" value={metric} />
        <Button type="submit" variant="outline" size="sm">
          Apply
        </Button>
        <SyntheticBadge synthetic={funnel.is_synthetic} />
      </form>
      <Card>
        <CardHeader>
          <CardTitle>Stage conversion rates</CardTitle>
          <CardDescription>
            Rates with 95% Wilson intervals, by when each unit entered the stage ({funnel.from} to {funnel.to}, organisation time).
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {chartRows.length > 0 ? (
            <RateIntervalChart rows={chartRows} caption="Conversion rate per stage among resolved units; whiskers show the 95% interval" />
          ) : (
            <p className="text-sm text-foreground-light">No stage has resolved units in this period.</p>
          )}
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Stage</TableHead>
                <TableHead className="text-right">Horizon</TableHead>
                <TableHead className="text-right">Succeeded</TableHead>
                <TableHead className="text-right">Failed</TableHead>
                <TableHead className="text-right">Pending</TableHead>
                <TableHead>Rate (95% interval)</TableHead>
                <TableHead>Evidence</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {funnel.metrics.map((m) => {
                const r = rateWithInterval(m.successes, resolved(m));
                return (
                  <TableRow key={m.metric}>
                    <TableCell className="max-w-72 whitespace-normal">
                      {FUNNEL_METRIC_INFO[m.metric].label}
                      <div className="text-xs text-foreground-lighter">{FUNNEL_METRIC_INFO[m.metric].definition}</div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{m.horizon_days} d</TableCell>
                    <TableCell className="text-right tabular-nums">{m.successes}</TableCell>
                    <TableCell className="text-right tabular-nums">{m.failures}</TableCell>
                    <TableCell className="text-right tabular-nums">{m.pending}</TableCell>
                    <TableCell className="tabular-nums">{rateText(m.successes, resolved(m))}</TableCell>
                    <TableCell>
                      {!r ? (
                        <StatusBadge tone="neutral">No data</StatusBadge>
                      ) : isLowEvidence(resolved(m), r.interval) ? (
                        <StatusBadge tone="warning">Low evidence</StatusBadge>
                      ) : (
                        <StatusBadge tone="ok">Sufficient</StatusBadge>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Segments</CardTitle>
          <CardDescription>
            Raw rates per segment for one stage. Small segments are noisy: compare intervals, not point estimates. The
            Probability Models page shows the shrunk estimates used for scoring.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <OptionLinks label="Segment" options={SEGMENTS} current={segment} href={(v) => query({ segment: v })} />
          {segment !== "none" ? (
            <OptionLinks
              label="Stage"
              options={FUNNEL_METRICS.map((m) => ({ value: m, label: FUNNEL_METRIC_INFO[m].label }))}
              current={metric}
              href={(v) => query({ metric: v })}
            />
          ) : null}
          {segment === "none" ? (
            <p className="text-sm text-foreground-light">Choose a segmentation to compare industries or states.</p>
          ) : !selected || selected.segments.length === 0 ? (
            <p className="text-sm text-foreground-light">No units in this stage have a {segment} recorded in the period.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{segment === "industry" ? "Industry" : "State"}</TableHead>
                  <TableHead className="text-right">Succeeded</TableHead>
                  <TableHead className="text-right">Failed</TableHead>
                  <TableHead className="text-right">Pending</TableHead>
                  <TableHead>Rate (95% interval)</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {selected.segments.map((g) => (
                  <TableRow key={g.key}>
                    <TableCell>{segmentName(g.key)}</TableCell>
                    <TableCell className="text-right tabular-nums">{g.successes}</TableCell>
                    <TableCell className="text-right tabular-nums">{g.failures}</TableCell>
                    <TableCell className="text-right tabular-nums">{g.pending}</TableCell>
                    <TableCell className="tabular-nums">{rateText(g.successes, g.successes + g.failures)}</TableCell>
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
