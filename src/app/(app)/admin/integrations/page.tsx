import {
  BadgeCheckIcon,
  BlocksIcon,
  CloudIcon,
  FileArchiveIcon,
  FlaskConicalIcon,
  GlobeLockIcon,
  KeyRoundIcon,
  PlusIcon,
  RadioTowerIcon,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader, SectionHeading } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SegmentedLinks } from "@/components/common/segmented-links";
import { AllowedHosts } from "@/components/providers/allowed-hosts";
import { ProviderCards } from "@/components/providers/provider-cards";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { fetchAllowedHosts, fetchProviderConfigs, type ProviderConfigRow } from "@/lib/data/queries";
import { formatAudMicros } from "@/lib/money";
import { PROVIDER_KINDS, PROVIDER_KIND_LABELS } from "@/lib/providers/types";
import { resolveExecutionMode } from "@/lib/safety/live-mode";
import { liveSideEffectsFlag } from "@/lib/env/server";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Integration Settings" };

const OWNER_RANK = 100;
const n = (v: number) => v.toLocaleString("en-AU");

const CREDENTIAL_LABELS = { missing: "Missing", set: "Set", not_needed: "Not needed" } as const;

/** Credential state: simulated and unauthenticated providers need none. */
function credentialState(p: ProviderConfigRow): "not_needed" | "set" | "missing" {
  if (p.kind !== "http" || p.auth_type === "none") return "not_needed";
  return p.credential_set_at ? "set" : "missing";
}

