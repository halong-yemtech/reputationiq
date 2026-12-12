import { HeartPulseIcon, TriangleAlertIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { PageHeader } from "@/components/common/page-header";
import { ControlCentre } from "@/components/control-centre/control-centre";
import { Button } from "@/components/ui/button";
import { fetchControlCentreSnapshot, fetchOpenDeadLetters, fetchRecentJobs } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Automation Control Centre" };

export default async function AutomationPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "automation.read")) return <AccessDenied permission="automation.read" />;

  const supabase = await createClient();
  const [snapshot, jobs, deadLetters] = await Promise.all([
    fetchControlCentreSnapshot(supabase, org.organisation_id),
    fetchRecentJobs(supabase, org.organisation_id),
    fetchOpenDeadLetters(supabase, org.organisation_id),
  ]);

  return (
    <>
      <PageHeader
        title="Automation Control Centre"
        description="Kill switches, queue health, retries, dead letters and dependency circuits for every automated workflow."
        actions={
          <>
            {can(org, "exceptions.read") ? (
              <Button variant="outline" asChild>
                <Link href="/exceptions">
                  <TriangleAlertIcon /> Exceptions
                </Link>
              </Button>
            ) : null}
            <Button variant="outline" asChild>
              <Link href="/admin/system-health">
                <HeartPulseIcon /> System health
              </Link>
            </Button>
          </>
        }
      />
      <ControlCentre
        organisationId={org.organisation_id}
        initialSnapshot={snapshot}
        initialJobs={jobs}
        initialDeadLetters={deadLetters}
        permissions={{
          pause: can(org, "automation.pause"),
          resume: can(org, "automation.resume"),
          manageJobs: can(org, "jobs.manage"),
        }}
      />
    </>
  );
}
