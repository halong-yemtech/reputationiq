import { CrosshairIcon, SlidersHorizontalIcon, UserPlusIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/common/access-denied";
import { EmptyState } from "@/components/common/empty-state";
import { ListAnalysis, ListStatistics, ListStatisticsSkeleton } from "@/components/common/list-statistics";
import { FillPage, ListPanel } from "@/components/common/list-panel";
import { ListToolbar } from "@/components/common/list-toolbar";
import { PageHeader } from "@/components/common/page-header";
import { Pager } from "@/components/common/pager";
import { opportunityPaging, opportunityToolbarFilters } from "@/components/opportunities/list-filters";
import { OpportunitiesTable } from "@/components/opportunities/opportunities-table";
import { Button } from "@/components/ui/button";
import { OPPORTUNITY_PAGE_SIZE } from "@/lib/data/queries";
import { can, requireOrganisation } from "@/server/auth/session";
import { loadOpportunityList } from "./load";

export const metadata: Metadata = { title: "Potential Opportunities" };

export default async function OpportunitiesPage(props: PageProps<"/opportunities">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "opportunities.read")) return <AccessDenied permission="opportunities.read" />;
  const raw = await props.searchParams;
  const { filters, statFilters, page, ownerNames } = await loadOpportunityList(org.organisation_id, raw, "opportunities");
  const { nextHref, filtering } = opportunityPaging("/opportunities", "opportunities", filters, page.next_cursor, raw.page);

  return (
    <FillPage>
      <PageHeader
        title="Potential Opportunities"
        description="Businesses whose reviews include potential policy violations, ranked by a configurable score and expected value. Compliance is decided separately: only a person's confirmation makes a business eligible, and no score overrides it."
        actions={
          <>
            <Suspense key={JSON.stringify(statFilters)} fallback={null}>
              <ListAnalysis list="opportunities" orgId={org.organisation_id} filtered={filtering} filters={statFilters} />
            </Suspense>
            <Button variant="outline" asChild>
              <Link href="/leads">
                <UserPlusIcon /> Leads
              </Link>
            </Button>
            <Button variant="outline" asChild>
              <Link href="/opportunities/scoring">
                <SlidersHorizontalIcon /> Scoring models
              </Link>
            </Button>
          </>
        }
      >
        <Suspense key={JSON.stringify(statFilters)} fallback={<ListStatisticsSkeleton variant="hero" />}>
          <ListStatistics list="opportunities" orgId={org.organisation_id} filtered={filtering} filters={statFilters} variant="hero" />
        </Suspense>
      </PageHeader>
      <ListPanel
        fill
        label="Opportunities"
        toolbar={<ListToolbar searchParam={null} filters={opportunityToolbarFilters("opportunities")} />}
        footer={<Pager pageSize={OPPORTUNITY_PAGE_SIZE} shown={page.rows.length} nextHref={nextHref} noun="opportunities" />}
      >
        {page.rows.length === 0 ? (
          <EmptyState
            icon={CrosshairIcon}
            title={filtering ? "No opportunities match these filters" : "No opportunities yet"}
            description={
              filtering
                ? "Remove a filter to see more."
                : "Opportunities appear after a business's reviews are analysed and include a potential violation."
            }
            action={
              !filtering ? (
                <Button variant="outline" asChild>
                  <Link href="/reviews/queue">Go to the analysis queue</Link>
                </Button>
              ) : null
            }
          />
        ) : (
          <OpportunitiesTable rows={page.rows} ownerNames={ownerNames} />
        )}
      </ListPanel>
    </FillPage>
  );
}
