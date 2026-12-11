"use client";

import { FlaskConicalIcon } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { DateTime } from "@/components/common/date-time";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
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
    <Card>
      <CardHeader>
        <CardTitle>Pipeline self-test</CardTitle>
        <CardDescription>
          Sends a synthetic event through the outbox, queue and worker and back to the database. Add simulated failures
          to watch retries with backoff; 3 or more exhausts the retry budget and produces a dead letter.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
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
          <Button onClick={run} disabled={!canRun || pending} title={canRun ? undefined : "Requires jobs.manage"}>
            <FlaskConicalIcon /> {pending ? "Requesting…" : "Run self-test"}
          </Button>
        </div>
        {runs.length === 0 ? (
          <p className="text-sm text-muted-foreground">No self-tests yet.</p>
        ) : (
          <ul className="divide-y text-sm">
            {runs.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                <StatusBadge tone={toneForStatus(r.status)}>{humanise(r.status)}</StatusBadge>
                <span className="text-muted-foreground">
                  started <DateTime value={r.created_at} />
                </span>
                {r.duration_ms !== null ? <span className="tabular-nums">{r.duration_ms} ms</span> : null}
                {r.retry_count > 0 ? <span className="text-muted-foreground">{r.retry_count} retries</span> : null}
                {r.failure_reason ? <span className="text-destructive">{r.failure_reason}</span> : null}
                {r.waiting_reason ? <span className="text-muted-foreground">waiting: {r.waiting_reason}</span> : null}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
