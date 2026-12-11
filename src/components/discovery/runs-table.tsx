import Link from "next/link";
import { DateTime } from "@/components/common/date-time";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { RunRow } from "@/lib/data/queries";
import { formatAudMicros } from "@/lib/money";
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

export function RunsTable({
  runs,
  campaignNames,
  canManage,
  emptyText = "No runs yet.",
}: {
  runs: RunRow[];
  /** When given, each run shows and links its campaign. */
  campaignNames?: Map<string, string>;
  canManage: boolean;
  emptyText?: string;
}) {
  if (runs.length === 0) return <p className="p-4 text-sm text-foreground-light">{emptyText}</p>;
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Run</TableHead>
          <TableHead>Status</TableHead>
          <TableHead className="text-right">Segments</TableHead>
          <TableHead className="text-right">Pages</TableHead>
          <TableHead className="text-right">New / matched / filtered</TableHead>
          <TableHead className="text-right">Cost / budget</TableHead>
          <TableHead>Started</TableHead>
          {canManage ? <TableHead className="text-right">Controls</TableHead> : null}
        </TableRow>
      </TableHeader>
      <TableBody>
        {runs.map((run) => {
          const note = runNote(run);
          return (
            <TableRow key={run.id}>
              <TableCell className="align-top">
                <div className="flex items-center gap-2">
                  <Link href={`/discovery/runs/${run.id}`} className="font-medium text-brand-link hover:underline">
                    #{run.run_number}
                  </Link>
                  <SyntheticBadge synthetic={run.is_synthetic} />
                </div>
                {campaignNames ? (
                  <Link href={`/discovery/${run.campaign_id}`} className="text-xs text-foreground-light hover:underline">
                    {campaignNames.get(run.campaign_id) ?? "Campaign"}
                  </Link>
                ) : null}
                <div className="text-xs text-foreground-lighter">{humanise(run.trigger)}</div>
              </TableCell>
              <TableCell className="max-w-64 align-top whitespace-normal">
                <StatusBadge tone={toneForStatus(run.status)}>{humanise(run.status)}</StatusBadge>
                {note ? <p className="mt-1 text-xs text-foreground-light">{note}</p> : null}
                {run.failover_count > 0 ? (
                  <p className="mt-1 text-xs text-warning">
                    Failed over {run.failover_count}× to the fallback provider.
                  </p>
                ) : null}
              </TableCell>
              <TableCell className="text-right align-top tabular-nums">
                {run.segments_completed} / {run.segments_total}
              </TableCell>
              <TableCell className="text-right align-top tabular-nums">{run.pages_fetched}</TableCell>
              <TableCell className="text-right align-top tabular-nums">
                {run.businesses_new} / {run.businesses_matched} / {run.businesses_filtered}
                {run.candidates_created > 0 ? (
                  <div className="text-xs text-foreground-light">{run.candidates_created} possible duplicates</div>
                ) : null}
              </TableCell>
              <TableCell className="text-right align-top tabular-nums">
                {formatAudMicros(run.cost_micros)} / {formatAudMicros(run.budget_micros)}
              </TableCell>
              <TableCell className="align-top">
                <DateTime value={run.started_at ?? run.queued_at} />
              </TableCell>
              {canManage ? (
                <TableCell className="align-top">
                  <RunControls run={run} />
                </TableCell>
              ) : null}
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
