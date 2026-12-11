"use client";

import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { DateTime } from "@/components/common/date-time";
import { StatusBadge } from "@/components/common/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ACTIVITY_PAGE_SIZE, fetchActivity, queryKeys, type ActivityRow } from "@/lib/data/queries";
import { describeEventType } from "@/lib/events/catalog";
import { createClient } from "@/lib/supabase/client";
import { useDebouncedCallback } from "@/hooks/use-debounced-callback";
import { useOrganisationEvents } from "@/hooks/use-organisation-events";

function summarise(metadata: Record<string, unknown>): string {
  return Object.entries(metadata)
    .filter(([, v]) => v !== null && v !== undefined && typeof v !== "object")
    .map(([k, v]) => `${k.replace(/_/g, " ")}: ${String(v)}`)
    .join(" · ");
}

export function ActivityFeed({
  organisationId,
  initialRows,
  actorNames,
}: {
  organisationId: string;
  initialRows: ActivityRow[];
  actorNames: Record<string, string>;
}) {
  const supabase = useMemo(() => createClient(), []);
  const queryClient = useQueryClient();
  const query = useInfiniteQuery({
    queryKey: queryKeys.activity(organisationId),
    queryFn: ({ pageParam }) => fetchActivity(supabase, organisationId, pageParam),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) => (last.length === ACTIVITY_PAGE_SIZE ? last[last.length - 1]?.seq : undefined),
    initialData: { pages: [initialRows], pageParams: [undefined] },
    refetchInterval: 30_000,
  });

  const refreshNewest = useDebouncedCallback(() => {
    // Refetches loaded pages from the newest; later cursors are recomputed from fresh data, so no gaps.
    void queryClient.invalidateQueries({
      queryKey: queryKeys.activity(organisationId),
      refetchType: "active",
    });
  }, 400);
  const realtime = useOrganisationEvents(organisationId, refreshNewest);
  const rows = query.data.pages.flat();

  return (
    <div className="space-y-3">
      <StatusBadge tone={realtime === "live" ? "ok" : realtime === "connecting" ? "neutral" : "warning"}>
        {realtime === "live" ? "Live" : realtime === "connecting" ? "Connecting…" : "Realtime unavailable: polling every 30s"}
      </StatusBadge>
      <Card>
        <CardContent className="p-0">
          {rows.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">No events yet.</p>
          ) : (
            <ol className="divide-y" aria-label="Activity">
              {rows.map((e) => (
                <li key={e.id} className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-start sm:gap-4">
                  <div className="w-36 shrink-0 text-xs text-muted-foreground">
                    <DateTime value={e.recorded_at} />
                  </div>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{describeEventType(e.event_type)}</span>
                      {e.is_synthetic ? <StatusBadge tone="info">Synthetic</StatusBadge> : null}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {e.actor_type === "user" && e.actor_id ? (actorNames[e.actor_id] ?? "Staff member") : e.actor_type} via{" "}
                      {e.source}
                      {Object.keys(e.metadata).length > 0 ? ` · ${summarise(e.metadata)}` : ""}
                    </p>
                  </div>
                  <code className="hidden shrink-0 text-[10px] text-muted-foreground lg:block" title="Correlation id">
                    {e.correlation_id.slice(0, 8)}
                  </code>
                </li>
              ))}
            </ol>
          )}
        </CardContent>
      </Card>
      {query.hasNextPage ? (
        <Button variant="outline" onClick={() => void query.fetchNextPage()} disabled={query.isFetchingNextPage}>
          {query.isFetchingNextPage ? "Loading…" : "Load older events"}
        </Button>
      ) : null}
    </div>
  );
}
