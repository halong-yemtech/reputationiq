import type { Metadata } from "next";
import { AccessDenied } from "@/components/common/access-denied";
import { BackLink } from "@/components/common/detail";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge } from "@/components/common/status-badge";
import { ProviderForm } from "@/components/providers/provider-form";
import { fetchAllowedHosts } from "@/lib/data/queries";
import { parseMockSettings } from "@/lib/providers/mock/provider";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Add provider" };

export default async function NewProviderPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "providers.manage")) return <AccessDenied permission="providers.manage" />;
  const hosts = await fetchAllowedHosts(await createClient(), org.organisation_id);
  return (
    <>
      <div className="space-y-3">
        <BackLink href="/admin/integrations">Back to Integration Settings</BackLink>
        <PageHeader
          title="Add provider"
          description="New providers start as drafts. Approve one only after checking its licence permits the uses you enable."
          meta={
            <>
              <StatusBadge tone="neutral">Starts as draft</StatusBadge>
              <span className="text-xs text-foreground-lighter">
                {hosts.length.toLocaleString("en-AU")} approved destination{hosts.length === 1 ? "" : "s"} available
              </span>
            </>
          }
        />
      </div>
      <ProviderForm
        organisationId={org.organisation_id}
        provider={null}
        capabilities={[]}
        mockDefaults={parseMockSettings({})}
        allowedHosts={hosts.map((h) => h.host)}
      />
    </>
  );
}
