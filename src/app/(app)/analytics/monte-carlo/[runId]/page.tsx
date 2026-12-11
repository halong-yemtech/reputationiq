import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { EstimateNotice, StatGrid, StatTile } from "@/components/analytics/common";
import { HistogramChart } from "@/components/analytics/charts";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { LiveRefresh } from "@/components/common/live-refresh";
import { PageHeader } from "@/components/common/page-header";
import { humanise, StatusBadge, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
    o.money ? formatAudCents(Math.round(v)) : o.key === "workload_minutes" ? (v / 60).toLocaleString("en-AU", { maximumFractionDigits: 0 }) : Math.round(v).toLocaleString("en-AU");

  return (
    <>
      <LiveRefresh organisationId={org.organisation_id} entityTypes={["forecast_run"]} active={run.status === "queued" || run.status === "running"} intervalMs={3_000} />
      <PageHeader title={run.name} description={`${SCENARIO_LABELS[run.scenario]}, ${run.iterations.toLocaleString("en-AU")} iterations, seed ${run.seed}, model ${run.model_version}.`} />
      <div className="flex flex-wrap items-center gap-2 text-sm text-foreground-light">
        <StatusBadge tone={toneForStatus(run.status)}>{humanise(run.status)}</StatusBadge>
        <SyntheticBadge synthetic={run.is_synthetic} />
        <span>
          Requested <DateTime value={run.created_at} />
        </span>
        {run.completed_at ? (
          <span>
            · Finished <DateTime value={run.completed_at} />
          </span>
        ) : null}
      </div>
      {run.status === "failed" ? (
        <p role="alert" className="text-sm text-destructive">
          The forecast failed: {run.error ?? "unknown error"}.
        </p>
      ) : null}
      {run.status === "queued" || run.status === "running" ? <p className="text-sm text-foreground-light">The simulation is running. This page updates when it finishes.</p> : null}

      {res ? (
        <>
          <EstimateNotice>
            Ranges show the 10th to 90th percentile of {res.iterations.toLocaleString("en-AU")} simulated outcomes: in this model, eight in ten
            outcomes fall inside. They assume the future behaves like the measured past and that the inputs below hold.
          </EstimateNotice>
          <StatGrid>
            <StatTile
              label="Contribution (median)"
              value={formatAudCents(Math.round(res.outputs.contribution_cents.p50))}
              detail={`P10 ${formatAudCents(Math.round(res.outputs.contribution_cents.p10))} · P90 ${formatAudCents(Math.round(res.outputs.contribution_cents.p90))}`}
            />
            <StatTile label="Probability of a loss" value={pct(res.probability_of_loss)} detail="Contribution below zero" />
            {res.probability_of_target !== null && inputs.success && inputs.data.target_contribution_cents !== null ? (
              <StatTile
                label="Probability of reaching the target"
                value={pct(res.probability_of_target)}
                detail={`Target ${formatAudCents(inputs.data.target_contribution_cents)}`}
              />
            ) : null}
            <StatTile
              label="Verified removals (median)"
              value={Math.round(res.outputs.verified_successes.p50).toLocaleString("en-AU")}
              detail={`P10 ${Math.round(res.outputs.verified_successes.p10)} · P90 ${Math.round(res.outputs.verified_successes.p90)}`}
            />
          </StatGrid>
          <Card>
            <CardHeader>
              <CardTitle>Distribution of contribution</CardTitle>
              <CardDescription>Collected revenue minus costs and staff time, per simulated outcome.</CardDescription>
            </CardHeader>
            <CardContent>
              <HistogramChart
                bins={res.outputs.contribution_cents.histogram}
                format="aud_cents"
                caption="Share of iterations by contribution (AUD)"
                reference={res.outputs.contribution_cents.min < 0 && res.outputs.contribution_cents.max > 0 ? { value: 0, label: "Break-even" } : undefined}
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>All outputs</CardTitle>
              <CardDescription>MCSE is the Monte Carlo standard error of the mean: simulation noise, not forecast uncertainty.</CardDescription>
            </CardHeader>
            <CardContent>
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
                        <TableCell>{o.label}</TableCell>
                        <TableCell className="text-right tabular-nums">{fmt(o, d.p10)}</TableCell>
                        <TableCell className="text-right tabular-nums">{fmt(o, d.p50)}</TableCell>
                        <TableCell className="text-right tabular-nums">{fmt(o, d.p90)}</TableCell>
                        <TableCell className="text-right tabular-nums">{fmt(o, d.mean)}</TableCell>
                        <TableCell className="text-right tabular-nums text-foreground-light">{fmt(o, d.mcse)}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </>
      ) : null}

      {inputs.success ? (
        <Card>
          <CardHeader>
            <CardTitle>Inputs snapshot</CardTitle>
            <CardDescription>
              Taken from measured data when the forecast was requested. Rates are Beta posteriors (mean and 95% credible interval, with the
              number of resolved units behind each).
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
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
                      <TableCell className="text-right tabular-nums">{inputs.data.rates[k].n === 0 ? "Prior only" : inputs.data.rates[k].n}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
              <div>
                <dt className="text-foreground-lighter">Businesses to discover</dt>
                <dd>{inputs.data.discovered.toLocaleString("en-AU")}</dd>
              </div>
              <div>
                <dt className="text-foreground-lighter">Emails per contacted prospect</dt>
                <dd>{inputs.data.messages_per_prospect.toFixed(2)}</dd>
              </div>
              <div>
                <dt className="text-foreground-lighter">Prices sampled from</dt>
                <dd>{inputs.data.unit_prices_cents.length} agreed review prices</dd>
              </div>
              <div>
                <dt className="text-foreground-lighter">Discovery cost per business</dt>
                <dd>{formatAudMicros(Math.round(inputs.data.costs_micros.discovery_per_business))}</dd>
              </div>
              <div>
                <dt className="text-foreground-lighter">Cost per email</dt>
                <dd>{formatAudMicros(Math.round(inputs.data.costs_micros.email))}</dd>
              </div>
              <div>
                <dt className="text-foreground-lighter">Staff time per case</dt>
                <dd>
                  {inputs.data.labour.minutes_per_case} min at {formatAudCents(inputs.data.labour.rate_cents_per_hour)}/h
                </dd>
              </div>
            </dl>
            {inputs.data.assumptions.length > 0 ? (
              <div className="space-y-1">
                <h3 className="text-sm font-medium text-foreground">Assumptions</h3>
                <ul className="list-disc space-y-0.5 pl-5 text-sm text-foreground-light">
                  {inputs.data.assumptions.map((a) => (
                    <li key={a}>{a}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}
    </>
  );
}
