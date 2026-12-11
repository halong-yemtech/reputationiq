import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { LiveRefresh } from "@/components/common/live-refresh";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { CampaignActions } from "@/components/discovery/campaign-actions";
import { hasActiveRun, RunsTable } from "@/components/discovery/runs-table";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { fetchCampaign, fetchProviderConfigs, fetchRuns } from "@/lib/data/queries";
import { segmentCount } from "@/lib/discovery/criteria";
import { industryName, stateName } from "@/lib/discovery/reference";
import { formatAudMicros } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Discovery campaign" };

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[10rem_1fr] gap-3 py-1.5 text-sm">
      <dt className="text-foreground-light">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

export default async function CampaignPage(props: PageProps<"/discovery/[campaignId]">) {
  const { campaignId } = await props.params;
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "discovery.read")) return <AccessDenied permission="discovery.read" />;
  if (!isUuid(campaignId)) notFound();
  const supabase = await createClient();
  const [campaign, runs, providers] = await Promise.all([
    fetchCampaign(supabase, org.organisation_id, campaignId),
    fetchRuns(supabase, org.organisation_id, { campaignId, limit: 50 }),
    fetchProviderConfigs(supabase, org.organisation_id),
  ]);
  if (!campaign) notFound();
  const providerName = (id: string | null) => (id ? (providers.find((p) => p.id === id)?.name ?? "Unknown") : "None");
  const c = campaign.criteria;
  const canManage = can(org, "discovery.manage");
  const active = hasActiveRun(runs);
  const range = (min: number | undefined, max: number | undefined, unit = "") =>
    min === undefined && max === undefined ? "Any" : `${min ?? "any"} to ${max ?? "any"}${unit}`;

  return (
    <>
      <LiveRefresh organisationId={org.organisation_id} entityTypes={["discovery_run", "discovery_campaign"]} active={active} />
      <PageHeader
        title={campaign.name}
        description={campaign.description ?? undefined}
        actions={canManage ? <CampaignActions campaign={campaign} hasActiveRun={active} /> : null}
      />
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <StatusBadge tone={toneForStatus(campaign.status)}>{humanise(campaign.status)}</StatusBadge>
        <SyntheticBadge synthetic={campaign.is_synthetic} />
        <Link href="/discovery" className="text-brand-link hover:underline">
          All campaigns
        </Link>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Criteria</CardTitle>
            <CardDescription>{segmentCount(c)} segments (state × industry), each swept separately.</CardDescription>
          </CardHeader>
          <CardContent>
            <dl className="divide-y">
              <Row label="States">{c.states.map(stateName).join(", ")}</Row>
              <Row label="Industries">{c.industry_keys.map(industryName).join(", ")}</Row>
              {c.city ? <Row label="City">{c.city}</Row> : null}
              {c.suburb ? <Row label="Suburb">{c.suburb}</Row> : null}
              {c.postcodes?.length ? <Row label="Postcodes">{c.postcodes.join(", ")}</Row> : null}
              {c.keyword ? <Row label="Keyword">{c.keyword}</Row> : null}
              {c.categories?.length ? <Row label="Categories">{c.categories.join(", ")}</Row> : null}
              <Row label="Rating">{range(c.min_rating, c.max_rating, " stars")}</Row>
              <Row label="Reviews">{range(c.min_reviews, c.max_reviews)}</Row>
            </dl>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Provider, schedule and budget</CardTitle>
            <CardDescription>Runs pause at their budget; resuming with more is a recorded staff decision.</CardDescription>
          </CardHeader>
          <CardContent>
            <dl className="divide-y">
              <Row label="Provider">{providerName(campaign.provider_config_id)}</Row>
              <Row label="Fallback">{providerName(campaign.fallback_provider_config_id)}</Row>
              <Row label="Schedule">
                {humanise(campaign.schedule_mode)}
                {campaign.schedule_interval_minutes ? `, every ${campaign.schedule_interval_minutes} minutes` : ""}
              </Row>
              {campaign.status === "active" && campaign.next_run_at ? (
                <Row label="Next run">
                  <DateTime value={campaign.next_run_at} />
                </Row>
              ) : null}
              <Row label="Budget per run">{formatAudMicros(campaign.run_budget_micros)}</Row>
              <Row label="Paging">
                {campaign.page_size} results per page, up to {campaign.max_pages_per_segment} pages per segment
              </Row>
              <Row label="Incremental">{campaign.incremental ? "Yes: continues from the last checkpoint" : "No: starts each sweep from the first page"}</Row>
              <Row label="Last run">
                <DateTime value={campaign.last_run_at} />
              </Row>
            </dl>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Runs</CardTitle>
          <CardDescription>Open a run to see each segment&apos;s checkpoint and every provider request.</CardDescription>
        </CardHeader>
        <CardContent>
          <RunsTable runs={runs} canManage={canManage} emptyText="This campaign has not run yet." />
        </CardContent>
      </Card>
    </>
  );
}
