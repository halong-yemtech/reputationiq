"use client";

import { useQuery } from "@tanstack/react-query";
import {
  CheckIcon,
  CircleAlertIcon,
  CircleCheckBigIcon,
  EyeIcon,
  InboxIcon,
  ListIcon,
  RepeatIcon,
  RotateCcwIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { EmptyState } from "@/components/common/empty-state";
import { ReasonDialog } from "@/components/common/reason-dialog";
import { TableSkeleton } from "@/components/common/skeletons";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EXCEPTION_FILTERS, fetchExceptions, queryKeys, type ExceptionFilter, type ExceptionRow } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/client";
import { exceptionRecordMachine, nextStates } from "@/lib/state-machines/definitions";
import { updateExceptionStatus } from "@/server/actions/automation";
import { useDebouncedCallback } from "@/hooks/use-debounced-callback";
import { useOrganisationEvents } from "@/hooks/use-organisation-events";

type Status = ExceptionRow["status"];

const ACTIONS: Record<Exclude<Status, "open"> | "reopen", { label: string; icon: typeof CheckIcon; needsNote: boolean }> = {
  acknowledged: { label: "Acknowledge", icon: EyeIcon, needsNote: false },
  resolved: { label: "Resolve", icon: CheckIcon, needsNote: true },
  dismissed: { label: "Dismiss", icon: XIcon, needsNote: true },
  reopen: { label: "Reopen", icon: RotateCcwIcon, needsNote: false },
};

const FILTER_ICONS: Record<ExceptionFilter, LucideIcon> = {
  active: CircleAlertIcon,
  resolved: CircleCheckBigIcon,
  all: ListIcon,
};

const SEVERITY_RANK: Record<ExceptionRow["severity"], number> = { critical: 4, error: 3, warning: 2, info: 1 };
const SEVERITIES = ["critical", "error", "warning", "info"] as const;

