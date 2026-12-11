import type { Metadata } from "next";
import { AccessDenied } from "@/components/common/access-denied";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { AllocateDialog, ConfirmProposalButton, SettleOrDismiss } from "@/components/finance/payments";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchBankTransactions, fetchOpenInvoiceChoices } from "@/lib/data/queries";
import { formatAudCents } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Reconciliation" };

export default async function ReconciliationPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "payments.read")) return <AccessDenied permission="payments.read" />;
  const client = await createClient();
  const canConfirm = can(org, "payments.confirm");
  const [open, choices] = await Promise.all([
    fetchBankTransactions(client, org.organisation_id, ["unmatched", "exception", "imported"]),
    canConfirm && can(org, "invoices.read") ? fetchOpenInvoiceChoices(client, org.organisation_id) : Promise.resolve([]),
  ]);
  const byId = new Map(choices.map((c) => [c.id, c]));
  const proposals = open.filter((t) => t.status === "unmatched" && t.proposed_invoice_id);
  const rest = open.filter((t) => !(t.status === "unmatched" && t.proposed_invoice_id));

  const row = (t: (typeof open)[number], proposal: boolean) => {
    const remaining = t.amount_cents - t.allocated_cents;
    const proposed = t.proposed_invoice_id ? byId.get(t.proposed_invoice_id) : undefined;
    const decidable = t.status === "unmatched" || t.status === "exception";
    return (
      <TableRow key={t.id}>
        <TableCell className="text-xs tabular-nums">
          {t.transaction_date} <SyntheticBadge synthetic={t.is_synthetic} />
        </TableCell>
        <TableCell className="max-w-80 text-xs whitespace-normal">
          {t.description ?? "—"}
          {t.reference ? <div className="font-mono text-foreground-lighter">{t.reference}</div> : null}
          {t.payer_name ? <div className="text-foreground-lighter">Payer: {t.payer_name}</div> : null}
        </TableCell>
        <TableCell className="text-right tabular-nums">
          {formatAudCents(t.amount_cents)}
          {t.allocated_cents !== 0 ? <div className="text-xs text-foreground-lighter">{formatAudCents(remaining)} unallocated</div> : null}
        </TableCell>
        <TableCell className="max-w-72 whitespace-normal">
          <StatusBadge tone={toneForStatus(t.status)}>{humanise(t.status)}</StatusBadge>
          {t.note ? <div className="text-xs text-foreground-lighter">{t.note}</div> : null}
        </TableCell>
        <TableCell>
          {canConfirm && decidable ? (
            <div className="flex flex-wrap gap-2">
              {proposal && proposed ? <ConfirmProposalButton transactionId={t.id} invoiceId={proposed.id} label={proposed.label.split(" · ")[0] ?? "invoice"} /> : null}
              {remaining !== 0 ? <AllocateDialog transactionId={t.id} remainingCents={remaining} choices={choices} /> : null}
              <SettleOrDismiss transactionId={t.id} canSettle={t.status === "exception"} canDismiss={t.allocated_cents === 0} />
            </div>
          ) : t.status === "imported" ? (
            <span className="text-xs text-foreground-lighter">Matching queued</span>
          ) : null}
        </TableCell>
      </TableRow>
    );
  };

  const table = (rows: typeof open, proposal: boolean) => (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Date</TableHead>
          <TableHead>Description</TableHead>
          <TableHead className="text-right">Amount</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Decision</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>{rows.map((t) => row(t, proposal))}</TableBody>
    </Table>
  );

  return (
    <>
      <PageHeader
        title="Reconciliation"
        description="Statement lines the system could not match with certainty. Overpayments, several possible invoices and payments without a reference wait here for a person. Nothing is allocated by guesswork."
      />
      <Card>
        <CardHeader>
          <CardTitle>Proposed matches</CardTitle>
          <CardDescription>No invoice reference, but exactly one open invoice matches the payer and the amount.</CardDescription>
        </CardHeader>
        <CardContent>{proposals.length === 0 ? <p className="p-4 text-sm text-foreground-light">No proposals.</p> : table(proposals, true)}</CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Unmatched and exceptions</CardTitle>
          <CardDescription>Allocate to an invoice, settle the rest of an overpayment, or dismiss lines that are not customer payments.</CardDescription>
        </CardHeader>
        <CardContent>{rest.length === 0 ? <p className="p-4 text-sm text-foreground-light">Nothing to reconcile.</p> : table(rest, false)}</CardContent>
      </Card>
    </>
  );
}
