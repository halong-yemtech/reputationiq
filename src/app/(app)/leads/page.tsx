import { CrosshairIcon, UserPlusIcon } from "lucide-react";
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
import { loadOpportunityList } from "../opportunities/load";

export const metadata: Metadata = { title: "Leads" };

export default async function LeadsPage(props: PageProps<"/leads">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "opportunities.read")) return <AccessDenied permission="opportunities.read" />;
  const raw = await props.searchParams;
  const { filters, statFilters, page, ownerNames } = await loadOpportunityList(org.organisation_id, raw, "leads");
  const { nextHref, filtering } = opportunityPaging("/leads", "leads", filters, page.next_cursor, raw.page);

  return (
    <FillPage>
      <PageHeader
        title="Leads"
        description="Qualified opportunities with an owner and a next action, soonest due first. Contact details on record are not consent: outreach waits for approved campaigns and lawful-basis checks (Phase 4)."
        actions={
          <>
            <Suspense key={JSON.stringify(statFilters)} fallback={null}>
              <ListAnalysis list="opportunities" noun="leads" orgId={org.organisation_id} filtered={filtering} filters={statFilters} />
            </Suspense>
            <Button variant="outline" asChild>
              <Link href="/opportunities">
                <CrosshairIcon /> Potential opportunities
              </Link>
            </Button>
          </>
        }
      >
        <Suspense key={JSON.stringify(statFilters)} fallback={<ListStatisticsSkeleton variant="hero" />}>
          <ListStatistics list="opportunities" noun="leads" orgId={org.organisation_id} filtered={filtering} filters={statFilters} variant="hero" />
        </Suspense>
      </PageHeader>
      <ListPanel
        fill
        label="Leads"
        toolbar={<ListToolbar searchParam={null} filters={opportunityToolbarFilters("leads")} />}
        footer={<Pager pageSize={OPPORTUNITY_PAGE_SIZE} shown={page.rows.length} nextHref={nextHref} noun="leads" />}
      >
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
      </ListPanel>
    </FillPage>
  );
}
