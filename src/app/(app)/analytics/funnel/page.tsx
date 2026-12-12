import {
  CalendarIcon,
  FilterIcon,
  FunnelIcon,
  HandshakeIcon,
  LayersIcon,
  ListChecksIcon,
  MessageSquareReplyIcon,
  RouteIcon,
  TrophyIcon,
  type LucideIcon,
} from "lucide-react";
import type { Metadata } from "next";
import { AnalyticsToolbar, OptionLinks } from "@/components/analytics/common";
import { RateIntervalChart } from "@/components/analytics/charts";
import { AccessDenied } from "@/components/common/access-denied";
import { ChartCard } from "@/components/common/charts";
import { DateTime } from "@/components/common/date-time";
import { SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader, SectionHeading } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { FUNNEL_METRIC_INFO, pct, rateText, rateWithInterval } from "@/lib/analytics/labels";
import { FUNNEL_METRICS, fetchFunnel, type Funnel, type FunnelMetric } from "@/lib/data/queries";
import { industryName, stateName } from "@/lib/discovery/reference";
import { isLowEvidence } from "@/lib/statistics/beta";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Conversion Funnels" };

const SEGMENTS = [
  { value: "none", label: "All businesses" },
  { value: "industry", label: "By industry" },
  { value: "state", label: "By state" },
] as const;
type Segment = (typeof SEGMENTS)[number]["value"];

/** The headline stages, each shown as a rate with its interval and sample size. */
const HEADLINE: { metric: FunnelMetric; icon: LucideIcon }[] = [
  { metric: "reply", icon: MessageSquareReplyIcon },
  { metric: "agreement", icon: HandshakeIcon },
  { metric: "dispute_success", icon: TrophyIcon },
  { metric: "end_to_end", icon: RouteIcon },
];

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const isoDate = (v: string | undefined) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
const n = (v: number) => v.toLocaleString("en-AU");
const resolved = (m: { successes: number; failures: number }) => m.successes + m.failures;

type Rates = { label: string; mean: number; low: number; high: number; n: number }[];

