"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
import { ChevronsDownIcon, CogIcon, FileDiffIcon, ScrollTextIcon } from "lucide-react";
import { useMemo, type ReactNode } from "react";
import { ACTOR_ICONS, iconForDomain } from "@/components/activity/event-icon";
import { DateTime } from "@/components/common/date-time";
import { SortableHead } from "@/components/common/sortable-head";
import { EmptyState } from "@/components/common/empty-state";
import { humanise } from "@/components/common/status-badge";
import { Button } from "@/components/ui/button";
import { ListPanel } from "@/components/common/list-panel";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AUDIT_PAGE_SIZE, fetchAuditLogs, type AuditFilters, type AuditRow } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/client";

function StateBlock({ label, value }: { label: string; value: unknown }) {
  return (
    <div className="min-w-0 space-y-1">
      <p className="text-[11px] font-medium text-foreground-lighter">{label}</p>
      <pre className="scrollbar-thin max-h-64 overflow-auto rounded-md border bg-surface-100 p-2 font-mono text-[11px] text-foreground-light">
        {value == null ? "—" : JSON.stringify(value, null, 2)}
      </pre>
    </div>
  );
}

function Change({ before, after }: { before: unknown; after: unknown }) {
  if (before == null && after == null) return <span className="text-xs text-foreground-lighter">—</span>;
  return (
    <details className="group/changes text-xs">
      <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 rounded-md border px-2 py-1 text-foreground-light transition-colors select-none hover:bg-surface-100 hover:text-foreground [&::-webkit-details-marker]:hidden">
        <FileDiffIcon className="size-3.5" aria-hidden />
        <span className="group-open/changes:hidden">Show changes</span>
        <span className="hidden group-open/changes:inline">Hide changes</span>
      </summary>
      <div className="mt-2 grid w-[min(36rem,70vw)] gap-2 sm:grid-cols-2">
        <StateBlock label="Before" value={before} />
        <StateBlock label="After" value={after} />
      </div>
    </details>
  );
}

export function AuditLogTable({
  organisationId,
  initialRows,
  actorNames,
  filters = {},
  toolbar,
}: {
  organisationId: string;
  initialRows: AuditRow[];
  actorNames: Record<string, string>;
  /** The URL's filters and order; the server rendered initialRows with the same ones. */
  filters?: AuditFilters;
  /** Filters shown along the top of the panel. */
  toolbar?: ReactNode;
}) {
  const supabase = useMemo(() => createClient(), []);
  const oldestFirst = filters.dir === "asc";
  const filtering = Boolean(filters.action || filters.entity_type || filters.actor_type);
  const query = useInfiniteQuery({
    queryKey: ["audit", organisationId, filters],
    queryFn: ({ pageParam }) => fetchAuditLogs(supabase, organisationId, pageParam, filters),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) => (last.length === AUDIT_PAGE_SIZE ? last[last.length - 1]?.id : undefined),
    initialData: { pages: [initialRows], pageParams: [undefined] },
  });
  const rows = query.data.pages.flat();
  return (
    <ListPanel
      fill
      label="Audit entries"
      toolbar={toolbar}
      footer={
        <div className="flex flex-col items-center gap-2 sm:flex-row sm:justify-between">
          <p className="text-[13px] text-foreground-lighter" aria-live="polite">
            Showing <span className="font-medium text-foreground tabular-nums">{rows.length.toLocaleString("en-AU")}</span>{" "}
            {oldestFirst ? "earliest" : "most recent"} {filtering ? "matching " : ""}entries
          </p>
          {query.hasNextPage ? (
            <Button variant="outline" size="sm" onClick={() => void query.fetchNextPage()} disabled={query.isFetchingNextPage}>
              {query.isFetchingNextPage ? <Spinner /> : <ChevronsDownIcon />}
              {query.isFetchingNextPage ? "Loading…" : oldestFirst ? "Load newer entries" : "Load older entries"}
            </Button>
          ) : rows.length > 0 ? (
            <span className="text-xs text-foreground-lighter">{oldestFirst ? "That is the latest entry." : "That is the earliest entry."}</span>
          ) : null}
        </div>
      }
    >
        {rows.length === 0 ? (
          <EmptyState
            icon={ScrollTextIcon}
            title={filtering ? "No audit entries match these filters" : "No audit entries yet"}
            description={filtering ? "Remove a filter to see more." : "Privileged changes are recorded here as soon as anyone makes one."}
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <SortableHead>When</SortableHead>
                <TableHead>Who</TableHead>
                <TableHead>Action</TableHead>
                <TableHead className="hidden md:table-cell">Reason</TableHead>
                <TableHead>Detail</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => {
                const ActorIcon = ACTOR_ICONS[r.actor_type] ?? CogIcon;
                const EntityIcon = iconForDomain(r.entity_type);
                return (
                  <TableRow key={r.id} className="align-top">
                    <TableCell className="text-xs text-foreground-light">
                      <DateTime value={r.occurred_at} relative={false} />
                    </TableCell>
                    <TableCell className="text-sm">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-surface-200 text-foreground-light" aria-hidden>
                          <ActorIcon className="size-3.5" />
                        </span>
                        {r.actor_type === "user" && r.actor_id ? (actorNames[r.actor_id] ?? "Staff member") : humanise(r.actor_type)}
                      </span>
                    </TableCell>
                    <TableCell>
                      <div className="flex items-start gap-2">
                        <EntityIcon className="mt-0.5 size-3.5 shrink-0 text-foreground-lighter" aria-hidden />
                        <div className="min-w-0">
                          <div className="font-mono text-xs text-foreground">{r.action}</div>
                          <div className="text-xs text-foreground-lighter">
                            {r.entity_type}
                            {r.entity_id ? <span className="font-mono"> {r.entity_id.slice(0, 8)}</span> : ""}
                          </div>
                          {r.reason ? <div className="mt-1 text-xs whitespace-normal text-foreground-light md:hidden">{r.reason}</div> : null}
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="hidden max-w-xs text-sm whitespace-normal text-foreground-light md:table-cell">
                      {r.reason ?? <span className="text-foreground-lighter">—</span>}
                    </TableCell>
                    <TableCell>
                      <Change before={r.before_state} after={r.after_state} />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
    </ListPanel>
  );
}
