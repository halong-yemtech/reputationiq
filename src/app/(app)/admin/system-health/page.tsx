import type { Metadata } from "next";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchSystemHealth } from "@/lib/data/queries";
import { liveSideEffectsFlag, missingServerConfiguration } from "@/lib/env/server";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "System Health" };

export default async function SystemHealthPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "automation.read")) return <AccessDenied permission="automation.read" />;
  const health = await fetchSystemHealth(await createClient(), org.organisation_id);
  const missing = missingServerConfiguration();

  return (
    <>
      <PageHeader
        title="System Health"
        description="Scheduler, worker and configuration status. Worker runs are shared infrastructure, so only timing and status are shown."
      />
      {missing.length > 0 ? (
        <Alert variant="destructive">
          <AlertTitle>Server configuration incomplete</AlertTitle>
          <AlertDescription>Missing or invalid: {missing.join(", ")}. The worker endpoint will refuse to run.</AlertDescription>
        </Alert>
      ) : null}
      {!health.worker_trigger_configured ? (
        <Alert>
          <AlertTitle>Worker trigger not configured</AlertTitle>
          <AlertDescription>
            Supabase Cron cannot reach the worker until the Vault secrets <code>riq_worker_url</code> and{" "}
            <code>riq_worker_secret</code> exist. See docs/DEPLOYMENT.md. Locally, run <code>pnpm worker:dev</code>.
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Configuration</CardTitle>
            <CardDescription>Values are never displayed, only whether they are present.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p>
              Server secrets:{" "}
              <StatusBadge tone={missing.length === 0 ? "ok" : "critical"}>{missing.length === 0 ? "Present" : "Missing"}</StatusBadge>
            </p>
            <p>
              Worker trigger (Vault):{" "}
              <StatusBadge tone={health.worker_trigger_configured ? "ok" : "warning"}>
                {health.worker_trigger_configured ? "Configured" : "Not configured"}
              </StatusBadge>
            </p>
            <p>
              Live side effects (deployment flag):{" "}
              <StatusBadge tone={liveSideEffectsFlag() ? "critical" : "ok"}>{liveSideEffectsFlag() ? "Enabled" : "Disabled"}</StatusBadge>
            </p>
            <p>
              Organisation mode: <StatusBadge tone={org.execution_mode === "live" ? "critical" : "ok"}>{humanise(org.execution_mode)}</StatusBadge>
            </p>
            <p className="text-muted-foreground">
              Database time <DateTime value={health.database_time} relative={false} />
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Scheduled jobs (Supabase Cron)</CardTitle>
          </CardHeader>
          <CardContent>
            {health.cron_jobs.length === 0 ? (
              <p className="text-sm text-muted-foreground">No scheduled jobs found. Has the schedules migration run?</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Job</TableHead>
                    <TableHead>Schedule</TableHead>
                    <TableHead>Last run</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {health.cron_jobs.map((j) => (
                    <TableRow key={j.name}>
                      <TableCell className="font-mono text-xs">{j.name}</TableCell>
                      <TableCell className="font-mono text-xs">{j.schedule}</TableCell>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          {j.last_status ? (
                            <StatusBadge tone={j.last_status === "succeeded" ? "ok" : "critical"}>{j.last_status}</StatusBadge>
                          ) : (
                            <span className="text-muted-foreground">never</span>
                          )}
                          <DateTime value={j.last_started_at} />
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Recent worker runs</CardTitle>
        </CardHeader>
        <CardContent>
          {health.worker_runs.length === 0 ? (
            <p className="text-sm text-muted-foreground">No worker has run yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Started</TableHead>
                  <TableHead>Trigger</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Duration</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {health.worker_runs.map((r) => (
                  <TableRow key={r.started_at}>
                    <TableCell>
                      <DateTime value={r.started_at} />
                    </TableCell>
                    <TableCell>{r.trigger}</TableCell>
                    <TableCell>
                      <StatusBadge tone={toneForStatus(r.status)}>{humanise(r.status)}</StatusBadge>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {r.duration_ms !== null ? `${r.duration_ms} ms` : "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </>
  );
}
