import { CircleCheckIcon, CircleXIcon, DicesIcon, LoaderCircleIcon, PlayIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { ForecastForm } from "@/components/analytics/forecast-form";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { LiveRefresh } from "@/components/common/live-refresh";
import { PageHeader } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { humanise, StatusBadge, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Button } from "@/components/ui/button";
import { SCENARIO_LABELS } from "@/lib/analytics/labels";
import { fetchForecastRuns } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Monte Carlo Simulation" };

/** Matches the analytics.forecast_max_iterations default; the database enforces the configured value. */
const MAX_ITERATIONS = 20_000;
const n = (v: number) => v.toLocaleString("en-AU");

export default async function MonteCarloPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "analytics.read")) return <AccessDenied permission="analytics.read" />;
  const runs = await fetchForecastRuns(await createClient(), org.organisation_id);
  const active = runs.some((r) => r.status === "queued" || r.status === "running");
  const canRun = can(org, "forecasts.run");

  const inProgress = runs.filter((r) => r.status === "queued" || r.status === "running").length;
  const completed = runs.filter((r) => r.status === "completed").length;
  const failed = runs.filter((r) => r.status === "failed").length;
  const statuses = [...new Set(runs.map((r) => r.status))].sort();
  const scenarios = [...new Set(runs.map((r) => r.scenario))].sort();

  const models = [...new Set(runs.map((r) => r.model_version))].sort();
  const runSeconds = (r: (typeof runs)[number]) =>
    r.started_at && r.completed_at ? Math.max(0, (Date.parse(r.completed_at) - Date.parse(r.started_at)) / 1000) : null;

  const rows: DataRow[] = runs.map((r) => ({
    id: r.id,
    search: `${r.name} ${SCENARIO_LABELS[r.scenario]} ${r.seed} ${humanise(r.status)} ${r.model_version} ${r.error ?? ""}`,
    facets: { status: r.status, scenario: r.scenario, model: r.model_version },
    sort: {
      forecast: r.name,
      scenario: r.scenario,
      iterations: r.iterations,
      seed: r.seed,
      model: r.model_version,
      status: r.status,
      requested: r.created_at,
      completed: r.completed_at,
      seconds: runSeconds(r),
    },
    export: { scenario: SCENARIO_LABELS[r.scenario], status: humanise(r.status) },
    cells: {
      model: <span className="font-mono text-xs">{r.model_version}</span>,
      completed: r.completed_at ? <DateTime value={r.completed_at} /> : null,
      seconds: <span className="tabular-nums">{runSeconds(r)?.toLocaleString("en-AU", { maximumFractionDigits: 1 }) ?? "—"}</span>,
      forecast: (
        <span className="inline-flex flex-wrap items-center gap-2">
          <Link href={`/analytics/monte-carlo/${r.id}`} className="font-medium text-brand-link hover:underline">
            {r.name}
          </Link>
          <SyntheticBadge synthetic={r.is_synthetic} />
        </span>
      ),
      scenario: <span className="text-foreground-light">{SCENARIO_LABELS[r.scenario]}</span>,
      iterations: <span className="tabular-nums">{n(r.iterations)}</span>,
      seed: <span className="font-mono text-xs tabular-nums">{r.seed}</span>,
      status: <StatusBadge tone={toneForStatus(r.status)}>{humanise(r.status)}</StatusBadge>,
      requested: (
        <span className="text-xs">
          <DateTime value={r.created_at} />
        </span>
      ),
    },
  }));

  return (
    <>
      <LiveRefresh organisationId={org.organisation_id} entityTypes={["forecast_run"]} active={active} intervalMs={5_000} />
      <PageHeader
        title="Monte Carlo Simulation"
        description="Simulates the whole funnel thousands of times, drawing each stage rate from its posterior and each count from a binomial, to show the range of plausible results rather than one number. Inputs are snapshotted from measured data when you run it; a seed makes every run reproducible."
        actions={
          canRun ? (
            <Button variant="outline" asChild>
              <a href="#run-forecast">
                <PlayIcon /> Run a forecast
              </a>
            </Button>
          ) : null
        }
      />
      <StatCardGrid>
        <StatCard label="Forecasts" value={n(runs.length)} icon={DicesIcon} tone="brand" hint={runs.length >= 100 ? "Showing the latest 100" : "All runs"} />
        <StatCard
          label="In progress"
          value={n(inProgress)}
          icon={LoaderCircleIcon}
          tone={inProgress > 0 ? "info" : "default"}
          hint="Queued or running; this page updates itself"
        />
        <StatCard label="Completed" value={n(completed)} icon={CircleCheckIcon} hint="Results ready to read" />
        <StatCard
          label="Failed"
          value={n(failed)}
          icon={CircleXIcon}
          tone={failed > 0 ? "critical" : "default"}
          hint={failed > 0 ? "Open a run to see why" : "No failed runs"}
        />
      </StatCardGrid>
      <DataTable
        noun="forecasts"
        searchPlaceholder="Forecast name, scenario or seed"
        columns={[
          { key: "forecast", header: "Forecast" },
          { key: "scenario", header: "Scenario", hideBelow: "md" },
          { key: "iterations", header: "Iterations", align: "right", format: "count", summary: "sum" },
          { key: "seed", header: "Seed", align: "right", format: "text", hideBelow: "lg" },
          { key: "model", header: "Model version", hidden: true },
          { key: "status", header: "Status" },
          { key: "requested", header: "Requested", format: "date", hideBelow: "md" },
          { key: "completed", header: "Completed", format: "date", hidden: true },
          { key: "seconds", header: "Run time (s)", align: "right", format: "number", summary: "avg", hidden: true },
        ]}
        facets={[
          { key: "status", label: "Status", allLabel: "Any status", options: statuses.map((s) => ({ value: s, label: humanise(s) })) },
          { key: "scenario", label: "Scenario", allLabel: "Any scenario", options: scenarios.map((s) => ({ value: s, label: SCENARIO_LABELS[s] })) },
          { key: "model", label: "Model version", allLabel: "Any model version", options: models.map((m) => ({ value: m, label: m })) },
        ]}
        rows={rows}
        defaultSort={{ key: "requested", dir: "desc" }}
        empty={
          <EmptyState
            icon={DicesIcon}
            title="No forecasts yet"
            description={canRun ? "Run one below to see the range of plausible results for a discovery effort." : "Forecasts appear here once someone runs one."}
          />
        }
      />
      {canRun ? (
        <div id="run-forecast" className="scroll-mt-6">
          <SectionCard
            title="Run a forecast"
            icon={PlayIcon}
            description="At most three forecasts run at once. Large runs are split into chunks of 1,000 iterations and finish in seconds."
          >
            <ForecastForm maxIterations={MAX_ITERATIONS} />
          </SectionCard>
        </div>
      ) : null}
    </>
  );
}
