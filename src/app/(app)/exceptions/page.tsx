import type { Metadata } from "next";
import { AccessDenied } from "@/components/common/access-denied";
import { PageHeader } from "@/components/common/page-header";
import { ExceptionsList } from "@/components/exceptions/exceptions-list";
import { fetchExceptions } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Exceptions" };

export default async function ExceptionsPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "exceptions.read")) return <AccessDenied permission="exceptions.read" />;
  const rows = await fetchExceptions(await createClient(), org.organisation_id, "active");
  return (
    <>
      <PageHeader
        title="Exceptions"
        description="Situations automation could not handle on its own: dead-lettered jobs, open circuits and failed dispatches. Repeats are grouped and counted rather than duplicated."
      />
      <ExceptionsList organisationId={org.organisation_id} initialRows={rows} canManage={can(org, "exceptions.manage")} />
    </>
  );
}
