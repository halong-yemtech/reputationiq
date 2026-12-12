import {
  ActivityIcon,
  ChartColumnIcon,
  CircleDollarSignIcon,
  CircleXIcon,
  ClockIcon,
  FlaskConicalIcon,
  HistoryIcon,
  LoaderCircleIcon,
  PlugZapIcon,
  ServerIcon,
  SettingsIcon,
  TimerIcon,
  TriangleAlertIcon,
  type LucideIcon,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { LiveRefresh } from "@/components/common/live-refresh";
import { PageHeader } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { ProviderRequestsTable } from "@/components/providers/provider-requests-table";
import { UsageMeter } from "@/components/providers/usage-meter";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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

function Fact({ label, icon: Icon, children }: { label: string; icon: LucideIcon; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="flex items-center gap-1 text-foreground-lighter">
        <Icon className="size-3 shrink-0" aria-hidden />
        {label}
      </dt>
      <dd className="mt-0.5 text-foreground tabular-nums">{children}</dd>
    </div>
  );
}

export default async function ProvidersPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "discovery.read")) return <AccessDenied permission="discovery.read" />;
  const supabase = await createClient();
  const [overview, requests] = await Promise.all([
    fetchProviderOverview(supabase, org.organisation_id),
    fetchProviderRequests(supabase, org.organisation_id, { limit: 50 }),
  ]);
  const canConfigure = can(org, "providers.manage");

  const approved = overview.filter((p) => p.status === "approved").length;
  const openCircuits = overview.filter((p) => p.circuit_status !== "closed").length;
  const spendToday = overview.reduce((s, p) => s + p.spend_today_micros, 0);
  const spendMonth = overview.reduce((s, p) => s + p.spend_month_micros, 0);
  const requestsToday = overview.reduce((s, p) => s + p.requests_today, 0);
  const requestsMonth = overview.reduce((s, p) => s + p.requests_month, 0);
  const requests24h = overview.reduce((s, p) => s + p.requests_24h, 0);
  const failures24h = overview.reduce((s, p) => s + p.failures_24h, 0);

  const configure = canConfigure ? (
    <Button variant="outline" asChild>
      <Link href="/admin/integrations">
        <SettingsIcon /> Configure
      </Link>
    </Button>
  ) : null;

  return (
    <>
      <LiveRefresh organisationId={org.organisation_id} entityTypes={["provider_config"]} intervalMs={30_000} />
      <PageHeader
        title="API Providers"
        description="Health, usage and spend for each business data provider. Limits are enforced before every call; a provider at its daily or monthly limit is skipped, never topped up automatically."
        actions={configure}
      />
      {overview.length === 0 ? (
        <Card>
          <CardContent>
            <EmptyState
              icon={PlugZapIcon}
              title="No providers are configured"
              description="Business data providers are added and approved in Integration Settings."
              action={configure}
            />
          </CardContent>
        </Card>
      ) : (
        <>
          <StatCardGrid>
            <StatCard
              label="Approved providers"
              value={`${count(approved)} of ${count(overview.length)}`}
              icon={PlugZapIcon}
              tone="brand"
              hint={openCircuits > 0 ? `${count(openCircuits)} circuit${openCircuits === 1 ? "" : "s"} not healthy` : "Every circuit healthy"}
            />
            <StatCard label="Spend today" value={formatAudMicros(spendToday)} icon={CircleDollarSignIcon} hint={`${formatAudMicros(spendMonth)} this month`} />
            <StatCard label="Requests today" value={count(requestsToday)} icon={ActivityIcon} tone="info" hint={`${count(requestsMonth)} this month`} />
            <StatCard
              label="Failures (24 h)"
              value={count(failures24h)}
              icon={TriangleAlertIcon}
              tone={failures24h > 0 ? "critical" : "default"}
              hint={requests24h > 0 ? `${Math.round((failures24h / requests24h) * 100)}% of ${count(requests24h)} requests` : "No requests"}
            />
          </StatCardGrid>
          <div className="grid gap-4 lg:grid-cols-2 2xl:grid-cols-3">
            {overview.map((p) => {
              const failureRate = p.requests_24h > 0 ? Math.round((p.failures_24h / p.requests_24h) * 100) : null;
              const KindIcon = p.kind === "mock" ? FlaskConicalIcon : ServerIcon;
              return (
                <Card key={p.id}>
                  <CardHeader>
                    <CardTitle className="flex flex-wrap items-center gap-2">
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-surface-200 text-foreground-light" aria-hidden>
                        <KindIcon className="size-3.5" />
                      </span>
                      {p.name}
                      <SyntheticBadge synthetic={p.is_synthetic || p.kind === "mock"} />
                    </CardTitle>
                    <CardDescription className="flex flex-wrap items-center gap-2">
                      <span className="font-mono">{p.key}</span>
                      <span>· {p.kind === "mock" ? "Simulated" : "HTTP"} · priority {p.priority}</span>
                    </CardDescription>
                    <CardAction>
                      <StatusBadge tone={toneForStatus(p.status)}>{humanise(p.status)}</StatusBadge>
                    </CardAction>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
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
                    <dl className="grid grid-cols-2 gap-x-4 gap-y-3 border-t pt-4 text-xs sm:grid-cols-3">
                      <Fact label="Failures (24 h)" icon={TriangleAlertIcon}>
                        {failureRate === null ? "No requests" : `${count(p.failures_24h)} of ${count(p.requests_24h)} (${failureRate}%)`}
                      </Fact>
                      <Fact label="Latency p50 / p95" icon={TimerIcon}>
                        {p.latency_p50_ms === null ? "—" : `${p.latency_p50_ms} / ${p.latency_p95_ms ?? "—"} ms`}
                      </Fact>
                      <Fact label="In flight" icon={LoaderCircleIcon}>
                        {count(p.pending_requests)}
                      </Fact>
                      <Fact label="Errors today" icon={CircleXIcon}>
                        {count(p.errors_today)}
                      </Fact>
                      <Fact label="Requests this month" icon={ChartColumnIcon}>
                        {count(p.requests_month)}
                      </Fact>
                      <Fact label="Last request" icon={ClockIcon}>
                        <DateTime value={p.last_request_at} />
                      </Fact>
                    </dl>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </>
      )}
      <SectionCard title="Recent requests" icon={HistoryIcon} description="The latest 50 calls across all providers. Requests are kept for 180 days.">
        <ProviderRequestsTable requests={requests} />
      </SectionCard>
    </>
  );
}
