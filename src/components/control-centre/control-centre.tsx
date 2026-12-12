"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleAlertIcon, ClockIcon, FlaskConicalIcon, ZapIcon } from "lucide-react";
import { useCallback, useMemo } from "react";
import { RealtimeBadge } from "@/components/activity/realtime-badge";
import { DateTime } from "@/components/common/date-time";
import { StatusBadge } from "@/components/common/status-badge";
import { computeHealthSignals } from "@/lib/control-centre/health";
import type { ControlCentreSnapshot } from "@/lib/control-centre/snapshot";
import {
  fetchControlCentreSnapshot,
  fetchOpenDeadLetters,
  fetchRecentJobs,
  queryKeys,
  type DeadLetterRow,
  type JobRow,
} from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/client";
import { useDebouncedCallback } from "@/hooks/use-debounced-callback";
import { useOrganisationEvents } from "@/hooks/use-organisation-events";
import { CircuitBreakersCard } from "./circuit-breakers-card";
import { DeadLettersCard } from "./dead-letters-card";
import { HealthTiles } from "./health-tiles";
import { KillSwitches } from "./kill-switches";
import { QueuesCard } from "./queues-card";
import { RecentJobsTable } from "./recent-jobs-table";
import { SelfTestPanel } from "./self-test-panel";

const POLL_MS = 10_000;

export interface ControlCentrePermissions {
  pause: boolean;
  resume: boolean;
  manageJobs: boolean;
}

export function ControlCentre({
  organisationId,
  initialSnapshot,
  initialJobs,
  initialDeadLetters,
  permissions,
}: {
  organisationId: string;
  initialSnapshot: ControlCentreSnapshot;
  initialJobs: JobRow[];
  initialDeadLetters: DeadLetterRow[];
  permissions: ControlCentrePermissions;
}) {
  const supabase = useMemo(() => createClient(), []);
  const queryClient = useQueryClient();

  const snapshot = useQuery({
    queryKey: queryKeys.snapshot(organisationId),
    queryFn: () => fetchControlCentreSnapshot(supabase, organisationId),
    initialData: initialSnapshot,
    refetchInterval: POLL_MS,
  });
  const jobs = useQuery({
    queryKey: queryKeys.recentJobs(organisationId),
    queryFn: () => fetchRecentJobs(supabase, organisationId),
    initialData: initialJobs,
    refetchInterval: POLL_MS,
  });
  const deadLetters = useQuery({
    queryKey: queryKeys.deadLetters(organisationId),
    queryFn: () => fetchOpenDeadLetters(supabase, organisationId),
    initialData: initialDeadLetters,
    refetchInterval: POLL_MS * 3,
  });

  const refreshAll = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["control-centre", organisationId] });
  }, [queryClient, organisationId]);

  const onEvent = useDebouncedCallback(refreshAll, 400);
  const realtime = useOrganisationEvents(organisationId, onEvent);
  const data = snapshot.data;
  const signals = computeHealthSignals(data, Date.parse(data.generated_at));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border bg-card px-4 py-2.5 text-xs text-foreground-lighter shadow-card">
        <RealtimeBadge
          status={realtime}
          labels={{ live: "Live updates", connecting: "Connecting…", offline: `Polling every ${POLL_MS / 1000}s` }}
        />
        {data.execution_mode === "live" ? (
          <StatusBadge tone="critical">
            <ZapIcon aria-hidden />
            Live mode
          </StatusBadge>
        ) : (
          <StatusBadge tone="info">
            <FlaskConicalIcon aria-hidden />
            Simulation mode
          </StatusBadge>
        )}
        <span className="inline-flex items-center gap-1.5">
          <ClockIcon className="size-3.5" aria-hidden />
          Snapshot <DateTime value={data.generated_at} />
        </span>
        {snapshot.isError ? (
          <span className="inline-flex items-center gap-1.5 text-destructive" role="status">
            <CircleAlertIcon className="size-3.5" aria-hidden />
            Refresh failed; showing last data.
          </span>
        ) : null}
      </div>

      <HealthTiles signals={signals} />

      <div className="grid gap-6 xl:grid-cols-2">
        <KillSwitches
          organisationId={organisationId}
          controls={data.controls}
          canPause={permissions.pause}
          canResume={permissions.resume}
          onChanged={refreshAll}
        />
        <div className="space-y-6">
          <SelfTestPanel
            organisationId={organisationId}
            runs={data.self_tests}
            canRun={permissions.manageJobs}
            onStarted={refreshAll}
          />
          <QueuesCard snapshot={data} />
        </div>
      </div>

      <DeadLettersCard rows={deadLetters.data} canManage={permissions.manageJobs} onChanged={refreshAll} />
      <CircuitBreakersCard
        organisationId={organisationId}
        breakers={data.circuit_breakers}
        canManage={permissions.manageJobs}
        onChanged={refreshAll}
      />
      <RecentJobsTable rows={jobs.data} />
    </div>
  );
}
