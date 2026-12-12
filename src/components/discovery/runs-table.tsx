import { HistoryIcon, ShuffleIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { EmptyState } from "@/components/common/empty-state";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import type { RunRow } from "@/lib/data/queries";
import { formatAudMicros } from "@/lib/money";
import { MiniMeter } from "./mini-meter";
import { RunControls } from "./run-controls";

const ACTIVE = new Set(["queued", "running"]);

export function hasActiveRun(runs: readonly RunRow[]): boolean {
  return runs.some((r) => ACTIVE.has(r.status));
}

/** Why a run is paused, failed or waiting, in words. */
export function runNote(run: RunRow): string | null {
  if (run.status === "paused") {
    return run.pause_reason === "budget_exhausted" ? "Budget reached. Resume with additional budget to continue." : "Paused by staff.";
  }
  if (run.status === "failed") return run.failure_reason;
  return run.waiting_reason;
}

/**
 * Discovery runs: searchable and sortable, with each run's progress, results,
 * spend against its budget and (for discovery.manage) its controls.
 */
export function RunsTable({
  runs,
  campaignNames,
  canManage,
  emptyText = "No runs yet.",
  emptyDescription,
  emptyAction,
}: {
  runs: RunRow[];
  /** When given, each run shows and links its campaign. */
  campaignNames?: Map<string, string>;
  canManage: boolean;
  emptyText?: string;
  emptyDescription?: ReactNode;
  emptyAction?: ReactNode;
}) {
  const statuses = [...new Set(runs.map((r) => r.status))].sort();
  const triggers = [...new Set(runs.map((r) => r.trigger))].sort();
  const campaigns = campaignNames ? [...new Set(runs.map((r) => r.campaign_id))] : [];

  const rows: DataRow[] = runs.map((run) => {
    const note = runNote(run);
    const campaign = campaignNames ? (campaignNames.get(run.campaign_id) ?? "Campaign") : null;
    return {
      id: run.id,
      search: `#${run.run_number} ${run.run_number} ${campaign ?? ""} ${run.trigger} ${humanise(run.trigger)} ${run.status} ${humanise(run.status)} ${note ?? ""}`,
      facets: { status: run.status, trigger: run.trigger, campaign: run.campaign_id },
      sort: {
        run: run.run_number,
        campaign,
        trigger: run.trigger,
        status: run.status,
        segments: run.segments_total > 0 ? run.segments_completed / run.segments_total : 0,
        pages: run.pages_fetched,
        results: run.businesses_new,
        new: run.businesses_new,
        matched: run.businesses_matched,
        filtered: run.businesses_filtered,
        duplicates: run.candidates_created,
        cost: run.cost_micros,
        budget: run.budget_micros,
        started: run.started_at ?? run.queued_at,
        finished: run.finished_at,
      },
      export: {
        run: `#${run.run_number}`,
        trigger: humanise(run.trigger),
        status: humanise(run.status),
        results: `${run.businesses_new} / ${run.businesses_matched} / ${run.businesses_filtered}`,
      },
      cells: {
        run: (
          <div className="min-w-28">
            <div className="flex items-center gap-2">
              <Link href={`/discovery/runs/${run.id}`} className="font-medium text-brand-link tabular-nums hover:underline">
                #{run.run_number}
              </Link>
              <SyntheticBadge synthetic={run.is_synthetic} />
            </div>
            {campaign !== null ? (
              <Link href={`/discovery/${run.campaign_id}`} className="block max-w-48 truncate text-xs text-foreground-light hover:underline">
                {campaign}
              </Link>
            ) : null}
            <div className="text-xs text-foreground-lighter">{humanise(run.trigger)}</div>
          </div>
        ),
        status: (
          <div className="max-w-64 whitespace-normal">
            <StatusBadge tone={toneForStatus(run.status)}>{humanise(run.status)}</StatusBadge>
            {note ? <p className="mt-1 text-xs text-foreground-light">{note}</p> : null}
            {run.failover_count > 0 ? (
              <p className="mt-1 flex items-center gap-1 text-xs text-warning">
                <ShuffleIcon className="size-3 shrink-0" aria-hidden />
                Failed over {run.failover_count}× to the fallback provider.
              </p>
            ) : null}
          </div>
        ),
        segments: (
          <div className="flex flex-col items-end tabular-nums">
            <span>
              {run.segments_completed} / {run.segments_total}
            </span>
            <MiniMeter value={run.segments_completed} max={run.segments_total} warnAt={2} className="w-16" />
          </div>
        ),
        pages: <span className="tabular-nums">{run.pages_fetched}</span>,
        results: (
          <div className="tabular-nums">
            {run.businesses_new} / {run.businesses_matched} / {run.businesses_filtered}
            {run.candidates_created > 0 ? <div className="text-xs text-warning">{run.candidates_created} possible duplicates</div> : null}
          </div>
        ),
        cost: (
          <div className="flex flex-col items-end tabular-nums">
            <span>
              {formatAudMicros(run.cost_micros)} <span className="text-foreground-lighter">/ {formatAudMicros(run.budget_micros)}</span>
            </span>
            <MiniMeter value={run.cost_micros} max={run.budget_micros} />
          </div>
        ),
        campaign: campaign ?? "—",
        trigger: humanise(run.trigger),
        new: <span className="tabular-nums">{run.businesses_new}</span>,
        matched: <span className="tabular-nums">{run.businesses_matched}</span>,
        filtered: <span className="tabular-nums">{run.businesses_filtered}</span>,
        duplicates: <span className="tabular-nums">{run.candidates_created}</span>,
        budget: <span className="tabular-nums">{formatAudMicros(run.budget_micros)}</span>,
        started: <DateTime value={run.started_at ?? run.queued_at} />,
        finished: run.finished_at ? <DateTime value={run.finished_at} /> : "—",
        controls: canManage ? <RunControls run={run} /> : null,
      },
    };
  });

  return (
    <DataTable
      noun="runs"
      searchPlaceholder={campaignNames ? "Run number, campaign or trigger" : "Run number or trigger"}
      columns={[
        { key: "run", header: "Run", sortable: true },
        ...(campaignNames ? [{ key: "campaign", header: "Campaign", hidden: true }] : []),
        { key: "trigger", header: "Trigger", hidden: true },
        { key: "status", header: "Status", sortable: true },
        { key: "segments", header: "Segments", align: "right", sortable: true, hideBelow: "md", format: "percent" },
        { key: "pages", header: "Pages", align: "right", sortable: true, hideBelow: "lg", format: "count", summary: "sum" },
        { key: "results", header: "New / matched / filtered", align: "right", sortable: true, hideBelow: "lg" },
        { key: "new", header: "New businesses", align: "right", format: "count", summary: "sum", hidden: true },
        { key: "matched", header: "Matched", align: "right", format: "count", summary: "sum", hidden: true },
        { key: "filtered", header: "Filtered out", align: "right", format: "count", summary: "sum", hidden: true },
        { key: "duplicates", header: "Possible duplicates", align: "right", format: "count", summary: "sum", hidden: true },
        { key: "cost", header: "Cost / budget", align: "right", sortable: true, hideBelow: "md", format: "aud_micros", summary: "sum" },
        { key: "budget", header: "Budget", align: "right", format: "aud_micros", summary: "sum", hidden: true },
        { key: "started", header: "Started", sortable: true, format: "date" },
        { key: "finished", header: "Finished", format: "date", hidden: true },
        ...(canManage ? [{ key: "controls", header: "Controls", align: "right" as const, srOnlyHeader: true }] : []),
      ]}
      facets={[
        ...(statuses.length > 1
          ? [{ key: "status", label: "Status", allLabel: "Any status", options: statuses.map((s) => ({ value: s, label: humanise(s) })) }]
          : []),
        ...(campaignNames && campaigns.length > 1
          ? [
              {
                key: "campaign",
                label: "Campaign",
                allLabel: "All campaigns",
                options: campaigns
                  .map((id) => ({ value: id, label: campaignNames.get(id) ?? "Campaign" }))
                  .sort((a, b) => a.label.localeCompare(b.label, "en-AU")),
              },
            ]
          : []),
        ...(triggers.length > 1
          ? [{ key: "trigger", label: "Trigger", allLabel: "Any trigger", options: triggers.map((t) => ({ value: t, label: humanise(t) })) }]
          : []),
      ]}
      rows={rows}
      empty={<EmptyState icon={HistoryIcon} title={emptyText} description={emptyDescription} action={emptyAction} />}
    />
  );
}
