"use client";

import { ArchiveXIcon, CircleCheckBigIcon, RotateCcwIcon, Trash2Icon } from "lucide-react";
import { toast } from "sonner";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { ReasonDialog } from "@/components/common/reason-dialog";
import { StatusBadge } from "@/components/common/status-badge";
import { Button } from "@/components/ui/button";
import type { DeadLetterRow } from "@/lib/data/queries";
import { discardDeadLetter, retryDeadLetter } from "@/server/actions/automation";

const options = (values: Iterable<string>) => [...new Set(values)].sort().map((value) => ({ value, label: value }));

export function DeadLettersCard({
  rows,
  canManage,
  onChanged,
}: {
  rows: DeadLetterRow[];
  canManage: boolean;
  onChanged: () => void;
}) {
  const data: DataRow[] = rows.map((row) => ({
    id: row.id,
    search: `${row.handler_key} ${row.queue_name} ${row.error_class ?? "unknown"} ${row.last_error ?? ""}`,
    facets: { handler: row.handler_key, errorClass: row.error_class ?? "unknown", queue: row.queue_name },
    sort: { handler: row.handler_key, failure: row.error_class ?? "unknown", attempts: row.attempts, queue: row.queue_name, failed: row.failed_at },
    export: { failure: `${row.error_class ?? "unknown"}: ${row.last_error ?? "No error message"}` },
    cells: {
      handler: <span className="font-mono text-xs">{row.handler_key}</span>,
      failure: (
        <div className="flex max-w-md flex-col gap-1">
          <StatusBadge tone="critical" className="w-fit">
            {row.error_class ?? "unknown"} · {row.attempts} attempt{row.attempts === 1 ? "" : "s"}
          </StatusBadge>
          <span className="line-clamp-2 text-xs whitespace-normal text-foreground-lighter" title={row.last_error ?? undefined}>
            {row.last_error ?? "No error message"}
          </span>
        </div>
      ),
      attempts: <span className="tabular-nums">{row.attempts}</span>,
      queue: <span className="font-mono text-xs text-foreground-lighter">{row.queue_name}</span>,
      failed: <DateTime value={row.failed_at} />,
      actions: (
        <div className="flex justify-end gap-2">
          <ReasonDialog
            trigger={
              <Button size="sm" variant="outline" disabled={!canManage}>
                <RotateCcwIcon /> Replay
              </Button>
            }
            title="Replay this job?"
            description="The job is queued again with its original payload and a fresh retry budget."
            confirmLabel="Replay"
            reasonLabel="Note"
            required={false}
            onConfirm={async (note) => {
              const result = await retryDeadLetter({ deadLetterId: row.id, note });
              if (result.ok) {
                toast.success("Job re-queued.");
                onChanged();
              }
              return result;
            }}
          />
          <ReasonDialog
            trigger={
              <Button size="sm" variant="ghost" disabled={!canManage}>
                <Trash2Icon /> Discard
              </Button>
            }
            title="Discard this job?"
            description="The job will not run again. Record why so the decision can be reviewed later."
            confirmLabel="Discard"
            reasonLabel="Why discard it?"
            required
            destructive
            onConfirm={async (note) => {
              const result = await discardDeadLetter({ deadLetterId: row.id, note });
              if (result.ok) {
                toast.success("Dead letter discarded.");
                onChanged();
              }
              return result;
            }}
          />
        </div>
      ),
    },
  }));

  return (
    <SectionCard
      title="Dead letters"
      icon={ArchiveXIcon}
      description="Jobs that failed permanently or used up their retries. Replay re-queues the job with a fresh retry budget (the handler must be idempotent); discard closes it with a note. Both are audited."
      actions={rows.length > 0 ? <StatusBadge tone="critical">{rows.length.toLocaleString("en-AU")} open</StatusBadge> : null}
    >
      {rows.length === 0 ? (
        <EmptyState icon={CircleCheckBigIcon} title="Nothing needs attention" description="No job is waiting for an operator decision." className="py-8" />
      ) : (
        <div className="-mx-(--card-px) -my-(--card-py)">
          <DataTable
            className="rounded-none border-0 shadow-none [--card-px:0px] [--card-py:0px]"
            noun="dead letters"
            searchPlaceholder="Handler, queue or error"
            columns={[
              { key: "handler", header: "Handler" },
              { key: "failure", header: "Failure" },
              { key: "attempts", header: "Attempts", align: "right", format: "count", summary: "sum", hidden: true },
              { key: "queue", header: "Queue", hideBelow: "md" },
              { key: "failed", header: "Failed", format: "date" },
              { key: "actions", header: "Actions", srOnlyHeader: true, align: "right" },
            ]}
            facets={[
              { key: "handler", label: "Job type", allLabel: "Any job type", options: options(rows.map((r) => r.handler_key)) },
              { key: "errorClass", label: "Error class", allLabel: "Any error class", options: options(rows.map((r) => r.error_class ?? "unknown")) },
              { key: "queue", label: "Queue", allLabel: "Any queue", options: options(rows.map((r) => r.queue_name)) },
            ]}
            rows={data}
            defaultSort={{ key: "failed", dir: "desc" }}
          />
        </div>
      )}
    </SectionCard>
  );
}
