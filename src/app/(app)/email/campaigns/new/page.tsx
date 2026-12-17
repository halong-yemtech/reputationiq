import type { Metadata } from "next";
import { AccessDenied } from "@/components/common/access-denied";
import { BackLink, SectionCard } from "@/components/common/detail";
import { PageHeader } from "@/components/common/page-header";
import { SegmentedLinks } from "@/components/common/segmented-links";
import { StatusBadge } from "@/components/common/status-badge";
import { CampaignForm } from "@/components/outreach/campaign-form";
import { ProgrammeForm } from "@/components/outreach/programme-form";
import { DEFAULT_PROGRAMME_CEILING } from "@/lib/email/ramp";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";
import { loadCampaignFormOptions, loadProgrammeFormOptions } from "../load";

export const metadata: Metadata = { title: "New campaign" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function NewCampaignPage(props: PageProps<"/email/campaigns/new">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "campaigns.manage")) return <AccessDenied permission="campaigns.manage" />;
  const kind = first((await props.searchParams).kind) === "programme" ? "programme" : "sequence";
  const client = await createClient();
  const kinds = (
    <SegmentedLinks
      label="Campaign kind"
      value={kind}
      options={[
        { value: "sequence", label: "Sequence", href: "/email/campaigns/new" },
        { value: "programme", label: "Programme", href: "/email/campaigns/new?kind=programme" },
      ]}
    />
  );

  if (kind === "programme") {
    const options = await loadProgrammeFormOptions(client, org.organisation_id);
    const approvedIdentities = options.identities.filter((i) => i.status === "approved").length;
    return (
      <>
        <div className="space-y-3">
          <BackLink href="/email/campaigns">Campaigns</BackLink>
          <PageHeader
            title="New programme"
            description="Every business on the list, one email per cycle, cycle after cycle, at a volume that rises only while delivery is healthy. Created as a draft; nothing is sent until it is approved and activated, and then only to the test inbox."
            actions={kinds}
            meta={
              <>
                <StatusBadge tone="neutral">Draft</StatusBadge>
                <StatusBadge tone="info">Test inbox only</StatusBadge>
                <StatusBadge tone={approvedIdentities > 0 ? "ok" : "warning"}>
                  {approvedIdentities} approved sending identit{approvedIdentities === 1 ? "y" : "ies"}
                </StatusBadge>
                <StatusBadge tone={options.templates.length > 0 ? "ok" : "warning"}>
                  {options.templates.length} template{options.templates.length === 1 ? "" : "s"} with an approved version
                </StatusBadge>
              </>
            }
          />
        </div>
        <SectionCard title="Programme details" description="Audience, sending identity, template, ceiling, budget per cycle and the planner.">
          <ProgrammeForm
            organisationId={org.organisation_id}
            options={options}
            initial={{
              name: "",
              description: "",
              sendingIdentityId: options.identities.find((i) => i.status === "approved")?.id ?? "",
              templateId: options.templates[0]?.id ?? "",
              states: [],
              industryKeys: [],
              ceiling: DEFAULT_PROGRAMME_CEILING,
              budgetAud: "500",
              skipPublicHolidays: true,
            }}
          />
        </SectionCard>
      </>
    );
  }

  const options = await loadCampaignFormOptions(client, org.organisation_id);
  const approvedIdentities = options.identities.filter((i) => i.status === "approved").length;
  return (
    <>
      <div className="space-y-3">
        <BackLink href="/email/campaigns">Campaigns</BackLink>
        <PageHeader
          title="New campaign"
          description="A sequence of up to five emails to qualified leads. Created as a draft. Nothing is sent until it is approved and activated."
          actions={kinds}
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
      <SectionCard title="Campaign details" description="Audience, sending identity, sequence steps, limits, budget and sending window.">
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
