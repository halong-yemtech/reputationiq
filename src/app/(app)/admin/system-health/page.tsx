import {
  CalendarClockIcon,
  CircleXIcon,
  CpuIcon,
  DatabaseIcon,
  FlaskConicalIcon,
  GaugeIcon,
  KeyRoundIcon,
  TimerIcon,
  TriangleAlertIcon,
  WorkflowIcon,
  ZapIcon,
  type LucideIcon,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { AccessDenied } from "@/components/common/access-denied";
import { ChartCard, DonutChart } from "@/components/common/charts";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader, SectionHeading } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge, humanise, toneForStatus, type Tone } from "@/components/common/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchSystemHealth } from "@/lib/data/queries";
import { liveSideEffectsFlag, missingServerConfiguration } from "@/lib/env/server";
import { createClient } from "@/lib/supabase/server";
import { cn } from "@/lib/utils";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "System Health" };

const TILE_TONES: Record<Tone, string> = {
  ok: "bg-brand/12 text-brand-link",
  info: "bg-info/12 text-info",
  warning: "bg-warning/12 text-warning",
  critical: "bg-destructive/12 text-destructive",
  neutral: "bg-surface-200 text-foreground-light",
};

/** A configuration fact: what it is, its state in words (never colour alone) and what that means. */
function StatusTile({ label, icon: Icon, tone, status, detail }: { label: string; icon: LucideIcon; tone: Tone; status: string; detail: ReactNode }) {
  return (
    <section
      aria-label={label}
      className={cn(
        "flex flex-col gap-3 rounded-xl border bg-card p-4 shadow-card",
        tone === "critical" && "border-destructive/40",
        tone === "warning" && "border-warning/40",
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-lg", TILE_TONES[tone])} aria-hidden>
            <Icon className="size-4" />
          </span>
          <h3 className="text-[13px] font-medium text-foreground-lighter">{label}</h3>
        </div>
        <StatusBadge tone={tone}>{status}</StatusBadge>
      </div>
      <p className="text-xs leading-relaxed text-foreground-lighter">{detail}</p>
    </section>
  );
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}

const n = (v: number) => v.toLocaleString("en-AU");

export default async function SystemHealthPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "automation.read")) return <AccessDenied permission="automation.read" />;
  const health = await fetchSystemHealth(await createClient(), org.organisation_id);
  const missing = missingServerConfiguration();
  const liveFlag = liveSideEffectsFlag();

  const runs = health.worker_runs;
  const failedRuns = runs.filter((r) => toneForStatus(r.status) === "critical").length;
  const durations = runs.flatMap((r) => (r.duration_ms !== null ? [r.duration_ms] : []));
  const medianMs = median(durations);
  const slowestMs = durations.length > 0 ? Math.max(...durations) : null;
  const byStatus = [...runs.reduce((m, r) => m.set(r.status, (m.get(r.status) ?? 0) + 1), new Map<string, number>())]
    .map(([status, count]) => ({ label: humanise(status), value: count }))
    .sort((a, b) => b.value - a.value);
  const cronProblems = health.cron_jobs.filter((j) => j.last_status !== null && j.last_status !== "succeeded").length;
  const statuses = [...new Set(runs.map((r) => r.status))].sort();
  const triggers = [...new Set(runs.map((r) => r.trigger))].sort();

  const cronOutcome = (j: (typeof health.cron_jobs)[number]) => j.last_status ?? "never";
  const cronOutcomes = [...new Set(health.cron_jobs.map(cronOutcome))].sort();
  const cronRows: DataRow[] = health.cron_jobs.map((j) => ({
    id: j.name,
    search: `${j.name} ${j.schedule} ${j.active ? "active" : "inactive"} ${j.last_status ? humanise(j.last_status) : "never"}`,
    facets: { outcome: cronOutcome(j), active: j.active ? "active" : "inactive" },
    sort: { job: j.name, schedule: j.schedule, outcome: cronOutcome(j), last: j.last_started_at },
    export: { outcome: j.last_status ? humanise(j.last_status) : "Never run" },
    cells: {
      job: (
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-xs text-foreground">{j.name}</span>
          {!j.active ? <StatusBadge tone="warning">Inactive</StatusBadge> : null}
        </div>
      ),
      schedule: <span className="font-mono text-xs text-foreground-light">{j.schedule}</span>,
      outcome: j.last_status ? (
        <StatusBadge tone={j.last_status === "succeeded" ? "ok" : "critical"}>{humanise(j.last_status)}</StatusBadge>
      ) : (
        <span className="text-xs text-foreground-lighter">never</span>
      ),
      last: (
        <span className="text-xs">
          <DateTime value={j.last_started_at} />
        </span>
      ),
    },
  }));

  const runRows: DataRow[] = runs.map((r, i) => ({
    id: `${r.started_at}-${i}`,
    search: `${r.trigger} ${r.status} ${humanise(r.status)}`,
    facets: { status: r.status, trigger: r.trigger },
    sort: { started: r.started_at, trigger: r.trigger, status: r.status, finished: r.finished_at, duration: r.duration_ms },
    export: { status: humanise(r.status) },
    cells: {
      started: <DateTime value={r.started_at} />,
      trigger: <span className="text-foreground-light">{r.trigger}</span>,
      status: <StatusBadge tone={toneForStatus(r.status)}>{humanise(r.status)}</StatusBadge>,
      finished: r.finished_at ? <DateTime value={r.finished_at} /> : "—",
      duration: <span className="tabular-nums">{r.duration_ms !== null ? `${n(r.duration_ms)} ms` : "—"}</span>,
    },
  }));

  return (
    <>
      <PageHeader
        title="System Health"
        description="Scheduler, worker and configuration status. Worker runs are shared infrastructure, so only timing and status are shown."
        meta={
          <span className="inline-flex items-center gap-1.5 text-xs text-foreground-lighter">
            <DatabaseIcon className="size-3.5" aria-hidden />
            Database time <DateTime value={health.database_time} relative={false} />
          </span>
        }
        actions={
          <Button variant="outline" asChild>
            <Link href="/automation">
              <GaugeIcon /> Automation Control Centre
            </Link>
          </Button>
        }
      />
      {missing.length > 0 ? (
        <Alert variant="destructive">
          <CircleXIcon />
          <AlertTitle>Server configuration incomplete</AlertTitle>
          <AlertDescription>Missing or invalid: {missing.join(", ")}. The worker endpoint will refuse to run.</AlertDescription>
        </Alert>
      ) : null}
      {!health.worker_trigger_configured ? (
        <Alert>
          <TriangleAlertIcon />
          <AlertTitle>Worker trigger not configured</AlertTitle>
          <AlertDescription>
            Supabase Cron cannot reach the worker until the Vault secrets <code>riq_worker_url</code> and{" "}
            <code>riq_worker_secret</code> exist. See docs/DEPLOYMENT.md. Locally, run <code>pnpm worker:dev</code>.
          </AlertDescription>
        </Alert>
      ) : null}

      <section className="space-y-3">
        <SectionHeading title="Configuration" description="Values are never displayed, only whether they are present." />
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <StatusTile
            label="Server secrets"
            icon={KeyRoundIcon}
            tone={missing.length === 0 ? "ok" : "critical"}
            status={missing.length === 0 ? "Present" : "Missing"}
            detail={missing.length === 0 ? "Every required server variable is set." : `${missing.length} missing or invalid.`}
          />
          <StatusTile
            label="Worker trigger (Vault)"
            icon={TimerIcon}
            tone={health.worker_trigger_configured ? "ok" : "warning"}
            status={health.worker_trigger_configured ? "Configured" : "Not configured"}
            detail="Lets Supabase Cron call the worker endpoint."
          />
          <StatusTile
            label="Live side effects (deployment flag)"
            icon={ZapIcon}
            tone={liveFlag ? "critical" : "ok"}
            status={liveFlag ? "Enabled" : "Disabled"}
            detail={liveFlag ? "Live mode can send and charge." : "Nothing is sent or charged from this deployment."}
          />
          <StatusTile
            label="Execution mode"
            icon={FlaskConicalIcon}
            tone={org.execution_mode === "live" ? "critical" : "ok"}
            status={humanise(org.execution_mode)}
            detail={org.execution_mode === "live" ? "Live providers are in use." : "Everything runs in simulation."}
          />
        </div>
      </section>

      <StatCardGrid>
        <StatCard
          label="Scheduled jobs"
          value={n(health.cron_jobs.length)}
          icon={CalendarClockIcon}
          tone={cronProblems > 0 ? "warning" : "default"}
          hint={cronProblems > 0 ? `${n(cronProblems)} with a failed last run` : "No failed last runs"}
        />
        <StatCard label="Recent worker runs" value={n(runs.length)} icon={CpuIcon} tone="brand" hint="Shown below" />
        <StatCard
          label="Worker runs not succeeded"
          value={n(failedRuns)}
          icon={CircleXIcon}
          tone={failedRuns > 0 ? "critical" : "default"}
          hint="Failed or errored, among recent runs"
        />
        <StatCard
          label="Median run time"
          value={medianMs !== null ? `${n(medianMs)} ms` : "—"}
          icon={TimerIcon}
          hint={slowestMs !== null ? `Slowest ${n(slowestMs)} ms` : "No completed runs"}
        />
      </StatCardGrid>

      <div className="grid gap-4 lg:grid-cols-5 lg:gap-6">
        <section className="space-y-3 lg:col-span-3">
          <SectionHeading title="Scheduled jobs (Supabase Cron)" description="Each job's schedule and how its last run ended." />
          <DataTable
            noun="scheduled jobs"
            searchPlaceholder="Job or schedule"
            pageSize={10}
            columns={[
              { key: "job", header: "Job" },
              { key: "schedule", header: "Schedule", hideBelow: "md" },
              { key: "outcome", header: "Last run" },
              { key: "last", header: "Last started", format: "date" },
            ]}
            facets={[
              {
                key: "outcome",
                label: "Last run",
                allLabel: "Any last run",
                options: cronOutcomes.map((o) => ({ value: o, label: o === "never" ? "Never run" : humanise(o) })),
              },
              {
                key: "active",
                label: "Active",
                allLabel: "Active and inactive",
                options: [
                  { value: "active", label: "Active" },
                  { value: "inactive", label: "Inactive" },
                ],
              },
            ]}
            rows={cronRows}
            defaultSort={{ key: "job", dir: "asc" }}
            empty={<EmptyState icon={CalendarClockIcon} title="No scheduled jobs found" description="Has the schedules migration run?" className="py-8" />}
          />
        </section>
        <ChartCard
          title="Recent worker runs by status"
          description={`The ${n(runs.length)} most recent runs`}
          className="lg:col-span-2"
          table={
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Runs</TableHead>
                  <TableHead className="text-right">Share</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {byStatus.map((s) => (
                  <TableRow key={s.label}>
                    <TableCell>{s.label}</TableCell>
                    <TableCell className="text-right tabular-nums">{n(s.value)}</TableCell>
                    <TableCell className="text-right tabular-nums">{runs.length ? Math.round((s.value / runs.length) * 100) : 0}%</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          }
        >
          <DonutChart items={byStatus} centerLabel="runs" />
        </ChartCard>
      </div>

      <section className="space-y-3">
        <SectionHeading title="Recent worker runs" description="Start, trigger, outcome and duration of each run." />
        <DataTable
          noun="runs"
          searchPlaceholder="Trigger or status"
          columns={[
            { key: "started", header: "Started", format: "date" },
            { key: "trigger", header: "Trigger" },
            { key: "status", header: "Status" },
            { key: "finished", header: "Finished", format: "date", hideBelow: "md" },
            { key: "duration", header: "Duration (ms)", align: "right", format: "number", summary: "avg" },
          ]}
          facets={[
            { key: "status", label: "Status", allLabel: "Any status", options: statuses.map((s) => ({ value: s, label: humanise(s) })) },
            { key: "trigger", label: "Trigger", allLabel: "Any trigger", options: triggers.map((t) => ({ value: t, label: t })) },
          ]}
          rows={runRows}
          defaultSort={{ key: "started", dir: "desc" }}
          empty={<EmptyState icon={WorkflowIcon} title="No worker has run yet" description="Runs appear here once the worker is triggered." />}
        />
      </section>
    </>
  );
}
