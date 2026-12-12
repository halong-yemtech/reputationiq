import {
  Building2Icon,
  CircleCheckIcon,
  CircleDollarSignIcon,
  FileStackIcon,
  HistoryIcon,
  ListIcon,
  LoaderCircleIcon,
  RadarIcon,
  TriangleAlertIcon,
  type LucideIcon,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { LiveRefresh } from "@/components/common/live-refresh";
import { PageHeader, SectionHeading } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { humanise } from "@/components/common/status-badge";
import { ViewTabs } from "@/components/common/view-tabs";
import { RecentJobsTable } from "@/components/control-centre/recent-jobs-table";
import { hasActiveRun, RunsTable } from "@/components/discovery/runs-table";
import { Button } from "@/components/ui/button";
import { fetchCampaigns, fetchRecentJobs, fetchRuns, RUN_STATUSES, type RunStatus } from "@/lib/data/queries";
import { formatAudMicros } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Data Acquisition Jobs" };

/** Handlers that call business data providers (see src/lib/jobs/registry.ts). */
const ACQUISITION_HANDLERS = ["discovery.fetch_page", "business.refresh"] as const;
const RUN_LIMIT = 100;

const FILTERS: Record<string, { label: string; icon: LucideIcon; statuses?: RunStatus[] }> = {
  all: { label: "All", icon: ListIcon },
  active: { label: "In progress", icon: LoaderCircleIcon, statuses: ["queued", "running"] },
  attention: { label: "Needs attention", icon: TriangleAlertIcon, statuses: ["paused", "failed"] },
  finished: { label: "Finished", icon: CircleCheckIcon, statuses: ["completed", "cancelled"] },
};

const n = (v: number) => v.toLocaleString("en-AU");

export default async function AcquisitionJobsPage(props: PageProps<"/acquisition-jobs">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "discovery.read")) return <AccessDenied permission="discovery.read" />;
  const raw = (await props.searchParams).filter;
  const filterKey = typeof raw === "string" && raw in FILTERS ? raw : "all";
  const filter = FILTERS[filterKey]!;
  const canSeeJobs = can(org, "automation.read");

  const supabase = await createClient();
  const [runs, campaigns, jobs] = await Promise.all([
    fetchRuns(supabase, org.organisation_id, { statuses: filter.statuses, limit: RUN_LIMIT }),
    fetchCampaigns(supabase, org.organisation_id),
    canSeeJobs ? fetchRecentJobs(supabase, org.organisation_id, 50, ACQUISITION_HANDLERS) : Promise.resolve(null),
  ]);
  const campaignNames = new Map(campaigns.map((c) => [c.id, c.name]));

  const inView = `${n(runs.length)}${runs.length >= RUN_LIMIT ? "+" : ""}`;
  const scope = runs.length >= RUN_LIMIT ? `Figures cover the latest ${RUN_LIMIT}` : filterKey === "all" ? "Every status" : filter.label;
  const pages = runs.reduce((s, r) => s + r.pages_fetched, 0);
  const found = runs.reduce((s, r) => s + r.businesses_new, 0);
  const matched = runs.reduce((s, r) => s + r.businesses_matched, 0);
  const spend = runs.reduce((s, r) => s + r.cost_micros, 0);
  const budget = runs.reduce((s, r) => s + r.budget_micros, 0);

  return (
    <>
      <LiveRefresh organisationId={org.organisation_id} entityTypes={["discovery_run"]} active={hasActiveRun(runs)} />
      <PageHeader
        title="Data Acquisition Jobs"
        description={`Discovery runs and the background jobs that fetch provider data. Each job handles one page or one refresh, so large sweeps never run inside a single request. Run statuses: ${RUN_STATUSES.map(humanise).join(", ").toLowerCase()}.`}
        actions={
          <Button variant="outline" asChild>
            <Link href="/discovery">
              <RadarIcon /> Business Discovery
            </Link>
          </Button>
        }
      >
        <StatCardGrid>
          <StatCard label="Runs in this view" value={inView} icon={HistoryIcon} tone="brand" hint={scope} />
          <StatCard label="Pages fetched" value={n(pages)} icon={FileStackIcon} hint="One background job per page" />
          <StatCard label="New businesses" value={n(found)} icon={Building2Icon} hint={`${n(matched)} matched existing records`} />
          <StatCard
            label="Provider spend"
            value={formatAudMicros(spend)}
            icon={CircleDollarSignIcon}
            hint={`of ${formatAudMicros(budget)} budgeted for these runs`}
          />
        </StatCardGrid>
      </PageHeader>
      <ViewTabs
        label="Filter runs"
        value={filterKey}
        tabs={Object.entries(FILTERS).map(([key, f]) => ({
          value: key,
          label: f.label,
          icon: f.icon,
          href: key === "all" ? "/acquisition-jobs" : `/acquisition-jobs?filter=${key}`,
        }))}
      />
      <section className="space-y-3">
        <SectionHeading title="Discovery runs" description={`The ${RUN_LIMIT} most recent runs matching the filter.`} />
        <RunsTable runs={runs} campaignNames={campaignNames} canManage={can(org, "discovery.manage")} emptyText="No runs match." />
      </section>
      {jobs ? (
        <RecentJobsTable
          rows={jobs}
          title="Provider jobs"
          description="The 50 most recent page-fetch and refresh jobs. Retries, deferrals for rate limits and dead letters are managed in the Automation Control Centre."
          emptyText="No provider jobs yet."
        />
      ) : null}
    </>
  );
}
