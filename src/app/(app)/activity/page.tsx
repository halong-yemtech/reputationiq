import type { Metadata } from "next";
import { ActivityFeed } from "@/components/activity/activity-feed";
import { AccessDenied } from "@/components/common/access-denied";
import { PageHeader } from "@/components/common/page-header";
import { fetchActivity, fetchProfileNames } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Live Activity" };

export default async function ActivityPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "events.read")) return <AccessDenied permission="events.read" />;

  const supabase = await createClient();
  const rows = await fetchActivity(supabase, org.organisation_id);
  const names = await fetchProfileNames(
    supabase,
    rows.filter((r) => r.actor_type === "user" && r.actor_id).map((r) => r.actor_id as string),
  );

  return (
    <>
      <PageHeader
        title="Live Activity"
        description="Every domain event recorded for this organisation, newest first. Events are append-only and carry a correlation id linking related steps."
      />
      <ActivityFeed organisationId={org.organisation_id} initialRows={rows} actorNames={Object.fromEntries(names)} />
    </>
  );
}
