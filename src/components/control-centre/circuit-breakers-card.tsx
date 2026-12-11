"use client";

import { toast } from "sonner";
import { DateTime } from "@/components/common/date-time";
import { ReasonDialog } from "@/components/common/reason-dialog";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { CircuitBreaker } from "@/lib/control-centre/snapshot";
import { resetCircuitBreaker } from "@/server/actions/automation";

export function CircuitBreakersCard({
  organisationId,
  breakers,
  canManage,
  onChanged,
}: {
  organisationId: string;
  breakers: CircuitBreaker[];
  canManage: boolean;
  onChanged: () => void;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Dependency circuit breakers</CardTitle>
        <CardDescription>
          After repeated failures calling an external dependency, calls to it stop for a cooldown and waiting jobs are
          deferred instead of failing. They resume automatically when a trial call succeeds.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {breakers.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No external dependencies have been called yet. Breakers appear when providers are connected (phase 2+).
          </p>
        ) : (
          <ul className="divide-y">
            {breakers.map((b) => (
              <li key={b.dependency_key} className="flex flex-col gap-2 py-3 first:pt-0 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-sm">{b.dependency_key}</span>
                    <StatusBadge tone={toneForStatus(b.status)}>{humanise(b.status)}</StatusBadge>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {b.consecutive_failures}/{b.failure_threshold} consecutive failures
                    {b.opened_at ? (
                      <>
                        {" "}
                        · opened <DateTime value={b.opened_at} />
                      </>
                    ) : null}
                    {b.last_error ? ` · ${b.last_error}` : ""}
                  </p>
                </div>
                {b.status !== "closed" ? (
                  <ReasonDialog
                    trigger={
                      <Button size="sm" variant="outline" disabled={!canManage}>
                        Close circuit
                      </Button>
                    }
                    title={`Close the circuit for ${b.dependency_key}?`}
                    description="Calls to this dependency resume immediately and deferred jobs are woken. Only do this once the provider has recovered."
                    confirmLabel="Close circuit"
                    reasonLabel="How do you know it has recovered?"
                    required
                    onConfirm={async (note) => {
                      const result = await resetCircuitBreaker({ organisationId, dependencyKey: b.dependency_key, note });
                      if (result.ok) {
                        toast.success("Circuit closed.");
                        onChanged();
                      }
                      return result;
                    }}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
