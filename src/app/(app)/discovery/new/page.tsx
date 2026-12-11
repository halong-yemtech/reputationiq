import type { Metadata } from "next";
import { AccessDenied } from "@/components/common/access-denied";
import { PageHeader } from "@/components/common/page-header";
import { CampaignForm } from "@/components/discovery/campaign-form";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";
import { campaignFormData } from "../form-data";

export const metadata: Metadata = { title: "New discovery campaign" };

export default async function NewCampaignPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "discovery.manage")) return <AccessDenied permission="discovery.manage" />;
  const { providers, searchCostMicros } = await campaignFormData(await createClient(), org.organisation_id);
  return (
    <>
      <PageHeader
        title="New discovery campaign"
        description="Define where and what to sweep, and the most it may spend. Campaigns start as drafts."
      />
      <CampaignForm
        organisationId={org.organisation_id}
        campaign={null}
        providers={providers}
        searchCostMicros={searchCostMicros}
      />
    </>
  );
}
