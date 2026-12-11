import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { LiveRefresh } from "@/components/common/live-refresh";
import { PageHeader } from "@/components/common/page-header";
import { humanise } from "@/components/common/status-badge";
import { RecentJobsTable } from "@/components/control-centre/recent-jobs-table";
import { hasActiveRun, RunsTable } from "@/components/discovery/runs-table";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { fetchCampaigns, fetchRecentJobs, fetchRuns, RUN_STATUSES, type RunStatus } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Data Acquisition Jobs" };

/** Handlers that call business data providers (see src/lib/jobs/registry.ts). */
const ACQUISITION_HANDLERS = ["discovery.fetch_page", "business.refresh"] as const;

const FILTERS: Record<string, { label: string; statuses?: RunStatus[] }> = {
  all: { label: "All" },
  active: { label: "In progress", statuses: ["queued", "running"] },
  attention: { label: "Needs attention", statuses: ["paused", "failed"] },
  finished: { label: "Finished", statuses: ["completed", "cancelled"] },
};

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
    fetchRuns(supabase, org.organisation_id, { statuses: filter.statuses, limit: 100 }),
    fetchCampaigns(supabase, org.organisation_id),
    canSeeJobs ? fetchRecentJobs(supabase, org.organisation_id, 50, ACQUISITION_HANDLERS) : Promise.resolve(null),
  ]);
  const campaignNames = new Map(campaigns.map((c) => [c.id, c.name]));

  return (
    <>
      <LiveRefresh organisationId={org.organisation_id} entityTypes={["discovery_run"]} active={hasActiveRun(runs)} />
      <PageHeader
        title="Data Acquisition Jobs"
        description={`Discovery runs and the background jobs that fetch provider data. Each job handles one page or one refresh, so large sweeps never run inside a single request. Run statuses: ${RUN_STATUSES.map(humanise).join(", ").toLowerCase()}.`}
      />
      <nav className="flex flex-wrap gap-2 text-sm" aria-label="Filter runs">
        {Object.entries(FILTERS).map(([key, f]) => (
          <Link
            key={key}
            href={key === "all" ? "/acquisition-jobs" : `/acquisition-jobs?filter=${key}`}
            aria-current={key === filterKey ? "page" : undefined}
            className="rounded-md border px-2.5 py-1 text-foreground-light hover:bg-surface-200 aria-[current=page]:border-border-strong aria-[current=page]:bg-surface-200 aria-[current=page]:text-foreground"
          >
            {f.label}
          </Link>
        ))}
      </nav>
      <Card>
        <CardHeader>
          <CardTitle>Discovery runs</CardTitle>
          <CardDescription>The 100 most recent runs matching the filter.</CardDescription>
        </CardHeader>
        <CardContent>
          <RunsTable runs={runs} campaignNames={campaignNames} canManage={can(org, "discovery.manage")} emptyText="No runs match." />
        </CardContent>
      </Card>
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
