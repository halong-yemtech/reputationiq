import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { EstimateNotice } from "@/components/analytics/common";
import { ExperimentActions } from "@/components/analytics/experiment-controls";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { LiveRefresh } from "@/components/common/live-refresh";
import { PageHeader } from "@/components/common/page-header";
import { humanise, StatusBadge, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EXPERIMENT_METRIC_LABELS, pct, rateText } from "@/lib/analytics/labels";
import { fetchExperimentResults, type ExperimentMetric } from "@/lib/data/queries";
import { compareArms, sampleRatioMismatch } from "@/lib/statistics/abtest";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Experiment" };

const DAY_MS = 86_400_000;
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

  return (
    <>
      <LiveRefresh organisationId={org.organisation_id} entityTypes={["experiment", "email_message"]} active={e.status === "running"} intervalMs={60_000} />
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
        actions={
          can(org, "experiments.manage") ? (
            <ExperimentActions experimentId={e.id} status={e.status} canComplete={sampleReached && durationReached} />
          ) : null
        }
      />
      <div className="flex flex-wrap items-center gap-2 text-sm text-foreground-light">
        <StatusBadge tone={toneForStatus(e.status)}>{humanise(e.status)}</StatusBadge>
        <SyntheticBadge synthetic={e.is_synthetic} />
        {e.started_at ? (
          <span>
            Started <DateTime value={e.started_at} />
          </span>
        ) : null}
        {e.ended_at ? (
          <span>
            · Ended <DateTime value={e.ended_at} />
          </span>
        ) : null}
        {e.status_reason ? <span>· {e.status_reason}</span> : null}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Registration</CardTitle>
          <CardDescription>Fixed before the start and locked while it runs.</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-foreground-lighter">Primary metric</dt>
              <dd>{EXPERIMENT_METRIC_LABELS[metric]} among delivered first emails</dd>
            </div>
            <div>
              <dt className="text-foreground-lighter">Effect to detect</dt>
              <dd>
                {pct(e.baseline_rate)} → {pct(e.baseline_rate + e.minimum_detectable_effect)}
              </dd>
            </div>
            <div>
              <dt className="text-foreground-lighter">α, power (two-sided)</dt>
              <dd>
                {e.alpha}, {e.power}
              </dd>
            </div>
            <div>
              <dt className="text-foreground-lighter">Planned sample</dt>
              <dd>{e.sample_size_per_arm.toLocaleString("en-AU")} per arm</dd>
            </div>
            <div>
              <dt className="text-foreground-lighter">Minimum duration</dt>
              <dd>
                {e.min_duration_days} days{e.started_at ? ` (day ${elapsedDays})` : ""}
              </dd>
            </div>
            <div>
              <dt className="text-foreground-lighter">Earlier tests of this metric</dt>
              <dd>
                {r.prior_tests_same_metric}
                {r.prior_tests_same_metric > 0
                  ? ` (at α ${e.alpha}, about ${(r.prior_tests_same_metric * e.alpha).toFixed(1)} false positives expected among them)`
                  : ""}
              </dd>
            </div>
          </dl>
        </CardContent>
      </Card>

      {srmBroken ? (
        <p role="alert" className="rounded-md border border-destructive px-3 py-2 text-sm text-destructive">
          Sample ratio mismatch: assignments differ from the planned weights (χ² p {pText(srm.pValue)}). Assignment may be broken;
          do not act on these results until it is explained.
        </p>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Arms</CardTitle>
          <CardDescription>
            Assigned when the first email is queued; exposed once it is sent. Rates are among exposed prospects, with 95% Wilson
            intervals.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Arm</TableHead>
                <TableHead className="text-right">Weight</TableHead>
                <TableHead className="text-right">Assigned</TableHead>
                <TableHead className="text-right">Exposed</TableHead>
                <TableHead>{EXPERIMENT_METRIC_LABELS[metric]} rate</TableHead>
                {secondary.map((m) => (
                  <TableHead key={m}>{EXPERIMENT_METRIC_LABELS[m]} (secondary)</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {r.arms.map((a, i) => (
                <TableRow key={a.key}>
                  <TableCell>
                    {a.key}: {a.label}
                    {i === 0 ? <div className="text-xs text-foreground-lighter">Control</div> : null}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{a.weight}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {a.assigned.toLocaleString("en-AU")}
                    <div className="text-xs text-foreground-lighter">
                      {Math.min(100, Math.round((a.assigned / e.sample_size_per_arm) * 100))}% of plan
                    </div>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{a.exposed.toLocaleString("en-AU")}</TableCell>
                  <TableCell className="tabular-nums">{rateText(a[metric], a.exposed)}</TableCell>
                  {secondary.map((m) => (
                    <TableCell key={m} className="tabular-nums">
                      {rateText(a[m], a.exposed)}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Result</CardTitle>
          <CardDescription>
            Each variant against the control on the primary metric: difference with a Newcombe interval, two-sided test (Fisher
            exact when counts are small) with Holm adjustment across variants, and the Bayesian probability of being better.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {!judged ? (
            <p className="text-sm text-foreground-light">
              {e.status === "stopped" || e.status === "cancelled"
                ? "This experiment ended before its planned sample, so it is inconclusive by design and declares no winner."
                : `Not judged yet: results are withheld until every arm has ${e.sample_size_per_arm.toLocaleString("en-AU")} prospects and ${e.min_duration_days} days have passed, so repeated looks cannot produce a false winner.`}
            </p>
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
                        <TableCell>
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
                A significant result is evidence, not proof: at α {e.alpha} about one test in {Math.round(1 / e.alpha)} with no real
                difference still looks significant. Secondary metrics are exploratory and not adjusted.
              </EstimateNotice>
            </>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Guardrails</CardTitle>
          <CardDescription>
            Checked hourly while running. An arm whose rate is above its limit with probability ≥ {pct(r.guardrails.probability, 0)} stops the
            experiment and raises an exception.
          </CardDescription>
        </CardHeader>
        <CardContent>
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
                  <TableCell>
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
        </CardContent>
      </Card>
    </>
  );
}
