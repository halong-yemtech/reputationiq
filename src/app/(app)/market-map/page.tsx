import { ChartColumnIcon, CircleDollarSignIcon, LoaderCircleIcon, MapIcon, StoreIcon, TrendingDownIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { EmptyState } from "@/components/common/empty-state";
import { LiveRefresh } from "@/components/common/live-refresh";
import { PageHeader, SectionHeading } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { CancelRunButton } from "@/components/market-map/cancel-run-button";
import { StartRunDialog } from "@/components/market-map/start-run-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ChartCard } from "@/components/common/charts";
import { DistributionRows, SegmentedBar, type BarSeries, type DistributionRow } from "@/components/visual/segmented-bar";
import { fetchMarketAreas, fetchMarketCounts, fetchMarketMapProviders, fetchMarketMapRuns, type MarketCountRow } from "@/lib/data/queries";
import { industryName } from "@/lib/discovery/reference";
import { MARKET_BANDS, per10k, underFour, type BandCounts, type MarketBand } from "@/lib/market/bands";
import { formatAudMicros } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Market Map" };

const n = (v: number) => v.toLocaleString("en-AU");

/** Bands 1-4 in rating order, warm (low) to cool (high); see --rate-n in globals.css. */
const RATE_SERIES: BarSeries[] = MARKET_BANDS.filter((b) => b.band > 0).map((b) => ({
  key: `b${b.band}`,
  label: b.label,
  color: `var(--rate-${b.band})`,
}));

/**
 * Show one provider's counts at a time: real counts when there are any,
 * otherwise test counts, so synthetic and real numbers are never added up.
 */
function pickSource(counts: MarketCountRow[]): { providerKey: string; synthetic: boolean } | null {
  if (counts.length === 0) return null;
  const real = counts.filter((c) => !c.is_synthetic);
  const pool = real.length > 0 ? real : counts;
  const latest = pool.reduce((a, b) => (a.observed_at > b.observed_at ? a : b));
  return { providerKey: latest.provider_key, synthetic: latest.is_synthetic };
}

export default async function MarketMapPage({ searchParams }: PageProps<"/market-map">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "discovery.read")) return <AccessDenied permission="discovery.read" />;
  const canManage = can(org, "discovery.manage");

  const supabase = await createClient();
  const [areas, runs, providers] = await Promise.all([
    fetchMarketAreas(supabase),
    fetchMarketMapRuns(supabase, org.organisation_id, 20),
    canManage ? fetchMarketMapProviders(supabase, org.organisation_id) : Promise.resolve([]),
  ]);
  const params = await searchParams;
  const requested = typeof params.area === "string" ? params.area : undefined;
  const area = areas.find((a) => a.key === requested) ?? areas[0];
  const counts = area ? await fetchMarketCounts(supabase, org.organisation_id, area.key) : [];

  const source = pickSource(counts);
  const shown = source ? counts.filter((c) => c.provider_key === source.providerKey) : [];
  const byIndustry = new Map<string, { bands: BandCounts; observed: string }>();
  for (const c of shown) {
    const entry = byIndustry.get(c.industry_key) ?? { bands: {}, observed: c.observed_at };
    entry.bands[c.band as MarketBand] = c.place_count;
    if (c.observed_at > entry.observed) entry.observed = c.observed_at;
    byIndustry.set(c.industry_key, entry);
  }

  const active = runs.find((r) => r.status === "queued" || r.status === "running") ?? null;
  const totalRated = [...byIndustry.values()].reduce((s, e) => s + (e.bands[0] ?? 0), 0);
  const totalUnder4 = [...byIndustry.values()].reduce((s, e) => s + (underFour(e.bands) ?? 0), 0);
  const spent = runs.reduce((s, r) => s + r.cost_micros, 0);

  const usable = providers.filter((p) => !p.blocked);
  const disabledReason = active
    ? "A run is already in progress."
    : providers.length === 0
      ? "No approved provider offers listing counts."
      : usable.length === 0
        ? "No provider's licence allows storing counts for analysis."
        : null;

  const marketRows: DataRow[] = [...byIndustry.entries()].map(([industry, e]) => {
    const under = underFour(e.bands);
    const density = per10k(e.bands[0], area?.population_estimate ?? null);
    const sort: Record<string, string | number | null> = {
      industry: industryName(industry),
      under4: under,
      under4_share: under !== null && e.bands[0] ? Math.round((under / e.bands[0]) * 1000) / 10 : null,
      density,
      observed: e.observed,
    };
    const cells: Record<string, ReactNode> = {
      industry: <span className="font-medium text-foreground">{industryName(industry)}</span>,
      under4: <span className="font-medium tabular-nums">{under === null ? "—" : n(under)}</span>,
      under4_share: <span className="tabular-nums">{sort.under4_share === null ? "—" : `${sort.under4_share}%`}</span>,
      density: <span className="tabular-nums">{density === null ? "—" : density.toLocaleString("en-AU")}</span>,
      observed: <DateTime value={e.observed} />,
    };
    for (const b of MARKET_BANDS) {
      const v = e.bands[b.band];
      sort[`b${b.band}`] = v ?? null;
      cells[`b${b.band}`] = <span className="tabular-nums">{v === undefined ? "—" : n(v)}</span>;
    }
    return { id: industry, search: industryName(industry), sort, cells };
  });

  // The rating mix needs all four bands; industries missing one are only in the table.
  const complete = [...byIndustry.entries()].filter(([, e]) => [1, 2, 3, 4].every((b) => e.bands[b as MarketBand] !== undefined));
  const mixRows: DistributionRow[] = complete
    .map(([industry, e]) => {
      const rated = e.bands[1]! + e.bands[2]! + e.bands[3]! + e.bands[4]!;
      const shareUnder = rated > 0 ? (e.bands[1]! + e.bands[2]!) / rated : 0;
      return {
        row: {
          key: industry,
          label: industryName(industry),
          values: { b1: e.bands[1]!, b2: e.bands[2]!, b3: e.bands[3]!, b4: e.bands[4]! },
          aside: rated > 0 ? `${Math.round(shareUnder * 100)}%` : "—",
        },
        shareUnder,
        rated,
      };
    })
    .filter((r) => r.rated > 0)
    .sort((a, b) => b.shareUnder - a.shareUnder || b.rated - a.rated)
    .map((r) => r.row);
  const mixTotals = Object.fromEntries(
    RATE_SERIES.map((s) => [s.key, mixRows.reduce((sum, r) => sum + (r.values[s.key] ?? 0), 0)]),
  );

  const runRows: DataRow[] = runs.map((r) => {
    const progressed = r.cells_done + r.cells_fresh + r.cells_failed;
    return {
      id: r.id,
      search: `${r.provider_key} ${r.area_keys.join(" ")} ${humanise(r.status)}`,
      facets: { status: r.status },
      sort: {
        created: r.created_at,
        status: r.status,
        provider: r.provider_key,
        cells: r.cells_total,
        counted: r.cells_done,
        failed: r.cells_failed,
        cost: r.cost_micros,
        budget: r.budget_micros,
      },
      export: { status: humanise(r.status) },
      cells: {
        created: <DateTime value={r.created_at} />,
        status: (
          <div className="max-w-56 whitespace-normal">
            <StatusBadge tone={toneForStatus(r.status)}>{humanise(r.status)}</StatusBadge>
            {r.failure_reason ? <p className="mt-0.5 line-clamp-2 text-xs text-foreground-lighter">{r.failure_reason}</p> : null}
          </div>
        ),
        provider: (
          <span className="flex flex-wrap items-center gap-1.5">
            {r.provider_key}
            {r.is_synthetic ? <Badge variant="outline">Test data</Badge> : null}
          </span>
        ),
        cells: (
          <span className="tabular-nums">
            {n(progressed)} / {n(r.cells_total)}
          </span>
        ),
        counted: <span className="tabular-nums">{n(r.cells_done)}</span>,
        failed: <span className="tabular-nums">{n(r.cells_failed)}</span>,
        cost: <span className="tabular-nums">{formatAudMicros(r.cost_micros)}</span>,
        budget: <span className="tabular-nums">{formatAudMicros(r.budget_micros)}</span>,
      },
    };
  });

  return (
    <>
      <LiveRefresh organisationId={org.organisation_id} entityTypes={["market_map_run"]} active={Boolean(active)} intervalMs={10_000} />
      <PageHeader
        title="Market Map"
        description="How many businesses there are in each industry, and how many of them are rated under 4.0. Counts only: no listing, name or review is fetched or kept."
        actions={
          canManage ? (
            <StartRunDialog
              organisationId={org.organisation_id}
              providers={providers.map((p) => ({ id: p.id, name: p.name, isSynthetic: p.isSynthetic, priceMicros: p.priceMicros, blocked: p.blocked }))}
              areas={areas.map((a) => ({ key: a.key, name: a.name }))}
              disabledReason={disabledReason}
            />
          ) : null
        }
      >
        <StatCardGrid>
          <StatCard label="Rated listings" value={source ? n(totalRated) : "—"} icon={StoreIcon} tone="brand" hint={area?.name ?? "No area"} />
          <StatCard
            label="Rated under 4.0"
            value={source ? n(totalUnder4) : "—"}
            icon={TrendingDownIcon}
            tone="rating"
            hint={source && totalRated > 0 ? `${Math.round((totalUnder4 / totalRated) * 1000) / 10}% of rated listings` : "Run a count to see"}
          />
          <StatCard label="Industries counted" value={n(byIndustry.size)} icon={ChartColumnIcon} hint={source ? `Source: ${source.providerKey}` : "None yet"} />
          <StatCard
            label="Spent on counts"
            value={formatAudMicros(spent)}
            icon={CircleDollarSignIcon}
            hint={`Latest ${n(runs.length)} runs`}
          />
        </StatCardGrid>
      </PageHeader>

      {active ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <LoaderCircleIcon className="size-4 animate-spin motion-reduce:animate-none" aria-hidden /> Counting {active.area_keys.join(", ")}
              {active.is_synthetic ? <Badge variant="outline">Test data</Badge> : null}
            </CardTitle>
            <CardDescription>
              {active.provider_key} · {n(active.industry_keys.length)} industries · {formatAudMicros(active.cost_micros)} of{" "}
              {formatAudMicros(active.budget_micros)} spent
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {(() => {
              const progressed = active.cells_done + active.cells_fresh + active.cells_failed;
              return (
                <>
                  <div
                    className="h-2 overflow-hidden rounded-full bg-surface-200"
                    role="progressbar"
                    aria-label="Cells counted"
                    aria-valuemin={0}
                    aria-valuemax={active.cells_total}
                    aria-valuenow={progressed}
                  >
                    <div className="h-full bg-brand-button transition-[width]" style={{ width: `${active.cells_total ? (progressed / active.cells_total) * 100 : 0}%` }} />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-foreground-light">
                    <span>
                      {n(active.cells_done)} counted · {n(active.cells_fresh)} still fresh · {n(active.cells_failed)} failed · {n(active.cells_total)} cells
                    </span>
                    {canManage ? <CancelRunButton runId={active.id} /> : null}
                  </div>
                </>
              );
            })()}
          </CardContent>
        </Card>
      ) : null}

      <section className="space-y-3">
        <SectionHeading
          title={area ? `${area.name}: listings by rating` : "Listings by rating"}
          description={
            <>
              Bands add up to “All rated”. Listings with no rating are not counted. Per 10k uses an estimated population of{" "}
              {area?.population_estimate ? n(area.population_estimate) : "unknown"}.{" "}
              {source?.synthetic ? (
                <strong className="font-medium text-warning">These are test counts, not real market data.</strong>
              ) : source ? (
                // Google requires attribution for Places Aggregate counts shown as a metric.
                <span>
                  Counts: Google Maps (via {source.providerKey}), kept at most 30 days.
                </span>
              ) : null}
            </>
          }
          actions={
            areas.length > 1 ? (
              <div className="flex flex-wrap gap-1">
                {areas.map((a) => (
                  <Button key={a.key} size="sm" variant={a.key === area?.key ? "secondary" : "ghost"} asChild>
                    <Link href={`/market-map?area=${a.key}`}>{a.name}</Link>
                  </Button>
                ))}
              </div>
            ) : null
          }
        />
        {mixRows.length > 0 ? (
          <ChartCard
            title="Rating mix by industry"
            description={`Share of rated listings in each band, industries with the most under 4.0 first.${
              complete.length < byIndustry.size ? ` ${n(byIndustry.size - complete.length)} not fully counted are in the table only.` : ""
            } Exact counts are in the table below.`}
          >
            <div className="space-y-5 px-2">
              <SegmentedBar label={`All industries${area ? ` in ${area.name}` : ""}`} series={RATE_SERIES} values={mixTotals} height="lg" />
              <DistributionRows label="Rating mix by industry" series={RATE_SERIES} rows={mixRows} asideHeader="Under 4.0" legend={false} className="-mx-2" />
            </div>
          </ChartCard>
        ) : null}
        <DataTable
          noun="industries"
          searchPlaceholder="Industry"
          columns={[
            { key: "industry", header: "Industry", sortable: true },
            ...MARKET_BANDS.map((b) => ({
              key: `b${b.band}`,
              header: b.short,
              align: "right" as const,
              sortable: true,
              format: "count" as const,
              summary: "sum" as const,
              hideBelow: b.band === 0 ? undefined : ("md" as const),
            })),
            { key: "under4", header: "Under 4.0", align: "right", sortable: true, format: "count", summary: "sum" },
            { key: "under4_share", header: "Under 4.0 share", align: "right", sortable: true, hideBelow: "lg" },
            { key: "density", header: "Per 10k residents", align: "right", sortable: true, hideBelow: "lg" },
            { key: "observed", header: "Counted", sortable: true, format: "date", hidden: true },
          ]}
          rows={marketRows}
          empty={
            <EmptyState
              icon={MapIcon}
              title="No counts yet"
              description={canManage ? "Use Count listings to measure the market. In simulation the counts are synthetic." : undefined}
            />
          }
        />
      </section>

      <section className="space-y-3">
        <SectionHeading title="Recent runs" description="Each cell is one count request. Fresh cells are reused instead of paid for again." />
        <DataTable
          noun="runs"
          searchPlaceholder="Provider, area or status"
          columns={[
            { key: "created", header: "Started", sortable: true, format: "date" },
            { key: "status", header: "Status", sortable: true },
            { key: "provider", header: "Provider", sortable: true, hideBelow: "md" },
            { key: "cells", header: "Cells", align: "right", sortable: true },
            { key: "counted", header: "Counted", align: "right", sortable: true, format: "count", summary: "sum", hideBelow: "lg" },
            { key: "failed", header: "Failed", align: "right", sortable: true, format: "count", summary: "sum", hideBelow: "lg" },
            { key: "cost", header: "Cost", align: "right", sortable: true, format: "aud_micros", summary: "sum" },
            { key: "budget", header: "Budget", align: "right", sortable: true, format: "aud_micros", hideBelow: "md" },
          ]}
          facets={[
            {
              key: "status",
              label: "Status",
              allLabel: "Any status",
              options: ["queued", "running", "completed", "failed", "cancelled"].map((s) => ({ value: s, label: humanise(s) })),
            },
          ]}
          rows={runRows}
          empty={<EmptyState icon={ChartColumnIcon} title="No runs yet" />}
        />
      </section>
    </>
  );
}
