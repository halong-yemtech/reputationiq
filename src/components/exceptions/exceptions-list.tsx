"use client";

import { useQuery } from "@tanstack/react-query";
import { CheckIcon, EyeIcon, RotateCcwIcon, XIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { DateTime } from "@/components/common/date-time";
import { ReasonDialog } from "@/components/common/reason-dialog";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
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
  return (
    <div className="space-y-3">
      <Tabs value={filter} onValueChange={(v) => setFilter(v as ExceptionFilter)}>
        <TabsList>
          {EXCEPTION_FILTERS.map((f) => (
            <TabsTrigger key={f} value={f}>
              {humanise(f)}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <Card>
        <CardContent className="p-0">
          {query.isPending ? (
            <p className="p-4 text-sm text-muted-foreground">Loading…</p>
          ) : rows.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">
              {filter === "active" ? "No open exceptions. Automation is not waiting on anyone." : "Nothing here."}
            </p>
          ) : (
            <ul className="divide-y">
              {rows.map((row) => (
                <li key={row.id} className="flex flex-col gap-3 px-4 py-3 lg:flex-row lg:items-start">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusBadge tone={toneForStatus(row.severity)}>{humanise(row.severity)}</StatusBadge>
                      <StatusBadge tone={toneForStatus(row.status)}>{humanise(row.status)}</StatusBadge>
                      <span className="font-medium">{row.title}</span>
                    </div>
                    {row.detail ? <p className="text-sm text-muted-foreground">{row.detail}</p> : null}
                    <p className="text-xs text-muted-foreground">
                      <span className="font-mono">{row.category}</span> · seen {row.occurrence_count}×, last{" "}
                      <DateTime value={row.last_seen_at} />
                      {row.resolution_note ? ` · note: ${row.resolution_note}` : ""}
                    </p>
                  </div>
                  {canManage ? (
                    <div className="flex shrink-0 flex-wrap gap-2">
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
                              action.needsNote
                                ? "Record what was done so the outcome can be audited."
                                : "This change is recorded in the audit log."
                            }
                            confirmLabel={action.label}
                            reasonLabel="Note"
                            required={action.needsNote}
                            onConfirm={change(row, to)}
                          />
                        );
                      })}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
