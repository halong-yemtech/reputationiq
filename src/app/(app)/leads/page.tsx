import { CrosshairIcon, UserPlusIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/common/access-denied";
import { EmptyState } from "@/components/common/empty-state";
import { ListStatistics, ListStatisticsSkeleton } from "@/components/common/list-statistics";
import { ListToolbar } from "@/components/common/list-toolbar";
import { PageHeader } from "@/components/common/page-header";
import { Pager } from "@/components/common/pager";
import { opportunityPaging, opportunityToolbarFilters } from "@/components/opportunities/list-filters";
import { OpportunitiesTable } from "@/components/opportunities/opportunities-table";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { OPPORTUNITY_PAGE_SIZE } from "@/lib/data/queries";
import { can, requireOrganisation } from "@/server/auth/session";
import { loadOpportunityList } from "../opportunities/load";

export const metadata: Metadata = { title: "Leads" };

export default async function LeadsPage(props: PageProps<"/leads">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "opportunities.read")) return <AccessDenied permission="opportunities.read" />;
  const raw = await props.searchParams;
  const { filters, page, ownerNames } = await loadOpportunityList(org.organisation_id, raw, "leads");
  const { nextHref, filtering } = opportunityPaging("/leads", "leads", filters, page.next_cursor, raw.page);
  const statFilters = {
    view: filters.view,
    status: filters.status,
    compliance: filters.compliance,
    state: filters.state,
    industry_key: filters.industry_key,
    owner: filters.owner,
    synthetic: filters.synthetic,
  };

  return (
    <>
      <PageHeader
        title="Leads"
        description="Qualified opportunities with an owner and a next action, soonest due first. Contact details on record are not consent: outreach waits for approved campaigns and lawful-basis checks (Phase 4)."
        actions={
          <Button variant="outline" asChild>
            <Link href="/opportunities">
              <CrosshairIcon /> Potential opportunities
            </Link>
          </Button>
        }
      />
      <ListToolbar searchParam={null} filters={opportunityToolbarFilters("leads")} />
      <Suspense key={JSON.stringify(statFilters)} fallback={<ListStatisticsSkeleton />}>
        <ListStatistics list="opportunities" noun="leads" orgId={org.organisation_id} filtered={filtering} filters={statFilters} />
      </Suspense>
      <Card>
        <CardContent>
          {page.rows.length === 0 ? (
            <EmptyState
              icon={UserPlusIcon}
              title={filtering ? "No leads match these filters" : "No leads yet"}
              description={
                filtering
                  ? "Remove a filter to see more."
                  : "Qualify an assessed opportunity once a person has confirmed a potential violation."
              }
              action={
                !filtering ? (
                  <Button variant="outline" asChild>
                    <Link href="/opportunities?status=assessed">Assessed opportunities</Link>
                  </Button>
                ) : null
              }
            />
          ) : (
            <OpportunitiesTable rows={page.rows} ownerNames={ownerNames} leads />
          )}
        </CardContent>
      </Card>
      <Pager pageSize={OPPORTUNITY_PAGE_SIZE} shown={page.rows.length} nextHref={nextHref} noun="leads" />
    </>
  );
}
