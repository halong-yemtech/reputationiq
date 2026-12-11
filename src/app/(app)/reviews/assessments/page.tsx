import { ChevronRightIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { PageHeader } from "@/components/common/page-header";
import { AssessmentFilters } from "@/components/reviews/assessment-filters";
import { AssessmentsTable } from "@/components/reviews/assessments-table";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  decodeAssessmentCursor,
  encodeAssessmentCursor,
  fetchAssessments,
  type AssessmentFilters as Filters,
} from "@/lib/data/queries";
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
    cursor: pick("cursor"),
  });
  const filters: Filters = {
    classification: parsed.classification,
    eligibility: parsed.eligibility,
    verification: parsed.verification,
    synthetic: parsed.synthetic,
    cursor: decodeAssessmentCursor(parsed.cursor),
  };
  const page = await fetchAssessments(await createClient(), org.organisation_id, filters);
  const query = (cursor?: string) => {
    const params = new URLSearchParams();
    for (const key of ["classification", "eligibility", "verification", "synthetic"] as const) {
      const value = filters[key];
      if (value) params.set(key, value);
    }
    if (cursor) params.set("cursor", cursor);
    const s = params.toString();
    return s ? `${PATH}?${s}` : PATH;
  };

  return (
    <>
      <PageHeader
        title="Review Assessments"
        description="The current assessment of every stored review, newest first. The assessor separates negative sentiment from policy violations; a low rating is never grounds for a dispute, and only a person's confirmation makes a review a case."
        actions={
          <Button variant="outline" asChild>
            <Link href="/reviews/queue">Verification queue</Link>
          </Button>
        }
      />
      <AssessmentFilters filters={filters} action={PATH} />
      <Card>
        <CardContent>
          {page.rows.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">
              No assessments match. Analyse a business&apos;s reviews from its page or the analysis queue.
            </p>
          ) : (
            <AssessmentsTable rows={page.rows} canVerify={can(org, "reviews.verify")} />
          )}
        </CardContent>
      </Card>
      <div className="flex justify-end gap-2">
        {filters.cursor ? (
          <Button variant="outline" asChild>
            <Link href={query()}>First page</Link>
          </Button>
        ) : null}
        {page.next_cursor ? (
          <Button variant="outline" asChild>
            <Link href={query(encodeAssessmentCursor(page.next_cursor))}>
              Next page <ChevronRightIcon />
            </Link>
          </Button>
        ) : null}
      </div>
    </>
  );
}
