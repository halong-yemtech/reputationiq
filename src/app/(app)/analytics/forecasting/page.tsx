import {
  CircleAlertIcon,
  DicesIcon,
  LandmarkIcon,
  LightbulbIcon,
  RadarIcon,
  ReceiptTextIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
  TrophyIcon,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { EstimateNotice } from "@/components/analytics/common";
import { ForecastFunnel } from "@/components/analytics/forecast-funnel";
import { AccessDenied } from "@/components/common/access-denied";
import { ChartCard } from "@/components/common/charts";
import { SectionCard } from "@/components/common/detail";
import { PageHeader } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge } from "@/components/common/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { pct } from "@/lib/analytics/labels";
import { fetchForecastInputs } from "@/lib/data/queries";
import { formatAudCents } from "@/lib/money";
import { isLowEvidence, summariseBeta } from "@/lib/statistics/beta";
import { expectedChain, forecastInputsSchema, RATE_KEYS, type RateKey } from "@/lib/statistics/montecarlo";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Forecasting" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const expected = (v: number) => v.toLocaleString("en-AU", { maximumFractionDigits: 1 });

const STEPS: { key: keyof ReturnType<typeof expectedChain>; label: string; rate?: RateKey; rateLabel?: string; money?: boolean }[] = [
  { key: "qualified", label: "Qualified prospects", rate: "qualification", rateLabel: "of discovered businesses qualify" },
  { key: "contacted", label: "Contactable prospects", rate: "contactable", rateLabel: "of qualified have a usable contact" },
  { key: "delivered", label: "Delivered first emails", rate: "delivery", rateLabel: "of first emails are delivered" },
  { key: "replies", label: "Replies", rate: "reply", rateLabel: "of delivered prospects reply" },
  { key: "positive", label: "Positive replies", rate: "positive_reply", rateLabel: "of replies are interested" },
  { key: "agreements", label: "Agreements", rate: "agreement", rateLabel: "of positive replies sign" },
  { key: "cases", label: "Review cases" },
  { key: "verified", label: "Verified removals", rate: "case_success", rateLabel: "of cases succeed" },
  { key: "invoiced_cents", label: "Invoiced (ex GST)", money: true },
  { key: "collected_cents", label: "Collected (ex GST)", rate: "payment", rateLabel: "of invoices are paid", money: true },
];

