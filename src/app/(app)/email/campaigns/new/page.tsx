import type { Metadata } from "next";
import { AccessDenied } from "@/components/common/access-denied";
import { PageHeader } from "@/components/common/page-header";
import { CampaignForm } from "@/components/outreach/campaign-form";
import { Card, CardContent } from "@/components/ui/card";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";
import { loadCampaignFormOptions } from "../load";

export const metadata: Metadata = { title: "New campaign" };

export default async function NewCampaignPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "campaigns.manage")) return <AccessDenied permission="campaigns.manage" />;
  const options = await loadCampaignFormOptions(await createClient(), org.organisation_id);
  return (
    <>
      <PageHeader title="New campaign" description="Created as a draft. Nothing is sent until it is approved and activated." />
      <Card>
        <CardContent className="pt-6">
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
              steps: [{ templateVersionId: "", delayDays: 0 }],
            }}
          />
        </CardContent>
      </Card>
    </>
  );
}
