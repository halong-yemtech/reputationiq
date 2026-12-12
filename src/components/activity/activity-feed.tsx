"use client";

import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { ActivityIcon, ChevronsDownIcon, CogIcon, LinkIcon } from "lucide-react";
import { useMemo } from "react";
import { DateTime } from "@/components/common/date-time";
import { SectionCard, Timeline } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ACTIVITY_PAGE_SIZE, fetchActivity, queryKeys, type ActivityFilters, type ActivityRow } from "@/lib/data/queries";
import { describeEventType } from "@/lib/events/catalog";
import { createClient } from "@/lib/supabase/client";
import { useDebouncedCallback } from "@/hooks/use-debounced-callback";
import { useOrganisationEvents } from "@/hooks/use-organisation-events";
import { ACTOR_ICONS, iconForDomain } from "./event-icon";
import { RealtimeBadge } from "./realtime-badge";

/** Failures and stops stand out in the timeline; the event name always says what happened. */
function toneFor(eventType: string): "default" | "brand" | "warning" | "critical" {
  if (/(failed|dead_letter|bounced|complained|rejected|error)/.test(eventType)) return "critical";
  if (/(paused|opened|stopped|suspended|exception)/.test(eventType)) return "warning";
  if (/(succeeded|completed|verified|accepted|paid|approved)/.test(eventType)) return "brand";
  return "default";
}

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
  filters = {},
}: {
  organisationId: string;
  initialRows: ActivityRow[];
  actorNames: Record<string, string>;
  /** The URL's filters and order; the server rendered initialRows with the same ones. */
  filters?: ActivityFilters;
}) {
  const oldestFirst = filters.dir === "asc";
  const supabase = useMemo(() => createClient(), []);
  const queryClient = useQueryClient();
  const query = useInfiniteQuery({
    queryKey: queryKeys.activity(organisationId, filters),
    queryFn: ({ pageParam }) => fetchActivity(supabase, organisationId, pageParam, filters),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) => (last.length === ACTIVITY_PAGE_SIZE ? last[last.length - 1]?.seq : undefined),
    initialData: { pages: [initialRows], pageParams: [undefined] },
    refetchInterval: 30_000,
  });

  const refreshNewest = useDebouncedCallback(() => {
    // Refetches loaded pages from the newest; later cursors are recomputed from fresh data, so no gaps.
    void queryClient.invalidateQueries({
      queryKey: queryKeys.activity(organisationId, filters),
      refetchType: "active",
    });
  }, 400);
  const realtime = useOrganisationEvents(organisationId, refreshNewest);
  const rows = query.data.pages.flat();

  return (
    <SectionCard
      title="Event stream"
      icon={ActivityIcon}
      description={`${rows.length.toLocaleString("en-AU")} ${oldestFirst ? "earliest" : "most recent"} events loaded${query.hasNextPage ? `; load more to go further ${oldestFirst ? "forward" : "back"}` : ""}.`}
      actions={
        <RealtimeBadge status={realtime} labels={{ live: "Live", connecting: "Connecting…", offline: "Realtime unavailable: polling every 30s" }} />
      }
      contentClassName="space-y-5"
    >
      {rows.length === 0 ? (
        filters.domain || filters.entity_type || filters.actor_type ? (
          <EmptyState icon={ActivityIcon} title="No events match these filters" description="Remove a filter to see more." />
        ) : (
          <EmptyState icon={ActivityIcon} title="No events yet" description="Events appear here as soon as anything happens." />
        )
      ) : (
        <div aria-label="Activity" role="region">
          <Timeline
            items={rows.map((e) => {
              const ActorIcon = ACTOR_ICONS[e.actor_type] ?? CogIcon;
              const actor = e.actor_type === "user" && e.actor_id ? (actorNames[e.actor_id] ?? "Staff member") : e.actor_type;
              const details = Object.keys(e.metadata).length > 0 ? summarise(e.metadata) : "";
              return {
                id: e.id,
                icon: iconForDomain(e.event_type),
                tone: toneFor(e.event_type),
                title: (
                  <div className="flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
                    <span className="flex min-w-0 flex-wrap items-center gap-2">
                      <span className="font-medium text-foreground">{describeEventType(e.event_type)}</span>
                      <SyntheticBadge synthetic={e.is_synthetic} />
                    </span>
                    <span className="shrink-0 text-xs text-foreground-lighter">
                      <DateTime value={e.recorded_at} />
                    </span>
                  </div>
                ),
                meta: (
                  <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="inline-flex items-center gap-1">
                      <ActorIcon className="size-3" aria-hidden />
                      {actor} via {e.source}
                    </span>
                    <span className="hidden items-center gap-1 font-mono text-[11px] lg:inline-flex" title="Correlation id">
                      <LinkIcon className="size-3" aria-hidden />
                      {e.correlation_id.slice(0, 8)}
                    </span>
                  </span>
                ),
                body: details ? <span className="block text-xs break-words text-foreground-lighter">{details}</span> : undefined,
              };
            })}
          />
        </div>
      )}
      {query.hasNextPage ? (
        <div className="flex justify-center border-t pt-4">
          <Button variant="outline" onClick={() => void query.fetchNextPage()} disabled={query.isFetchingNextPage}>
            {query.isFetchingNextPage ? <Spinner /> : <ChevronsDownIcon />}
            {query.isFetchingNextPage ? "Loading…" : oldestFirst ? "Load newer events" : "Load older events"}
          </Button>
        </div>
      ) : rows.length > 0 ? (
        <p className="border-t pt-4 text-center text-xs text-foreground-lighter">
          {oldestFirst ? "You have reached the latest event." : "You have reached the earliest event."}
        </p>
      ) : null}
    </SectionCard>
  );
}
