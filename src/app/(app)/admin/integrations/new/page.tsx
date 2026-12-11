import type { Metadata } from "next";
import { AccessDenied } from "@/components/common/access-denied";
import { PageHeader } from "@/components/common/page-header";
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
      <PageHeader
        title="Add provider"
        description="New providers start as drafts. Approve one only after checking its licence permits the uses you enable."
      />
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
