import type { Metadata } from "next";
import { StaffManager } from "@/components/admin/staff-manager";
import { AccessDenied } from "@/components/common/access-denied";
import { PageHeader } from "@/components/common/page-header";
import { isRoleKey } from "@/lib/auth/permissions";
import { fetchMembers } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Staff" };

export default async function StaffPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "members.read")) return <AccessDenied permission="members.read" />;
  const members = await fetchMembers(await createClient(), org.organisation_id);
  return (
    <>
      <PageHeader title="Staff" description="Who can access this organisation and what they can do." />
      <StaffManager
        organisationId={org.organisation_id}
        members={members}
        currentUserId={session.userId}
        actorRole={isRoleKey(org.role_key) ? org.role_key : "viewer"}
        canManage={can(org, "members.manage")}
      />
    </>
  );
}
