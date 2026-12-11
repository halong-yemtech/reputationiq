"use client";

import { PauseIcon, PlayIcon } from "lucide-react";
import { toast } from "sonner";
import { DateTime } from "@/components/common/date-time";
import { ReasonDialog } from "@/components/common/reason-dialog";
import { StatusBadge } from "@/components/common/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { AutomationControl } from "@/lib/control-centre/snapshot";
import { setAutomationControl } from "@/server/actions/automation";

export function KillSwitches({
  organisationId,
  controls,
  canPause,
  canResume,
  onChanged,
}: {
  organisationId: string;
  controls: AutomationControl[];
  canPause: boolean;
  canResume: boolean;
  onChanged: () => void;
}) {
  const masterPaused = controls.find((c) => c.key === "all_automation")?.is_paused ?? true;

  const change = (control: AutomationControl, paused: boolean) => async (reason: string | undefined) => {
    const result = await setAutomationControl({ organisationId, controlKey: control.key, paused, reason });
    if (result.ok) {
      toast.success(`${control.name} ${paused ? "paused" : "resumed"}.`);
      onChanged();
    }
    return result;
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Kill switches</CardTitle>
        <CardDescription>
          Paused by default and fail-closed: a missing or unknown switch counts as paused. Pausing takes effect for the
          next job claimed; running jobs finish their current attempt. Resuming requires a reason and is audited.
        </CardDescription>
      </CardHeader>
      <CardContent className="divide-y">
        {controls.map((control) => (
          <div key={control.key} className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center">
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{control.name}</span>
                <StatusBadge tone={control.is_paused ? "warning" : "ok"}>
                  {control.is_paused ? "Paused" : "Running"}
                </StatusBadge>
                {control.key !== "all_automation" && masterPaused && !control.is_paused ? (
                  <span className="text-xs text-muted-foreground">(held by the master switch)</span>
                ) : null}
              </div>
              <p className="text-sm text-muted-foreground">{control.description}</p>
              {control.changed_at ? (
                <p className="text-xs text-muted-foreground">
                  Changed <DateTime value={control.changed_at} />
                  {control.changed_by_name ? ` by ${control.changed_by_name}` : ""}
                  {control.reason ? ` · “${control.reason}”` : ""}
                </p>
              ) : null}
            </div>
            {control.is_paused ? (
              <ReasonDialog
                trigger={
                  <Button size="sm" variant="outline" disabled={!canResume} title={canResume ? undefined : "Requires automation.resume"}>
                    <PlayIcon /> Resume
                  </Button>
                }
                title={`Resume ${control.name}?`}
                description="Jobs gated by this switch will start running. In simulation mode no real messages are sent, but resuming is still audited."
                confirmLabel="Resume"
                reasonLabel="Why is it safe to resume?"
                required
                onConfirm={change(control, false)}
              />
            ) : (
              <ReasonDialog
                trigger={
                  <Button size="sm" variant="destructive" disabled={!canPause} title={canPause ? undefined : "Requires automation.pause"}>
                    <PauseIcon /> Pause
                  </Button>
                }
                title={`Pause ${control.name}?`}
                description="Jobs gated by this switch stop being claimed and wait, without using up retry attempts, until it is resumed."
                confirmLabel="Pause now"
                required={false}
                destructive
                onConfirm={change(control, true)}
              />
            )}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
