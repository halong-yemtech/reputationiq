import {
  Building2Icon,
  StarIcon,
  CalendarClockIcon,
  CircleDollarSignIcon,
  FactoryIcon,
  FileStackIcon,
  FilterIcon,
  HashIcon,
  HistoryIcon,
  LayersIcon,
  MapIcon,
  MapPinIcon,
  MessageSquareIcon,
  PlugZapIcon,
  RepeatIcon,
  SearchIcon,
  ShieldCheckIcon,
  TagsIcon,
  WalletIcon,
} from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { BackLink, DetailGrid, DetailItem, DetailLayout, SectionCard } from "@/components/common/detail";
import { LiveRefresh } from "@/components/common/live-refresh";
import { PageHeader, SectionHeading } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { CampaignActions } from "@/components/discovery/campaign-actions";
import { hasActiveRun, RunsTable } from "@/components/discovery/runs-table";
import { Badge } from "@/components/ui/badge";
import { fetchCampaign, fetchProviderConfigs, fetchRuns } from "@/lib/data/queries";
import { segmentCount } from "@/lib/discovery/criteria";
import { industryName, stateName } from "@/lib/discovery/reference";
import { formatAudMicros } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Discovery campaign" };

const RUN_LIMIT = 50;
const n = (v: number) => v.toLocaleString("en-AU");

