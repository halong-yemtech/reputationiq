import { CircleDollarSignIcon, Link2Icon, LoaderCircleIcon, MapPinIcon, ScanSearchIcon, TrendingDownIcon } from "lucide-react";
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
import { CancelSweepButton } from "@/components/place-sweeps/cancel-sweep-button";
import { LivePlaceButton } from "@/components/place-sweeps/live-place-button";
import { StartSweepDialog } from "@/components/place-sweeps/start-sweep-dialog";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  fetchLowRatedPlaces,
  fetchMarketAreas,
  fetchPlaceSweepProviders,
  fetchPlaceSweepRuns,
  fetchPlaceSweepSummary,
  type PlaceSweepRunRow,
} from "@/lib/data/queries";
import { industryName } from "@/lib/discovery/reference";
import { formatAudMicros } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Place Sweeps" };

const n = (v: number) => v.toLocaleString("en-AU");
const shortPlace = (placeId: string) => `Place …${placeId.slice(-6)}`;
const KIND_LABEL: Record<PlaceSweepRunRow["kind"], string> = { ids: "Every place", rated: "Low-rated" };

function describeKind(r: PlaceSweepRunRow) {
  return r.kind === "rated" && r.max_rating !== null ? `Rated ≤ ${r.max_rating.toFixed(1)}` : KIND_LABEL[r.kind];
}