export default async function FunnelPage(props: PageProps<"/analytics/funnel">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "analytics.read")) return <AccessDenied permission="analytics.read" />;
  const [sp, client] = await Promise.all([props.searchParams, createClient()]);
  const segment: Segment = SEGMENTS.some((s) => s.value === first(sp.segment)) ? (first(sp.segment) as Segment) : "none";
  const metric: FunnelMetric = (FUNNEL_METRICS as readonly string[]).includes(first(sp.metric) ?? "") ? (first(sp.metric) as FunnelMetric) : "reply";
  const funnel = await fetchFunnel(client, org.organisation_id, {
    from: isoDate(first(sp.from)),
    to: isoDate(first(sp.to)),
    segment,
  });
  const query = (over: Record<string, string>) => {
    const q = new URLSearchParams({ from: funnel.from, to: funnel.to, segment, metric, ...over });
    return `/analytics/funnel?${q.toString()}`;
  };
  const chartRows: Rates = funnel.metrics.flatMap((m) => {
    const r = rateWithInterval(m.successes, resolved(m));
    return r ? [{ label: FUNNEL_METRIC_INFO[m.metric].label, mean: r.mean, low: r.interval.low, high: r.interval.high, n: resolved(m) }] : [];
  });
  const selected = funnel.metrics.find((m) => m.metric === metric);
  const segmentName = (key: string) => (segment === "industry" ? industryName(key) || key : stateName(key) || key);
  const segmentRows: Rates = (selected?.segments ?? []).flatMap((g) => {
    const r = rateWithInterval(g.successes, g.successes + g.failures);
    return r ? [{ label: segmentName(g.key), mean: r.mean, low: r.interval.low, high: r.interval.high, n: g.successes + g.failures }] : [];
  });
  const segmentNoun = segment === "industry" ? "industry" : "state";

  return (
    <>
      <PageHeader
        title="Conversion Funnels"
        description="Each stage is a separate conditional rate: of the units that reached the stage in the period, how many succeeded within its horizon. Units still inside their horizon are pending and excluded from the rate, never counted as failures."
        meta={
          <>
            <StatusBadge tone="neutral">
              {funnel.from} to {funnel.to}
            </StatusBadge>
            <span className="text-xs text-foreground-lighter">
              Calculated <DateTime value={funnel.as_of} />
            </span>
          </>
        }
      />

      <AnalyticsToolbar aside={<SyntheticBadge synthetic={funnel.is_synthetic} />}>
        <form className="flex flex-wrap items-end gap-2" action="/analytics/funnel" aria-label="Period">
          <div className="space-y-1.5">
            <Label htmlFor="funnel-from" className="gap-1.5 text-xs font-medium text-foreground-lighter">
              <CalendarIcon className="size-3.5" aria-hidden /> From
            </Label>
            <Input id="funnel-from" type="date" name="from" defaultValue={funnel.from} className="h-9 w-40" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="funnel-to" className="gap-1.5 text-xs font-medium text-foreground-lighter">
              <CalendarIcon className="size-3.5" aria-hidden /> To
            </Label>
            <Input id="funnel-to" type="date" name="to" defaultValue={funnel.to} className="h-9 w-40" />
          </div>
          <input type="hidden" name="segment" value={segment} />
          <input type="hidden" name="metric" value={metric} />
          <Button type="submit" variant="outline" className="h-9">
            <FilterIcon /> Apply
          </Button>
        </form>
      </AnalyticsToolbar>

      <StatCardGrid>
        {HEADLINE.map(({ metric: key, icon }) => (
          <HeadlineRate key={key} funnel={funnel} metric={key} icon={icon} />
        ))}
      </StatCardGrid>

      <ChartCard
        title="Stage conversion rates"
        description={`Rate per stage among resolved units, with 95% Wilson intervals (whiskers), by when each unit entered the stage (${funnel.from} to ${funnel.to}, company time zone).`}
        table={chartRows.length > 0 ? <RatesTable rows={chartRows} labelHeader="Stage" /> : undefined}
      >
        {chartRows.length > 0 ? (
          <RateIntervalChart rows={chartRows} />
        ) : (
          <EmptyState
            icon={FunnelIcon}
            title="No resolved units in this period"
            description="No stage has a success or failure yet. Widen the period, or wait for pending units to reach their horizon."
          />
        )}
      </ChartCard>

      <SectionCard
        title="Stage detail"
        icon={ListChecksIcon}
        description="Pending units are still inside the stage's horizon: they are left out of the rate rather than counted as failures."
      >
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
                    <span className="font-medium text-foreground">{FUNNEL_METRIC_INFO[m.metric].label}</span>
                    <div className="text-xs text-foreground-lighter">{FUNNEL_METRIC_INFO[m.metric].definition}</div>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{m.horizon_days} d</TableCell>
                  <TableCell className="text-right tabular-nums">{n(m.successes)}</TableCell>
                  <TableCell className="text-right tabular-nums">{n(m.failures)}</TableCell>
                  <TableCell className="text-right tabular-nums">{n(m.pending)}</TableCell>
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
      </SectionCard>

      <section className="space-y-3">
        <SectionHeading
          title="Segments"
          description="Raw rates per segment for one stage. Small segments are noisy: compare intervals, not point estimates. The Probability Models page shows the shrunk estimates used for scoring."
        />
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <OptionLinks label="Segment" options={SEGMENTS} current={segment} href={(v) => query({ segment: v })} />
          {segment !== "none" ? (
            <OptionLinks
              label="Stage"
              options={FUNNEL_METRICS.map((m) => ({ value: m, label: FUNNEL_METRIC_INFO[m].label }))}
              current={metric}
              href={(v) => query({ metric: v })}
            />
          ) : null}
        </div>
        {segment === "none" ? (
          <Card>
            <CardContent>
              <EmptyState
                icon={LayersIcon}
                title="Choose a segmentation"
                description="Compare industries or states for one stage of the funnel."
              />
            </CardContent>
          </Card>
        ) : !selected || selected.segments.length === 0 ? (
          <Card>
            <CardContent>
              <EmptyState
                icon={LayersIcon}
                title={`No ${segmentNoun} recorded`}
                description={`No units in this stage have a ${segment} recorded in the period.`}
              />
            </CardContent>
          </Card>
        ) : (
          <ChartCard
            title={`${FUNNEL_METRIC_INFO[metric].label} rate by ${segmentNoun}`}
            description={`${FUNNEL_METRIC_INFO[metric].definition}. Raw rates among resolved units, with 95% Wilson intervals; segments with no resolved units appear in the table only.`}
            table={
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
                      <TableCell className="text-right tabular-nums">{n(g.successes)}</TableCell>
                      <TableCell className="text-right tabular-nums">{n(g.failures)}</TableCell>
                      <TableCell className="text-right tabular-nums">{n(g.pending)}</TableCell>
                      <TableCell className="tabular-nums">{rateText(g.successes, g.successes + g.failures)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            }
          >
            {segmentRows.length > 0 ? (
              <RateIntervalChart rows={segmentRows} labelWidth={170} />
            ) : (
              <EmptyState
                icon={LayersIcon}
                title="No resolved units yet"
                description="Every unit in these segments is still pending. Switch to the table to see the counts."
              />
            )}
          </ChartCard>
        )}
      </section>
    </>
  );
}

function HeadlineRate({ funnel, metric, icon }: { funnel: Funnel; metric: FunnelMetric; icon: LucideIcon }) {
  const m = funnel.metrics.find((x) => x.metric === metric);
  const info = FUNNEL_METRIC_INFO[metric];
  const r = m ? rateWithInterval(m.successes, resolved(m)) : null;
  const low = m && r ? isLowEvidence(resolved(m), r.interval) : false;
  return (
    <StatCard
      label={`${info.label} rate`}
      value={r ? pct(r.mean) : "—"}
      icon={icon}
      tone={!r ? "default" : low ? "warning" : "brand"}
      hint={
        m && r ? (
          <>
            95% interval {pct(r.interval.low)}–{pct(r.interval.high)} · n = {n(resolved(m))}
            {low ? " · low evidence" : ""}
            {m.pending > 0 ? ` · ${n(m.pending)} pending` : ""}
          </>
        ) : (
          `No resolved units${m && m.pending > 0 ? ` · ${n(m.pending)} pending` : ""}`
        )
      }
    />
  );
}

function RatesTable({ rows, labelHeader }: { rows: Rates; labelHeader: string }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{labelHeader}</TableHead>
          <TableHead className="text-right">Rate</TableHead>
          <TableHead className="text-right">95% interval</TableHead>
          <TableHead className="text-right">Resolved units</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r) => (
          <TableRow key={r.label}>
            <TableCell>{r.label}</TableCell>
            <TableCell className="text-right tabular-nums">{pct(r.mean)}</TableCell>
            <TableCell className="text-right tabular-nums">
              {pct(r.low)}–{pct(r.high)}
            </TableCell>
            <TableCell className="text-right tabular-nums">{n(r.n)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
