import {
  Building2Icon,
  CircleDollarSignIcon,
  CopyIcon,
  EyeIcon,
  FileStackIcon,
  FilterXIcon,
  LayersIcon,
  Link2Icon,
  ListTreeIcon,
  ServerCogIcon,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/common/access-denied";
import { BarList, ChartCard, DonutChart } from "@/components/common/charts";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { BackLink, SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { LiveRefresh } from "@/components/common/live-refresh";
import { PageHeader, SectionHeading } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { RunControls } from "@/components/discovery/run-controls";
import { hasActiveRun, runNote } from "@/components/discovery/runs-table";
import { ProviderRequestsTable } from "@/components/providers/provider-requests-table";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchCampaign, fetchProviderRequests, fetchRun, fetchRunSegments } from "@/lib/data/queries";
import { industryName, stateName } from "@/lib/discovery/reference";
import { formatAudMicros } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Discovery run" };

const STOP_REASONS: Record<string, string> = {
  exhausted: "All pages fetched",
  max_pages: "Page limit reached",
  no_new_results: "No new results",
};

const n = (v: number) => v.toLocaleString("en-AU");
const pct = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : "—");

function BreakdownTable({ rows, label }: { rows: { label: string; value: number }[]; label: string }) {
  const total = rows.reduce((s, r) => s + r.value, 0);
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{label}</TableHead>
          <TableHead className="text-right">Businesses</TableHead>
          <TableHead className="text-right">Share</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r) => (
          <TableRow key={r.label}>
            <TableCell>{r.label}</TableCell>
            <TableCell className="text-right tabular-nums">{n(r.value)}</TableCell>
            <TableCell className="text-right tabular-nums">{pct(r.value, total)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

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
  const budgetShare = run.budget_micros > 0 ? run.cost_micros / run.budget_micros : 0;

  const outcome = [
    { label: "New", value: run.businesses_new },
    { label: "Matched existing", value: run.businesses_matched },
    { label: "Filtered out", value: run.businesses_filtered },
  ];
  const bySegment = segments
    .map((s) => ({ label: `${s.state} · ${industryName(s.industry_key)}`, value: s.businesses_new }))
    .filter((s) => s.value > 0)
    .sort((a, b) => b.value - a.value);
  const segmentStatuses = [...new Set(segments.map((s) => s.status))].sort();
  const segmentStates = [...new Set(segments.map((s) => s.state))].sort();
  const segmentIndustries = [...new Set(segments.map((s) => s.industry_key))].sort((a, b) => industryName(a).localeCompare(industryName(b)));
  const stopReasons = [...new Set(segments.map((s) => s.stop_reason).filter((r): r is string => Boolean(r)))].sort();
  const stopLabel = (r: string) => STOP_REASONS[r] ?? humanise(r);

  const segmentRows: DataRow[] = segments.map((s) => ({
    id: String(s.segment_index),
    search: `${s.state} ${stateName(s.state)} ${industryName(s.industry_key)} ${humanise(s.status)} ${s.stop_reason ? stopLabel(s.stop_reason) : ""}`,
    facets: { status: s.status, state: s.state, industry: s.industry_key, stopped: s.stop_reason },
    sort: {
      segment: `${stateName(s.state)} ${industryName(s.industry_key)}`,
      status: s.status,
      pages: s.pages_fetched,
      new: s.businesses_new,
      matched: s.businesses_matched,
      filtered: s.businesses_filtered,
      stopped: s.stop_reason,
      completed: s.completed_at,
    },
    export: {
      segment: `${stateName(s.state)} · ${industryName(s.industry_key)}`,
      status: humanise(s.status),
      stopped: s.stop_reason ? stopLabel(s.stop_reason) : null,
    },
    cells: {
      segment: (
        <div>
          {stateName(s.state)} · {industryName(s.industry_key)}
          {s.resumed_from_checkpoint ? <div className="text-xs text-foreground-lighter">Resumed from checkpoint</div> : null}
        </div>
      ),
      status: <StatusBadge tone={toneForStatus(s.status)}>{humanise(s.status)}</StatusBadge>,
      pages: <span className="tabular-nums">{s.pages_fetched}</span>,
      new: <span className="tabular-nums">{s.businesses_new}</span>,
      matched: <span className="tabular-nums">{s.businesses_matched}</span>,
      filtered: <span className="tabular-nums">{s.businesses_filtered}</span>,
      stopped: s.stop_reason ? stopLabel(s.stop_reason) : "—",
      completed: <DateTime value={s.completed_at} />,
    },
  }));

  return (
    <>
      <LiveRefresh organisationId={org.organisation_id} entityTypes={["discovery_run"]} active={hasActiveRun([run])} intervalMs={5_000} />
      <BackLink href={campaign ? `/discovery/${campaign.id}` : "/discovery"}>{campaign ? campaign.name : "Business Discovery"}</BackLink>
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
        meta={
          <>
            <StatusBadge tone={toneForStatus(run.status)}>{humanise(run.status)}</StatusBadge>
            <SyntheticBadge synthetic={run.is_synthetic} />
            {note ? <span className="text-xs text-foreground-light">{note}</span> : null}
          </>
        }
        actions={can(org, "discovery.manage") ? <RunControls run={run} /> : null}
      />

      <StatCardGrid>
        <StatCard
          label="Segments"
          value={`${n(run.segments_completed)} / ${n(run.segments_total)}`}
          icon={LayersIcon}
          tone="brand"
          hint={`${pct(run.segments_completed, run.segments_total)} complete`}
        />
        <StatCard label="Pages" value={n(run.pages_fetched)} icon={FileStackIcon} hint={`${n(requests.length)}${requests.length >= 100 ? "+" : ""} provider requests`} />
        <StatCard label="Seen" value={n(run.businesses_seen)} icon={EyeIcon} hint="Businesses returned by the provider" />
        <StatCard label="New" value={n(run.businesses_new)} icon={Building2Icon} tone="brand" hint={`${pct(run.businesses_new, run.businesses_seen)} of those seen`} />
        <StatCard label="Matched existing" value={n(run.businesses_matched)} icon={Link2Icon} hint="Linked to records already held" />
        <StatCard label="Filtered out" value={n(run.businesses_filtered)} icon={FilterXIcon} hint="Outside the campaign's filters, not stored" />
        <StatCard
          label="Possible duplicates"
          value={n(run.candidates_created)}
          icon={CopyIcon}
          tone={run.candidates_created > 0 ? "warning" : "default"}
          hint="Waiting for a person to decide"
          href={run.candidates_created > 0 ? "/businesses/duplicates" : undefined}
        />
        <StatCard
          label="Cost / budget"
          value={formatAudMicros(run.cost_micros)}
          icon={CircleDollarSignIcon}
          tone={budgetShare >= 0.9 ? "warning" : "default"}
          hint={`of ${formatAudMicros(run.budget_micros)} budget (${pct(run.cost_micros, run.budget_micros)})`}
        />
      </StatCardGrid>

      {run.businesses_seen > 0 ? (
        <div className="grid gap-4 xl:grid-cols-2">
          <ChartCard
            title="What happened to the businesses seen"
            description="Each business the provider returned is stored as new, linked to an existing record, or filtered out"
            table={<BreakdownTable rows={outcome} label="Outcome" />}
          >
            <DonutChart centerLabel="seen" items={outcome} />
          </ChartCard>
          <ChartCard
            title="New businesses by segment"
            description="Segments that added at least one new business"
            table={<BreakdownTable rows={bySegment} label="Segment" />}
          >
            <BarList items={bySegment.slice(0, 8)} empty="No segment has added a new business yet." />
          </ChartCard>
        </div>
      ) : null}

      <section className="space-y-3">
        <SectionHeading
          title="Segments"
          description="Each segment keeps a page checkpoint, so a paused, failed or incremental run continues where it stopped."
        />
        <DataTable
          noun="segments"
          searchPlaceholder="State or industry"
          columns={[
            { key: "segment", header: "Segment", sortable: true },
            { key: "status", header: "Status", sortable: true },
            { key: "pages", header: "Pages", align: "right", sortable: true, format: "count", summary: "sum" },
            { key: "new", header: "New", align: "right", sortable: true, format: "count", summary: "sum" },
            { key: "matched", header: "Matched", align: "right", sortable: true, hideBelow: "md", format: "count", summary: "sum" },
            { key: "filtered", header: "Filtered", align: "right", sortable: true, hideBelow: "md", format: "count", summary: "sum" },
            { key: "stopped", header: "Stopped because", hideBelow: "lg" },
            { key: "completed", header: "Completed", sortable: true, hideBelow: "md", format: "date" },
          ]}
          facets={[
            ...(segmentStatuses.length > 1
              ? [{ key: "status", label: "Status", allLabel: "Any status", options: segmentStatuses.map((s) => ({ value: s, label: humanise(s) })) }]
              : []),
            ...(segmentStates.length > 1
              ? [{ key: "state", label: "State", allLabel: "All states", options: segmentStates.map((s) => ({ value: s, label: stateName(s) })) }]
              : []),
            ...(segmentIndustries.length > 1
              ? [
                  {
                    key: "industry",
                    label: "Industry",
                    allLabel: "All industries",
                    options: segmentIndustries.map((i) => ({ value: i, label: industryName(i) })),
                  },
                ]
              : []),
            ...(stopReasons.length > 0
              ? [{ key: "stopped", label: "Stopped because", allLabel: "Any stop reason", options: stopReasons.map((r) => ({ value: r, label: stopLabel(r) })) }]
              : []),
          ]}
          rows={segmentRows}
          empty={<EmptyState icon={ListTreeIcon} title="No segments" />}
        />
      </section>

      <SectionCard
        title="Provider requests"
        icon={ServerCogIcon}
        description="The most recent 100 requests made for this run, including retries and failovers."
      >
        <ProviderRequestsTable requests={requests} emptyText="No requests yet. The worker picks up queued pages within a minute." />
      </SectionCard>
    </>
  );
}
