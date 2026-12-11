import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatAud } from "@/lib/commercial/pricing";
import { fetchCaseOutcomes } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Successful Outcomes" };

export default async function OutcomesPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "cases.read")) return <AccessDenied permission="cases.read" />;
  const rows = await fetchCaseOutcomes(await createClient(), org.organisation_id);
  const chargeable = rows.filter((r) => r.status === "chargeable" && !r.reappeared_at);
  const total = chargeable.reduce((sum, r) => sum + r.total_cents, 0);

  return (
    <>
      <PageHeader
        title="Successful Outcomes"
        description="Removals verified by Google's written decision or by the agreed method (missing from complete checks the agreed number of days apart, confirmed by a person). One chargeable outcome per case; each is drafted onto an invoice for its agreement automatically."
      />
      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <CardHeader>
            <CardDescription>Chargeable, not yet invoiced</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{chargeable.length}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription>Value incl. GST</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{formatAud(total)}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription>Reappeared after removal</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{rows.filter((r) => r.reappeared_at).length}</CardTitle>
          </CardHeader>
        </Card>
      </div>
      <Card>
        <CardContent>
          {rows.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">No verified removals yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Case</TableHead>
                  <TableHead>Business</TableHead>
                  <TableHead>Method</TableHead>
                  <TableHead>Verified</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((o) => (
                  <TableRow key={o.id}>
                    <TableCell>
                      <Link href={`/cases/${o.case_id}`} className="text-brand-link hover:underline">
                        {o.case_number ? `C-${o.case_number}` : "Case"}
                      </Link>{" "}
                      <SyntheticBadge synthetic={o.is_synthetic} />
                    </TableCell>
                    <TableCell className="max-w-64 whitespace-normal">{o.business_name}</TableCell>
                    <TableCell className="text-xs">{humanise(o.method)}</TableCell>
                    <TableCell className="text-xs">
                      <DateTime value={o.verified_at} />
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatAud(o.total_cents)}
                      <div className="text-xs text-foreground-lighter">
                        {formatAud(o.unit_price_cents)} + {formatAud(o.gst_cents)} GST
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        <StatusBadge tone={toneForStatus(o.status)}>{humanise(o.status)}</StatusBadge>
                        {o.reappeared_at ? <StatusBadge tone="critical">Reappeared</StatusBadge> : null}
                      </div>
                    </TableCell>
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
