import { FilePlusIcon } from "lucide-react";
import type { Metadata } from "next";
import { AccessDenied } from "@/components/common/access-denied";
import { BackLink, SectionCard } from "@/components/common/detail";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge } from "@/components/common/status-badge";
import { CampaignForm } from "@/components/outreach/campaign-form";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";
import { loadCampaignFormOptions } from "../load";

export const metadata: Metadata = { title: "New campaign" };

export default async function NewCampaignPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "campaigns.manage")) return <AccessDenied permission="campaigns.manage" />;
  const options = await loadCampaignFormOptions(await createClient(), org.organisation_id);
  const approvedIdentities = options.identities.filter((i) => i.status === "approved").length;
  return (
    <>
      <div className="space-y-3">
        <BackLink href="/email/campaigns">Campaigns</BackLink>
        <PageHeader
          title="New campaign"
          description="Created as a draft. Nothing is sent until it is approved and activated."
          meta={
            <>
              <StatusBadge tone="neutral">Draft</StatusBadge>
              <StatusBadge tone={approvedIdentities > 0 ? "ok" : "warning"}>
                {approvedIdentities} approved sending identit{approvedIdentities === 1 ? "y" : "ies"}
              </StatusBadge>
              <StatusBadge tone={options.versions.length > 0 ? "ok" : "warning"}>
                {options.versions.length} approved template version{options.versions.length === 1 ? "" : "s"}
              </StatusBadge>
            </>
          }
        />
      </div>
      <SectionCard
        title="Campaign details"
        icon={FilePlusIcon}
        description="Audience, sending identity, sequence steps, limits, budget and sending window."
      >
        <CampaignForm
          organisationId={org.organisation_id}
          options={options}
          initial={{
            name: "",
            description: "",
            sendingIdentityId: options.identities.find((i) => i.status === "approved")?.id ?? "",
            states: [],
            industryKeys: [],
            minScore: "",
            dailySendLimit: 50,
            maxRecipients: 100,
            budgetAud: "5",
            windowStart: 9,
            windowEnd: 17,
            sendDays: [1, 2, 3, 4, 5],
            skipPublicHolidays: true,
            // The outreach strategy's three emails: day 0, then 3 and 7 business days later.
            steps: options.versions.some((v) => v.category === "follow_up")
              ? [
                  { templateVersionId: "", delayDays: 0 },
                  { templateVersionId: "", delayDays: 3 },
                  { templateVersionId: "", delayDays: 7 },
                ]
              : [{ templateVersionId: "", delayDays: 0 }],
          }}
        />
      </SectionCard>
    </>
  );
}
