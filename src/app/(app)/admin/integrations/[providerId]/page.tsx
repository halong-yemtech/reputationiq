import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/common/access-denied";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { CredentialForm, ProviderStatusActions } from "@/components/providers/provider-admin-actions";
import { ProviderForm } from "@/components/providers/provider-form";
import { ProviderRequestsTable } from "@/components/providers/provider-requests-table";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { fetchAllowedHosts, fetchProviderCapabilities, fetchProviderConfig, fetchProviderRequests } from "@/lib/data/queries";
import { parseMockSettings } from "@/lib/providers/mock/provider";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Provider" };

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
    fetchProviderRequests(supabase, org.organisation_id, { providerConfigId: provider.id, limit: 25 }),
  ]);
  const retired = provider.status === "retired";

  return (
    <>
      <PageHeader
        title={provider.name}
        description={
          <>
            <span className="font-mono">{provider.key}</span> · {provider.kind === "mock" ? "Simulated" : "HTTP API"} ·{" "}
            <Link href="/admin/integrations" className="text-brand-link hover:underline">
              All providers
            </Link>
          </>
        }
        actions={<ProviderStatusActions provider={provider} />}
      />
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <StatusBadge tone={toneForStatus(provider.status)}>{humanise(provider.status)}</StatusBadge>
        <SyntheticBadge synthetic={provider.is_synthetic || provider.kind === "mock"} />
        {provider.kind === "http" ? <CredentialForm provider={provider} /> : null}
      </div>
      {retired ? (
        <Card>
          <CardContent>
            <p className="p-4 text-sm text-foreground-light">This provider is retired and can no longer be changed.</p>
          </CardContent>
        </Card>
      ) : (
        <ProviderForm
          organisationId={org.organisation_id}
          provider={provider}
          capabilities={capabilities}
          mockDefaults={parseMockSettings({})}
          allowedHosts={hosts.map((h) => h.host)}
        />
      )}
      <Card>
        <CardHeader>
          <CardTitle>Recent requests</CardTitle>
          <CardDescription>The latest 25 calls to this provider.</CardDescription>
        </CardHeader>
        <CardContent>
          <ProviderRequestsTable requests={requests} />
        </CardContent>
      </Card>
    </>
  );
}
