import type { Metadata } from "next";
import Link from "next/link";
import { EstimateNotice } from "@/components/analytics/common";
import { AccessDenied } from "@/components/common/access-denied";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge } from "@/components/common/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { pct } from "@/lib/analytics/labels";
import { fetchForecastInputs } from "@/lib/data/queries";
import { formatAudCents } from "@/lib/money";
import { isLowEvidence, summariseBeta } from "@/lib/statistics/beta";
import { expectedChain, forecastInputsSchema, type RateKey } from "@/lib/statistics/montecarlo";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Forecasting" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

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

  return (
    <>
      <PageHeader
        title="Forecasting"
        description="The expected result of a discovery effort: each stage multiplies the one before by its measured rate (posterior mean). It is a quick point estimate; run a Monte Carlo simulation to see how wide the plausible range is."
        actions={
          can(org, "forecasts.run") ? (
            <Button asChild variant="outline" size="sm">
              <Link href="/analytics/monte-carlo">Simulate the range</Link>
            </Button>
          ) : null
        }
      />
      <form className="flex flex-wrap items-end gap-2" action="/analytics/forecasting">
        <label className="space-y-1 text-xs text-foreground-lighter">
          <span>Businesses to discover</span>
          <Input name="discovered" inputMode="numeric" defaultValue={discovered} className="w-40" />
        </label>
        <Button type="submit" variant="outline" size="sm">
          Update
        </Button>
      </form>
      {!parsed.success ? (
        <p role="alert" className="text-sm text-destructive">
          The measured inputs could not be read. Check that a scoring model is active and estimates have been computed.
        </p>
      ) : (
        <>
          <EstimateNotice>
            Expected values from the average of each rate. Rates marked low evidence rest on few outcomes or on the configured prior, so the real
            result can differ a lot.
          </EstimateNotice>
          <Card>
            <CardHeader>
              <CardTitle>Expected funnel for {discovered.toLocaleString("en-AU")} businesses</CardTitle>
              <CardDescription>
                {parsed.data.cases_per_agreement.length} agreements and {parsed.data.unit_prices_cents.length} prices measured; average{" "}
                {(parsed.data.cases_per_agreement.reduce((s, v) => s + v, 0) / parsed.data.cases_per_agreement.length).toFixed(2)} cases per
                agreement at {formatAudCents(Math.round(parsed.data.unit_prices_cents.reduce((s, v) => s + v, 0) / parsed.data.unit_prices_cents.length))}{" "}
                per verified removal.
              </CardDescription>
            </CardHeader>
            <CardContent>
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
                  {(() => {
                    const chain = expectedChain(parsed.data);
                    return STEPS.map((s) => {
                      const rate = s.rate ? parsed.data.rates[s.rate] : null;
                      const b = rate ? summariseBeta(rate) : null;
                      return (
                        <TableRow key={s.key}>
                          <TableCell>{s.label}</TableCell>
                          <TableCell className="text-right tabular-nums">
                            {s.money ? formatAudCents(Math.round(chain[s.key])) : chain[s.key].toLocaleString("en-AU", { maximumFractionDigits: 1 })}
                          </TableCell>
                          <TableCell className="tabular-nums">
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
                    });
                  })()}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
          {parsed.data.assumptions.length > 0 ? (
            <Card>
              <CardHeader>
                <CardTitle>Assumptions</CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="list-disc space-y-0.5 pl-5 text-sm text-foreground-light">
                  {parsed.data.assumptions.map((a) => (
                    <li key={a}>{a}</li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          ) : null}
        </>
      )}
    </>
  );
}