function Chips({ items }: { items: readonly string[] }) {
  return (
    <span className="flex flex-wrap gap-1.5">
      {items.map((i) => (
        <Badge key={i} variant="outline" className="font-normal">
          {i}
        </Badge>
      ))}
    </span>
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
    fetchRuns(supabase, org.organisation_id, { campaignId, limit: RUN_LIMIT }),
    fetchProviderConfigs(supabase, org.organisation_id),
  ]);
  if (!campaign) notFound();
  const providerName = (id: string | null) => (id ? (providers.find((p) => p.id === id)?.name ?? "Unknown") : "None");
  const c = campaign.criteria;
  const canManage = can(org, "discovery.manage");
  const active = hasActiveRun(runs);
  const range = (min: number | undefined, max: number | undefined, unit = "") =>
    min === undefined && max === undefined ? "Any" : `${min ?? "any"} to ${max ?? "any"}${unit}`;

  const found = runs.reduce((s, r) => s + r.businesses_new, 0);
  const matched = runs.reduce((s, r) => s + r.businesses_matched, 0);
  const pages = runs.reduce((s, r) => s + r.pages_fetched, 0);
  const spend = runs.reduce((s, r) => s + r.cost_micros, 0);
  const runsLabel = runs.length >= RUN_LIMIT ? `Latest ${RUN_LIMIT} runs` : `${n(runs.length)} run${runs.length === 1 ? "" : "s"}`;

  return (
    <>
      <LiveRefresh organisationId={org.organisation_id} entityTypes={["discovery_run", "discovery_campaign"]} active={active} />
      <BackLink href="/discovery">Business Discovery</BackLink>
      <PageHeader
        title={campaign.name}
        description={campaign.description ?? undefined}
        meta={
          <>
            <StatusBadge tone={toneForStatus(campaign.status)}>{humanise(campaign.status)}</StatusBadge>
            <SyntheticBadge synthetic={campaign.is_synthetic} />
            <Badge variant="outline">
              <LayersIcon /> {segmentCount(c)} segments
            </Badge>
            {active ? <StatusBadge tone="info">Run in progress</StatusBadge> : null}
          </>
        }
        actions={canManage ? <CampaignActions campaign={campaign} hasActiveRun={active} /> : null}
      />

      <StatCardGrid>
        <StatCard
          label="Runs"
          value={`${n(runs.length)}${runs.length >= RUN_LIMIT ? "+" : ""}`}
          icon={HistoryIcon}
          tone="brand"
          hint={active ? "One in progress" : runs.length >= RUN_LIMIT ? `Figures cover the latest ${RUN_LIMIT}` : "Since the campaign was created"}
        />
        <StatCard label="New businesses" value={n(found)} icon={Building2Icon} hint={`${n(matched)} matched existing records · ${runsLabel.toLowerCase()}`} />
        <StatCard label="Pages fetched" value={n(pages)} icon={FileStackIcon} hint={`Up to ${campaign.max_pages_per_segment} per segment each run`} />
        <StatCard label="Provider spend" value={formatAudMicros(spend)} icon={CircleDollarSignIcon} hint={`${formatAudMicros(campaign.run_budget_micros)} budget per run`} />
      </StatCardGrid>

      <DetailLayout
        main={
          <>
            <SectionCard title="Criteria" icon={FilterIcon} description={`${segmentCount(c)} segments (state × industry), each swept separately.`}>
              <DetailGrid columns={2}>
                <DetailItem label="States" icon={MapIcon}>
                  <Chips items={c.states.map(stateName)} />
                </DetailItem>
                <DetailItem label="Industries" icon={FactoryIcon}>
                  <Chips items={c.industry_keys.map(industryName)} />
                </DetailItem>
                {c.city ? (
                  <DetailItem label="City" icon={MapPinIcon}>
                    {c.city}
                  </DetailItem>
                ) : null}
                {c.suburb ? (
                  <DetailItem label="Suburb" icon={MapPinIcon}>
                    {c.suburb}
                  </DetailItem>
                ) : null}
                {c.postcodes?.length ? (
                  <DetailItem label="Postcodes" icon={HashIcon}>
                    {c.postcodes.join(", ")}
                  </DetailItem>
                ) : null}
                {c.keyword ? (
                  <DetailItem label="Keyword" icon={SearchIcon}>
                    {c.keyword}
                  </DetailItem>
                ) : null}
                {c.categories?.length ? (
                  <DetailItem label="Categories" icon={TagsIcon}>
                    <Chips items={c.categories} />
                  </DetailItem>
                ) : null}
                <DetailItem label="Rating" icon={StarIcon}>
                  {range(c.min_rating, c.max_rating, " stars")}
                </DetailItem>
                <DetailItem label="Reviews" icon={MessageSquareIcon}>
                  {range(c.min_reviews, c.max_reviews)}
                </DetailItem>
              </DetailGrid>
            </SectionCard>

            <section className="space-y-3">
              <SectionHeading title="Runs" description="Open a run to see each segment's checkpoint and every provider request." />
              <RunsTable runs={runs} canManage={canManage} emptyText="This campaign has not run yet." />
            </section>
          </>
        }
        side={
          <SectionCard
            title="Provider, schedule and budget"
            icon={WalletIcon}
            description="Runs pause at their budget; resuming with more is a recorded staff decision."
          >
            <DetailGrid columns={2} className="lg:grid-cols-1">
              <DetailItem label="Provider" icon={PlugZapIcon}>
                {providerName(campaign.provider_config_id)}
              </DetailItem>
              <DetailItem label="Fallback" icon={ShieldCheckIcon}>
                {providerName(campaign.fallback_provider_config_id)}
              </DetailItem>
              <DetailItem label="Schedule" icon={CalendarClockIcon}>
                {humanise(campaign.schedule_mode)}
                {campaign.schedule_interval_minutes ? `, every ${campaign.schedule_interval_minutes} minutes` : ""}
              </DetailItem>
              {campaign.status === "active" && campaign.next_run_at ? (
                <DetailItem label="Next run" icon={CalendarClockIcon}>
                  <DateTime value={campaign.next_run_at} />
                </DetailItem>
              ) : null}
              <DetailItem label="Budget per run" icon={CircleDollarSignIcon}>
                <span className="tabular-nums">{formatAudMicros(campaign.run_budget_micros)}</span>
              </DetailItem>
              <DetailItem label="Paging" icon={FileStackIcon}>
                {campaign.page_size} results per page, up to {campaign.max_pages_per_segment} pages per segment
              </DetailItem>
              <DetailItem label="Incremental" icon={RepeatIcon}>
                {campaign.incremental ? "Yes: continues from the last checkpoint" : "No: starts each sweep from the first page"}
              </DetailItem>
              <DetailItem label="Last run" icon={HistoryIcon}>
                <DateTime value={campaign.last_run_at} />
              </DetailItem>
            </DetailGrid>
          </SectionCard>
        }
      />
    </>
  );
}
