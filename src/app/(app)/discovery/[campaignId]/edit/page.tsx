import { ArchiveIcon, PencilIcon } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/common/access-denied";
import { BackLink } from "@/components/common/detail";
import { PageHeader } from "@/components/common/page-header";
import { CampaignForm } from "@/components/discovery/campaign-form";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { fetchCampaign } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";
import { campaignFormData } from "../../form-data";

export const metadata: Metadata = { title: "Edit discovery campaign" };

export default async function EditCampaignPage(props: PageProps<"/discovery/[campaignId]/edit">) {
  const { campaignId } = await props.params;
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "discovery.manage")) return <AccessDenied permission="discovery.manage" />;
  if (!isUuid(campaignId)) notFound();
  const supabase = await createClient();
  // The campaign and the form's provider data are independent reads.
  const [campaign, { providers, searchCostMicros }] = await Promise.all([
    fetchCampaign(supabase, org.organisation_id, campaignId),
    campaignFormData(supabase, org.organisation_id),
  ]);
  if (!campaign) notFound();
  return (
    <>
      <BackLink href={`/discovery/${campaign.id}`}>{campaign.name}</BackLink>
      <PageHeader icon={PencilIcon} title={`Edit “${campaign.name}”`} description="Changes apply to the next run. Runs in progress keep their budget." />
      {campaign.status === "archived" ? (
        <Alert>
          <ArchiveIcon />
          <AlertTitle>Archived</AlertTitle>
          <AlertDescription>This campaign is archived and can no longer be changed.</AlertDescription>
        </Alert>
      ) : (
        <CampaignForm
          organisationId={org.organisation_id}
          campaign={campaign}
          providers={providers}
          searchCostMicros={searchCostMicros}
        />
      )}
    </>
  );
}
