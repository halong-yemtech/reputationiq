import { CircleCheckIcon, CircleStopIcon, ClipboardPenLineIcon, FilePenLineIcon, PlayIcon, SplitIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { ExperimentForm } from "@/components/analytics/experiment-controls";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { humanise, StatusBadge, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Button } from "@/components/ui/button";
import { EXPERIMENT_METRIC_LABELS, pct } from "@/lib/analytics/labels";
import { fetchExperimentChoices, fetchExperiments } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "A/B Testing" };

const n = (v: number) => v.toLocaleString("en-AU");

export default async function ExperimentsPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "analytics.read")) return <AccessDenied permission="analytics.read" />;
  const client = await createClient();
  const canManage = can(org, "experiments.manage");
  const [experiments, choices] = await Promise.all([
    fetchExperiments(client, org.organisation_id),
    canManage ? fetchExperimentChoices(client, org.organisation_id) : Promise.resolve(null),
  ]);

  const byStatus = (status: string) => experiments.filter((e) => e.status === status).length;
  const running = byStatus("running");
  const drafts = byStatus("draft");
  const completed = byStatus("completed");
  const endedEarly = byStatus("stopped") + byStatus("cancelled");
  const statuses = [...new Set(experiments.map((e) => e.status))].sort();
  const metrics = [...new Set(experiments.map((e) => e.primary_metric))].sort();
  const campaigns = [...new Set(experiments.map((e) => e.campaign_name ?? ""))].sort();

  const rows: DataRow[] = experiments.map((e) => ({
    id: e.id,
    search: `${e.name} ${e.campaign_name ?? ""} ${EXPERIMENT_METRIC_LABELS[e.primary_metric]} ${humanise(e.status)} ${e.hypothesis}`,
    facets: { status: e.status, metric: e.primary_metric, campaign: e.campaign_name ?? "" },
    sort: {
      experiment: e.name,
      campaign: e.campaign_name,
      metric: EXPERIMENT_METRIC_LABELS[e.primary_metric],
      baseline: e.baseline_rate,
      mde: e.minimum_detectable_effect,
      arms: e.arms.length,
      sample: e.sample_size_per_arm,
      planned: e.sample_size_per_arm * e.arms.length,
      duration: e.min_duration_days,
      status: e.status,
      started: e.started_at,
      ended: e.ended_at,
    },
    export: { status: humanise(e.status) },
    cells: {
      baseline: <span className="tabular-nums">{pct(e.baseline_rate)}</span>,
      mde: <span className="tabular-nums">+{pct(e.minimum_detectable_effect)}</span>,
      planned: <span className="tabular-nums">{n(e.sample_size_per_arm * e.arms.length)}</span>,
      duration: <span className="tabular-nums">{n(e.min_duration_days)}</span>,
      ended: e.ended_at ? <DateTime value={e.ended_at} /> : null,
      experiment: (
        <span className="inline-flex flex-wrap items-center gap-2">
          <Link href={`/analytics/experiments/${e.id}`} className="font-medium text-brand-link hover:underline">
            {e.name}
          </Link>
          <SyntheticBadge synthetic={e.is_synthetic} />
        </span>
      ),
      campaign: e.campaign_name ? <span className="text-foreground-light">{e.campaign_name}</span> : "—",
      metric: (
        <div className="whitespace-normal">
          {EXPERIMENT_METRIC_LABELS[e.primary_metric]}
          <div className="text-xs text-foreground-lighter">
            Baseline {pct(e.baseline_rate)}, detect +{pct(e.minimum_detectable_effect)}
          </div>
        </div>
      ),
      arms: <span className="tabular-nums">{e.arms.length}</span>,
      sample: <span className="tabular-nums">{n(e.sample_size_per_arm)}</span>,
      status: <StatusBadge tone={toneForStatus(e.status)}>{humanise(e.status)}</StatusBadge>,
      started: e.started_at ? (
        <span className="text-xs">
          <DateTime value={e.started_at} />
        </span>
      ) : (
        "—"
      ),
    },
  }));

  return (
    <>
      <PageHeader
        title="A/B Testing"
        description="Pre-registered experiments on a campaign's first email. Each prospect is assigned to one arm by a stable hash and stays there; results are only judged once the planned sample and duration are reached, and guardrails stop an arm that raises complaints, unsubscribes or bounces."
        actions={
          choices ? (
            <Button variant="outline" asChild>
              <a href="#register-experiment">
                <ClipboardPenLineIcon /> Register an experiment
              </a>
            </Button>
          ) : null
        }
      />
      <StatCardGrid>
        <StatCard
          label="Running"
          value={n(running)}
          icon={PlayIcon}
          tone={running > 0 ? "info" : "default"}
          hint="Assigning prospects to arms now"
        />
        <StatCard label="Drafts" value={n(drafts)} icon={FilePenLineIcon} hint="Registered, not started" />
        <StatCard
          label="Completed"
          value={n(completed)}
          icon={CircleCheckIcon}
          tone={completed > 0 ? "brand" : "default"}
          hint="Planned sample and duration reached"
        />
        <StatCard
          label="Stopped or cancelled"
          value={n(endedEarly)}
          icon={CircleStopIcon}
          tone={endedEarly > 0 ? "warning" : "default"}
          hint="Inconclusive by design: no winner declared"
        />
      </StatCardGrid>
      <DataTable
        noun="experiments"
        searchPlaceholder="Experiment, campaign or metric"
        columns={[
          { key: "experiment", header: "Experiment" },
          { key: "campaign", header: "Campaign", hideBelow: "md" },
          { key: "metric", header: "Primary metric" },
          { key: "baseline", header: "Baseline rate", align: "right", format: "percent", hidden: true },
          { key: "mde", header: "Detectable effect", align: "right", format: "percent", hidden: true },
          { key: "arms", header: "Arms", align: "right", format: "count", summary: "sum", hideBelow: "lg" },
          { key: "sample", header: "Sample per arm", align: "right", format: "count", hideBelow: "lg" },
          { key: "planned", header: "Planned sample", align: "right", format: "count", summary: "sum", hidden: true },
          { key: "duration", header: "Minimum days", align: "right", format: "number", summary: "avg", hidden: true },
          { key: "status", header: "Status" },
          { key: "started", header: "Started", format: "date", hideBelow: "md" },
          { key: "ended", header: "Ended", format: "date", hidden: true },
        ]}
        facets={[
          { key: "status", label: "Status", allLabel: "Any status", options: statuses.map((s) => ({ value: s, label: humanise(s) })) },
          { key: "metric", label: "Primary metric", allLabel: "Any metric", options: metrics.map((m) => ({ value: m, label: EXPERIMENT_METRIC_LABELS[m] })) },
          { key: "campaign", label: "Campaign", allLabel: "Any campaign", options: campaigns.map((c) => ({ value: c, label: c || "No campaign" })) },
        ]}
        rows={rows}
        empty={
          <EmptyState
            icon={SplitIcon}
            title="No experiments yet"
            description={
              choices
                ? "Register one below to test a campaign's first email against an approved variant."
                : "Experiments appear here once someone with permission to manage them registers one."
            }
          />
        }
      />
      {choices ? (
        <div id="register-experiment" className="scroll-mt-6">
          <SectionCard
            title="Register an experiment"
            icon={ClipboardPenLineIcon}
            description={
              <>
                Arm A is the campaign&apos;s current first email. Variants must be approved template versions; the experiment is saved as a
                draft and changes nothing until you start it.
              </>
            }
          >
            <ExperimentForm choices={choices} />
          </SectionCard>
        </div>
      ) : null}
    </>
  );
}