export default async function ForecastingPage(props: PageProps<"/analytics/forecasting">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "analytics.read")) return <AccessDenied permission="analytics.read" />;
  const requested = Number(first((await props.searchParams).discovered));
  const discovered = Number.isInteger(requested) && requested >= 1 && requested <= 1_000_000 ? requested : 1000;
  const parsed = forecastInputsSchema.safeParse(await fetchForecastInputs(await createClient(), org.organisation_id, discovered));

  const data = parsed.success ? parsed.data : null;
  const chain = data ? expectedChain(data) : null;
  const lowEvidenceRates = data
    ? RATE_KEYS.filter((k) => {
        const rate = data.rates[k];
        return rate.n === 0 || isLowEvidence(rate.n, summariseBeta(rate).interval);
      }).length
    : 0;

  return (
    <>
      <PageHeader
        title="Forecasting"
        description="The expected result of a discovery effort: each stage multiplies the one before by its measured rate (posterior mean). It is a quick point estimate; run a Monte Carlo simulation to see how wide the plausible range is."
        actions={
          can(org, "forecasts.run") ? (
            <Button asChild variant="outline">
              <Link href="/analytics/monte-carlo">
                <DicesIcon /> Simulate the range
              </Link>
            </Button>
          ) : null
        }
      />
      <form className="flex flex-wrap items-end gap-2" action="/analytics/forecasting">
        <label className="space-y-1.5">
          <span className="block text-xs font-medium text-foreground-lighter">Businesses to discover</span>
          <span className="relative block">
            <RadarIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-foreground-lighter" aria-hidden />
            <Input name="discovered" inputMode="numeric" defaultValue={discovered} className="h-9 w-44 pl-8 tabular-nums" />
          </span>
        </label>
        <Button type="submit" variant="outline" className="h-9">
          <RefreshCwIcon /> Update
        </Button>
      </form>
      {!data || !chain ? (
        <Alert variant="destructive">
          <CircleAlertIcon />
          <AlertTitle>The measured inputs could not be read</AlertTitle>
          <AlertDescription>Check that a scoring model is active and estimates have been computed.</AlertDescription>
        </Alert>
      ) : (
        <>
          <EstimateNotice>
            Expected values from the average of each rate. Rates marked low evidence rest on few outcomes or on the configured prior, so the real
            result can differ a lot.
          </EstimateNotice>
          <StatCardGrid>
            <StatCard
              label="Expected verified removals"
              value={expected(chain.verified)}
              icon={TrophyIcon}
              tone="brand"
              hint={`From ${discovered.toLocaleString("en-AU")} businesses discovered`}
            />
            <StatCard
              label="Expected invoiced (ex GST)"
              value={formatAudCents(Math.round(chain.invoiced_cents))}
              icon={ReceiptTextIcon}
              hint="Verified removals × average agreed price"
            />
            <StatCard
              label="Expected collected (ex GST)"
              value={formatAudCents(Math.round(chain.collected_cents))}
              icon={LandmarkIcon}
              tone="brand"
              hint={`${pct(summariseBeta(data.rates.payment).mean)} of invoices paid (posterior mean)`}
            />
            <StatCard
              label="Rates with low evidence"
              value={`${lowEvidenceRates} of ${RATE_KEYS.length}`}
              icon={TriangleAlertIcon}
              tone={lowEvidenceRates > 0 ? "warning" : "default"}
              hint={lowEvidenceRates > 0 ? "Few outcomes or prior only: treat as a rough guide" : "Every rate rests on measured outcomes"}
            />
          </StatCardGrid>
          <ChartCard
            title={`Expected funnel for ${discovered.toLocaleString("en-AU")} businesses`}
            description={
              <>
                {data.cases_per_agreement.length} agreements and {data.unit_prices_cents.length} prices measured; average{" "}
                {(data.cases_per_agreement.reduce((s, v) => s + v, 0) / data.cases_per_agreement.length).toFixed(2)} cases per agreement at{" "}
                {formatAudCents(Math.round(data.unit_prices_cents.reduce((s, v) => s + v, 0) / data.unit_prices_cents.length))} per verified
                removal. Switch to the table for each rate&apos;s 95% credible interval and evidence.
              </>
            }
            table={
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Stage</TableHead>
                    <TableHead className="text-right">Expected</TableHead>
                    <TableHead>Rate used (95% credible interval)</TableHead>
                    <TableHead>Evidence</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {STEPS.map((s) => {
                    const rate = s.rate ? data.rates[s.rate] : null;
                    const b = rate ? summariseBeta(rate) : null;
                    return (
                      <TableRow key={s.key}>
                        <TableCell>{s.label}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {s.money ? formatAudCents(Math.round(chain[s.key])) : expected(chain[s.key])}
                        </TableCell>
                        <TableCell className="whitespace-normal tabular-nums">
                          {b ? `${pct(b.mean)} (${pct(b.interval.low)}–${pct(b.interval.high)}) ${s.rateLabel}` : "—"}
                        </TableCell>
                        <TableCell>
                          {!rate || !b ? null : rate.n === 0 ? (
                            <StatusBadge tone="warning">Prior only</StatusBadge>
                          ) : isLowEvidence(rate.n, b.interval) ? (
                            <StatusBadge tone="warning">Low evidence (n = {rate.n})</StatusBadge>
                          ) : (
                            <StatusBadge tone="ok">n = {rate.n}</StatusBadge>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            }
          >
            <ForecastFunnel
              steps={STEPS.filter((s) => !s.money).map((s) => ({
                key: s.key,
                label: s.label,
                value: chain[s.key],
                rate: s.rate ? pct(summariseBeta(data.rates[s.rate]).mean) : null,
              }))}
            />
          </ChartCard>
          {data.assumptions.length > 0 ? (
            <SectionCard title="Assumptions" icon={LightbulbIcon} description="Inputs that are assumptions rather than measurements.">
              <ul className="space-y-2 text-sm text-foreground-light">
                {data.assumptions.map((a) => (
                  <li key={a} className="flex items-start gap-2">
                    <span className="mt-2 size-1.5 shrink-0 rounded-full bg-foreground-lighter" aria-hidden />
                    {a}
                  </li>
                ))}
              </ul>
            </SectionCard>
          ) : null}
        </>
      )}
    </>
  );
}