export function ExceptionsList({
  organisationId,
  initialRows,
  canManage,
}: {
  organisationId: string;
  initialRows: ExceptionRow[];
  canManage: boolean;
}) {
  const supabase = useMemo(() => createClient(), []);
  const [filter, setFilter] = useState<ExceptionFilter>("active");
  const query = useQuery({
    queryKey: queryKeys.exceptions(organisationId, filter),
    queryFn: () => fetchExceptions(supabase, organisationId, filter),
    initialData: filter === "active" ? initialRows : undefined,
    refetchInterval: 20_000,
  });
  const refetch = useDebouncedCallback(() => void query.refetch(), 400);
  useOrganisationEvents(organisationId, (e) => {
    if (e.entity_type === "exception_record") refetch();
  });

  const change = (row: ExceptionRow, status: Status) => async (note: string | undefined) => {
    const result = await updateExceptionStatus({ exceptionId: row.id, status, note });
    if (result.ok) {
      toast.success(`Exception ${status === "open" ? "reopened" : status}.`);
      void query.refetch();
    }
    return result;
  };

  const rows = query.data ?? [];
  const categories = [...new Set(rows.map((r) => r.category))].sort();
  const statuses = [...new Set(rows.map((r) => r.status))].sort();

  const tableRows: DataRow[] = rows.map((row) => ({
    id: row.id,
    search: `${row.title} ${row.detail ?? ""} ${row.category} ${humanise(row.severity)} ${humanise(row.status)} ${row.resolution_note ?? ""}`,
    facets: { severity: row.severity, category: row.category, status: row.status },
    sort: {
      severity: SEVERITY_RANK[row.severity],
      exception: row.title.toLowerCase(),
      category: row.category,
      status: row.status,
      seen: row.occurrence_count,
      first_seen: row.first_seen_at,
      last_seen: row.last_seen_at,
    },
    export: { severity: humanise(row.severity), exception: row.title, status: humanise(row.status) },
    cells: {
      category: <span className="font-mono text-xs">{row.category}</span>,
      first_seen: <DateTime value={row.first_seen_at} />,
      severity: <StatusBadge tone={toneForStatus(row.severity)}>{humanise(row.severity)}</StatusBadge>,
      exception: (
        <div className="max-w-xl min-w-56 space-y-0.5 whitespace-normal">
          <div className="font-medium text-foreground">{row.title}</div>
          {row.detail ? <p className="text-[13px] text-foreground-lighter">{row.detail}</p> : null}
          <p className="font-mono text-[11px] text-foreground-lighter">{row.category}</p>
        </div>
      ),
      status: (
        <div className="max-w-56 space-y-1 whitespace-normal">
          <StatusBadge tone={toneForStatus(row.status)}>{humanise(row.status)}</StatusBadge>
          {row.resolution_note ? <p className="text-xs text-foreground-lighter">Note: {row.resolution_note}</p> : null}
        </div>
      ),
      seen: (
        <span className="inline-flex items-center gap-1 tabular-nums" title={`Seen ${row.occurrence_count} times`}>
          <RepeatIcon className="size-3.5 text-foreground-lighter" aria-hidden />
          {row.occurrence_count}×
        </span>
      ),
      last_seen: (
        <span className="text-xs">
          <DateTime value={row.last_seen_at} />
          <span className="block text-foreground-lighter">
            first <DateTime value={row.first_seen_at} />
          </span>
        </span>
      ),
      actions: canManage ? (
        <div className="flex flex-wrap justify-end gap-2">
          {nextStates(exceptionRecordMachine, row.status).map((to) => {
            const key = to === "open" ? "reopen" : to;
            const action = ACTIONS[key as keyof typeof ACTIONS];
            const Icon = action.icon;
            return (
              <ReasonDialog
                key={to}
                trigger={
                  <Button size="sm" variant="outline">
                    <Icon /> {action.label}
                  </Button>
                }
                title={`${action.label}: ${row.title}`}
                description={
                  action.needsNote ? "Record what was done so the outcome can be audited." : "This change is recorded in the audit log."
                }
                confirmLabel={action.label}
                reasonLabel="Note"
                required={action.needsNote}
                onConfirm={change(row, to)}
              />
            );
          })}
        </div>
      ) : null,
    },
  }));

  return (
    <div className="space-y-4">
      <Tabs value={filter} onValueChange={(v) => setFilter(v as ExceptionFilter)}>
        <TabsList>
          {EXCEPTION_FILTERS.map((f) => {
            const Icon = FILTER_ICONS[f];
            return (
              <TabsTrigger key={f} value={f}>
                <Icon aria-hidden />
                {humanise(f)}
              </TabsTrigger>
            );
          })}
        </TabsList>
      </Tabs>
      {query.isPending ? (
        <div aria-busy="true" aria-label="Loading exceptions">
          <TableSkeleton rows={6} columns={5} />
        </div>
      ) : query.isError && !query.data ? (
        <Alert variant="destructive">
          <CircleAlertIcon />
          <AlertTitle>Exceptions could not be loaded</AlertTitle>
          <AlertDescription>The list is retried automatically every 20 seconds.</AlertDescription>
        </Alert>
      ) : (
        <DataTable
          key={filter}
          noun="exceptions"
          searchPlaceholder="Title, detail or category"
          columns={[
            { key: "severity", header: "Severity" },
            { key: "exception", header: "Exception" },
            { key: "category", header: "Category", hidden: true },
            { key: "status", header: "Status" },
            { key: "seen", header: "Seen", align: "right", format: "count", summary: "sum", hideBelow: "md" },
            { key: "first_seen", header: "First seen", format: "date", hidden: true },
            { key: "last_seen", header: "Last seen", format: "date", hideBelow: "lg" },
            ...(canManage ? [{ key: "actions", header: "Actions", srOnlyHeader: true, align: "right" as const }] : []),
          ]}
          facets={[
            {
              key: "severity",
              label: "Severity",
              allLabel: "Any severity",
              options: SEVERITIES.filter((s) => rows.some((r) => r.severity === s)).map((s) => ({ value: s, label: humanise(s) })),
            },
            { key: "status", label: "Status", allLabel: "Any status", options: statuses.map((s) => ({ value: s, label: humanise(s) })) },
            { key: "category", label: "Category", allLabel: "Any category", options: categories.map((c) => ({ value: c, label: c })) },
          ]}
          rows={tableRows}
          empty={
            filter === "active" ? (
              <EmptyState icon={CircleCheckBigIcon} title="No open exceptions" description="Automation is not waiting on anyone." />
            ) : (
              <EmptyState icon={InboxIcon} title="Nothing here" />
            )
          }
        />
      )}
    </div>
  );
}
