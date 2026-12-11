import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { LiveRefresh } from "@/components/common/live-refresh";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { RunControls } from "@/components/discovery/run-controls";
import { hasActiveRun, runNote } from "@/components/discovery/runs-table";
import { ProviderRequestsTable } from "@/components/providers/provider-requests-table";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchCampaign, fetchProviderRequests, fetchRun, fetchRunSegments } from "@/lib/data/queries";
import { industryName, stateName } from "@/lib/discovery/reference";
import { formatAudMicros } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Discovery run" };

function Stat({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="rounded-md border bg-surface-100 px-3 py-2">
      <div className="text-xs text-foreground-light">{label}</div>
      <div className="text-lg tabular-nums">{value}</div>
    </div>
  );
}

const STOP_REASONS: Record<string, string> = {
  exhausted: "All pages fetched",
  max_pages: "Page limit reached",
  no_new_results: "No new results",
};

export default async function RunPage(props: PageProps<"/discovery/runs/[runId]">) {
  const { runId } = await props.params;
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "discovery.read")) return <AccessDenied permission="discovery.read" />;
  if (!isUuid(runId)) notFound();
  const supabase = await createClient();
  const run = await fetchRun(supabase, org.organisation_id, runId);
  if (!run) notFound();
  const [campaign, segments, requests] = await Promise.all([
    fetchCampaign(supabase, org.organisation_id, run.campaign_id),
    fetchRunSegments(supabase, run.id),
    fetchProviderRequests(supabase, org.organisation_id, { discoveryRunId: run.id, limit: 100 }),
  ]);
  const note = runNote(run);

  return (
    <>
      <LiveRefresh
        organisationId={org.organisation_id}
        entityTypes={["discovery_run"]}
        active={hasActiveRun([run])}
        intervalMs={5_000}
      />
      <PageHeader
        title={`Run #${run.run_number}`}
        description={
          <>
            {campaign ? (
              <Link href={`/discovery/${campaign.id}`} className="text-brand-link hover:underline">
                {campaign.name}
              </Link>
            ) : (
              "Archived campaign"
            )}{" "}
            · {humanise(run.trigger)} · queued <DateTime value={run.queued_at} />
            {run.finished_at ? (
              <>
                {" "}
                · finished <DateTime value={run.finished_at} />
              </>
            ) : null}
          </>
        }
        actions={can(org, "discovery.manage") ? <RunControls run={run} /> : null}
      />
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <StatusBadge tone={toneForStatus(run.status)}>{humanise(run.status)}</StatusBadge>
        <SyntheticBadge synthetic={run.is_synthetic} />
        {note ? <span className="text-foreground-light">{note}</span> : null}
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8">
        <Stat label="Segments" value={`${run.segments_completed} / ${run.segments_total}`} />
        <Stat label="Pages" value={run.pages_fetched} />
        <Stat label="Seen" value={run.businesses_seen} />
        <Stat label="New" value={run.businesses_new} />
        <Stat label="Matched existing" value={run.businesses_matched} />
        <Stat label="Filtered out" value={run.businesses_filtered} />
        <Stat label="Possible duplicates" value={run.candidates_created} />
        <Stat label="Cost / budget" value={`${formatAudMicros(run.cost_micros)} / ${formatAudMicros(run.budget_micros)}`} />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Segments</CardTitle>
          <CardDescription>
            Each segment keeps a page checkpoint, so a paused, failed or incremental run continues where it stopped.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {segments.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">No segments.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Segment</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Pages</TableHead>
                  <TableHead className="text-right">New</TableHead>
                  <TableHead className="text-right">Matched</TableHead>
                  <TableHead className="text-right">Filtered</TableHead>
                  <TableHead>Stopped because</TableHead>
                  <TableHead>Completed</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {segments.map((s) => (
                  <TableRow key={s.segment_index}>
                    <TableCell>
                      {stateName(s.state)} · {industryName(s.industry_key)}
                      {s.resumed_from_checkpoint ? (
                        <div className="text-xs text-foreground-lighter">Resumed from checkpoint</div>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <StatusBadge tone={toneForStatus(s.status)}>{humanise(s.status)}</StatusBadge>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{s.pages_fetched}</TableCell>
                    <TableCell className="text-right tabular-nums">{s.businesses_new}</TableCell>
                    <TableCell className="text-right tabular-nums">{s.businesses_matched}</TableCell>
                    <TableCell className="text-right tabular-nums">{s.businesses_filtered}</TableCell>
                    <TableCell>{s.stop_reason ? (STOP_REASONS[s.stop_reason] ?? humanise(s.stop_reason)) : "—"}</TableCell>
                    <TableCell>
                      <DateTime value={s.completed_at} />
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
          <CardTitle>Provider requests</CardTitle>
          <CardDescription>The most recent 100 requests made for this run, including retries and failovers.</CardDescription>
        </CardHeader>
        <CardContent>
          <ProviderRequestsTable requests={requests} emptyText="No requests yet. The worker picks up queued pages within a minute." />
        </CardContent>
      </Card>
    </>
  );
}
