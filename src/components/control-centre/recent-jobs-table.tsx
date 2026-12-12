"use client";

import { HistoryIcon, ListChecksIcon, type LucideIcon } from "lucide-react";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import type { JobRow } from "@/lib/data/queries";

const options = (values: Iterable<string>, label: (v: string) => string = humanise) =>
  [...new Set(values)].sort().map((value) => ({ value, label: label(value) }));

/**
 * Recent background jobs over the loaded rows: search, filters by status,
 * job type and queue, sorting, totals, analysis and CSV export. Sits flush
 * inside its card.
 */
export function RecentJobsTable({
  rows,
  title = "Recent jobs",
  description = "The 50 most recent background jobs.",
  emptyText = "No jobs yet. Run a self-test to see one.",
  icon = HistoryIcon,
}: {
  rows: JobRow[];
  title?: string;
  description?: string;
  emptyText?: string;
  icon?: LucideIcon;
}) {
  const data: DataRow[] = rows.map((r) => ({
    id: r.id,
    search: `${r.handler_key} ${r.queue_name} ${humanise(r.status)} ${r.waiting_reason ?? ""} ${r.last_error_class ?? ""} ${r.last_error ?? ""}`,
    facets: { status: r.status, handler: r.handler_key, queue: r.queue_name },
    sort: {
      handler: r.handler_key,
      status: r.status,
      attempts: r.attempts,
      maxAttempts: r.max_attempts,
      queue: r.queue_name,
      created: r.created_at,
      completed: r.completed_at,
    },
    export: { status: `${humanise(r.status)}${r.waiting_reason ? ` (${r.waiting_reason})` : ""}` },
    cells: {
      handler: (
        <span className="inline-flex items-center gap-1.5">
          <span className="font-mono text-xs text-foreground">{r.handler_key}</span>
          <SyntheticBadge synthetic={r.is_synthetic} />
        </span>
      ),
      status: (
        <div className="flex flex-col gap-0.5">
          <StatusBadge tone={toneForStatus(r.status)} className="w-fit">
            {humanise(r.status)}
          </StatusBadge>
          {r.waiting_reason ? <span className="text-xs text-foreground-lighter">{r.waiting_reason}</span> : null}
          {r.last_error && r.status !== "succeeded" ? (
            <span className="line-clamp-1 max-w-xs text-xs whitespace-normal text-foreground-lighter" title={r.last_error}>
              {r.last_error}
            </span>
          ) : null}
        </div>
      ),
      attempts: (
        <span className="tabular-nums">
          {r.attempts}/{r.max_attempts}
        </span>
      ),
      maxAttempts: <span className="tabular-nums">{r.max_attempts}</span>,
      queue: <span className="font-mono text-xs text-foreground-lighter">{r.queue_name}</span>,
      created: <DateTime value={r.created_at} />,
      completed: r.completed_at ? <DateTime value={r.completed_at} /> : null,
    },
  }));

  return (
    <SectionCard title={title} icon={icon} description={description}>
      {rows.length === 0 ? (
        <EmptyState icon={ListChecksIcon} title={emptyText} className="py-8" />
      ) : (
        <div className="-mx-(--card-px) -my-(--card-py)">
          <DataTable
            className="rounded-none border-0 shadow-none [--card-px:0px] [--card-py:0px]"
            noun="jobs"
            searchPlaceholder="Handler, queue or error"
            columns={[
              { key: "handler", header: "Handler" },
              { key: "status", header: "Status" },
              { key: "attempts", header: "Attempts", align: "right", format: "number", summary: "avg" },
              { key: "maxAttempts", header: "Max attempts", align: "right", format: "count", hidden: true },
              { key: "queue", header: "Queue" },
              { key: "created", header: "Created", format: "date" },
              { key: "completed", header: "Completed", format: "date", hidden: true },
            ]}
            facets={[
              { key: "status", label: "Status", allLabel: "Any status", options: options(rows.map((r) => r.status)) },
              { key: "handler", label: "Job type", allLabel: "Any job type", options: options(rows.map((r) => r.handler_key), (v) => v) },
              { key: "queue", label: "Queue", allLabel: "Any queue", options: options(rows.map((r) => r.queue_name), (v) => v) },
            ]}
            rows={data}
            defaultSort={{ key: "created", dir: "desc" }}
          />
        </div>
      )}
    </SectionCard>
  );
}
