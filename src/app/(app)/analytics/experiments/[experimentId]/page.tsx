import {
  CalendarClockIcon,
  CircleStopIcon,
  ClipboardListIcon,
  HistoryIcon,
  HourglassIcon,
  LockIcon,
  ScaleIcon,
  SendIcon,
  ShieldAlertIcon,
  SigmaIcon,
  SplitIcon,
  TargetIcon,
  TrendingUpIcon,
  TriangleAlertIcon,
  UsersIcon,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { RateIntervalChart } from "@/components/analytics/charts";
import { EstimateNotice } from "@/components/analytics/common";
import { ExperimentActions } from "@/components/analytics/experiment-controls";
import { AccessDenied } from "@/components/common/access-denied";
import { ChartCard } from "@/components/common/charts";
import { DateTime } from "@/components/common/date-time";
import { BackLink, DetailGrid, DetailItem, SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { LiveRefresh } from "@/components/common/live-refresh";
import { PageHeader } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { humanise, StatusBadge, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EXPERIMENT_METRIC_LABELS, pct, rateText, rateWithInterval } from "@/lib/analytics/labels";
import { fetchExperimentResults, type ExperimentMetric } from "@/lib/data/queries";
import { compareArms, sampleRatioMismatch } from "@/lib/statistics/abtest";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Experiment" };

const DAY_MS = 86_400_000;
const n = (v: number) => v.toLocaleString("en-AU");
const signedPct = (v: number | null) => (v === null ? "—" : `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(1)} pts`);
const signedPercent = (v: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(0)}%`;
const pText = (p: number | null) => (p === null ? "—" : p < 0.001 ? "< 0.001" : p.toFixed(3));

export default async function ExperimentPage(props: PageProps<"/analytics/experiments/[experimentId]">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "analytics.read")) return <AccessDenied permission="analytics.read" />;
  const { experimentId } = await props.params;
  const r = await fetchExperimentResults(await createClient(), experimentId);
  if (!r) notFound();
  const e = r.experiment;
  const now = Date.parse(r.as_of);
  const elapsedDays = e.started_at ? Math.floor(((e.ended_at ? Date.parse(e.ended_at) : now) - Date.parse(e.started_at)) / DAY_MS) : 0;
  const sampleReached = r.arms.every((a) => a.assigned >= e.sample_size_per_arm);
  const durationReached = elapsedDays >= e.min_duration_days;
  // No peeking (§8.5): inference is shown only once the planned sample and duration are both reached.
  const judged = (e.status === "running" || e.status === "completed") && sampleReached && durationReached;
  const metric = e.primary_metric;
  const comparison = compareArms(r.arms.map((a) => ({ key: a.key, n: a.exposed, x: a[metric] })), { adjust: "holm" });
  const srm = sampleRatioMismatch(
    r.arms.map((a) => a.assigned),
    r.arms.map((a) => a.weight),
  );
  const srmBroken = srm !== null && srm.pValue < 0.001;
  const secondary = e.secondary_metrics.filter((m): m is ExperimentMetric => m !== metric);
  const label = (key: string) => r.arms.find((a) => a.key === key)?.label ?? key;

  const planShare = (assigned: number) => Math.min(100, Math.round((assigned / e.sample_size_per_arm) * 100));
  const lowestShare = r.arms.length > 0 ? Math.min(...r.arms.map((a) => planShare(a.assigned))) : 0;
  const totalAssigned = r.arms.reduce((s, a) => s + a.assigned, 0);
  const totalExposed = r.arms.reduce((s, a) => s + a.exposed, 0);
  const endedEarly = e.status === "stopped" || e.status === "cancelled";
  const chartRows = judged
    ? r.arms.flatMap((a) => {
        const rate = rateWithInterval(a[metric], a.exposed);
        return rate ? [{ label: `${a.key}: ${a.label}`, mean: rate.mean, low: rate.interval.low, high: rate.interval.high, n: a.exposed }] : [];
      })
    : [];

  return (
    <>
      <LiveRefresh organisationId={org.organisation_id} entityTypes={["experiment", "email_message"]} active={e.status === "running"} intervalMs={60_000} />
      <BackLink href="/analytics/experiments">Back to A/B Testing</BackLink>
      <PageHeader
        title={e.name}
        description={
          <>
            {r.campaign_name ? (
              <>
                First email of{" "}
                <Link href={`/email/campaigns/${e.campaign_id}`} className="text-brand-link hover:underline">
                  {r.campaign_name}
                </Link>
                .{" "}
              </>
            ) : null}
            {e.hypothesis}
          </>
        }
        meta={
          <>
            <StatusBadge tone={toneForStatus(e.status)}>{humanise(e.status)}</StatusBadge>
            <SyntheticBadge synthetic={e.is_synthetic} />
            {e.started_at ? (
              <span className="text-xs text-foreground-lighter">
                Started <DateTime value={e.started_at} />
              </span>
            ) : null}
            {e.ended_at ? (
              <span className="text-xs text-foreground-lighter">
                · Ended <DateTime value={e.ended_at} />
              </span>
            ) : null}
            {e.status_reason ? <span className="text-xs text-foreground-lighter">· {e.status_reason}</span> : null}
          </>
        }
        actions={
          can(org, "experiments.manage") ? (
            <ExperimentActions experimentId={e.id} status={e.status} canComplete={sampleReached && durationReached} />
          ) : null
        }
      />

      <StatCardGrid>
        <StatCard
          label="Duration"
          value={e.started_at ? `Day ${n(elapsedDays)}` : "Not started"}
          icon={CalendarClockIcon}
          tone={e.started_at && durationReached ? "brand" : "default"}
          hint={`Minimum ${e.min_duration_days} days${e.started_at ? (durationReached ? ": reached" : ": not reached yet") : ""}`}
        />
        <StatCard
          label="Sample collected"
          value={`${lowestShare}%`}
          icon={UsersIcon}
          tone={sampleReached ? "brand" : "default"}
          hint={`Smallest arm · ${n(totalAssigned)} assigned of ${n(e.sample_size_per_arm * r.arms.length)} planned`}
        />
        <StatCard label="Exposed" value={n(totalExposed)} icon={SendIcon} hint="Prospects whose first email was sent" />
        <StatCard
          label="Result"
          value={srmBroken ? "Untrusted" : judged ? "Ready" : endedEarly ? "Inconclusive" : "Withheld"}
          icon={srmBroken ? TriangleAlertIcon : judged ? ScaleIcon : LockIcon}
          tone={srmBroken ? "critical" : judged ? "info" : "default"}
          hint={
            srmBroken
              ? "Sample ratio mismatch"
              : judged
                ? "Planned sample and duration reached"
                : endedEarly
                  ? "Ended before its planned sample"
                  : "Until the planned sample and duration are reached"
          }
        />
      </StatCardGrid>

      <SectionCard title="Registration" icon={ClipboardListIcon} description="Fixed before the start and locked while it runs.">
        <DetailGrid>
          <DetailItem label="Primary metric" icon={TargetIcon}>
            {EXPERIMENT_METRIC_LABELS[metric]} among delivered first emails
          </DetailItem>
          <DetailItem label="Effect to detect" icon={TrendingUpIcon}>
            <span className="tabular-nums">
              {pct(e.baseline_rate)} → {pct(e.baseline_rate + e.minimum_detectable_effect)}
            </span>
          </DetailItem>
          <DetailItem label="α, power (two-sided)" icon={SigmaIcon}>
            <span className="tabular-nums">
              {e.alpha}, {e.power}
            </span>
          </DetailItem>
          <DetailItem label="Planned sample" icon={UsersIcon}>
            {n(e.sample_size_per_arm)} per arm
          </DetailItem>
          <DetailItem label="Minimum duration" icon={CalendarClockIcon}>
            {e.min_duration_days} days{e.started_at ? ` (day ${elapsedDays})` : ""}
          </DetailItem>
          <DetailItem label="Earlier tests of this metric" icon={HistoryIcon}>
            {r.prior_tests_same_metric}
            {r.prior_tests_same_metric > 0
              ? ` (at α ${e.alpha}, about ${(r.prior_tests_same_metric * e.alpha).toFixed(1)} false positives expected among them)`
              : ""}
          </DetailItem>
        </DetailGrid>
      </SectionCard>

      {srmBroken ? (
        <Alert variant="destructive">
          <TriangleAlertIcon />
          <AlertTitle>Sample ratio mismatch</AlertTitle>
          <AlertDescription>
            Assignments differ from the planned weights (χ² p {pText(srm.pValue)}). Assignment may be broken; do not act on these results
            until it is explained.
          </AlertDescription>
        </Alert>
      ) : null}

      <SectionCard
        title="Arms"
        icon={SplitIcon}
        description="Assigned when the first email is queued; exposed once it is sent. Rates are among exposed prospects, with 95% Wilson intervals."
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Arm</TableHead>
              <TableHead className="text-right">Weight</TableHead>
              <TableHead>Assigned</TableHead>
              <TableHead className="text-right">Exposed</TableHead>
              <TableHead>{EXPERIMENT_METRIC_LABELS[metric]} rate</TableHead>
              {secondary.map((m) => (
                <TableHead key={m}>{EXPERIMENT_METRIC_LABELS[m]} (secondary)</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {r.arms.map((a, i) => {
              const share = planShare(a.assigned);
              return (
                <TableRow key={a.key}>
                  <TableCell>
                    <span className="font-medium text-foreground">
                      {a.key}: {a.label}
                    </span>
                    {i === 0 ? <div className="text-xs text-foreground-lighter">Control</div> : null}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{a.weight}</TableCell>
                  <TableCell className="min-w-40">
                    <div className="flex items-baseline justify-between gap-3 tabular-nums">
                      <span>{n(a.assigned)}</span>
                      <span className="text-xs text-foreground-lighter">{share}% of plan</span>
                    </div>
                    <div
                      role="progressbar"
                      aria-label={`Arm ${a.key} sample collected`}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={share}
                      className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-200"
                    >
                      <div className="h-full rounded-full bg-brand" style={{ width: `${share}%` }} />
                    </div>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{n(a.exposed)}</TableCell>
                  <TableCell className="tabular-nums">{rateText(a[metric], a.exposed)}</TableCell>
                  {secondary.map((m) => (
                    <TableCell key={m} className="tabular-nums">
                      {rateText(a[m], a.exposed)}
                    </TableCell>
                  ))}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </SectionCard>

      {judged && chartRows.length > 0 ? (
        <ChartCard
          title={`${EXPERIMENT_METRIC_LABELS[metric]} rate by arm`}
          description="Among exposed prospects; whiskers show the 95% Wilson interval. Overlapping intervals are not a verdict: read the result below."
          table={
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Arm</TableHead>
                  <TableHead className="text-right">Exposed</TableHead>
                  <TableHead className="text-right">{EXPERIMENT_METRIC_LABELS[metric]}</TableHead>
                  <TableHead>Rate (95% interval)</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {r.arms.map((a) => (
                  <TableRow key={a.key}>
                    <TableCell>
                      {a.key}: {a.label}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{n(a.exposed)}</TableCell>
                    <TableCell className="text-right tabular-nums">{n(a[metric])}</TableCell>
                    <TableCell className="tabular-nums">{rateText(a[metric], a.exposed)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          }
        >
          <RateIntervalChart rows={chartRows} />
        </ChartCard>
      ) : null}

      <SectionCard
        title="Result"
        icon={ScaleIcon}
        description="Each variant against the control on the primary metric: difference with a Newcombe interval, two-sided test (Fisher exact when counts are small) with Holm adjustment across variants, and the Bayesian probability of being better."
        contentClassName="space-y-4"
      >
        {!judged ? (
          <EmptyState
            icon={endedEarly ? CircleStopIcon : HourglassIcon}
            title={endedEarly ? "Inconclusive by design" : "Not judged yet"}
            description={
              endedEarly
                ? "This experiment ended before its planned sample, so it is inconclusive by design and declares no winner."
                : `Results are withheld until every arm has ${n(e.sample_size_per_arm)} prospects and ${e.min_duration_days} days have passed, so repeated looks cannot produce a false winner.`
            }
            className="py-8"
          />
        ) : comparison ? (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Variant</TableHead>
                  <TableHead>Difference (95% interval)</TableHead>
                  <TableHead>Relative lift</TableHead>
                  <TableHead className="text-right">p (adjusted)</TableHead>
                  <TableHead className="text-right">P(better)</TableHead>
                  <TableHead>Reading</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {comparison.comparisons.map((c) => {
                  const significant = c.adjustedPValue !== null && c.adjustedPValue < e.alpha;
                  return (
                    <TableRow key={c.arm}>
                      <TableCell className="font-medium text-foreground">
                        {c.arm}: {label(c.arm)}
                      </TableCell>
                      <TableCell className="tabular-nums">
                        {signedPct(c.delta)}
                        {c.deltaInterval ? ` (${signedPct(c.deltaInterval.low)} to ${signedPct(c.deltaInterval.high)})` : ""}
                      </TableCell>
                      <TableCell className="tabular-nums">
                        {c.relativeLift
                          ? `${signedPercent(c.relativeLift.lift)} (${signedPercent(c.relativeLift.interval.low)} to ${signedPercent(c.relativeLift.interval.high)})`
                          : "—"}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {pText(c.adjustedPValue)}
                        <div className="text-xs text-foreground-lighter">{c.test === "fisher" ? "Fisher exact" : c.test === "z" ? "z-test" : ""}</div>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{pct(c.probabilityBetter)}</TableCell>
                      <TableCell>
                        {srmBroken ? (
                          <StatusBadge tone="critical">Untrusted (SRM)</StatusBadge>
                        ) : significant ? (
                          <StatusBadge tone={c.delta !== null && c.delta > 0 ? "ok" : "warning"}>
                            {c.delta !== null && c.delta > 0 ? "Better than control" : "Worse than control"}
                          </StatusBadge>
                        ) : (
                          <StatusBadge tone="neutral">No detectable difference</StatusBadge>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            <EstimateNotice>
              A significant result is evidence, not proof: at α {e.alpha} about one test in {Math.round(1 / e.alpha)} with no real difference
              still looks significant. Secondary metrics are exploratory and not adjusted.
            </EstimateNotice>
          </>
        ) : (
          <EmptyState
            icon={ScaleIcon}
            title="No comparison yet"
            description="A comparison needs a control and at least one variant with exposed prospects."
            className="py-8"
          />
        )}
      </SectionCard>

      <SectionCard
        title="Guardrails"
        icon={ShieldAlertIcon}
        description={`Checked hourly while running. An arm whose rate is above its limit with probability ≥ ${pct(r.guardrails.probability, 0)} stops the experiment and raises an exception.`}
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Arm</TableHead>
              <TableHead>Complaints (limit {pct(r.guardrails.complaint)})</TableHead>
              <TableHead>Unsubscribes (limit {pct(r.guardrails.unsubscribe)})</TableHead>
              <TableHead>Bounces (limit {pct(r.guardrails.bounce)})</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {r.arms.map((a) => (
              <TableRow key={a.key}>
                <TableCell className="font-medium text-foreground">
                  {a.key}: {a.label}
                </TableCell>
                <TableCell className="tabular-nums">
                  {a.complaint} · {rateText(a.complaint, a.exposed)}
                </TableCell>
                <TableCell className="tabular-nums">
                  {a.unsubscribe} · {rateText(a.unsubscribe, a.exposed)}
                </TableCell>
                <TableCell className="tabular-nums">
                  {a.bounce} · {rateText(a.bounce, a.exposed)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </SectionCard>
    </>
  );
}
