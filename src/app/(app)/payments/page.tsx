import {
  ArrowLeftRightIcon,
  BanknoteIcon,
  FileSpreadsheetIcon,
  HandCoinsIcon,
  LandmarkIcon,
  PenLineIcon,
  TriangleAlertIcon,
  UploadIcon,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader, SectionHeading } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { formatIsoDate } from "@/components/finance/format";
import { ManualPaymentForm, StatementImportForm } from "@/components/finance/payments";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { fetchBankImports, fetchBankTransactions, fetchOpenInvoiceChoices } from "@/lib/data/queries";
import { formatAudCents } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Bank Transfers" };

const n = (v: number) => v.toLocaleString("en-AU");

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

  // Totals over the lines shown (integer cents).
  const credits = transactions.filter((t) => t.amount_cents > 0);
  const received = credits.reduce((s, t) => s + t.amount_cents, 0);
  const allocated = transactions.reduce((s, t) => s + t.allocated_cents, 0);
  const statuses = [...new Set(transactions.map((t) => t.status))].sort();
  const sources = [...new Set(transactions.map((t) => t.source))].sort();
  const methods = [...new Set(transactions.map((t) => t.match_method).filter((m): m is string => Boolean(m)))].sort();
  const importSources = [...new Set(imports.map((i) => i.source))].sort();

  const rows: DataRow[] = transactions.map((t) => ({
    id: t.id,
    search: `${t.description ?? ""} ${t.reference ?? ""} ${t.payer_name ?? ""} ${t.evidence_reference ?? ""} ${t.transaction_date} ${humanise(t.status)} ${t.note ?? ""}`,
    facets: { status: t.status, source: t.source, method: t.match_method, direction: t.amount_cents < 0 ? "debit" : "credit" },
    sort: {
      date: t.transaction_date,
      description: t.description,
      payer: t.payer_name,
      amount: t.amount_cents,
      allocated: t.allocated_cents,
      status: t.status,
      source: t.source,
    },
    export: { status: humanise(t.status), source: humanise(t.source) },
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
          {t.evidence_reference ? <div className="text-foreground-lighter">Evidence: {t.evidence_reference}</div> : null}
        </div>
      ),
      payer: <span className="text-xs">{t.payer_name ?? "—"}</span>,
      source: <span className="text-xs">{humanise(t.source)}</span>,
      amount: <span className="tabular-nums">{formatAudCents(t.amount_cents)}</span>,
      allocated: <span className="tabular-nums">{formatAudCents(t.allocated_cents)}</span>,
      status: (
        <div>
          <StatusBadge tone={toneForStatus(t.status)}>{humanise(t.status)}</StatusBadge>
          {t.match_method ? <div className="mt-0.5 text-xs text-foreground-lighter">{humanise(t.match_method)}</div> : null}
        </div>
      ),
    },
  }));

  const importRows: DataRow[] = imports.map((i) => ({
    id: i.id,
    search: `${i.file_name ?? ""} ${humanise(i.source)}`,
    facets: { source: i.source },
    sort: { file: i.file_name ?? humanise(i.source), rows: i.row_count, new: i.imported_count, duplicates: i.duplicate_count, when: i.created_at },
    cells: {
      file: (
        <span className="inline-flex items-center gap-2 text-xs">
          <FileSpreadsheetIcon className="size-3.5 text-foreground-lighter" aria-hidden />
          {i.file_name ?? humanise(i.source)}
        </span>
      ),
      rows: <span className="tabular-nums">{n(i.row_count)}</span>,
      new: <span className="tabular-nums">{n(i.imported_count)}</span>,
      duplicates: <span className="tabular-nums">{n(i.duplicate_count)}</span>,
      when: (
        <span className="text-xs">
          <DateTime value={i.created_at} />
        </span>
      ),
    },
  }));

  return (
    <>
      <PageHeader
        title="Bank Transfers"
        description="Payments arrive by bank transfer only. Import the bank statement and each line is matched by its invoice payment reference; anything uncertain goes to reconciliation for a person to decide. An email saying a payment was made is never treated as payment."
        actions={
          <Button variant="outline" asChild>
            <Link href="/reconciliation">
              <ArrowLeftRightIcon /> Reconciliation
            </Link>
          </Button>
        }
      />
      {needsDecision > 0 ? (
        <Alert>
          <TriangleAlertIcon />
          <AlertTitle>
            {n(needsDecision)} transaction{needsDecision === 1 ? " needs" : "s need"} a decision
          </AlertTitle>
          <AlertDescription>
            Lines the system could not match with certainty wait in <Link href="/reconciliation">Reconciliation</Link> for a person to decide.
          </AlertDescription>
        </Alert>
      ) : null}

      <StatCardGrid>
        <StatCard
          label="Transactions"
          value={n(transactions.length)}
          icon={LandmarkIcon}
          tone="brand"
          hint={transactions.length >= 300 ? "Showing the latest 300" : "Imported or recorded"}
        />
        <StatCard label="Received" value={formatAudCents(received)} icon={BanknoteIcon} tone="info" hint={`${n(credits.length)} credit${credits.length === 1 ? "" : "s"} in these lines`} />
        <StatCard label="Allocated to invoices" value={formatAudCents(allocated)} icon={HandCoinsIcon} hint="Refunds reduce this" />
        <StatCard
          label="Needs a decision"
          value={n(needsDecision)}
          icon={ArrowLeftRightIcon}
          tone={needsDecision > 0 ? "warning" : "default"}
          hint="Unmatched or exceptions"
          href="/reconciliation"
        />
      </StatCardGrid>

      {canImport || canConfirm ? (
        <div className="grid gap-4 lg:grid-cols-2">
          {canImport ? (
            <SectionCard title="Import a statement" icon={UploadIcon} description="Up to 2,000 transactions per file.">
              <StatementImportForm />
            </SectionCard>
          ) : null}
          {canConfirm ? (
            <SectionCard
              title="Record a payment seen on the statement"
              icon={PenLineIcon}
              description="For a payment you can see in online banking before the statement is imported."
            >
              <ManualPaymentForm choices={choices} />
            </SectionCard>
          ) : null}
        </div>
      ) : null}

      <section className="space-y-3">
        <SectionHeading title="Transactions" description="The latest 300 lines, newest first." />
        <DataTable
          noun="transactions"
          searchPlaceholder="Description, reference or payer"
          columns={[
            { key: "date", header: "Date", sortable: true, format: "date" },
            { key: "description", header: "Description" },
            { key: "payer", header: "Payer", sortable: true, hideBelow: "md" },
            { key: "source", header: "Source", hidden: true },
            { key: "amount", header: "Amount", align: "right", sortable: true, format: "aud_cents", summary: "sum" },
            { key: "allocated", header: "Allocated", align: "right", sortable: true, hideBelow: "md", format: "aud_cents", summary: "sum" },
            { key: "status", header: "Status", sortable: true },
          ]}
          facets={[
            ...(statuses.length > 1
              ? [{ key: "status", label: "Status", allLabel: "Any status", options: statuses.map((s) => ({ value: s, label: humanise(s) })) }]
              : []),
            ...(sources.length > 1
              ? [{ key: "source", label: "Source", allLabel: "Any source", options: sources.map((s) => ({ value: s, label: humanise(s) })) }]
              : []),
            ...(methods.length > 0
              ? [{ key: "method", label: "Match method", allLabel: "Any match method", options: methods.map((m) => ({ value: m, label: humanise(m) })) }]
              : []),
            {
              key: "direction",
              label: "Direction",
              allLabel: "Credits and debits",
              options: [
                { value: "credit", label: "Credits (money in)" },
                { value: "debit", label: "Debits (refunds)" },
              ],
            },
          ]}
          rows={rows}
          defaultSort={{ key: "date", dir: "desc" }}
          empty={
            <EmptyState
              icon={LandmarkIcon}
              title="No transactions imported yet"
              description={canImport ? "Import a CSV bank statement above to start matching payments." : "Transactions appear here once a bank statement is imported."}
            />
          }
        />
      </section>

      <section className="space-y-3">
        <SectionHeading title="Recent imports" description="The last 20 statement files." />
        <DataTable
          noun="imports"
          searchPlaceholder="File name"
          columns={[
            { key: "file", header: "File", sortable: true },
            { key: "rows", header: "Rows", align: "right", format: "count", summary: "sum" },
            { key: "new", header: "New", align: "right", format: "count", summary: "sum" },
            { key: "duplicates", header: "Already imported", align: "right", format: "count", summary: "sum" },
            { key: "when", header: "When", format: "date" },
          ]}
          facets={
            importSources.length > 1
              ? [{ key: "source", label: "Source", allLabel: "Any source", options: importSources.map((v) => ({ value: v, label: humanise(v) })) }]
              : []
          }
          rows={importRows}
          pageSize={10}
          empty={<EmptyState icon={FileSpreadsheetIcon} title="No statements imported yet" className="py-8" />}
        />
      </section>
    </>
  );
}
