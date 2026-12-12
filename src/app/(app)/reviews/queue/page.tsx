import {
  CircleDollarSignIcon,
  CloudDownloadIcon,
  InfoIcon,
  ListChecksIcon,
  LoaderCircleIcon,
  ShieldCheckIcon,
  StarIcon,
  TriangleAlertIcon,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { EmptyState } from "@/components/common/empty-state";
import { ListAnalysis, preloadListStatistics } from "@/components/common/list-statistics";
import { FillPage, ListPanel } from "@/components/common/list-panel";
import { ListToolbar } from "@/components/common/list-toolbar";
import { PageHeader } from "@/components/common/page-header";
import { Pager } from "@/components/common/pager";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { ViewTabs } from "@/components/common/view-tabs";
import { BulkAnalysisDialog } from "@/components/reviews/analysis-controls";
import { AssessmentsTable } from "@/components/reviews/assessments-table";
import { Button } from "@/components/ui/button";
import {
  decodeAssessmentCursor,
  encodeAssessmentCursor,
  fetchAssessments,
  fetchRecentRetrievals,
  type AssessmentFilters,
  type RetrievalListRow,
} from "@/lib/data/queries";
import { CLASSIFICATION_INFO, CLASSIFICATIONS } from "@/lib/intelligence/classification";
import { formatAudMicros } from "@/lib/money";
import { nextPageHref, pageNumber } from "@/lib/paging";
import { createClient } from "@/lib/supabase/server";
import { assessmentFiltersSchema } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Review Analysis Queue" };

const PATH = "/reviews/queue";
/** Flags per page: each one is read and decided by a person, so pages stay short. */
const QUEUE_PAGE_SIZE = 25;
const RETRIEVAL_LIMIT = 50;
const ANY = "any";
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const n = (v: number) => v.toLocaleString("en-AU");

export default async function ReviewQueuePage(props: PageProps<"/reviews/queue">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "reviews.read")) return <AccessDenied permission="reviews.read" />;

  const raw = await props.searchParams;
  const view = first(raw.view) === "retrievals" ? "retrievals" : "queue";
  const pick = (key: string) => {
    const v = first(raw[key])?.trim();
    return v && v !== ANY ? v : undefined;
  };
  const parsed = assessmentFiltersSchema.parse({
    classification: pick("classification"),
    eligibility: pick("eligibility"),
    synthetic: pick("synthetic"),
    dir: pick("dir"),
    cursor: pick("cursor"),
  });
  // The queue never holds reviews already judged not to be grounds for a dispute.
  const eligibility = parsed.eligibility === "not_eligible" ? undefined : parsed.eligibility;
  const filters: AssessmentFilters = {
    queue: "verification",
    classification: parsed.classification,
    eligibility,
    synthetic: parsed.synthetic,
    dir: parsed.dir,
    cursor: decodeAssessmentCursor(parsed.cursor),
  };

  preloadListStatistics("assessments", org.organisation_id, {
    queue: "verification",
    classification: filters.classification,
    eligibility: filters.eligibility,
    synthetic: filters.synthetic,
  });
  const client = await createClient();
  const [queue, retrievals] = await Promise.all([
    // The retrievals view only needs the queue's total, so it reads a single row.
    fetchAssessments(client, org.organisation_id, filters, view === "queue" ? QUEUE_PAGE_SIZE : 1),
    fetchRecentRetrievals(client, org.organisation_id, RETRIEVAL_LIMIT),
  ]);
  const canVerify = can(org, "reviews.verify");
  const filtering = Boolean(filters.classification || filters.eligibility || (filters.synthetic && filters.synthetic !== "all"));
  const pageNo = filters.cursor ? pageNumber(raw.page) : 1;
  const nextHref = nextPageHref(
    PATH,
    { classification: filters.classification, eligibility: filters.eligibility, synthetic: filters.synthetic, dir: filters.dir },
    queue.next_cursor ? encodeAssessmentCursor(queue.next_cursor) : null,
    pageNo,
  );

  const awaiting = queue.total ?? null;
  const awaitingLabel = awaiting === null ? `${n(queue.rows.length)}${queue.next_cursor ? "+" : ""}` : `${n(awaiting)}${queue.total_capped ? "+" : ""}`;
  const inProgress = retrievals.filter((r) => r.status === "queued" || r.status === "running").length;
  const failed = retrievals.filter((r) => r.status === "failed").length;
  const samples = retrievals.filter((r) => r.completeness === "sample").length;
  const cost = retrievals.reduce((s, r) => s + r.cost_micros, 0);
  const returned = retrievals.reduce((s, r) => s + r.reviews_returned, 0);
  const latest = `Latest ${n(retrievals.length)} retrievals`;

  const statFilters = {
    queue: "verification",
    classification: filters.classification,
    eligibility: filters.eligibility,
    synthetic: filters.synthetic,
  };

  return (
    <FillPage when={view === "queue"}>
      <PageHeader
        title="Review Analysis Queue"
        description="Flags from the assessor wait here for a person. Confirming a potential violation is what makes a business eligible for a dispute; nothing is reported automatically."
        actions={
          <>
            <Button variant="outline" asChild>
              <Link href="/reviews/assessments">
                <StarIcon /> All assessments
              </Link>
            </Button>
            {view === "queue" ? (
              <Suspense key={JSON.stringify(statFilters)} fallback={null}>
                <ListAnalysis list="assessments" orgId={org.organisation_id} filtered={filtering} filters={statFilters} />
              </Suspense>
            ) : null}
            {can(org, "reviews.analyse") ? <BulkAnalysisDialog organisationId={org.organisation_id} /> : null}
          </>
        }
      >
        <StatCardGrid>
          <StatCard
            label="Awaiting verification"
            value={awaitingLabel}
            icon={StarIcon}
            tone="rating"
            hint={filtering ? "Matching these filters" : "Flags waiting for a person"}
          />
          <StatCard label="Retrievals in progress" value={n(inProgress)} icon={LoaderCircleIcon} tone={inProgress > 0 ? "info" : "default"} hint={latest} />
          <StatCard
            label="Failed retrievals"
            value={n(failed)}
            icon={TriangleAlertIcon}
            tone={failed > 0 ? "critical" : "default"}
            hint={`${n(samples)} returned a sample only`}
          />
          <StatCard label="Retrieval cost" value={formatAudMicros(cost)} icon={CircleDollarSignIcon} hint={`${n(returned)} reviews returned · ${latest.toLowerCase()}`} />
        </StatCardGrid>
      </PageHeader>


      <ViewTabs
        label="Queue views"
        value={view}
        tabs={[
          { value: "queue", label: "Awaiting verification", icon: ListChecksIcon, count: awaiting, href: PATH },
          { value: "retrievals", label: "Recent retrievals", icon: CloudDownloadIcon, count: retrievals.length, href: `${PATH}?view=retrievals` },
        ]}
      />

      {view === "queue" ? (
        <>
          <ListPanel
        fill
            label="Flagged reviews"
            toolbar={
              <ListToolbar
                searchParam={null}
                filters={[
                  {
                    param: "classification",
                    label: "Classification",
                    allLabel: "All classifications",
                    className: "w-60",
                    options: CLASSIFICATIONS.map((c) => ({ value: c, label: CLASSIFICATION_INFO[c].label })),
                  },
                  {
                    param: "eligibility",
                    label: "Eligibility",
                    allLabel: "Any eligibility",
                    className: "w-56",
                    options: [
                      { value: "potentially_eligible", label: "Potential violation" },
                      { value: "needs_review", label: "Needs legal or records review" },
                    ],
                  },
                  {
                    param: "synthetic",
                    label: "Record type",
                    allLabel: "Real and synthetic",
                    options: [
                      { value: "real", label: "Real only" },
                      { value: "synthetic", label: "Synthetic only" },
                    ],
                  },
                ]}
              />
            }
            footer={
              <Pager
                total={queue.total}
                capped={queue.total_capped}
                pageSize={QUEUE_PAGE_SIZE}
                shown={queue.rows.length}
                nextHref={nextHref}
                noun="flagged reviews"
              />
            }
          >
            {queue.rows.length === 0 ? (
              <EmptyState
                icon={filtering ? ListChecksIcon : ShieldCheckIcon}
                title={filtering ? "No flagged reviews match these filters" : "Nothing to verify"}
                description={
                  filtering
                    ? "Remove a filter to see more."
                    : "New flags from the assessor appear here for a person to confirm or correct."
                }
                action={
                  <Button variant="outline" asChild>
                    <Link href="/reviews/assessments">
                      <StarIcon /> All assessments
                    </Link>
                  </Button>
                }
              />
            ) : (
              <AssessmentsTable rows={queue.rows} canVerify={canVerify} />
            )}
          </ListPanel>
        </>
      ) : (
        <>
          <p className="flex max-w-3xl items-start gap-2 text-[13px] leading-relaxed text-foreground-lighter">
            <InfoIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            A sample means the provider returned fewer reviews than the listing reports, or the page limit was reached: it is
            never scaled up to the whole listing.
          </p>
          <RetrievalsTable retrievals={retrievals} />
        </>
      )}
    </FillPage>
  );
}

