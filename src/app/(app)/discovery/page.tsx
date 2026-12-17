import {
  Building2Icon,
  CalendarClockIcon,
  DatabaseIcon,
  LoaderCircleIcon,
  PlugZapIcon,
  PlusIcon,
  RadarIcon,
  TriangleAlertIcon,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { EmptyState } from "@/components/common/empty-state";
import { LiveRefresh } from "@/components/common/live-refresh";
import { PageHeader, SectionHeading } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { hasActiveRun, RunsTable } from "@/components/discovery/runs-table";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { fetchCampaigns, fetchProviderConfigs, fetchRuns } from "@/lib/data/queries";
import { describeCriteria, segmentCount } from "@/lib/discovery/criteria";
import { industryName } from "@/lib/discovery/reference";
import { formatAudMicros } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Business Discovery" };

const RECENT_RUNS = 15;
const n = (v: number) => v.toLocaleString("en-AU");

function schedule(mode: string, minutes: number | null): string {
  if (mode === "on_demand" || !minutes) return "On demand";
  const every = minutes % 1440 === 0 ? `${minutes / 1440} d` : minutes % 60 === 0 ? `${minutes / 60} h` : `${minutes} min`;
  return `${humanise(mode)}, every ${every}`;
}

export default async function DiscoveryPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "discovery.read")) return <AccessDenied permission="discovery.read" />;
  const canManage = can(org, "discovery.manage");

  const supabase = await createClient();
  const [campaigns, runs, providers] = await Promise.all([
    fetchCampaigns(supabase, org.organisation_id),
    fetchRuns(supabase, org.organisation_id, { limit: RECENT_RUNS }),
    fetchProviderConfigs(supabase, org.organisation_id),
  ]);
  const providerNames = new Map(providers.map((p) => [p.id, p.name]));
  const campaignNames = new Map(campaigns.map((c) => [c.id, c.name]));
  const approved = providers.filter((p) => p.status === "approved");

  const activeCampaigns = campaigns.filter((c) => c.status === "active").length;
  const drafts = campaigns.filter((c) => c.status === "draft").length;
  const inProgress = runs.filter((r) => r.status === "queued" || r.status === "running").length;
  const attention = runs.filter((r) => r.status === "paused" || r.status === "failed").length;
  const found = runs.reduce((s, r) => s + r.businesses_new, 0);
  const pages = runs.reduce((s, r) => s + r.pages_fetched, 0);
  const spend = runs.reduce((s, r) => s + r.cost_micros, 0);
  const latest = `Latest ${n(runs.length)} runs`;

  const statuses = [...new Set(campaigns.map((c) => c.status))].sort();
  const providerIds = [...new Set(campaigns.map((c) => c.provider_config_id))];
  const modes = [...new Set(campaigns.map((c) => c.schedule_mode))].sort();

  const campaignRows: DataRow[] = campaigns.map((c) => {
    const criteria = describeCriteria(c.criteria, industryName);
    const provider = providerNames.get(c.provider_config_id) ?? "Unknown";
    return {
      id: c.id,
      search: `${c.name} ${c.description ?? ""} ${criteria} ${provider} ${humanise(c.status)} ${schedule(c.schedule_mode, c.schedule_interval_minutes)}`,
      facets: { status: c.status, provider: c.provider_config_id, schedule: c.schedule_mode },
      sort: {
        name: c.name,
        status: c.status,
        criteria,
        segments: segmentCount(c.criteria),
        provider,
        schedule: schedule(c.schedule_mode, c.schedule_interval_minutes),
        next_run: c.status === "active" ? c.next_run_at : null,
        budget: c.run_budget_micros,
        last_run: c.last_run_at,
      },
      export: { status: humanise(c.status) },
      cells: {
        name: (
          <div className="max-w-64 whitespace-normal">
            <div className="flex flex-wrap items-center gap-2">
              <Link href={`/discovery/${c.id}`} className="font-medium text-foreground hover:text-brand-link hover:underline">
                {c.name}
              </Link>
            </div>
            {c.description ? <p className="mt-0.5 line-clamp-1 text-xs text-foreground-lighter">{c.description}</p> : null}
          </div>
        ),
        status: <StatusBadge tone={toneForStatus(c.status)}>{humanise(c.status)}</StatusBadge>,
        criteria: (
          <div className="max-w-80 whitespace-normal">
            {criteria}
            <div className="text-xs text-foreground-lighter">{segmentCount(c.criteria)} segments</div>
          </div>
        ),
        provider,
        schedule: (
          <div>
            {schedule(c.schedule_mode, c.schedule_interval_minutes)}
            {c.status === "active" && c.next_run_at ? (
              <div className="flex items-center gap-1 text-xs text-foreground-lighter">
                <CalendarClockIcon className="size-3" aria-hidden />
                Next <DateTime value={c.next_run_at} />
              </div>
            ) : null}
          </div>
        ),
        segments: <span className="tabular-nums">{n(segmentCount(c.criteria))}</span>,
        next_run: c.status === "active" && c.next_run_at ? <DateTime value={c.next_run_at} /> : "—",
        budget: <span className="tabular-nums">{formatAudMicros(c.run_budget_micros)}</span>,
        last_run: <DateTime value={c.last_run_at} />,
      },
    };
  });

  const newCampaign = canManage ? (
    <Button asChild>
      <Link href="/discovery/new">
        <PlusIcon /> New campaign
      </Link>
    </Button>
  ) : null;

  return (
    <>
      <LiveRefresh organisationId={org.organisation_id} entityTypes={["discovery_run", "discovery_campaign"]} active={hasActiveRun(runs)} />
      <PageHeader
        title="Business Discovery"
        description="Campaigns sweep states and industries through a data provider, one page per job, with checkpoints, budgets and duplicate prevention. Nothing is contacted from here."
        actions={
          <>
            {/* Imports and the list of every business found open from here, not the sidebar. */}
            {can(org, "businesses.read") ? (
              <>
                <Button variant="outline" asChild>
                  <Link href="/data-sources">
                    <DatabaseIcon /> Imports
                  </Link>
                </Button>
                <Button variant="outline" asChild>
                  <Link href="/businesses">
                    <Building2Icon /> All businesses
                  </Link>
                </Button>
              </>
            ) : null}
            {newCampaign}
          </>
        }
      >
        <StatCardGrid>
          <StatCard
            label="Active campaigns"
            value={n(activeCampaigns)}
            icon={RadarIcon}
            tone="brand"
            hint={`${n(campaigns.length)} not archived · ${n(drafts)} draft${drafts === 1 ? "" : "s"}`}
          />
          <StatCard
            label="Runs in progress"
            value={n(inProgress)}
            icon={LoaderCircleIcon}
            tone={inProgress > 0 ? "info" : "default"}
            hint={latest}
          />
          <StatCard
            label="Runs needing attention"
            value={n(attention)}
            icon={TriangleAlertIcon}
            tone={attention > 0 ? "warning" : "default"}
            hint="Paused or failed"
          />
          <StatCard
            label="New businesses found"
            value={n(found)}
            icon={Building2Icon}
            hint={`${n(pages)} pages · ${formatAudMicros(spend)} spent · ${latest.toLowerCase()}`}
            href="/businesses"
          />
        </StatCardGrid>
      </PageHeader>
      {approved.length === 0 ? (
        <Alert>
          <PlugZapIcon />
          <AlertTitle>No approved data provider</AlertTitle>
          <AlertDescription>
            <span>
              Campaigns can be drafted, but runs need an approved provider. An administrator can approve one in{" "}
              <Link href="/admin/integrations" className="text-brand-link hover:underline">
                Integration Settings
              </Link>
              .
            </span>
          </AlertDescription>
        </Alert>
      ) : null}


      <section className="space-y-3">
        <SectionHeading title="Campaigns" description="Archived campaigns are hidden. Their businesses remain in All Businesses." />
        <DataTable
          noun="campaigns"
          searchPlaceholder="Name, criteria or provider"
          columns={[
            { key: "name", header: "Campaign", sortable: true },
            { key: "status", header: "Status", sortable: true },
            { key: "criteria", header: "Criteria", hideBelow: "md" },
            { key: "segments", header: "Segments", align: "right", format: "count", summary: "sum", hidden: true },
            { key: "provider", header: "Provider", hideBelow: "lg" },
            { key: "schedule", header: "Schedule", hideBelow: "lg" },
            { key: "next_run", header: "Next run", format: "date", hidden: true },
            { key: "budget", header: "Budget per run", align: "right", sortable: true, format: "aud_micros", summary: "sum" },
            { key: "last_run", header: "Last run", sortable: true, hideBelow: "md", format: "date" },
          ]}
          facets={[
            ...(statuses.length > 1
              ? [{ key: "status", label: "Status", allLabel: "Any status", options: statuses.map((s) => ({ value: s, label: humanise(s) })) }]
              : []),
            ...(providerIds.length > 1
              ? [
                  {
                    key: "provider",
                    label: "Provider",
                    allLabel: "Any provider",
                    options: providerIds.map((id) => ({ value: id, label: providerNames.get(id) ?? "Unknown" })),
                  },
                ]
              : []),
            ...(modes.length > 1
              ? [{ key: "schedule", label: "Schedule", allLabel: "Any schedule", options: modes.map((m) => ({ value: m, label: humanise(m) })) }]
              : []),
          ]}
          rows={campaignRows}
          empty={
            <EmptyState
              icon={RadarIcon}
              title="No campaigns yet"
              description={canManage ? "Create one to start discovering businesses." : undefined}
              action={newCampaign}
            />
          }
        />
      </section>

      <section className="space-y-3">
        <SectionHeading
          title="Recent runs"
          description="Cost is what the provider charged for finished requests. Every run in simulation mode uses synthetic data."
        />
        <RunsTable runs={runs} campaignNames={campaignNames} canManage={canManage} />
      </section>
    </>
  );
}
