"use client";

import { CableIcon, PlugIcon } from "lucide-react";
import { toast } from "sonner";
import { DateTime } from "@/components/common/date-time";
import { SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { ReasonDialog } from "@/components/common/reason-dialog";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { Button } from "@/components/ui/button";
import type { CircuitBreaker } from "@/lib/control-centre/snapshot";
import { resetCircuitBreaker } from "@/server/actions/automation";
import { cn } from "@/lib/utils";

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
  const open = breakers.filter((b) => b.status !== "closed").length;
  return (
    <SectionCard
      title="Dependency circuit breakers"
      icon={CableIcon}
      description="After repeated failures calling an external dependency, calls to it stop for a cooldown and waiting jobs are deferred instead of failing. They resume automatically when a trial call succeeds."
      actions={
        breakers.length > 0 ? (
          <span className="text-xs whitespace-nowrap text-foreground-lighter tabular-nums">
            {open} of {breakers.length} not closed
          </span>
        ) : null
      }
    >
      {breakers.length === 0 ? (
        <EmptyState
          icon={CableIcon}
          title="No dependencies called yet"
          description="No external dependencies have been called yet. Breakers appear when providers are connected (phase 2+)."
          className="py-8"
        />
      ) : (
        <ul className="grid gap-2 md:grid-cols-2">
          {breakers.map((b) => {
            const ratio = b.failure_threshold > 0 ? Math.min(1, b.consecutive_failures / b.failure_threshold) : 0;
            return (
              <li key={b.dependency_key} className="flex flex-col gap-3 rounded-lg border p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[13px] text-foreground">{b.dependency_key}</span>
                      <StatusBadge tone={toneForStatus(b.status)}>{humanise(b.status)}</StatusBadge>
                    </div>
                    <p className="text-xs text-foreground-lighter">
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
                          <PlugIcon /> Close circuit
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
                </div>
                <div
                  className="h-1.5 overflow-hidden rounded-full bg-surface-200"
                  role="meter"
                  aria-label={`${b.dependency_key}: failures towards the threshold`}
                  aria-valuemin={0}
                  aria-valuemax={b.failure_threshold}
                  aria-valuenow={b.consecutive_failures}
                >
                  <div
                    className={cn("h-full rounded-full", ratio >= 1 ? "bg-destructive" : ratio > 0 ? "bg-warning" : "bg-success")}
                    style={{ width: `${Math.max(ratio * 100, 2)}%` }}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </SectionCard>
  );
}
