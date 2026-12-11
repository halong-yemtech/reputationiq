import type { Metadata } from "next";
import Link from "next/link";
import { ForecastForm } from "@/components/analytics/forecast-form";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { LiveRefresh } from "@/components/common/live-refresh";
import { PageHeader } from "@/components/common/page-header";
import { humanise, StatusBadge, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SCENARIO_LABELS } from "@/lib/analytics/labels";
import { fetchForecastRuns } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Monte Carlo Simulation" };

/** Matches the analytics.forecast_max_iterations default; the database enforces the configured value. */
const MAX_ITERATIONS = 20_000;

export default async function MonteCarloPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "analytics.read")) return <AccessDenied permission="analytics.read" />;
  const runs = await fetchForecastRuns(await createClient(), org.organisation_id);
  const active = runs.some((r) => r.status === "queued" || r.status === "running");

  return (
    <>
      <LiveRefresh organisationId={org.organisation_id} entityTypes={["forecast_run"]} active={active} intervalMs={5_000} />
      <PageHeader
        title="Monte Carlo Simulation"
        description="Simulates the whole funnel thousands of times, drawing each stage rate from its posterior and each count from a binomial, to show the range of plausible results rather than one number. Inputs are snapshotted from measured data when you run it; a seed makes every run reproducible."
      />
      <Card>
        <CardHeader>
          <CardTitle>Runs</CardTitle>
        </CardHeader>
        <CardContent>
          {runs.length === 0 ? (
            <p className="text-sm text-foreground-light">No forecasts yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Forecast</TableHead>
                  <TableHead>Scenario</TableHead>
                  <TableHead className="text-right">Iterations</TableHead>
                  <TableHead className="text-right">Seed</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Requested</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {runs.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell>
                      <Link href={`/analytics/monte-carlo/${r.id}`} className="text-brand-link hover:underline">
                        {r.name}
                      </Link>{" "}
                      <SyntheticBadge synthetic={r.is_synthetic} />
                    </TableCell>
                    <TableCell>{SCENARIO_LABELS[r.scenario]}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.iterations.toLocaleString("en-AU")}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.seed}</TableCell>
                    <TableCell>
                      <StatusBadge tone={toneForStatus(r.status)}>{humanise(r.status)}</StatusBadge>
                    </TableCell>
                    <TableCell>
                      <DateTime value={r.created_at} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      {can(org, "forecasts.run") ? (
        <Card>
          <CardHeader>
            <CardTitle>Run a forecast</CardTitle>
            <CardDescription>
              At most three forecasts run at once. Large runs are split into chunks of 1,000 iterations and finish in seconds.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ForecastForm maxIterations={MAX_ITERATIONS} />
          </CardContent>
        </Card>
      ) : null}
    </>
  );
}
