import { ClockAlertIcon, HandCoinsIcon, MessageSquareWarningIcon, ReceiptTextIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { BarList, ChartCard, DonutChart } from "@/components/common/charts";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader, SectionHeading } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge } from "@/components/common/status-badge";
import { formatIsoDate } from "@/components/finance/format";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchReceivables } from "@/lib/data/queries";
import { formatAudCents } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Accounts Receivable" };

const n = (v: number) => v.toLocaleString("en-AU");

export default async function ReceivablesPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "invoices.read")) return <AccessDenied permission="invoices.read" />;
  const r = await fetchReceivables(await createClient(), org.organisation_id);
  const buckets: { label: string; value: number }[] = [
    { label: "Not yet due", value: r.buckets.not_due },
    { label: "1–30 days overdue", value: r.buckets.days_1_30 },
    { label: "31–60 days", value: r.buckets.days_31_60 },
    { label: "61–90 days", value: r.buckets.days_61_90 },
    { label: "Over 90 days", value: r.buckets.days_90_plus },
  ];
  const overdue = r.buckets.days_1_30 + r.buckets.days_31_60 + r.buckets.days_61_90 + r.buckets.days_90_plus;
  const today = r.as_of.slice(0, 10);
  const byClient = [...r.by_client].sort((a, b) => b.outstanding_cents - a.outstanding_cents);

  const rows: DataRow[] = r.by_client.map((c) => {
    const late = c.oldest_due_date < today;
    return {
      id: c.business_id,
      search: c.business_name,
      facets: { overdue: late ? "overdue" : "current" },
      sort: { client: c.business_name, invoices: c.invoices, oldest: c.oldest_due_date, outstanding: c.outstanding_cents },
      cells: {
        client: (
          <Link href={`/businesses/${c.business_id}`} className="font-medium text-foreground hover:text-brand-link hover:underline">
            {c.business_name}
          </Link>
        ),
        invoices: <span className="tabular-nums">{n(c.invoices)}</span>,
        oldest: (
          <span className="inline-flex flex-wrap items-center gap-2 text-xs tabular-nums">
            {formatIsoDate(c.oldest_due_date)}
            {late ? <StatusBadge tone="critical">Overdue</StatusBadge> : null}
          </span>
        ),
        outstanding: <span className="font-medium tabular-nums">{formatAudCents(c.outstanding_cents)}</span>,
      },
    };
  });

  return (
    <>
      <PageHeader
        title="Accounts Receivable"
        description={`Money owed on issued invoices as of ${formatIsoDate(r.as_of)}, by how long it is overdue. Disputed invoices are shown separately and receive no reminders.`}
      >
        <StatCardGrid>
          <StatCard
            label="Outstanding"
            value={formatAudCents(r.outstanding_cents)}
            icon={HandCoinsIcon}
            tone={r.outstanding_cents > 0 ? "brand" : "default"}
            hint={`${n(r.by_client.length)} client${r.by_client.length === 1 ? "" : "s"} owe money`}
          />
          <StatCard label="Open invoices" value={n(r.invoices)} icon={ReceiptTextIcon} hint="Issued and not yet paid" href="/invoices" />
          <StatCard
            label="Overdue"
            value={formatAudCents(overdue)}
            icon={ClockAlertIcon}
            tone={overdue > 0 ? "critical" : "default"}
            hint={`${formatAudCents(r.buckets.days_90_plus)} over 90 days`}
            href="/invoices?view=overdue"
          />
          <StatCard
            label="Disputed"
            value={formatAudCents(r.disputed_cents)}
            icon={MessageSquareWarningIcon}
            tone={r.disputed_cents > 0 ? "warning" : "default"}
            hint="No reminders while disputed"
            href="/invoices?view=disputed"
          />
        </StatCardGrid>
      </PageHeader>

      <div className="grid gap-4 xl:grid-cols-2">
        <ChartCard title="Aging" description="Outstanding incl. GST, by how long it is overdue" table={<AmountTable rows={buckets} label="Age" />}>
          <BarList format="aud_cents" items={buckets} empty="Nothing is owed." />
        </ChartCard>
        <ChartCard
          title="Owed by client"
          description="Share of the outstanding balance; the largest five are shown separately"
          table={<AmountTable rows={byClient.map((c) => ({ label: c.business_name, value: c.outstanding_cents }))} label="Client" />}
        >
          <DonutChart format="aud_cents" centerLabel="outstanding" items={byClient.map((c) => ({ label: c.business_name, value: c.outstanding_cents }))} />
        </ChartCard>
      </div>

      <section className="space-y-3">
        <SectionHeading title="By client" description="Every client with an unpaid issued invoice." />
        <DataTable
          noun="clients"
          searchPlaceholder="Client name"
          columns={[
            { key: "client", header: "Client", sortable: true },
            { key: "invoices", header: "Invoices", align: "right", sortable: true, format: "count", summary: "sum" },
            { key: "oldest", header: "Oldest due date", sortable: true, format: "date" },
            { key: "outstanding", header: "Outstanding", align: "right", sortable: true, format: "aud_cents", summary: "sum" },
          ]}
          facets={[
            {
              key: "overdue",
              label: "Payment status",
              allLabel: "Overdue and current",
              options: [
                { value: "overdue", label: "Has overdue invoices" },
                { value: "current", label: "Nothing overdue" },
              ],
            },
          ]}
          rows={rows}
          defaultSort={{ key: "outstanding", dir: "desc" }}
          empty={<EmptyState icon={HandCoinsIcon} title="Nothing is owed" description="Every issued invoice is paid, cancelled or written off." />}
        />
      </section>
    </>
  );
}

function AmountTable({ rows, label }: { rows: { label: string; value: number }[]; label: string }) {
  const total = rows.reduce((s, r) => s + r.value, 0);
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{label}</TableHead>
          <TableHead className="text-right">Outstanding</TableHead>
          <TableHead className="text-right">Share</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r, i) => (
          <TableRow key={`${i}-${r.label}`}>
            <TableCell>{r.label}</TableCell>
            <TableCell className="text-right tabular-nums">{formatAudCents(r.value)}</TableCell>
            <TableCell className="text-right tabular-nums">{total ? Math.round((r.value / total) * 100) : 0}%</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
