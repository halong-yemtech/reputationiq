import type { Metadata } from "next";
import Link from "next/link";
import { ExperimentForm } from "@/components/analytics/experiment-controls";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { humanise, StatusBadge, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EXPERIMENT_METRIC_LABELS, pct } from "@/lib/analytics/labels";
import { fetchExperimentChoices, fetchExperiments } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "A/B Testing" };

export default async function ExperimentsPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "analytics.read")) return <AccessDenied permission="analytics.read" />;
  const client = await createClient();
  const canManage = can(org, "experiments.manage");
  const [experiments, choices] = await Promise.all([
    fetchExperiments(client, org.organisation_id),
    canManage ? fetchExperimentChoices(client, org.organisation_id) : Promise.resolve(null),
  ]);

  return (
    <>
      <PageHeader
        title="A/B Testing"
        description="Pre-registered experiments on a campaign's first email. Each prospect is assigned to one arm by a stable hash and stays there; results are only judged once the planned sample and duration are reached, and guardrails stop an arm that raises complaints, unsubscribes or bounces."
      />
      <Card>
        <CardHeader>
          <CardTitle>Experiments</CardTitle>
        </CardHeader>
        <CardContent>
          {experiments.length === 0 ? (
            <p className="text-sm text-foreground-light">No experiments yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Experiment</TableHead>
                  <TableHead>Campaign</TableHead>
                  <TableHead>Primary metric</TableHead>
                  <TableHead className="text-right">Arms</TableHead>
                  <TableHead className="text-right">Sample per arm</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Started</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {experiments.map((e) => (
                  <TableRow key={e.id}>
                    <TableCell>
                      <Link href={`/analytics/experiments/${e.id}`} className="text-brand-link hover:underline">
                        {e.name}
                      </Link>{" "}
                      <SyntheticBadge synthetic={e.is_synthetic} />
                    </TableCell>
                    <TableCell>{e.campaign_name ?? "—"}</TableCell>
                    <TableCell>
                      {EXPERIMENT_METRIC_LABELS[e.primary_metric]}
                      <div className="text-xs text-foreground-lighter">
                        Baseline {pct(e.baseline_rate)}, detect +{pct(e.minimum_detectable_effect)}
                      </div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{e.arms.length}</TableCell>
                    <TableCell className="text-right tabular-nums">{e.sample_size_per_arm.toLocaleString("en-AU")}</TableCell>
                    <TableCell>
                      <StatusBadge tone={toneForStatus(e.status)}>{humanise(e.status)}</StatusBadge>
                    </TableCell>
                    <TableCell>{e.started_at ? <DateTime value={e.started_at} /> : "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      {choices ? (
        <Card>
          <CardHeader>
            <CardTitle>Register an experiment</CardTitle>
            <CardDescription>
              Arm A is the campaign&apos;s current first email. Variants must be approved template versions; the
              experiment is saved as a draft and changes nothing until you start it.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ExperimentForm choices={choices} />
          </CardContent>
        </Card>
      ) : null}
    </>
  );
}
