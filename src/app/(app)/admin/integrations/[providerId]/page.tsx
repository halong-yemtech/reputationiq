import { ActivityIcon, ArchiveIcon, CloudIcon, FileArchiveIcon, FlaskConicalIcon, KeyRoundIcon, ListOrderedIcon, RadioIcon, WalletIcon } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/common/access-denied";
import { BackLink, SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { CredentialForm, ProviderStatusActions } from "@/components/providers/provider-admin-actions";
import { ProviderForm } from "@/components/providers/provider-form";
import { ProviderRequestsTable } from "@/components/providers/provider-requests-table";
import { fetchAllowedHosts, fetchProviderCapabilities, fetchProviderConfig, fetchProviderRequests } from "@/lib/data/queries";
import { formatAudMicros } from "@/lib/money";
import { parseMockSettings } from "@/lib/providers/mock/provider";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Provider" };

const REQUEST_LIMIT = 25;

const KIND = {
  mock: { label: "Simulated", icon: FlaskConicalIcon },
  http: { label: "HTTP API", icon: CloudIcon },
  file: { label: "File import", icon: FileArchiveIcon },
} as const;

export default async function ProviderPage(props: PageProps<"/admin/integrations/[providerId]">) {
  const { providerId } = await props.params;
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "providers.manage")) return <AccessDenied permission="providers.manage" />;
  if (!isUuid(providerId)) notFound();
  const supabase = await createClient();
  const provider = await fetchProviderConfig(supabase, org.organisation_id, providerId);
  if (!provider) notFound();
  const [capabilities, hosts, requests] = await Promise.all([
    fetchProviderCapabilities(supabase, provider.id),
    fetchAllowedHosts(supabase, org.organisation_id),
    fetchProviderRequests(supabase, org.organisation_id, { providerConfigId: provider.id, limit: REQUEST_LIMIT }),
  ]);
  const retired = provider.status === "retired";

  const problems = requests.filter((r) => {
    const tone = toneForStatus(r.status);
    return tone === "warning" || tone === "critical";
  }).length;
  const latencies = requests.flatMap((r) => (r.latency_ms === null ? [] : [r.latency_ms]));
  const avgLatency = latencies.length > 0 ? Math.round(latencies.reduce((s, v) => s + v, 0) / latencies.length) : null;
  const recentCost = requests.reduce((s, r) => s + (r.cost_micros ?? r.estimated_cost_micros), 0);

  return (
    <>
      <div className="space-y-3">
        <BackLink href="/admin/integrations">Back to Integration Settings</BackLink>
        <PageHeader
          title={provider.name}
          description={
            <>
              <span className="font-mono">{provider.key}</span> · {KIND[provider.kind].label}
              {provider.base_url ? <> · {provider.base_url}</> : null}
            </>
          }
          meta={
            <>
              <StatusBadge tone={toneForStatus(provider.status)}>{humanise(provider.status)}</StatusBadge>
            </>
          }
          actions={<ProviderStatusActions provider={provider} />}
        />
      </div>

      <StatCardGrid>
        <StatCard
          label="Type"
          value={KIND[provider.kind].label}
          icon={KIND[provider.kind].icon}
          tone={provider.kind === "mock" ? "info" : "default"}
          hint={
            provider.kind === "mock"
              ? "Labelled synthetic data, no network calls"
              : provider.kind === "file"
                ? "Records imported data; never called"
                : `Authentication: ${humanise(provider.auth_type)}`
          }
        />
        <StatCard label="Priority" value={provider.priority} icon={ListOrderedIcon} hint="Lower numbers are preferred" />
        <StatCard
          label="Daily spending limit"
          value={formatAudMicros(provider.daily_limit_micros)}
          icon={WalletIcon}
          hint={`${formatAudMicros(provider.monthly_limit_micros)} per month`}
        />
        <StatCard
          label="Recent requests"
          value={requests.length.toLocaleString("en-AU")}
          icon={ActivityIcon}
          tone={problems > 0 ? "warning" : "default"}
          hint={
            requests.length === 0
              ? "None yet"
              : `${problems.toLocaleString("en-AU")} with problems${avgLatency !== null ? ` · ${avgLatency.toLocaleString("en-AU")} ms average` : ""} · ${formatAudMicros(recentCost)} cost`
          }
        />
      </StatCardGrid>

      {provider.kind === "http" ? (
        <SectionCard
          title="Credential"
          icon={KeyRoundIcon}
          description="Write-only: stored encrypted in the database vault and used only by the server-side worker. It is never shown again."
        >
          <CredentialForm provider={provider} />
        </SectionCard>
      ) : null}

      {retired ? (
        <SectionCard title="Configuration" icon={ArchiveIcon}>
          <EmptyState
            icon={ArchiveIcon}
            title="This provider is retired"
            description="It can no longer be changed. It is kept for the history of its requests."
            className="py-8"
          />
        </SectionCard>
      ) : provider.kind === "file" ? (
        <SectionCard
          title="Source"
          icon={FileArchiveIcon}
          description="A file source records where imported data came from and what it may be used for. It is never called, and it cannot be edited: retire it to stop it taking data."
        >
          <div className="space-y-3 text-sm">
            {provider.notes ? <p className="text-foreground-light">{provider.notes}</p> : null}
            <ul className="divide-y rounded-md border">
              {capabilities
                .filter((c) => c.may_store)
                .map((c) => (
                  <li key={c.capability} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                    <span className="font-medium text-foreground">{humanise(c.capability)}</span>
                    <span className="text-xs text-foreground-lighter">
                      {c.permitted_uses.map(humanise).join(", ") || "No uses"} · kept {c.retention_days?.toLocaleString("en-AU") ?? "—"} days
                    </span>
                  </li>
                ))}
            </ul>
          </div>
        </SectionCard>
      ) : (
        <ProviderForm
          organisationId={org.organisation_id}
          provider={provider}
          capabilities={capabilities}
          mockDefaults={parseMockSettings({})}
          allowedHosts={hosts.map((h) => h.host)}
        />
      )}

      <SectionCard title="Recent requests" icon={RadioIcon} description={`The latest ${REQUEST_LIMIT} calls to this provider.`}>
        {requests.length === 0 ? (
          <EmptyState
            icon={RadioIcon}
            title="No provider requests yet"
            description="Requests appear here as discovery runs call this provider."
            className="py-8"
          />
        ) : (
          <ProviderRequestsTable requests={requests} />
        )}
      </SectionCard>
    </>
  );
}