export default async function IntegrationsPage(props: PageProps<"/admin/integrations">) {
  const layout = (await props.searchParams).layout === "table" ? "table" : "cards";
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "providers.manage")) return <AccessDenied permission="providers.manage" />;
  const supabase = await createClient();
  const [providers, hosts] = await Promise.all([
    fetchProviderConfigs(supabase, org.organisation_id),
    fetchAllowedHosts(supabase, org.organisation_id),
  ]);
  const execution = resolveExecutionMode(org.execution_mode, liveSideEffectsFlag());

  const approved = providers.filter((p) => p.status === "approved").length;
  const drafts = providers.filter((p) => p.status === "draft").length;
  const suspended = providers.filter((p) => p.status === "suspended").length;
  const retired = providers.filter((p) => p.status === "retired").length;
  const missingCredentials = providers.filter((p) => p.status !== "retired" && credentialState(p) === "missing").length;
  const statuses = [...new Set(providers.map((p) => p.status))].sort();

  const rows: DataRow[] = providers.map((p) => {
    const credential = credentialState(p);
    return {
      id: p.id,
      search: `${p.name} ${p.key} ${p.base_url ?? ""} ${PROVIDER_KIND_LABELS[p.kind]} ${humanise(p.status)} ${p.notes ?? ""}`,
      facets: { status: p.status, kind: p.kind, credential },
      sort: {
        provider: p.name,
        kind: p.kind,
        status: p.status,
        priority: p.priority,
        daily: p.daily_limit_micros,
        monthly: p.monthly_limit_micros,
        credential,
        updated: p.updated_at,
      },
      export: {
        provider: `${p.name} (${p.key})`,
        kind: PROVIDER_KIND_LABELS[p.kind],
        status: humanise(p.status),
        credential: CREDENTIAL_LABELS[credential],
      },
      cells: {
        provider: (
          <div className="flex items-center gap-3">
            <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-200 text-foreground-lighter">
              {p.kind === "mock" ? (
                <FlaskConicalIcon className="size-4" />
              ) : p.kind === "file" ? (
                <FileArchiveIcon className="size-4" />
              ) : (
                <CloudIcon className="size-4" />
              )}
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <Link href={`/admin/integrations/${p.id}`} className="font-medium text-brand-link hover:underline">
                  {p.name}
                </Link>
              </div>
              <div className="font-mono text-xs text-foreground-lighter">{p.key}</div>
            </div>
          </div>
        ),
        kind: (
          <div>
            {PROVIDER_KIND_LABELS[p.kind]}
            {p.base_url ? <div className="max-w-56 truncate text-xs text-foreground-lighter">{p.base_url}</div> : null}
          </div>
        ),
        status: <StatusBadge tone={toneForStatus(p.status)}>{humanise(p.status)}</StatusBadge>,
        priority: <span className="tabular-nums">{p.priority}</span>,
        daily: <span className="tabular-nums">{formatAudMicros(p.daily_limit_micros)}</span>,
        monthly: <span className="tabular-nums">{formatAudMicros(p.monthly_limit_micros)}</span>,
        credential:
          credential === "not_needed" ? (
            <span className="text-foreground-lighter">Not needed</span>
          ) : credential === "set" ? (
            <span className="text-xs">
              <StatusBadge tone="ok">Set</StatusBadge>{" "}
              <span className="text-foreground-lighter">
                <DateTime value={p.credential_set_at} />
              </span>
            </span>
          ) : (
            <StatusBadge tone="warning">Missing</StatusBadge>
          ),
        updated: (
          <span className="text-xs">
            <DateTime value={p.updated_at} />
          </span>
        ),
      },
    };
  });

  return (
    <>
      <PageHeader
        title="Integration Settings"
        description="Business data providers: connection, credentials, capabilities, licence-permitted uses, limits and costs."
        meta={
          execution.mode === "live" ? (
            <StatusBadge tone="warning">Live mode</StatusBadge>
          ) : (
            <StatusBadge tone="info">Simulation mode</StatusBadge>
          )
        }
        actions={
          <Button asChild>
            <Link href="/admin/integrations/new">
              <PlusIcon /> Add provider
            </Link>
          </Button>
        }
      >
        <StatCardGrid>
          <StatCard label="Providers" value={n(providers.length)} icon={BlocksIcon} hint={`${n(retired)} retired, kept for history`} />
          <StatCard
            label="Approved"
            value={n(approved)}
            icon={BadgeCheckIcon}
            tone={approved > 0 ? "brand" : "default"}
            hint={`${n(drafts)} draft · ${n(suspended)} suspended`}
          />
          <StatCard
            label="Missing credentials"
            value={n(missingCredentials)}
            icon={KeyRoundIcon}
            tone={missingCredentials > 0 ? "warning" : "default"}
            hint="HTTP providers without a stored credential"
          />
          <StatCard
            label="Approved destinations"
            value={n(hosts.length)}
            icon={GlobeLockIcon}
            tone={hosts.length === 0 ? "warning" : "default"}
            hint="Hosts providers may call"
          />
        </StatCardGrid>
      </PageHeader>
      {execution.mode !== "live" ? (
        <Alert>
          <FlaskConicalIcon className="text-info" />
          <AlertTitle>Simulation mode</AlertTitle>
          <AlertDescription>
            {execution.reason} No provider is called over the network. Every provider, including HTTP providers, returns labelled synthetic
            data until live mode is approved and enabled for the deployment. No live adapter is
            installed yet: one is added only once a real provider is chosen.
          </AlertDescription>
        </Alert>
      ) : null}


      <section className="space-y-3">
        <SectionHeading
          title="Providers"
          description="Most usable first. Lower priority numbers are preferred. Retired providers are kept for their history."
          actions={
            <SegmentedLinks
              label="Layout"
              value={layout}
              options={[
                { value: "cards", label: "Cards", href: "/admin/integrations" },
                { value: "table", label: "Table", href: "/admin/integrations?layout=table" },
              ]}
            />
          }
        />
        {layout === "cards" && providers.length > 0 ? (
          <ProviderCards providers={providers} hosts={hosts} />
        ) : (
          <DataTable
            noun="providers"
            searchPlaceholder="Name, key or address"
            columns={[
              { key: "provider", header: "Provider" },
              { key: "kind", header: "Type", hideBelow: "lg" },
              { key: "status", header: "Status" },
              { key: "priority", header: "Priority", align: "right", format: "text" },
              { key: "daily", header: "Daily limit", align: "right", format: "aud_micros", summary: "sum", hideBelow: "md" },
              { key: "monthly", header: "Monthly limit", align: "right", format: "aud_micros", summary: "sum", hideBelow: "lg" },
              { key: "credential", header: "Credential", hideBelow: "md" },
              { key: "updated", header: "Updated", format: "date", hideBelow: "lg" },
            ]}
            facets={[
              { key: "status", label: "Status", allLabel: "Any status", options: statuses.map((s) => ({ value: s, label: humanise(s) })) },
              {
                key: "kind",
                label: "Type",
                allLabel: "Any type",
                options: PROVIDER_KINDS.map((k) => ({ value: k, label: PROVIDER_KIND_LABELS[k] })),
              },
              {
                key: "credential",
                label: "Credential",
                allLabel: "Any credential state",
                options: (["missing", "set", "not_needed"] as const).map((c) => ({ value: c, label: CREDENTIAL_LABELS[c] })),
              },
            ]}
            rows={rows}
            defaultSort={{ key: "priority", dir: "asc" }}
            empty={
              <EmptyState
                icon={BlocksIcon}
                title="No providers configured"
                description="Add a provider to start discovering businesses. New providers start as drafts."
                action={
                  <Button variant="outline" asChild>
                    <Link href="/admin/integrations/new">
                      <PlusIcon /> Add provider
                    </Link>
                  </Button>
                }
              />
            }
          />
        )}
      </section>

      <SectionCard
        title="Approved destinations"
        icon={RadioTowerIcon}
        description={
          <>
            Providers may only call hosts on this list, and local, internal and reserved names are refused. A live adapter must also send its
            requests through the server&apos;s request guard, which refuses private, loopback and cloud metadata addresses and redirects to
            other hosts.
          </>
        }
      >
        <AllowedHosts organisationId={org.organisation_id} hosts={hosts} canChange={org.role_rank >= OWNER_RANK} />
      </SectionCard>
    </>
  );
}
