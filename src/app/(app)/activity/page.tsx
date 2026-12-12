import { ScrollTextIcon, TriangleAlertIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { ActivityFeed } from "@/components/activity/activity-feed";
import { AccessDenied } from "@/components/common/access-denied";
import { ListAnalysis, ListStatistics, ListStatisticsSkeleton, preloadListStatistics } from "@/components/common/list-statistics";
import { ListToolbar } from "@/components/common/list-toolbar";
import { PageHeader } from "@/components/common/page-header";
import { humanise } from "@/components/common/status-badge";
import { Button } from "@/components/ui/button";
import { fetchActivity, fetchStaffNames, type ActivityFilters } from "@/lib/data/queries";
import { describeDomain, EVENT_DOMAINS, EVENT_ENTITY_TYPES } from "@/lib/events/catalog";
import { ACTOR_TYPES } from "@/lib/events/envelope";
import { createClient } from "@/lib/supabase/server";
import { activityFiltersSchema } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Live Activity" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function ActivityPage(props: PageProps<"/activity">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "events.read")) return <AccessDenied permission="events.read" />;

  const raw = await props.searchParams;
  const parsed = activityFiltersSchema.parse({
    domain: first(raw.domain),
    entity_type: first(raw.entity_type),
    actor_type: first(raw.actor_type),
    dir: first(raw.dir),
  });
  const filters: ActivityFilters = Object.fromEntries(Object.entries(parsed).filter(([, v]) => v !== undefined));
  const filtering = Boolean(filters.domain || filters.entity_type || filters.actor_type);

  preloadListStatistics("activity", org.organisation_id, {
    domain: filters.domain,
    entity_type: filters.entity_type,
    actor_type: filters.actor_type,
  });
  const supabase = await createClient();
  const [rows, names] = await Promise.all([
    fetchActivity(supabase, org.organisation_id, undefined, filters),
    fetchStaffNames(supabase).catch(() => new Map<string, string>()),
  ]);

  return (
    <>
      <PageHeader
        title="Live Activity"
        description="Every domain event the system has recorded. Events are append-only and carry a correlation id linking related steps."
        actions={
          <>
            <Suspense key={JSON.stringify([filters.domain, filters.entity_type, filters.actor_type])} fallback={null}>
              <ListAnalysis list="activity" orgId={org.organisation_id} filtered={filtering} filters={{ domain: filters.domain, entity_type: filters.entity_type, actor_type: filters.actor_type }} />
            </Suspense>
            {can(org, "exceptions.read") ? (
              <Button variant="outline" asChild>
                <Link href="/exceptions">
                  <TriangleAlertIcon /> Exceptions
                </Link>
              </Button>
            ) : null}
            {can(org, "audit.read") ? (
              <Button variant="outline" asChild>
                <Link href="/admin/audit-logs">
                  <ScrollTextIcon /> Audit logs
                </Link>
              </Button>
            ) : null}
          </>
        }
      >
        <Suspense key={JSON.stringify([filters.domain, filters.entity_type, filters.actor_type])} fallback={<ListStatisticsSkeleton variant="hero" />}>
          <ListStatistics list="activity" orgId={org.organisation_id} filtered={filtering} filters={{ domain: filters.domain, entity_type: filters.entity_type, actor_type: filters.actor_type }} variant="hero" />
        </Suspense>
      </PageHeader>
      <ListToolbar
        searchParam={null}
        filters={[
          { param: "domain", label: "Area", allLabel: "All areas", options: EVENT_DOMAINS.map((d) => ({ value: d, label: describeDomain(d) })) },
          {
            param: "entity_type",
            label: "Record type",
            allLabel: "All record types",
            options: EVENT_ENTITY_TYPES.map((t) => ({ value: t, label: t === "organisation" ? "Company" : humanise(t) })),
          },
          { param: "actor_type", label: "Actor", allLabel: "Any actor", options: ACTOR_TYPES.map((a) => ({ value: a, label: humanise(a) })) },
          {
            param: "dir",
            label: "Order",
            allLabel: "Newest first",
            defaultValue: "desc",
            options: [
              { value: "desc", label: "Newest first" },
              { value: "asc", label: "Oldest first" },
            ],
          },
        ]}
      />
      <ActivityFeed organisationId={org.organisation_id} initialRows={rows} actorNames={Object.fromEntries(names)} filters={filters} />
    </>
  );
}
