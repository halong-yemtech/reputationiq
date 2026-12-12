import type { Metadata } from "next";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, type Tone } from "@/components/common/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchReadiness, type ReadinessCheck } from "@/lib/data/queries";
import { liveSideEffectsFlag, missingServerConfiguration } from "@/lib/env/server";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Go-live Readiness" };

const STATUS: Record<ReadinessCheck["status"], { tone: Tone; label: string }> = {
  pass: { tone: "ok", label: "Ready" },
  warn: { tone: "warning", label: "Review" },
  fail: { tone: "critical", label: "Blocking" },
};

/** Checks that only the server environment can answer; the database never sees these values. */
function deploymentChecks(): ReadinessCheck[] {
  const missing = missingServerConfiguration();
  const live = liveSideEffectsFlag();
  return [
    {
      key: "server_configuration",
      area: "Deployment",
      label: "Server configuration",
      status: missing.length === 0 ? "pass" : "fail",
      detail: missing.length === 0 ? "Every required server variable is present." : `Missing or invalid: ${missing.join(", ")}.`,
    },
    {
      key: "live_side_effects",
      area: "Deployment",
      label: "Live side effects",
      status: live ? "warn" : "pass",
      detail: live
        ? "The deployment allows live side effects. Only organisations switched to live mode use them."
        : "Disabled for this deployment: nothing is sent or charged, whatever an organisation's mode.",
    },
  ];
}

export default async function ReadinessPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "organisation.manage")) return <AccessDenied permission="organisation.manage" />;
  const readiness = await fetchReadiness(await createClient(), org.organisation_id);
  const checks = [...deploymentChecks(), ...readiness.checks];
  const blocking = checks.filter((c) => c.status === "fail").length;
  const review = checks.filter((c) => c.status === "warn").length;
  const areas = [...new Set(checks.map((c) => c.area))];

  return (
    <>
      <PageHeader
        title="Go-live Readiness"
        description="What must be true before this organisation leaves simulation. Checks are read-only; switching to live is a separate, approved step."
      />
      {blocking > 0 ? (
        <Alert variant="destructive">
          <AlertTitle>
            {blocking} blocking {blocking === 1 ? "item" : "items"}
          </AlertTitle>
          <AlertDescription>Resolve every blocking item before asking for go-live approval. See docs/PRODUCTION_READINESS.md.</AlertDescription>
        </Alert>
      ) : (
        <Alert>
          <AlertTitle>No blocking items</AlertTitle>
          <AlertDescription>
            {review > 0 ? `${review} ${review === 1 ? "item needs" : "items need"} review. ` : ""}Go-live still needs the approval in
            docs/PRODUCTION_READINESS.md.
          </AlertDescription>
        </Alert>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        {areas.map((area) => (
          <Card key={area}>
            <CardHeader>
              <CardTitle>{area}</CardTitle>
              {area === "Deployment" ? <CardDescription>Values are never displayed, only whether they are present.</CardDescription> : null}
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Check</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Detail</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {checks
                    .filter((c) => c.area === area)
                    .map((c) => (
                      <TableRow key={c.key}>
                        <TableCell className="font-medium">{c.label}</TableCell>
                        <TableCell>
                          <StatusBadge tone={STATUS[c.status].tone}>{STATUS[c.status].label}</StatusBadge>
                        </TableCell>
                        <TableCell className="whitespace-normal text-foreground-light">{c.detail}</TableCell>
                      </TableRow>
                    ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        ))}
      </div>
      <p className="text-sm text-foreground-lighter">
        Checked <DateTime value={readiness.checked_at} relative={false} />.
      </p>
    </>
  );
}
