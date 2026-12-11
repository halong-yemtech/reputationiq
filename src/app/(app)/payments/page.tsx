import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { ManualPaymentForm, StatementImportForm } from "@/components/finance/payments";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchBankImports, fetchBankTransactions, fetchOpenInvoiceChoices } from "@/lib/data/queries";
import { formatAudCents } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Bank Transfers" };

export default async function PaymentsPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "payments.read")) return <AccessDenied permission="payments.read" />;
  const client = await createClient();
  const canImport = can(org, "payments.import");
  const canConfirm = can(org, "payments.confirm");
  const [transactions, imports, choices] = await Promise.all([
    fetchBankTransactions(client, org.organisation_id),
    fetchBankImports(client, org.organisation_id),
    canConfirm && can(org, "invoices.read") ? fetchOpenInvoiceChoices(client, org.organisation_id) : Promise.resolve([]),
  ]);
  const needsDecision = transactions.filter((t) => t.status === "unmatched" || t.status === "exception").length;

  return (
    <>
      <PageHeader
        title="Bank Transfers"
        description="Payments arrive by bank transfer only. Import the bank statement and each line is matched by its invoice payment reference; anything uncertain goes to reconciliation for a person to decide. An email saying a payment was made is never treated as payment."
      />
      {needsDecision > 0 ? (
        <p className="text-sm">
          {needsDecision} transaction{needsDecision === 1 ? " needs" : "s need"} a decision in{" "}
          <Link href="/reconciliation" className="text-brand-link hover:underline">
            Reconciliation
          </Link>
          .
        </p>
      ) : null}
      <div className="grid gap-4 lg:grid-cols-2">
        {canImport ? (
          <Card>
            <CardHeader>
              <CardTitle>Import a statement</CardTitle>
              <CardDescription>Up to 2,000 transactions per file.</CardDescription>
            </CardHeader>
            <CardContent>
              <StatementImportForm />
            </CardContent>
          </Card>
        ) : null}
        {canConfirm ? (
          <Card>
            <CardHeader>
              <CardTitle>Record a payment seen on the statement</CardTitle>
              <CardDescription>For a payment you can see in online banking before the statement is imported.</CardDescription>
            </CardHeader>
            <CardContent>
              <ManualPaymentForm choices={choices} />
            </CardContent>
          </Card>
        ) : null}
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Transactions</CardTitle>
          <CardDescription>The latest 300 lines, newest first.</CardDescription>
        </CardHeader>
        <CardContent>
          {transactions.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">No transactions imported yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead>Description</TableHead>
                  <TableHead>Payer</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead className="text-right">Allocated</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {transactions.map((t) => (
                  <TableRow key={t.id}>
                    <TableCell className="text-xs tabular-nums">
                      {t.transaction_date} <SyntheticBadge synthetic={t.is_synthetic} />
                    </TableCell>
                    <TableCell className="max-w-80 text-xs whitespace-normal">
                      {t.description ?? "—"}
                      {t.reference ? <div className="font-mono text-foreground-lighter">{t.reference}</div> : null}
                      {t.evidence_reference ? <div className="text-foreground-lighter">Evidence: {t.evidence_reference}</div> : null}
                    </TableCell>
                    <TableCell className="text-xs">{t.payer_name ?? "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatAudCents(t.amount_cents)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatAudCents(t.allocated_cents)}</TableCell>
                    <TableCell>
                      <StatusBadge tone={toneForStatus(t.status)}>{humanise(t.status)}</StatusBadge>
                      {t.match_method ? <div className="text-xs text-foreground-lighter">{humanise(t.match_method)}</div> : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Recent imports</CardTitle>
        </CardHeader>
        <CardContent>
          {imports.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">No statements imported yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>File</TableHead>
                  <TableHead className="text-right">Rows</TableHead>
                  <TableHead className="text-right">New</TableHead>
                  <TableHead className="text-right">Already imported</TableHead>
                  <TableHead>When</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {imports.map((i) => (
                  <TableRow key={i.id}>
                    <TableCell className="text-xs">{i.file_name ?? humanise(i.source)}</TableCell>
                    <TableCell className="text-right tabular-nums">{i.row_count}</TableCell>
                    <TableCell className="text-right tabular-nums">{i.imported_count}</TableCell>
                    <TableCell className="text-right tabular-nums">{i.duplicate_count}</TableCell>
                    <TableCell className="text-xs">
                      <DateTime value={i.created_at} />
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
