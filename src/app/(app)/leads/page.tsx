import { ChevronRightIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { PageHeader } from "@/components/common/page-header";
import { OpportunitiesTable } from "@/components/opportunities/opportunities-table";
import { OpportunityFilters } from "@/components/opportunities/opportunity-filters";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { can, requireOrganisation } from "@/server/auth/session";
import { loadOpportunityList } from "../opportunities/load";

export const metadata: Metadata = { title: "Leads" };

export default async function LeadsPage(props: PageProps<"/leads">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "opportunities.read")) return <AccessDenied permission="opportunities.read" />;
  const { filters, page, ownerNames, firstHref, nextHref } = await loadOpportunityList(
    org.organisation_id,
    "/leads",
    await props.searchParams,
    "leads",
  );

  return (
    <>
      <PageHeader
        title="Leads"
        description="Qualified opportunities with an owner and a next action, soonest due first. Contact details on record are not consent: outreach waits for approved campaigns and lawful-basis checks (Phase 4)."
      />
      <OpportunityFilters filters={filters} action="/leads" leads />
      <Card>
        <CardContent>
          {page.rows.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">
              No leads yet. Qualify an assessed opportunity once a person has confirmed a potential violation.
            </p>
          ) : (
            <OpportunitiesTable rows={page.rows} ownerNames={ownerNames} leads />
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
