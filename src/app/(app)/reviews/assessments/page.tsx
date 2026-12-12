import { ListChecksIcon, StarIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/common/access-denied";
import { EmptyState } from "@/components/common/empty-state";
import { ListAnalysis, ListStatistics, ListStatisticsSkeleton, preloadListStatistics } from "@/components/common/list-statistics";
import { FillPage, ListPanel } from "@/components/common/list-panel";
import { ListToolbar } from "@/components/common/list-toolbar";
import { PageHeader } from "@/components/common/page-header";
import { Pager } from "@/components/common/pager";
import { AssessmentsTable } from "@/components/reviews/assessments-table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  ASSESSMENT_PAGE_SIZE,
  decodeAssessmentCursor,
  encodeAssessmentCursor,
  fetchAssessments,
  type AssessmentFilters as Filters,
} from "@/lib/data/queries";
import { CLASSIFICATION_INFO, CLASSIFICATIONS } from "@/lib/intelligence/classification";
import { nextPageHref, pageNumber } from "@/lib/paging";
import { createClient } from "@/lib/supabase/server";
import { assessmentFiltersSchema } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Review Assessments" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const ANY = "any";
const PATH = "/reviews/assessments";

export default async function ReviewAssessmentsPage(props: PageProps<"/reviews/assessments">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "reviews.read")) return <AccessDenied permission="reviews.read" />;

  const raw = await props.searchParams;
  const pick = (key: string) => {
    const v = first(raw[key])?.trim();
    return v && v !== ANY ? v : undefined;
  };
  const parsed = assessmentFiltersSchema.parse({
    classification: pick("classification"),
    eligibility: pick("eligibility"),
    verification: pick("verification"),
    synthetic: pick("synthetic"),
    dir: pick("dir"),
    cursor: pick("cursor"),
  });
  const filters: Filters = {
    classification: parsed.classification,
    eligibility: parsed.eligibility,
    verification: parsed.verification,
    synthetic: parsed.synthetic,
    dir: parsed.dir,
    cursor: decodeAssessmentCursor(parsed.cursor),
  };
  preloadListStatistics("assessments", org.organisation_id, {
    classification: filters.classification,
    eligibility: filters.eligibility,
    verification: filters.verification,
    synthetic: filters.synthetic,
  });
  const page = await fetchAssessments(await createClient(), org.organisation_id, filters);
  const pageNo = filters.cursor ? pageNumber(raw.page) : 1;
  const nextHref = nextPageHref(
    PATH,
    {
      classification: filters.classification,
      eligibility: filters.eligibility,
      verification: filters.verification,
      synthetic: filters.synthetic,
      dir: filters.dir,
    },
    page.next_cursor ? encodeAssessmentCursor(page.next_cursor) : null,
    pageNo,
  );
  const filtering = Boolean(
    filters.classification ||
      filters.eligibility ||
      (filters.verification && filters.verification !== "all") ||
      (filters.synthetic && filters.synthetic !== "all"),
  );

  const statFilters = {
    classification: filters.classification,
    eligibility: filters.eligibility,
    verification: filters.verification,
    synthetic: filters.synthetic,
  };
  const statKey = JSON.stringify(statFilters);

  return (
    <FillPage>
      <PageHeader
        title="Review Assessments"
        description="The current assessment of every stored review, newest first. The assessor separates negative sentiment from policy violations; a low rating is never grounds for a dispute, and only a person's confirmation makes a review a case."
        meta={
          page.total !== null && page.total !== undefined ? (
            <Badge variant="outline">
              {page.total.toLocaleString("en-AU")}
              {page.total_capped ? "+" : ""} {filtering ? "matching" : ""} assessments
            </Badge>
          ) : null
        }
        actions={
          <>
            <Suspense key={statKey} fallback={null}>
              <ListAnalysis list="assessments" orgId={org.organisation_id} filtered={filtering} filters={statFilters} />
            </Suspense>
            <Button variant="outline" asChild>
              <Link href="/reviews/queue">
                <ListChecksIcon /> Verification queue
              </Link>
            </Button>
          </>
        }
      >
        <Suspense key={statKey} fallback={<ListStatisticsSkeleton variant="hero" />}>
          <ListStatistics list="assessments" orgId={org.organisation_id} filtered={filtering} filters={statFilters} variant="hero" />
        </Suspense>
      </PageHeader>
      <ListPanel
        fill
        label="Review assessments"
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
                  { value: "not_eligible", label: "Not grounds for a dispute" },
                ],
              },
              {
                param: "verification",
                label: "Verification",
                allLabel: "Any verification",
                options: [
                  { value: "unverified", label: "Not verified" },
                  { value: "confirmed", label: "Confirmed" },
                  { value: "corrected", label: "Corrected" },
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
            total={page.total}
            capped={page.total_capped}
            pageSize={ASSESSMENT_PAGE_SIZE}
            shown={page.rows.length}
            nextHref={nextHref}
            noun="assessments"
          />
        }
      >
        {page.rows.length === 0 ? (
          <EmptyState
            icon={StarIcon}
            title={filtering ? "No assessments match these filters" : "No assessments yet"}
            description={
              filtering
                ? "Remove a filter to see more."
                : "Analyse a business's reviews from its page or the analysis queue."
            }
          />
        ) : (
          <AssessmentsTable rows={page.rows} canVerify={can(org, "reviews.verify")} />
        )}
      </ListPanel>
    </FillPage>
  );
}
