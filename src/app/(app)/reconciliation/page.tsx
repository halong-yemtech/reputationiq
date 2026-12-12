import { CircleCheckBigIcon, HandCoinsIcon, LandmarkIcon, LinkIcon, SearchXIcon, TriangleAlertIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataColumn, type DataRow } from "@/components/common/data-table";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader, SectionHeading } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { formatIsoDate } from "@/components/finance/format";
import { AllocateDialog, ConfirmProposalButton, SettleOrDismiss } from "@/components/finance/payments";
import { Button } from "@/components/ui/button";
import { fetchBankTransactions, fetchOpenInvoiceChoices } from "@/lib/data/queries";
import { formatAudCents } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Reconciliation" };

const n = (v: number) => v.toLocaleString("en-AU");

const COLUMNS: DataColumn[] = [
  { key: "date", header: "Date", sortable: true, format: "date" },
  { key: "description", header: "Description" },
  { key: "payer", header: "Payer", hidden: true },
  { key: "amount", header: "Amount", align: "right", sortable: true, format: "aud_cents", summary: "sum" },
  { key: "unallocated", header: "Unallocated", align: "right", format: "aud_cents", summary: "sum", hidden: true },
  { key: "status", header: "Status", sortable: true },
  { key: "decision", header: "Decision", srOnlyHeader: true },
];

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

  const unmatched = rest.filter((t) => t.status === "unmatched").length;
  const exceptions = open.filter((t) => t.status === "exception").length;
  const queued = open.filter((t) => t.status === "imported").length;
  const decidable = open.filter((t) => t.status === "unmatched" || t.status === "exception");
  const unallocated = decidable.reduce((s, t) => s + (t.amount_cents - t.allocated_cents), 0);
  const restStatuses = [...new Set(rest.map((t) => t.status))].sort();

  const toRow = (t: (typeof open)[number], proposal: boolean): DataRow => {
    const remaining = t.amount_cents - t.allocated_cents;
    const proposed = t.proposed_invoice_id ? byId.get(t.proposed_invoice_id) : undefined;
    const canDecide = t.status === "unmatched" || t.status === "exception";
    return {
      id: t.id,
      search: `${t.description ?? ""} ${t.reference ?? ""} ${t.payer_name ?? ""} ${t.note ?? ""} ${proposed?.label ?? ""} ${humanise(t.status)}`,
      facets: { status: t.status },
      sort: {
        date: t.transaction_date,
        description: t.description,
        payer: t.payer_name,
        amount: t.amount_cents,
        unallocated: remaining,
        status: t.status,
      },
      export: { status: humanise(t.status) },
      cells: {
        date: (
          <span className="inline-flex flex-wrap items-center gap-2 text-xs tabular-nums">
            {formatIsoDate(t.transaction_date)}
            <SyntheticBadge synthetic={t.is_synthetic} />
          </span>
        ),
        description: (
          <div className="max-w-80 text-xs whitespace-normal">
            {t.description ?? "—"}
            {t.reference ? <div className="font-mono text-foreground-lighter">{t.reference}</div> : null}
            {t.payer_name ? <div className="text-foreground-lighter">Payer: {t.payer_name}</div> : null}
            {proposal && proposed ? (
              <div className="mt-1 inline-flex items-center gap-1 text-brand-link">
                <LinkIcon className="size-3" aria-hidden /> Proposed: {proposed.label}
              </div>
            ) : null}
          </div>
        ),
        payer: <span className="text-xs">{t.payer_name ?? "—"}</span>,
        unallocated: <span className="tabular-nums">{formatAudCents(remaining)}</span>,
        amount: (
          <div className="tabular-nums">
            {formatAudCents(t.amount_cents)}
            {t.allocated_cents !== 0 ? <div className="text-xs text-foreground-lighter">{formatAudCents(remaining)} unallocated</div> : null}
          </div>
        ),
        status: (
          <div className="max-w-72 whitespace-normal">
            <StatusBadge tone={toneForStatus(t.status)}>{humanise(t.status)}</StatusBadge>
            {t.note ? <div className="mt-0.5 text-xs text-foreground-lighter">{t.note}</div> : null}
          </div>
        ),
        decision:
          canConfirm && canDecide ? (
            <div className="flex flex-wrap gap-2">
              {proposal && proposed ? (
                <ConfirmProposalButton transactionId={t.id} invoiceId={proposed.id} label={proposed.label.split(" · ")[0] ?? "invoice"} />
              ) : null}
              {remaining !== 0 ? <AllocateDialog transactionId={t.id} remainingCents={remaining} choices={choices} /> : null}
              <SettleOrDismiss transactionId={t.id} canSettle={t.status === "exception"} canDismiss={t.allocated_cents === 0} />
            </div>
          ) : t.status === "imported" ? (
            <span className="text-xs text-foreground-lighter">Matching queued</span>
          ) : (
            <span className="text-xs text-foreground-lighter">—</span>
          ),
      },
    };
  };

  return (
    <>
      <PageHeader
        title="Reconciliation"
        description="Statement lines the system could not match with certainty. Overpayments, several possible invoices and payments without a reference wait here for a person. Nothing is allocated by guesswork."
        actions={
          <Button variant="outline" asChild>
            <Link href="/payments">
              <LandmarkIcon /> Bank transfers
            </Link>
          </Button>
        }
      />
      <StatCardGrid>
        <StatCard label="Proposed matches" value={n(proposals.length)} icon={LinkIcon} tone="brand" hint="Payer and amount match one invoice" />
        <StatCard
          label="Unmatched"
          value={n(unmatched)}
          icon={SearchXIcon}
          tone={unmatched > 0 ? "warning" : "default"}
          hint={queued > 0 ? `${n(queued)} more waiting for automatic matching` : "No invoice reference found"}
        />
        <StatCard label="Exceptions" value={n(exceptions)} icon={TriangleAlertIcon} tone={exceptions > 0 ? "critical" : "default"} hint="Overpayments and conflicts" />
        <StatCard
          label="Unallocated"
          value={formatAudCents(unallocated)}
          icon={HandCoinsIcon}
          tone={unallocated !== 0 ? "info" : "default"}
          hint="Across lines waiting for a decision"
        />
      </StatCardGrid>

      <section className="space-y-3">
        <SectionHeading title="Proposed matches" description="No invoice reference, but exactly one open invoice matches the payer and the amount." />
        <DataTable
          noun="proposals"
          searchPlaceholder="Description, reference or payer"
          columns={COLUMNS}
          rows={proposals.map((t) => toRow(t, true))}
          defaultSort={{ key: "date", dir: "desc" }}
          empty={<EmptyState icon={LinkIcon} title="No proposals" description="Lines with a likely invoice appear here for a person to confirm." className="py-10" />}
        />
      </section>

      <section className="space-y-3">
        <SectionHeading
          title="Unmatched and exceptions"
          description="Allocate to an invoice, settle the rest of an overpayment, or dismiss lines that are not customer payments."
        />
        <DataTable
          noun="lines"
          searchPlaceholder="Description, reference or payer"
          columns={COLUMNS}
          facets={
            restStatuses.length > 1
              ? [{ key: "status", label: "Status", allLabel: "Any status", options: restStatuses.map((s) => ({ value: s, label: humanise(s) })) }]
              : []
          }
          rows={rest.map((t) => toRow(t, false))}
          defaultSort={{ key: "date", dir: "desc" }}
          empty={
            <EmptyState
              icon={CircleCheckBigIcon}
              title="Nothing to reconcile"
              description="Every imported line is matched or decided."
              className="py-10"
            />
          }
        />
      </section>
    </>
  );
}
