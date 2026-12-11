import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { PageHeader } from "@/components/common/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchReceivables } from "@/lib/data/queries";
import { formatAudCents } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Accounts Receivable" };

export default async function ReceivablesPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "invoices.read")) return <AccessDenied permission="invoices.read" />;
  const r = await fetchReceivables(await createClient(), org.organisation_id);
  const buckets: [string, number][] = [
    ["Not yet due", r.buckets.not_due],
    ["1–30 days overdue", r.buckets.days_1_30],
    ["31–60 days", r.buckets.days_31_60],
    ["61–90 days", r.buckets.days_61_90],
    ["Over 90 days", r.buckets.days_90_plus],
  ];

  return (
    <>
      <PageHeader
        title="Accounts Receivable"
        description={`Money owed on issued invoices as of ${r.as_of}, by how long it is overdue. Disputed invoices are shown separately and receive no reminders.`}
      />
      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <CardHeader>
            <CardDescription>Outstanding</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{formatAudCents(r.outstanding_cents)}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription>Open invoices</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{r.invoices}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription>Disputed</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{formatAudCents(r.disputed_cents)}</CardTitle>
          </CardHeader>
        </Card>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Aging</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                {buckets.map(([label]) => (
                  <TableHead key={label} className="text-right">
                    {label}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow>
                {buckets.map(([label, cents]) => (
                  <TableCell key={label} className="text-right tabular-nums">
                    {formatAudCents(cents)}
                  </TableCell>
                ))}
              </TableRow>
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>By client</CardTitle>
        </CardHeader>
        <CardContent>
          {r.by_client.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">Nothing is owed.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Client</TableHead>
                  <TableHead className="text-right">Invoices</TableHead>
                  <TableHead>Oldest due date</TableHead>
                  <TableHead className="text-right">Outstanding</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {r.by_client.map((c) => (
                  <TableRow key={c.business_id}>
                    <TableCell>
                      <Link href={`/businesses/${c.business_id}`} className="text-brand-link hover:underline">
                        {c.business_name}
                      </Link>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{c.invoices}</TableCell>
                    <TableCell className="text-xs tabular-nums">{c.oldest_due_date}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatAudCents(c.outstanding_cents)}</TableCell>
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
