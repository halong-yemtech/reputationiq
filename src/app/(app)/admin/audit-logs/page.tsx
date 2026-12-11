import type { Metadata } from "next";
import { AuditLogTable } from "@/components/admin/audit-log-table";
import { AccessDenied } from "@/components/common/access-denied";
import { PageHeader } from "@/components/common/page-header";
import { fetchAuditLogs, fetchProfileNames } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Audit Logs" };

export default async function AuditLogsPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "audit.read")) return <AccessDenied permission="audit.read" />;
  const supabase = await createClient();
  const rows = await fetchAuditLogs(supabase, org.organisation_id);
  const names = await fetchProfileNames(
    supabase,
    rows.filter((r) => r.actor_type === "user" && r.actor_id).map((r) => r.actor_id as string),
  );
  return (
    <>
      <PageHeader
        title="Audit Logs"
        description="Append-only record of every privileged change: who, when, why, and the before and after state. The database rejects edits and deletions."
      />
      <AuditLogTable organisationId={org.organisation_id} initialRows={rows} actorNames={Object.fromEntries(names)} />
    </>
  );
}
