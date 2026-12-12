import {
  BuildingIcon,
  CircleXIcon,
  ClockIcon,
  CoinsIcon,
  DatabaseIcon,
  LightbulbIcon,
  MailIcon,
  PercentIcon,
  RadarIcon,
  TableIcon,
  TargetIcon,
  TrendingDownIcon,
  TrophyIcon,
  WalletIcon,
} from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { HistogramChart } from "@/components/analytics/charts";
import { EstimateNotice } from "@/components/analytics/common";
import { AccessDenied } from "@/components/common/access-denied";
import { ChartCard } from "@/components/common/charts";
import { DateTime } from "@/components/common/date-time";
import { BackLink, DetailGrid, DetailItem, SectionCard } from "@/components/common/detail";
import { LiveRefresh } from "@/components/common/live-refresh";
import { PageHeader } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { humanise, StatusBadge, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { pct, SCENARIO_LABELS } from "@/lib/analytics/labels";
import { fetchForecastRun } from "@/lib/data/queries";
import { formatAudCents, formatAudMicros } from "@/lib/money";
import { forecastInputsSchema, forecastResultSchema, RATE_KEYS, type OutputKey } from "@/lib/statistics/montecarlo";
import { summariseBeta } from "@/lib/statistics/beta";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Forecast" };

const OUTPUTS: { key: OutputKey; label: string; money?: boolean }[] = [
  { key: "qualified", label: "Qualified prospects" },
  { key: "contacted", label: "Contacted prospects" },
  { key: "emails", label: "Emails sent" },
  { key: "replies", label: "Replies" },
  { key: "positive_replies", label: "Positive replies" },
  { key: "agreements", label: "Agreements" },
  { key: "cases", label: "Review cases" },
  { key: "verified_successes", label: "Verified removals" },
  { key: "invoiced_cents", label: "Invoiced", money: true },
  { key: "collected_cents", label: "Collected", money: true },
  { key: "receivables_cents", label: "Uncollected", money: true },
  { key: "expenses_cents", label: "Costs incl. staff time", money: true },
  { key: "contribution_cents", label: "Contribution", money: true },
  { key: "workload_minutes", label: "Staff workload (hours)" },
];

const RATE_LABELS: Record<(typeof RATE_KEYS)[number], string> = {
  qualification: "Qualification",
  contactable: "Has a usable contact",
  delivery: "Delivery",
  reply: "Reply",
  positive_reply: "Positive reply",
  agreement: "Agreement",
  case_success: "Case success",
  payment: "Payment",
};

const cents = (v: number) => formatAudCents(Math.round(v));

export default async function ForecastRunPage(props: PageProps<"/analytics/monte-carlo/[runId]">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "analytics.read")) return <AccessDenied permission="analytics.read" />;
  const { runId } = await props.params;
  if (!/^[0-9a-f-]{36}$/i.test(runId)) notFound();
  const run = await fetchForecastRun(await createClient(), org.organisation_id, runId);
  if (!run) notFound();
  const inputs = forecastInputsSchema.safeParse(run.inputs);
  const results = run.status === "completed" ? forecastResultSchema.safeParse(run.results) : null;
  const res = results?.success ? results.data : null;
  const fmt = (o: (typeof OUTPUTS)[number], v: number) =>
    o.money ? cents(v) : o.key === "workload_minutes" ? (v / 60).toLocaleString("en-AU", { maximumFractionDigits: 0 }) : Math.round(v).toLocaleString("en-AU");
  const inProgress = run.status === "queued" || run.status === "running";
  const binTotal = res ? res.outputs.contribution_cents.histogram.reduce((sum, b) => sum + b.count, 0) || 1 : 1;

  return (
    <>
      <LiveRefresh organisationId={org.organisation_id} entityTypes={["forecast_run"]} active={inProgress} intervalMs={3_000} />
      <BackLink href="/analytics/monte-carlo">Back to Monte Carlo Simulation</BackLink>
      <PageHeader
        title={run.name}
        description={`${SCENARIO_LABELS[run.scenario]}, ${run.iterations.toLocaleString("en-AU")} iterations, seed ${run.seed}, model ${run.model_version}.`}
        meta={
          <>
            <StatusBadge tone={toneForStatus(run.status)}>{humanise(run.status)}</StatusBadge>
            <SyntheticBadge synthetic={run.is_synthetic} />
            <span className="text-xs text-foreground-lighter">
              Requested <DateTime value={run.created_at} />
            </span>
            {run.completed_at ? (
              <span className="text-xs text-foreground-lighter">
                · Finished <DateTime value={run.completed_at} />
              </span>
            ) : null}
          </>
        }
      />
      {run.status === "failed" ? (
        <Alert variant="destructive">
          <CircleXIcon />
          <AlertTitle>The forecast failed</AlertTitle>
          <AlertDescription>{run.error ?? "Unknown error"}.</AlertDescription>
        </Alert>
      ) : null}
      {inProgress ? (
        <Alert>
          <Spinner className="text-info" />
          <AlertTitle>The simulation is {run.status === "queued" ? "queued" : "running"}</AlertTitle>
          <AlertDescription>This page updates when it finishes.</AlertDescription>
        </Alert>
      ) : null}

      {res ? (
        <>
          <EstimateNotice>
            Ranges show the 10th to 90th percentile of {res.iterations.toLocaleString("en-AU")} simulated outcomes: in this model, eight in ten
            outcomes fall inside. They assume the future behaves like the measured past and that the inputs below hold.
          </EstimateNotice>
          <StatCardGrid>
            <StatCard
              label="Contribution (median)"
              value={cents(res.outputs.contribution_cents.p50)}
              icon={WalletIcon}
              tone="brand"
              hint={`P10 ${cents(res.outputs.contribution_cents.p10)} · P90 ${cents(res.outputs.contribution_cents.p90)}`}
            />
            <StatCard
              label="Probability of a loss"
              value={pct(res.probability_of_loss)}
              icon={TrendingDownIcon}
              tone={res.probability_of_loss > 0 ? "warning" : "default"}
              hint="Contribution below zero"
            />
            {res.probability_of_target !== null && inputs.success && inputs.data.target_contribution_cents !== null ? (
              <StatCard
                label="Probability of reaching the target"
                value={pct(res.probability_of_target)}
                icon={TargetIcon}
                tone="info"
                hint={`Target ${formatAudCents(inputs.data.target_contribution_cents)}`}
              />
            ) : null}
            <StatCard
              label="Verified removals (median)"
              value={Math.round(res.outputs.verified_successes.p50).toLocaleString("en-AU")}
              icon={TrophyIcon}
              hint={`P10 ${Math.round(res.outputs.verified_successes.p10)} · P90 ${Math.round(res.outputs.verified_successes.p90)}`}
            />
          </StatCardGrid>
          <ChartCard
            title="Distribution of contribution"
            description="Collected revenue minus costs and staff time, per simulated outcome: share of iterations by contribution (AUD)."
            table={
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Contribution from</TableHead>
                    <TableHead>To</TableHead>
                    <TableHead className="text-right">Iterations</TableHead>
                    <TableHead className="text-right">Share</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {res.outputs.contribution_cents.histogram.map((b) => (
                    <TableRow key={b.from}>
                      <TableCell className="tabular-nums">{cents(b.from)}</TableCell>
                      <TableCell className="tabular-nums">{cents(b.to)}</TableCell>
                      <TableCell className="text-right tabular-nums">{b.count.toLocaleString("en-AU")}</TableCell>
                      <TableCell className="text-right tabular-nums">{pct(b.count / binTotal)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            }
          >
            <HistogramChart
              bins={res.outputs.contribution_cents.histogram}
              format="aud_cents"
              reference={res.outputs.contribution_cents.min < 0 && res.outputs.contribution_cents.max > 0 ? { value: 0, label: "Break-even" } : undefined}
            />
          </ChartCard>
          <SectionCard
            title="All outputs"
            icon={TableIcon}
            description="MCSE is the Monte Carlo standard error of the mean: simulation noise, not forecast uncertainty."
          >
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Output</TableHead>
                  <TableHead className="text-right">P10</TableHead>
                  <TableHead className="text-right">Median</TableHead>
                  <TableHead className="text-right">P90</TableHead>
                  <TableHead className="text-right">Mean</TableHead>
                  <TableHead className="text-right">MCSE</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {OUTPUTS.map((o) => {
                  const d = res.outputs[o.key];
                  return (
                    <TableRow key={o.key}>
                      <TableCell className="font-medium text-foreground">{o.label}</TableCell>
                      <TableCell className="text-right tabular-nums">{fmt(o, d.p10)}</TableCell>
                      <TableCell className="text-right font-medium text-foreground tabular-nums">{fmt(o, d.p50)}</TableCell>
                      <TableCell className="text-right tabular-nums">{fmt(o, d.p90)}</TableCell>
                      <TableCell className="text-right tabular-nums">{fmt(o, d.mean)}</TableCell>
                      <TableCell className="text-right text-foreground-light tabular-nums">{fmt(o, d.mcse)}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </SectionCard>
        </>
      ) : null}

      {inputs.success ? (
        <SectionCard
          title="Inputs snapshot"
          icon={DatabaseIcon}
          description="Taken from measured data when the forecast was requested. Rates are Beta posteriors (mean and 95% credible interval, with the number of resolved units behind each)."
          contentClassName="space-y-5"
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Stage rate</TableHead>
                <TableHead>Mean (95% interval)</TableHead>
                <TableHead className="text-right">Units</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {RATE_KEYS.map((k) => {
                const b = summariseBeta(inputs.data.rates[k]);
                return (
                  <TableRow key={k}>
                    <TableCell>{RATE_LABELS[k]}</TableCell>
                    <TableCell className="tabular-nums">
                      {pct(b.mean)} ({pct(b.interval.low)}–{pct(b.interval.high)})
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {inputs.data.rates[k].n === 0 ? <StatusBadge tone="warning">Prior only</StatusBadge> : inputs.data.rates[k].n}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          <DetailGrid>
            <DetailItem label="Businesses to discover" icon={RadarIcon}>
              {inputs.data.discovered.toLocaleString("en-AU")}
            </DetailItem>
            <DetailItem label="Emails per contacted prospect" icon={MailIcon}>
              {inputs.data.messages_per_prospect.toFixed(2)}
            </DetailItem>
            <DetailItem label="Prices sampled from" icon={PercentIcon}>
              {inputs.data.unit_prices_cents.length} agreed review prices
            </DetailItem>
            <DetailItem label="Discovery cost per business" icon={BuildingIcon}>
              {formatAudMicros(Math.round(inputs.data.costs_micros.discovery_per_business))}
            </DetailItem>
            <DetailItem label="Cost per email" icon={CoinsIcon}>
              {formatAudMicros(Math.round(inputs.data.costs_micros.email))}
            </DetailItem>
            <DetailItem label="Staff time per case" icon={ClockIcon}>
              {inputs.data.labour.minutes_per_case} min at {formatAudCents(inputs.data.labour.rate_cents_per_hour)}/h
            </DetailItem>
          </DetailGrid>
          {inputs.data.assumptions.length > 0 ? (
            <div className="space-y-2 border-t pt-4">
              <h3 className="flex items-center gap-2 text-sm font-medium text-foreground">
                <LightbulbIcon className="size-4 text-foreground-lighter" aria-hidden />
                Assumptions
              </h3>
              <ul className="space-y-2 text-sm text-foreground-light">
                {inputs.data.assumptions.map((a) => (
                  <li key={a} className="flex items-start gap-2">
                    <span className="mt-2 size-1.5 shrink-0 rounded-full bg-foreground-lighter" aria-hidden />
                    {a}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </SectionCard>
      ) : null}
    </>
  );
}
