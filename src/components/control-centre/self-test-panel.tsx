"use client";

import { FlaskConicalIcon, HourglassIcon, RepeatIcon, TimerIcon } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { DateTime } from "@/components/common/date-time";
import { SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import type { SelfTestRun } from "@/lib/control-centre/snapshot";
import { requestSelfTest } from "@/server/actions/automation";

export function SelfTestPanel({
  organisationId,
  runs,
  canRun,
  onStarted,
}: {
  organisationId: string;
  runs: SelfTestRun[];
  canRun: boolean;
  onStarted: () => void;
}) {
  const [failures, setFailures] = useState("0");
  const [pending, startTransition] = useTransition();

  const run = () =>
    startTransition(async () => {
      const result = await requestSelfTest({ organisationId, simulatedFailures: Number(failures) });
      if (result.ok) {
        toast.success("Self-test requested. Watch it move through the pipeline.");
        onStarted();
      } else toast.error(result.error);
    });

  return (
    <SectionCard
      title="Pipeline self-test"
      icon={FlaskConicalIcon}
      description="Sends a synthetic event through the outbox, queue and worker and back to the database. Add simulated failures to watch retries with backoff; 3 or more exhausts the retry budget and produces a dead letter."
      contentClassName="space-y-4"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Select value={failures} onValueChange={setFailures} disabled={!canRun || pending}>
          <SelectTrigger className="w-56" aria-label="Simulated failures">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {[0, 1, 2, 3, 4, 5].map((n) => (
              <SelectItem key={n} value={String(n)}>
                {n === 0 ? "No simulated failures" : `${n} simulated failure${n > 1 ? "s" : ""}`}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button onClick={run} disabled={!canRun || pending} loading={pending} title={canRun ? undefined : "Requires jobs.manage"}>
          {pending ? <Spinner className="text-current" /> : <FlaskConicalIcon />} {pending ? "Requesting…" : "Run self-test"}
        </Button>
      </div>
      {runs.length === 0 ? (
        <EmptyState
          icon={FlaskConicalIcon}
          title="No self-tests yet"
          description="Run one to check that events reach the worker and come back."
          className="py-6"
        />
      ) : (
        <ul className="divide-y rounded-lg border text-[13px]">
          {runs.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
              <StatusBadge tone={toneForStatus(r.status)}>{humanise(r.status)}</StatusBadge>
              <span className="text-foreground-lighter">
                started <DateTime value={r.created_at} />
              </span>
              {r.duration_ms !== null ? (
                <span className="inline-flex items-center gap-1 text-foreground-light tabular-nums">
                  <TimerIcon className="size-3.5 text-foreground-lighter" aria-hidden />
                  {r.duration_ms} ms
                </span>
              ) : null}
              {r.retry_count > 0 ? (
                <span className="inline-flex items-center gap-1 text-foreground-lighter">
                  <RepeatIcon className="size-3.5" aria-hidden />
                  {r.retry_count} retries
                </span>
              ) : null}
              {r.failure_reason ? <span className="text-destructive">{r.failure_reason}</span> : null}
              {r.waiting_reason ? (
                <span className="inline-flex items-center gap-1 text-foreground-lighter">
                  <HourglassIcon className="size-3.5" aria-hidden />
                  waiting: {r.waiting_reason}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}
