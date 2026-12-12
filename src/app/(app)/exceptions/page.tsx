import { CircleAlertIcon, EyeIcon, GaugeIcon, OctagonAlertIcon, RepeatIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { PageHeader } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { ExceptionsList } from "@/components/exceptions/exceptions-list";
import { Button } from "@/components/ui/button";
import { fetchExceptions } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Exceptions" };

const n = (v: number) => v.toLocaleString("en-AU");

export default async function ExceptionsPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "exceptions.read")) return <AccessDenied permission="exceptions.read" />;
  const rows = await fetchExceptions(await createClient(), org.organisation_id, "active");
  const open = rows.filter((r) => r.status === "open").length;
  const acknowledged = rows.filter((r) => r.status === "acknowledged").length;
  const severe = rows.filter((r) => r.severity === "critical" || r.severity === "error").length;
  const critical = rows.filter((r) => r.severity === "critical").length;
  const occurrences = rows.reduce((s, r) => s + r.occurrence_count, 0);

  return (
    <>
      <PageHeader
        title="Exceptions"
        description="Situations automation could not handle on its own: dead-lettered jobs, open circuits and failed dispatches. Repeats are grouped and counted rather than duplicated."
        actions={
          can(org, "automation.read") ? (
            <Button variant="outline" asChild>
              <Link href="/automation">
                <GaugeIcon /> Automation Control Centre
              </Link>
            </Button>
          ) : null
        }
      >
        <StatCardGrid>
          <StatCard
            label="Open"
            value={n(open)}
            icon={CircleAlertIcon}
            tone={open > 0 ? "warning" : "default"}
            hint={rows.length >= 200 ? "Counting the latest 200 active" : "Waiting for someone to look"}
          />
          <StatCard label="Acknowledged" value={n(acknowledged)} icon={EyeIcon} tone="info" hint="Seen, not yet resolved" />
          <StatCard
            label="Critical or error"
            value={n(severe)}
            icon={OctagonAlertIcon}
            tone={severe > 0 ? "critical" : "default"}
            hint={`${n(critical)} critical among active exceptions`}
          />
          <StatCard label="Occurrences" value={n(occurrences)} icon={RepeatIcon} hint="Repeats grouped into the active exceptions" />
        </StatCardGrid>
      </PageHeader>
      <ExceptionsList organisationId={org.organisation_id} initialRows={rows} canManage={can(org, "exceptions.manage")} />
    </>
  );
}
