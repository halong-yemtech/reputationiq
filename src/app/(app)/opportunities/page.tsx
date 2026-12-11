import { ChevronRightIcon, SlidersHorizontalIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { PageHeader } from "@/components/common/page-header";
import { OpportunitiesTable } from "@/components/opportunities/opportunities-table";
import { OpportunityFilters } from "@/components/opportunities/opportunity-filters";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { can, requireOrganisation } from "@/server/auth/session";
import { loadOpportunityList } from "./load";

export const metadata: Metadata = { title: "Potential Opportunities" };

export default async function OpportunitiesPage(props: PageProps<"/opportunities">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "opportunities.read")) return <AccessDenied permission="opportunities.read" />;
  const { filters, page, ownerNames, firstHref, nextHref } = await loadOpportunityList(
    org.organisation_id,
    "/opportunities",
    await props.searchParams,
    "opportunities",
  );

  return (
    <>
      <PageHeader
        title="Potential Opportunities"
        description="Businesses whose reviews include potential policy violations, ranked by a configurable score and expected value. Compliance is decided separately: only a person's confirmation makes a business eligible, and no score overrides it."
        actions={
          <Button variant="outline" asChild>
            <Link href="/opportunities/scoring">
              <SlidersHorizontalIcon /> Scoring models
            </Link>
          </Button>
        }
      />
      <OpportunityFilters filters={filters} action="/opportunities" />
      <Card>
        <CardContent>
          {page.rows.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">
              No opportunities match. Opportunities appear after a business&apos;s reviews are analysed and include a
              potential violation.
            </p>
          ) : (
            <OpportunitiesTable rows={page.rows} ownerNames={ownerNames} />
          )}
        </CardContent>
      </Card>
      <div className="flex justify-end gap-2">
        {firstHref ? (
          <Button variant="outline" asChild>
            <Link href={firstHref}>First page</Link>
          </Button>
        ) : null}
        {nextHref ? (
          <Button variant="outline" asChild>
            <Link href={nextHref}>
              Next page <ChevronRightIcon />
            </Link>
          </Button>
        ) : null}
      </div>
    </>
  );
}
