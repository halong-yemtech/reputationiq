import { ArchiveXIcon, CircleCheckBigIcon, ClockIcon, LayersIcon, RepeatIcon, type LucideIcon } from "lucide-react";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { SectionCard } from "@/components/common/detail";
import type { ControlCentreSnapshot } from "@/lib/control-centre/snapshot";
import { QUEUES } from "@/lib/jobs/types";
import { cn } from "@/lib/utils";

const QUEUE_LABELS: Record<string, string> = {
  jobs_critical: "Critical",
  jobs_default: "Default",
  jobs_bulk: "Bulk",
};

function Figure({ label, value, icon: Icon, tone }: { label: string; value: number; icon: LucideIcon; tone?: "warning" | "critical" }) {
  return (
    <div className="flex items-center gap-2.5 rounded-lg border bg-surface-100 px-3 py-2">
      <Icon
        className={cn("size-4 shrink-0", tone === "critical" ? "text-destructive" : tone === "warning" ? "text-warning" : "text-foreground-lighter")}
        aria-hidden
      />
      <div className="min-w-0">
        <p className="text-base leading-tight font-semibold text-foreground tabular-nums">{value.toLocaleString("en-AU")}</p>
        <p className="truncate text-[11px] text-foreground-lighter">{label}</p>
      </div>
    </div>
  );
}

export function QueuesCard({ snapshot }: { snapshot: ControlCentreSnapshot }) {
  const byName = new Map(snapshot.queues.map((q) => [q.queue_name, q]));
  const rows: DataRow[] = QUEUES.map((name, i) => {
    const q = byName.get(name);
    const counts = { ready: q?.ready ?? 0, scheduled: q?.scheduled ?? 0, running: q?.running ?? 0 };
    return {
      id: name,
      search: `${QUEUE_LABELS[name] ?? name} ${name}`,
      sort: { queue: i + 1, ...counts },
      export: { queue: QUEUE_LABELS[name] ?? name },
      cells: {
        queue: (
          <span className="inline-flex items-center gap-2">
            <span className="flex size-5 items-center justify-center rounded bg-surface-200 text-[11px] font-medium text-foreground-light tabular-nums" aria-hidden>
              {i + 1}
            </span>
            {QUEUE_LABELS[name]}
          </span>
        ),
        ready: <span className="tabular-nums">{counts.ready}</span>,
        scheduled: <span className="tabular-nums">{counts.scheduled}</span>,
        running: <span className="tabular-nums">{counts.running}</span>,
      },
    };
  });
  return (
    <SectionCard
      title="Queues"
      icon={LayersIcon}
      description={`Workers drain queues in priority order. Last 24 hours: ${snapshot.last_24h.succeeded} succeeded, ${snapshot.last_24h.dead_lettered} dead-lettered.`}
      contentClassName="space-y-4"
    >
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Figure label="Succeeded (24 h)" value={snapshot.last_24h.succeeded} icon={CircleCheckBigIcon} />
        <Figure
          label="Dead-lettered (24 h)"
          value={snapshot.last_24h.dead_lettered}
          icon={ArchiveXIcon}
          tone={snapshot.last_24h.dead_lettered > 0 ? "critical" : undefined}
        />
        <Figure
          label="Retry scheduled"
          value={snapshot.jobs.retry_scheduled}
          icon={RepeatIcon}
          tone={snapshot.jobs.retry_scheduled > 0 ? "warning" : undefined}
        />
        <Figure label="Deferred" value={snapshot.jobs.deferred} icon={ClockIcon} tone={snapshot.jobs.deferred > 0 ? "warning" : undefined} />
      </div>
      <div className="-mx-(--card-px) -mb-(--card-py) border-t">
        <DataTable
          className="rounded-none border-0 shadow-none [--card-px:0px] [--card-py:0px]"
          noun="queues"
          searchPlaceholder={null}
          columns={[
            { key: "queue", header: "Queue" },
            { key: "ready", header: "Ready", align: "right", format: "count", summary: "sum" },
            { key: "scheduled", header: "Scheduled", align: "right", format: "count", summary: "sum" },
            { key: "running", header: "Running", align: "right", format: "count", summary: "sum" },
          ]}
          rows={rows}
        />
      </div>
    </SectionCard>
  );
}
