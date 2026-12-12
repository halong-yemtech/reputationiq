import { KeyRoundIcon, ShieldCheckIcon, UserCheckIcon, UserXIcon, UsersIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { StaffManager } from "@/components/admin/staff-manager";
import { AccessDenied } from "@/components/common/access-denied";
import { PageHeader } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { Button } from "@/components/ui/button";
import { isRoleKey } from "@/lib/auth/permissions";
import { fetchMembers } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Staff" };

const n = (v: number) => v.toLocaleString("en-AU");

export default async function StaffPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "members.read")) return <AccessDenied permission="members.read" />;
  const members = await fetchMembers(await createClient(), org.organisation_id);
  const active = members.filter((m) => m.status === "active");
  const suspended = members.length - active.length;
  const admins = active.filter((m) => m.role_key === "owner" || m.role_key === "admin").length;
  const owners = active.filter((m) => m.role_key === "owner").length;

  return (
    <>
      <PageHeader
        title="Staff"
        description="Who can access ReputationIQ and what they can do."
        actions={
          <Button variant="outline" asChild>
            <Link href="/admin/permissions">
              <KeyRoundIcon /> Roles and permissions
            </Link>
          </Button>
        }
      >
        <StatCardGrid>
          <StatCard label="Members" value={n(members.length)} icon={UsersIcon} tone="brand" hint="Everyone with a membership" />
          <StatCard label="Active" value={n(active.length)} icon={UserCheckIcon} hint="Can sign in and work now" />
          <StatCard
            label="Suspended"
            value={n(suspended)}
            icon={UserXIcon}
            tone={suspended > 0 ? "warning" : "default"}
            hint="Access removed, record kept"
          />
          <StatCard
            label="Owners and admins"
            value={n(admins)}
            icon={ShieldCheckIcon}
            tone="info"
            hint={`${n(owners)} active ${owners === 1 ? "owner" : "owners"}`}
          />
        </StatCardGrid>
      </PageHeader>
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