export default async function PlaceSweepsPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "discovery.read")) return <AccessDenied permission="discovery.read" />;
  const canManage = can(org, "discovery.manage");
  const canSeeLive = can(org, "reviews.read");

  const supabase = await createClient();
  const [areas, runs, summary, flagged, providers] = await Promise.all([
    fetchMarketAreas(supabase),
    fetchPlaceSweepRuns(supabase, org.organisation_id, 20),
    fetchPlaceSweepSummary(supabase, org.organisation_id),
    fetchLowRatedPlaces(supabase, org.organisation_id, 500),
    canManage ? fetchPlaceSweepProviders(supabase, org.organisation_id) : Promise.resolve([]),
  ]);
  const areaName = (key: string) => areas.find((a) => a.key === key)?.name ?? key;

  const active = runs.find((r) => r.status === "queued" || r.status === "running") ?? null;
  const spent = runs.reduce((s, r) => s + r.cost_micros, 0);
  const anySynthetic = summary.by_industry.some((r) => r.is_synthetic) || flagged.some((f) => f.is_synthetic);
  const anyReal = summary.by_industry.some((r) => !r.is_synthetic) || flagged.some((f) => !f.is_synthetic);
  const disabledReason = active
    ? "A sweep is already in progress."
    : providers.length === 0
      ? "No approved provider offers place sweeps."
      : providers.every((p) => p.ids.blocked && p.rated.blocked)
        ? "No provider's licence allows a sweep."
        : null;

  const flaggedRows: DataRow[] = flagged.map((f) => {
    const business = f.known_places.businesses;
    const label = business?.display_name ?? shortPlace(f.place_id);
    return {
      id: `${f.provider_key}:${f.place_id}`,
      search: `${label} ${f.place_id} ${industryName(f.industry_key)}`,
      facets: { crm: business ? "in_crm" : "not_in_crm", industry: f.industry_key },
      sort: {
        place: label,
        industry: industryName(f.industry_key),
        threshold: f.max_rating,
        crm: business ? 1 : 0,
        observed: f.observed_at,
        retain: f.retain_until,
      },
      export: { place: label, place_id: f.place_id, crm: business ? "In CRM" : "Not in CRM" },
      cells: {
        place: (
          <div className="min-w-0">
            <span className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
              {business ? (
                <Link href={`/businesses/${business.id}`} className="text-brand-link hover:underline">
                  {business.display_name}
                </Link>
              ) : (
                shortPlace(f.place_id)
              )}
              {f.is_synthetic ? <Badge variant="outline">Test data</Badge> : null}
            </span>
            {business?.suburb ? <p className="text-xs text-foreground-lighter">{business.suburb}</p> : null}
          </div>
        ),
        industry: industryName(f.industry_key),
        threshold: <span className="tabular-nums">≤ {f.max_rating.toFixed(1)}</span>,
        crm: business ? <StatusBadge tone="ok">In CRM</StatusBadge> : <StatusBadge tone="neutral">Not in CRM</StatusBadge>,
        observed: <DateTime value={f.observed_at} />,
        retain: <DateTime value={f.retain_until} />,
        live: canSeeLive ? <LivePlaceButton organisationId={org.organisation_id} placeId={f.place_id} label={label} /> : null,
      },
    };
  });

  const coverageRows: DataRow[] = summary.by_industry.map((r) => ({
    id: `${r.industry_key}:${r.is_synthetic}`,
    search: industryName(r.industry_key),
    sort: { industry: industryName(r.industry_key), places: r.places, linked: r.linked, unlinked: r.places - r.linked, flagged: r.flagged },
    cells: {
      industry: (
        <span className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
          {industryName(r.industry_key)}
          {r.is_synthetic ? <Badge variant="outline">Test data</Badge> : null}
        </span>
      ),
      places: <span className="tabular-nums">{n(r.places)}</span>,
      linked: <span className="tabular-nums">{n(r.linked)}</span>,
      unlinked: <span className="tabular-nums">{n(r.places - r.linked)}</span>,
      flagged: <span className="tabular-nums">{n(r.flagged)}</span>,
    },
  }));

  const runRows: DataRow[] = runs.map((r) => {
    const progressed = r.cells_done + r.cells_split + r.cells_capped + r.cells_failed;
    return {
      id: r.id,
      search: `${r.provider_key} ${areaName(r.area_key)} ${humanise(r.status)} ${describeKind(r)}`,
      facets: { status: r.status, kind: r.kind },
      sort: {
        created: r.created_at,
        kind: describeKind(r),
        status: r.status,
        area: areaName(r.area_key),
        boxes: r.cells_total,
        found: r.places_found,
        flagged: r.places_flagged,
        cost: r.cost_micros,
      },
      export: { status: humanise(r.status), kind: describeKind(r) },
      cells: {
        created: <DateTime value={r.created_at} />,
        kind: (
          <span className="flex flex-wrap items-center gap-1.5">
            {describeKind(r)}
            {r.is_synthetic ? <Badge variant="outline">Test data</Badge> : null}
          </span>
        ),
        status: (
          <div className="max-w-56 whitespace-normal">
            <StatusBadge tone={toneForStatus(r.status)}>{humanise(r.status)}</StatusBadge>
            {r.failure_reason ? <p className="mt-0.5 line-clamp-2 text-xs text-foreground-lighter">{r.failure_reason}</p> : null}
          </div>
        ),
        area: (
          <span>
            {areaName(r.area_key)} <span className="text-foreground-lighter">· {n(r.industry_keys.length)} industries</span>
          </span>
        ),
        boxes: (
          <span className="tabular-nums" title={`${r.cells_split} split, ${r.cells_capped} at the depth limit, ${r.cells_failed} failed`}>
            {n(progressed)} / {n(r.cells_total)}
          </span>
        ),
        found: <span className="tabular-nums">{n(r.places_found)}</span>,
        flagged: <span className="tabular-nums">{r.kind === "rated" ? n(r.places_flagged) : "—"}</span>,
        cost: <span className="tabular-nums">{formatAudMicros(r.cost_micros)}</span>,
      },
    };
  });

  return (
    <>
      <LiveRefresh organisationId={org.organisation_id} entityTypes={["place_sweep_run"]} active={Boolean(active)} intervalMs={10_000} />
      <PageHeader
        title="Place Sweeps"
        description="Finds which places exist in an area, by industry, and which are rated at or below a threshold. Only place IDs are kept; names, ratings and reviews are shown live when you open a place."
        actions={
          canManage ? (
            <StartSweepDialog
              organisationId={org.organisation_id}
              providers={providers.map((p) => ({ id: p.id, name: p.name, isSynthetic: p.isSynthetic, ids: p.ids, rated: p.rated }))}
              areas={areas.map((a) => ({ key: a.key, name: a.name }))}
              disabledReason={disabledReason}
            />
          ) : null
        }
      >
        <StatCardGrid>
          <StatCard label="Places found" value={n(summary.places)} icon={MapPinIcon} tone="brand" hint="Place IDs kept from all sweeps" />
          <StatCard
            label="Low-rated now"
            value={n(summary.flagged)}
            icon={TrendingDownIcon}
            tone="rating"
            hint="Flags still within the licence's retention"
          />
          <StatCard
            label="Already in CRM"
            value={n(summary.linked)}
            icon={Link2Icon}
            hint={summary.places > 0 ? `${Math.round((summary.linked / summary.places) * 1000) / 10}% of places found` : "None yet"}
          />
          <StatCard label="Spent on sweeps" value={formatAudMicros(spent)} icon={CircleDollarSignIcon} hint={`Latest ${n(runs.length)} sweeps`} />
        </StatCardGrid>
      </PageHeader>

      {active ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <LoaderCircleIcon className="size-4 animate-spin motion-reduce:animate-none" aria-hidden /> Sweeping {areaName(active.area_key)}:{" "}
              {describeKind(active)}
              {active.is_synthetic ? <Badge variant="outline">Test data</Badge> : null}
            </CardTitle>
            <CardDescription>
              {active.provider_key} · {n(active.industry_keys.length)} industries · {formatAudMicros(active.cost_micros)} of{" "}
              {formatAudMicros(active.budget_micros)} spent
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {(() => {
              const progressed = active.cells_done + active.cells_split + active.cells_capped + active.cells_failed;
              return (
                <>
                  <div
                    className="h-2 overflow-hidden rounded-full bg-surface-200"
                    role="progressbar"
                    aria-label="Boxes searched"
                    aria-valuemin={0}
                    aria-valuemax={active.cells_total}
                    aria-valuenow={progressed}
                  >
                    <div
                      className="h-full bg-brand-button transition-[width]"
                      style={{ width: `${active.cells_total ? (progressed / active.cells_total) * 100 : 0}%` }}
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-foreground-light">
                    <span>
                      {n(progressed)} of {n(active.cells_total)} boxes ({n(active.cells_split)} split into smaller boxes,{" "}
                      {n(active.cells_capped)} at the depth limit, {n(active.cells_failed)} failed) · {n(active.places_found)} new places
                      {active.kind === "rated" ? ` · ${n(active.places_flagged)} low-rated` : ""}
                    </span>
                    {canManage ? <CancelSweepButton runId={active.id} /> : null}
                  </div>
                </>
              );
            })()}
          </CardContent>
        </Card>
      ) : null}

      <section className="space-y-3">
        <SectionHeading
          title="Low-rated places"
          description={
            <>
              Places that matched a low-rated search, newest first. A flag records only that the place matched the threshold that day
              and is deleted when the provider&apos;s licence period ends. Open a place to see its live rating and reviews.{" "}
              {anySynthetic ? <strong className="font-medium text-warning">Test data is included; it is not real market data.</strong> : null}
              {/* Google requires attribution for Places Aggregate results shown in the app. */}
              {anyReal ? <span> Results: Google Maps.</span> : null}
            </>
          }
        />
        <DataTable
          noun="places"
          searchPlaceholder="Business, place ID or industry"
          columns={[
            { key: "place", header: "Place", sortable: true },
            { key: "industry", header: "Industry", sortable: true, hideBelow: "md" },
            { key: "threshold", header: "Matched", align: "right", sortable: true },
            { key: "crm", header: "CRM", sortable: true },
            { key: "observed", header: "Found", sortable: true, format: "date", hideBelow: "lg" },
            { key: "retain", header: "Kept until", sortable: true, format: "date", hidden: true },
            { key: "live", header: "" },
          ]}
          facets={[
            {
              key: "crm",
              label: "CRM",
              allLabel: "In CRM or not",
              options: [
                { value: "not_in_crm", label: "Not in CRM" },
                { value: "in_crm", label: "In CRM" },
              ],
            },
          ]}
          rows={flaggedRows}
          empty={
            <EmptyState
              icon={TrendingDownIcon}
              title="No low-rated places yet"
              description={canManage ? "Start a low-rated sweep. In simulation the places are synthetic." : undefined}
            />
          }
        />
      </section>

      <section className="space-y-3">
        <SectionHeading
          title="Coverage by industry"
          description="Place IDs found per industry, and how many are already linked to a business in the CRM. A place can appear under more than one industry."
        />
        <DataTable
          noun="industries"
          searchPlaceholder="Industry"
          columns={[
            { key: "industry", header: "Industry", sortable: true },
            { key: "places", header: "Places", align: "right", sortable: true, format: "count", summary: "sum" },
            { key: "linked", header: "In CRM", align: "right", sortable: true, format: "count", summary: "sum" },
            { key: "unlinked", header: "Not in CRM", align: "right", sortable: true, format: "count", summary: "sum", hideBelow: "md" },
            { key: "flagged", header: "Low-rated", align: "right", sortable: true, format: "count", summary: "sum" },
          ]}
          rows={coverageRows}
          empty={<EmptyState icon={MapPinIcon} title="No places found yet" />}
        />
      </section>

      <section className="space-y-3">
        <SectionHeading
          title="Recent sweeps"
          description="Each box is searched once; a box that hits the provider's result limit is split into four smaller boxes."
        />
        <DataTable
          noun="sweeps"
          searchPlaceholder="Provider, area or status"
          columns={[
            { key: "created", header: "Started", sortable: true, format: "date" },
            { key: "kind", header: "Search", sortable: true },
            { key: "status", header: "Status", sortable: true },
            { key: "area", header: "Area", sortable: true, hideBelow: "md" },
            { key: "boxes", header: "Boxes", align: "right", sortable: true, hideBelow: "lg" },
            { key: "found", header: "New places", align: "right", sortable: true, format: "count", summary: "sum" },
            { key: "flagged", header: "Low-rated", align: "right", sortable: true, hideBelow: "md" },
            { key: "cost", header: "Cost", align: "right", sortable: true, format: "aud_micros", summary: "sum" },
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
          empty={<EmptyState icon={ScanSearchIcon} title="No sweeps yet" />}
        />
      </section>
    </>
  );
}
