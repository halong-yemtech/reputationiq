import { SettingsIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { LiveRefresh } from "@/components/common/live-refresh";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { ProviderRequestsTable } from "@/components/providers/provider-requests-table";
import { UsageMeter } from "@/components/providers/usage-meter";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { fetchProviderOverview, fetchProviderRequests } from "@/lib/data/queries";
import { formatAudMicros } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "API Providers" };

const CIRCUIT_TEXT: Record<string, string> = {
  closed: "Healthy",
  open: "Circuit open: calls paused",
  half_open: "Testing recovery",
};
const count = (n: number) => n.toLocaleString("en-AU");

export default async function ProvidersPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "discovery.read")) return <AccessDenied permission="discovery.read" />;
  const supabase = await createClient();
  const [overview, requests] = await Promise.all([
    fetchProviderOverview(supabase, org.organisation_id),
    fetchProviderRequests(supabase, org.organisation_id, { limit: 50 }),
  ]);

  return (
    <>
      <LiveRefresh organisationId={org.organisation_id} entityTypes={["provider_config"]} intervalMs={30_000} />
      <PageHeader
        title="API Providers"
        description="Health, usage and spend for each business data provider. Limits are enforced before every call; a provider at its daily or monthly limit is skipped, never topped up automatically."
        actions={
          can(org, "providers.manage") ? (
            <Button variant="outline" asChild>
              <Link href="/admin/integrations">
                <SettingsIcon /> Configure
              </Link>
            </Button>
          ) : null
        }
      />
      {overview.length === 0 ? (
        <Card>
          <CardContent>
            <p className="p-4 text-sm text-foreground-light">No providers are configured.</p>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2 2xl:grid-cols-3">
          {overview.map((p) => {
            const failureRate = p.requests_24h > 0 ? Math.round((p.failures_24h / p.requests_24h) * 100) : null;
            return (
              <Card key={p.id}>
                <CardHeader>
                  <CardTitle className="flex flex-wrap items-center gap-2">
                    {p.name}
                    <SyntheticBadge synthetic={p.is_synthetic || p.kind === "mock"} />
                  </CardTitle>
                  <CardDescription className="flex flex-wrap items-center gap-2">
                    <span className="font-mono">{p.key}</span>
                    <span>· {p.kind === "mock" ? "Simulated" : "HTTP"} · priority {p.priority}</span>
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <StatusBadge tone={toneForStatus(p.status)}>{humanise(p.status)}</StatusBadge>
                    <StatusBadge tone={p.circuit_status === "closed" ? "ok" : p.circuit_status === "open" ? "critical" : "warning"}>
                      {CIRCUIT_TEXT[p.circuit_status] ?? humanise(p.circuit_status)}
                    </StatusBadge>
                    <span className="text-xs text-foreground-light">{p.capabilities_enabled} capabilities enabled</span>
                  </div>
                  <div className="space-y-3">
                    <UsageMeter label="Spend today" used={p.spend_today_micros} limit={p.daily_limit_micros} format={formatAudMicros} />
                    <UsageMeter label="Spend this month" used={p.spend_month_micros} limit={p.monthly_limit_micros} format={formatAudMicros} />
                    <UsageMeter label="Requests today" used={p.requests_today} limit={p.rate_limit_per_day} format={count} />
                    <UsageMeter label="Requests in the last minute" used={p.requests_last_minute} limit={p.rate_limit_per_minute} format={count} />
                  </div>
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-3">
                    <div>
                      <dt className="text-foreground-light">Failures (24 h)</dt>
                      <dd className="tabular-nums">
                        {failureRate === null ? "No requests" : `${count(p.failures_24h)} of ${count(p.requests_24h)} (${failureRate}%)`}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-foreground-light">Latency p50 / p95</dt>
                      <dd className="tabular-nums">
                        {p.latency_p50_ms === null ? "—" : `${p.latency_p50_ms} / ${p.latency_p95_ms ?? "—"} ms`}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-foreground-light">In flight</dt>
                      <dd className="tabular-nums">{count(p.pending_requests)}</dd>
                    </div>
                    <div>
                      <dt className="text-foreground-light">Errors today</dt>
                      <dd className="tabular-nums">{count(p.errors_today)}</dd>
                    </div>
                    <div>
                      <dt className="text-foreground-light">Requests this month</dt>
                      <dd className="tabular-nums">{count(p.requests_month)}</dd>
                    </div>
                    <div>
                      <dt className="text-foreground-light">Last request</dt>
                      <dd>
                        <DateTime value={p.last_request_at} />
                      </dd>
                    </div>
                  </dl>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
      <Card>
        <CardHeader>
          <CardTitle>Recent requests</CardTitle>
          <CardDescription>The latest 50 calls across all providers. Requests are kept for 180 days.</CardDescription>
        </CardHeader>
        <CardContent>
          <ProviderRequestsTable requests={requests} />
        </CardContent>
      </Card>
    </>
  );
}
