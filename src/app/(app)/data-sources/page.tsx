import { CircleHelpIcon, DatabaseIcon, FileUpIcon, LinkIcon, LoaderCircleIcon, MapPinOffIcon, TriangleAlertIcon } from "lucide-react";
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
import { ImportPanel } from "@/components/data-sources/import-panel";
import { ConfirmPlaceButton, PlaceLinkDialog } from "@/components/data-sources/place-link-controls";
import { ScrapeImportPanel } from "@/components/data-sources/scrape-import-panel";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { fetchBusinessImports, fetchPlaceLinkCounts, fetchPlaceLinksByStatus } from "@/lib/data/queries";
import { DATASETS } from "@/lib/imports/datasets";
import { PLACE_LINK_LABELS, describeMatchChecks } from "@/lib/places/labels";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Data Sources" };

const n = (v: number) => v.toLocaleString("en-AU");

export default async function DataSourcesPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "businesses.read")) return <AccessDenied permission="businesses.read" />;
  const canManage = can(org, "businesses.manage");
  // The Google Maps scrape also records a data source, so it needs providers.manage too.
  const canImportScrape = canManage && can(org, "providers.manage");
  const simulation = org.execution_mode === "simulation";

  const supabase = await createClient();
  const [imports, counts, uncertain] = await Promise.all([
    fetchBusinessImports(supabase, org.organisation_id, 25),
    fetchPlaceLinkCounts(supabase, org.organisation_id),
    fetchPlaceLinksByStatus(supabase, org.organisation_id, "uncertain", 50),
  ]);

  const running = imports.some((i) => i.status === "running");
  const created = imports.reduce((s, i) => s + i.businesses_created, 0);
  const enriched = imports.reduce((s, i) => s + i.businesses_enriched, 0);
  const tracked = Object.values(counts).reduce((s, v) => s + v, 0);
  const scraped = imports.some((i) => i.dataset === "gmaps_scrape");

  const importRows: DataRow[] = imports.map((i) => ({
    id: i.id,
    search: `${DATASETS[i.dataset].label} ${i.region_label} ${i.file_name ?? ""} ${humanise(i.status)}`,
    facets: { dataset: i.dataset, status: i.status },
    sort: {
      started: i.started_at,
      dataset: DATASETS[i.dataset].label,
      status: i.status,
      received: i.items_received,
      created: i.businesses_created,
      matched: i.businesses_matched + i.businesses_enriched,
      review: i.candidates_created,
      reviews: i.reviews_stored,
      skipped: i.items_unmatched + i.items_ambiguous + i.items_invalid,
    },
    export: { status: humanise(i.status) },
    cells: {
      started: <DateTime value={i.started_at} />,
      dataset: (
        <div className="max-w-64 whitespace-normal">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium text-foreground">{DATASETS[i.dataset].label}</span>
            <span className="text-foreground-lighter">· {i.region_label}</span>
            {i.is_synthetic ? <Badge variant="outline">Test data</Badge> : null}
            {i.dataset === "gmaps_scrape" ? <Badge variant="outline">Not licensed</Badge> : null}
          </div>
          {i.file_name ? <p className="truncate text-xs text-foreground-lighter">{i.file_name}</p> : null}
        </div>
      ),
      status: (
        <div className="max-w-56 whitespace-normal">
          <StatusBadge tone={toneForStatus(i.status)}>{humanise(i.status)}</StatusBadge>
          {i.failure_reason ? <p className="mt-0.5 line-clamp-2 text-xs text-foreground-lighter">{i.failure_reason}</p> : null}
        </div>
      ),
      received: <span className="tabular-nums">{n(i.items_received)}</span>,
      created: <span className="tabular-nums">{n(i.businesses_created)}</span>,
      matched: (
        <span className="tabular-nums">
          {n(i.businesses_matched + i.businesses_enriched)}
          {i.businesses_enriched > 0 ? <span className="text-xs text-foreground-lighter"> ({n(i.businesses_enriched)} ABN)</span> : null}
        </span>
      ),
      review: <span className="tabular-nums">{n(i.candidates_created)}</span>,
      reviews: (
        <span
          className="tabular-nums"
          title={i.reviews_received > 0 ? `${n(i.reviews_received)} received · ${n(i.reviews_skipped)} skipped` : undefined}
        >
          {i.dataset === "gmaps_scrape" ? n(i.reviews_stored) : "—"}
        </span>
      ),
      skipped: (
        <span className="tabular-nums" title={`${n(i.items_unmatched)} unmatched · ${n(i.items_ambiguous)} ambiguous · ${n(i.items_invalid)} invalid`}>
          {n(i.items_unmatched + i.items_ambiguous + i.items_invalid)}
        </span>
      ),
    },
  }));

  return (
    <>
      <LiveRefresh
        organisationId={org.organisation_id}
        entityTypes={["business_import", "business", "organisation"]}
        active={running || counts.queued > 0}
      />
      <PageHeader
        title="Data Sources"
        description="Build the business list from open data, then link each business to its Google listing by place ID. Content from Google's API is never stored: reviews are shown live, on request. The one exception is the Google Maps scrape the owner chose to store."
        actions={canManage ? <PlaceLinkDialog organisationId={org.organisation_id} simulation={simulation} /> : null}
      >
        <StatCardGrid>
          <StatCard
            label="Businesses imported"
            value={n(created)}
            icon={DatabaseIcon}
            tone="brand"
            hint={`${n(enriched)} ABNs added · latest ${n(imports.length)} imports`}
            href="/businesses"
          />
          <StatCard
            label="Linked to Google"
            value={n(counts.linked)}
            icon={LinkIcon}
            hint={`${n(tracked)} looked up so far`}
          />
          <StatCard
            label="Needs a decision"
            value={n(counts.uncertain)}
            icon={CircleHelpIcon}
            tone={counts.uncertain > 0 ? "warning" : "default"}
            hint="Unclear address match"
          />
          <StatCard
            label="Not found or failed"
            value={n(counts.no_match + counts.failed)}
            icon={counts.queued > 0 ? LoaderCircleIcon : MapPinOffIcon}
            tone={counts.failed > 0 ? "critical" : "default"}
            hint={counts.queued > 0 ? `${n(counts.queued)} lookups in progress` : `${n(counts.rejected)} rejected by staff`}
          />
        </StatCardGrid>
      </PageHeader>

      {canManage ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <FileUpIcon className="size-4" aria-hidden /> Import open data
            </CardTitle>
            <CardDescription>
              OpenStreetMap supplies the businesses; the ABN Bulk Extract adds ABNs to the ones already on record. Both are open
              licences that require attribution, which is kept with every import. See docs/DATA_IMPORTS.md for how to export Perth.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ImportPanel organisationId={org.organisation_id} simulation={simulation} />
          </CardContent>
        </Card>
      ) : null}

      {canImportScrape ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <TriangleAlertIcon className="size-4 text-warning" aria-hidden /> Import the Google Maps scrape
            </CardTitle>
            <CardDescription>
              Listings and reviews scraped from Google Maps with scrape.ly, stored by the owner&apos;s decision of 2026-12-15 so the
              proof of concept runs on real Perth businesses. See docs/DATA_IMPORTS.md §9.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ScrapeImportPanel organisationId={org.organisation_id} canStoreReviews={can(org, "reviews.analyse")} />
          </CardContent>
        </Card>
      ) : null}

      <section className="space-y-3">
        <SectionHeading
          title="Needs a decision"
          description="The search found a listing, but the address checks were not conclusive. Confirm it here, or open the business to reject it with a reason."
        />
        {uncertain.length === 0 ? (
          <EmptyState icon={CircleHelpIcon} title="Nothing waiting" description="Unclear matches appear here for a person to decide." />
        ) : (
          <Card>
            <CardContent className="p-0">
              <ul className="divide-y">
                {uncertain.map((u) => {
                  const address = [u.businesses.street, u.businesses.suburb, u.businesses.postcode].filter(Boolean).join(", ");
                  return (
                    <li key={u.business_id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <Link href={`/businesses/${u.business_id}`} className="font-medium text-foreground hover:text-brand-link hover:underline">
                            {u.businesses.display_name}
                          </Link>
                          <StatusBadge tone={PLACE_LINK_LABELS.uncertain.tone}>{PLACE_LINK_LABELS.uncertain.label}</StatusBadge>
                          {u.is_synthetic ? <Badge variant="outline">Test data</Badge> : null}
                        </div>
                        <p className="text-xs text-foreground-light">{address || "No address on record"}</p>
                        <p className="text-xs text-foreground-lighter">
                          {describeMatchChecks(u.match_checks) ?? "No address checks recorded."} {u.note ?? ""}
                        </p>
                      </div>
                      {canManage ? <ConfirmPlaceButton businessId={u.business_id} /> : null}
                    </li>
                  );
                })}
              </ul>
            </CardContent>
          </Card>
        )}
      </section>

      <section className="space-y-3">
        <SectionHeading
          title="Recent imports"
          description="Each import records the file, the licence and what it changed. Possible duplicates go to the review queue on All Businesses."
        />
        <DataTable
          noun="imports"
          searchPlaceholder="Dataset, region or file"
          columns={[
            { key: "started", header: "Started", sortable: true, format: "date" },
            { key: "dataset", header: "Dataset", sortable: true },
            { key: "status", header: "Status", sortable: true },
            { key: "received", header: "Rows", align: "right", sortable: true, format: "count", summary: "sum", hideBelow: "md" },
            { key: "created", header: "New", align: "right", sortable: true, format: "count", summary: "sum" },
            { key: "matched", header: "Matched", align: "right", sortable: true, format: "count", summary: "sum", hideBelow: "md" },
            { key: "review", header: "To review", align: "right", sortable: true, format: "count", summary: "sum", hideBelow: "lg" },
            { key: "reviews", header: "Reviews", align: "right", sortable: true, format: "count", summary: "sum", hideBelow: "lg" },
            { key: "skipped", header: "Skipped", align: "right", sortable: true, format: "count", summary: "sum", hideBelow: "lg" },
          ]}
          facets={[
            { key: "dataset", label: "Dataset", allLabel: "Any dataset", options: Object.entries(DATASETS).map(([value, d]) => ({ value, label: d.label })) },
            {
              key: "status",
              label: "Status",
              allLabel: "Any status",
              options: ["running", "completed", "failed", "cancelled"].map((s) => ({ value: s, label: humanise(s) })),
            },
          ]}
          rows={importRows}
          empty={<EmptyState icon={DatabaseIcon} title="No imports yet" description={canManage ? "Choose a file above to start." : undefined} />}
        />
        <p className="text-xs text-foreground-lighter">
          {DATASETS.osm.attribution} {DATASETS.abr.attribution}
          {scraped ? ` ${DATASETS.gmaps_scrape.attribution}` : null}
        </p>
      </section>
    </>
  );
}
