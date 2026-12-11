import { PlusIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { LiveRefresh } from "@/components/common/live-refresh";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { hasActiveRun, RunsTable } from "@/components/discovery/runs-table";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchCampaigns, fetchProviderConfigs, fetchRuns } from "@/lib/data/queries";
import { describeCriteria, segmentCount } from "@/lib/discovery/criteria";
import { industryName } from "@/lib/discovery/reference";
import { formatAudMicros } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Business Discovery" };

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
    fetchRuns(supabase, org.organisation_id, { limit: 15 }),
    fetchProviderConfigs(supabase, org.organisation_id),
  ]);
  const providerNames = new Map(providers.map((p) => [p.id, p.name]));
  const campaignNames = new Map(campaigns.map((c) => [c.id, c.name]));
  const approved = providers.filter((p) => p.status === "approved");

  return (
    <>
      <LiveRefresh
        organisationId={org.organisation_id}
        entityTypes={["discovery_run", "discovery_campaign"]}
        active={hasActiveRun(runs)}
      />
      <PageHeader
        title="Business Discovery"
        description="Campaigns sweep states and industries through a data provider, one page per job, with checkpoints, budgets and duplicate prevention. Nothing is contacted from here."
        actions={
          canManage ? (
            <Button asChild>
              <Link href="/discovery/new">
                <PlusIcon /> New campaign
              </Link>
            </Button>
          ) : null
        }
      />
      {approved.length === 0 ? (
        <Alert>
          <AlertTitle>No approved data provider</AlertTitle>
          <AlertDescription>
            Campaigns can be drafted, but runs need an approved provider. An administrator can approve one in{" "}
            <Link href="/admin/integrations" className="text-brand-link hover:underline">
              Integration Settings
            </Link>
            .
          </AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Campaigns</CardTitle>
          <CardDescription>Archived campaigns are hidden. Their businesses remain in All Businesses.</CardDescription>
        </CardHeader>
        <CardContent>
          {campaigns.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">
              No campaigns yet.{canManage ? " Create one to start discovering businesses." : ""}
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Campaign</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Criteria</TableHead>
                  <TableHead>Provider</TableHead>
                  <TableHead>Schedule</TableHead>
                  <TableHead className="text-right">Budget per run</TableHead>
                  <TableHead>Last run</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {campaigns.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <Link href={`/discovery/${c.id}`} className="font-medium text-brand-link hover:underline">
                          {c.name}
                        </Link>
                        <SyntheticBadge synthetic={c.is_synthetic} />
                      </div>
                    </TableCell>
                    <TableCell>
                      <StatusBadge tone={toneForStatus(c.status)}>{humanise(c.status)}</StatusBadge>
                    </TableCell>
                    <TableCell className="max-w-80 whitespace-normal">
                      {describeCriteria(c.criteria, industryName)}
                      <div className="text-xs text-foreground-lighter">{segmentCount(c.criteria)} segments</div>
                    </TableCell>
                    <TableCell>{providerNames.get(c.provider_config_id) ?? "Unknown"}</TableCell>
                    <TableCell>
                      {schedule(c.schedule_mode, c.schedule_interval_minutes)}
                      {c.status === "active" && c.next_run_at ? (
                        <div className="text-xs text-foreground-lighter">
                          Next <DateTime value={c.next_run_at} />
                        </div>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{formatAudMicros(c.run_budget_micros)}</TableCell>
                    <TableCell>
                      <DateTime value={c.last_run_at} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Recent runs</CardTitle>
          <CardDescription>
            Cost is what the provider charged for finished requests. Every run in simulation mode uses synthetic data.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <RunsTable runs={runs} campaignNames={campaignNames} canManage={canManage} />
        </CardContent>
      </Card>
    </>
  );
}
