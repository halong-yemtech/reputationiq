import type { Metadata } from "next";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { AddSuppressionForm, OutreachPolicyForm, RemoveSuppressionButton } from "@/components/outreach/admin-forms";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchOutreachPolicy, fetchProfileNames, fetchSuppressions } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Compliance" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function CompliancePage(props: PageProps<"/admin/compliance">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "contacts.read")) return <AccessDenied permission="contacts.read" />;
  const raw = await props.searchParams;
  const status = first(raw.status) === "removed" ? "removed" : first(raw.status) === "all" ? "all" : "active";
  const client = await createClient();
  const [policy, suppressions] = await Promise.all([
    fetchOutreachPolicy(client, org.organisation_id),
    fetchSuppressions(client, org.organisation_id, { status }),
  ]);
  const names = await fetchProfileNames(client, suppressions.flatMap((s) => (s.created_by ? [s.created_by] : [])));
  const canCompliance = can(org, "compliance.manage");

  return (
    <>
      <PageHeader
        title="Compliance"
        description="Outreach consent policy and the suppression list. Suppressed addresses never receive commercial email; removing a recipient's own request needs new express consent."
      />
      <Card>
        <CardHeader>
          <CardTitle>Consent policy</CardTitle>
          <CardDescription>
            Spam Act: consent is required for commercial email and we must be able to prove it. Express consent with evidence is always
            accepted; inferred consent from an existing relationship needs a second person&apos;s verification.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <OutreachPolicyForm
            organisationId={org.organisation_id}
            allow={policy.allow_conspicuous_publication}
            reference={policy.legal_review_reference}
            isOwner={canCompliance && org.role_rank >= 100}
          />
          {policy.changed_at ? (
            <p className="mt-2 text-xs text-foreground-lighter">
              Last changed <DateTime value={policy.changed_at} />
            </p>
          ) : null}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Suppression list</CardTitle>
          <CardDescription>
            Unsubscribes, hard bounces, complaints and declines are added automatically.{" "}
            <a href={`/admin/compliance${status === "active" ? "?status=all" : ""}`} className="text-brand-link hover:underline">
              {status === "active" ? "Show removed too" : "Show active only"}
            </a>
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {can(org, "contacts.manage") ? <AddSuppressionForm organisationId={org.organisation_id} /> : null}
          {suppressions.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">Nothing is suppressed.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Address or domain</TableHead>
                  <TableHead>Reason</TableHead>
                  <TableHead>Added</TableHead>
                  {canCompliance ? <TableHead className="sr-only">Actions</TableHead> : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {suppressions.map((s) => (
                  <TableRow key={s.id}>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs">{s.value}</span>
                        {s.kind === "domain" ? <StatusBadge tone="info">Domain</StatusBadge> : null}
                        <SyntheticBadge synthetic={s.is_synthetic} />
                      </div>
                      {s.removed_at ? (
                        <div className="text-xs text-foreground-lighter">
                          Removed <DateTime value={s.removed_at} />: {s.removal_reason}
                        </div>
                      ) : null}
                    </TableCell>
                    <TableCell className="max-w-64 whitespace-normal text-xs">
                      {humanise(s.reason)}
                      {s.note ? <div className="text-foreground-lighter">{s.note}</div> : null}
                    </TableCell>
                    <TableCell className="text-xs">
                      <DateTime value={s.created_at} />
                      <div className="text-foreground-lighter">{s.created_by ? (names.get(s.created_by) ?? "A member") : "Automatic"}</div>
                    </TableCell>
                    {canCompliance ? (
                      <TableCell className="text-right">
                        {!s.removed_at ? (
                          <RemoveSuppressionButton
                            suppressionId={s.id}
                            needsConsent={["unsubscribe", "complaint", "declined"].includes(s.reason)}
                          />
                        ) : null}
                      </TableCell>
                    ) : null}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </>
  );
}