function RetrievalsTable({ retrievals }: { retrievals: RetrievalListRow[] }) {
  const statuses = [...new Set(retrievals.map((r) => r.status))].sort();
  const providers = [...new Set(retrievals.map((r) => r.provider_key))].sort();
  const rows: DataRow[] = retrievals.map((r) => ({
    id: r.id,
    search: `${r.business?.display_name ?? ""} ${r.provider_key} ${r.trigger}`,
    facets: { status: r.status, dataset: r.completeness, provider: r.provider_key },
    sort: {
      business: r.business?.display_name ?? "",
      status: r.status,
      reviews: r.reviews_returned,
      cost: r.cost_micros,
      requested: r.created_at,
    },
    cells: {
      business: (
        <div className="max-w-64 whitespace-normal">
          <div className="flex flex-wrap items-center gap-2">
            <Link href={`/businesses/${r.business_id}`} className="font-medium text-foreground hover:text-brand-link hover:underline">
              {r.business?.display_name ?? "Business"}
            </Link>
          </div>
          <div className="text-xs text-foreground-lighter">
            {humanise(r.trigger)} · <span className="font-mono">{r.provider_key}</span>
          </div>
        </div>
      ),
      status: (
        <div className="max-w-64 whitespace-normal">
          <StatusBadge tone={toneForStatus(r.status)}>{humanise(r.status)}</StatusBadge>
          {r.error ? <div className="mt-1 text-xs text-destructive">{r.error}</div> : null}
          {r.waiting_reason && r.status === "running" ? <div className="mt-1 text-xs text-foreground-light">{r.waiting_reason}</div> : null}
        </div>
      ),
      dataset: r.completeness ? (
        <StatusBadge tone={toneForStatus(r.completeness)}>{r.completeness === "complete" ? "Complete" : "Sample"}</StatusBadge>
      ) : (
        "—"
      ),
      reviews: (
        <div className="tabular-nums">
          {n(r.reviews_returned)}
          {r.reported_review_count !== null ? <span className="text-foreground-lighter"> of {n(r.reported_review_count)}</span> : null}
          {r.reviews_new + r.reviews_changed > 0 ? (
            <div className="text-xs text-foreground-lighter">
              {n(r.reviews_new)} new, {n(r.reviews_changed)} changed
            </div>
          ) : null}
        </div>
      ),
      pages: (
        <span className="tabular-nums">
          {r.pages_fetched} / {r.max_pages}
        </span>
      ),
      cost: <span className="tabular-nums">{formatAudMicros(r.cost_micros)}</span>,
      requested: <DateTime value={r.created_at} />,
    },
  }));

  return (
    <DataTable
      noun="retrievals"
      searchPlaceholder="Business, provider or trigger"
      columns={[
        { key: "business", header: "Business", sortable: true },
        { key: "status", header: "Status", sortable: true },
        { key: "dataset", header: "Dataset", hideBelow: "md" },
        { key: "reviews", header: "Reviews", align: "right", sortable: true },
        { key: "pages", header: "Pages", align: "right", hideBelow: "lg" },
        { key: "cost", header: "Cost", align: "right", sortable: true, hideBelow: "md" },
        { key: "requested", header: "Requested", sortable: true },
      ]}
      facets={[
        { key: "status", label: "Status", allLabel: "Any status", options: statuses.map((s) => ({ value: s, label: humanise(s) })) },
        {
          key: "dataset",
          label: "Dataset",
          allLabel: "Any dataset",
          options: [
            { value: "complete", label: "Complete" },
            { value: "sample", label: "Sample" },
          ],
        },
        ...(providers.length > 1
          ? [{ key: "provider", label: "Provider", allLabel: "Any provider", options: providers.map((p) => ({ value: p, label: p })) }]
          : []),
      ]}
      rows={rows}
      defaultSort={{ key: "requested", dir: "desc" }}
      empty={
        <EmptyState
          icon={CloudDownloadIcon}
          title="No reviews have been retrieved yet"
          description="Analyse a business's reviews from its page, or several businesses at once with Analyse businesses."
        />
      }
    />
  );
}
