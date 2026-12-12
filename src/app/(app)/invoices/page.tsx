import { ClockAlertIcon, HandCoinsIcon, LandmarkIcon, ReceiptTextIcon, type LucideIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { StatCard, StatCardGrid, type StatTone } from "@/components/common/stat-card";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { ViewTabs } from "@/components/common/view-tabs";
import { formatIsoDate } from "@/components/finance/format";
import { fetchInvoices, OPEN_INVOICE_STATUSES } from "@/lib/data/queries";
import { formatAudCents } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Invoices" };

const VIEWS = {
  open: { label: "Open", statuses: OPEN_INVOICE_STATUSES },
  draft: { label: "Drafts", statuses: ["draft"] },
  overdue: { label: "Overdue", statuses: ["overdue"] },
  disputed: { label: "Disputed", statuses: ["disputed"] },
  paid: { label: "Paid", statuses: ["paid"] },
  closed: { label: "Cancelled and written off", statuses: ["cancelled", "written_off"] },
  all: { label: "All", statuses: [] },
} as const satisfies Record<string, { label: string; statuses: readonly string[] }>;
type View = keyof typeof VIEWS;

const EMPTY_COPY: Record<View, { title: string; description: string }> = {
  open: { title: "No open invoices", description: "Nothing is waiting for payment. Invoices are drafted automatically when a removal is verified." },
  draft: { title: "No drafts", description: "Drafts appear here when a verified removal is added to an invoice." },
  overdue: { title: "Nothing overdue", description: "No invoice is past its due date." },
  disputed: { title: "No disputes", description: "No invoice is disputed." },
  paid: { title: "No paid invoices yet", description: "Invoices move here once bank statement evidence pays them in full." },
  closed: { title: "Nothing cancelled or written off", description: "No invoice has been cancelled or written off." },
  all: { title: "No invoices yet", description: "Invoices are drafted automatically when a removal is verified." },
};

const OPEN = new Set<string>(OPEN_INVOICE_STATUSES);
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const n = (v: number) => v.toLocaleString("en-AU");

export default async function InvoicesPage(props: PageProps<"/invoices">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "invoices.read")) return <AccessDenied permission="invoices.read" />;
  const param = first((await props.searchParams).view) ?? "open";
  const view: View = param in VIEWS ? (param as View) : "open";
  const rows = await fetchInvoices(await createClient(), org.organisation_id, VIEWS[view].statuses);

  // Totals from the rows in this view (integer cents throughout).
  const open = rows.filter((i) => OPEN.has(i.status));
  const outstanding = open.reduce((s, i) => s + (i.total_cents - i.paid_cents), 0);
  const overdue = rows.filter((i) => i.status === "overdue");
  const overdueCents = overdue.reduce((s, i) => s + (i.total_cents - i.paid_cents), 0);
  const invoiced = rows.filter((i) => i.status !== "draft" && i.status !== "cancelled").reduce((s, i) => s + i.total_cents, 0);
  const collected = rows.reduce((s, i) => s + i.paid_cents, 0);
  const statuses = [...new Set(rows.map((i) => i.status))].sort();
  const anyPaused = rows.some((i) => i.reminders_paused);
  const anyArrangement = rows.some((i) => i.payment_arrangement);

  const stats: { label: string; value: string; icon: LucideIcon; tone: StatTone; hint: string }[] = [
    {
      label: `${VIEWS[view].label} invoices`,
      value: n(rows.length),
      icon: ReceiptTextIcon,
      tone: "brand",
      hint: rows.length >= 300 ? "Showing the latest 300" : `${formatAudCents(invoiced)} invoiced incl. GST`,
    },
    {
      label: "Outstanding",
      value: formatAudCents(outstanding),
      icon: HandCoinsIcon,
      tone: outstanding > 0 ? "warning" : "default",
      hint: `${n(open.length)} unpaid invoice${open.length === 1 ? "" : "s"}`,
    },
    {
      label: "Overdue",
      value: formatAudCents(overdueCents),
      icon: ClockAlertIcon,
      tone: overdueCents > 0 ? "critical" : "default",
      hint: `${n(overdue.length)} past the due date`,
    },
    { label: "Collected", value: formatAudCents(collected), icon: LandmarkIcon, tone: "info", hint: "Matched from bank statements" },
  ];

  const tableRows: DataRow[] = rows.map((i) => {
    const owing = i.status === "cancelled" || i.status === "draft" ? null : i.total_cents - i.paid_cents;
    return {
      id: i.id,
      search: `${i.number_label ?? "draft"} ${i.business_name} ${i.customer.business_name ?? ""} ${i.payment_reference ?? ""} ${i.title} ${humanise(i.status)}`,
      facets: {
        status: i.status,
        reminders: i.reminders_paused ? "paused" : "on",
        arrangement: i.payment_arrangement ? "arrangement" : "none",
      },
      sort: {
        invoice: i.invoice_number,
        client: i.business_name,
        issued: i.issue_date,
        due: i.due_date,
        subtotal: i.subtotal_cents,
        gst: i.gst_cents,
        total: i.total_cents,
        paid: i.paid_cents,
        outstanding: owing,
        status: i.status,
      },
      export: { invoice: i.number_label ?? "Draft", status: humanise(i.status) },
      cells: {
        invoice: (
          <div className="min-w-0">
            <span className="inline-flex items-center gap-2">
              <Link href={`/invoices/${i.id}`} className="font-medium text-brand-link tabular-nums hover:underline">
                {i.number_label ?? "Draft"}
              </Link>
              <SyntheticBadge synthetic={i.is_synthetic} />
            </span>
            {i.payment_reference ? <div className="font-mono text-[11px] text-foreground-lighter">{i.payment_reference}</div> : null}
          </div>
        ),
        client: (
          <div className="max-w-64 whitespace-normal">
            <Link href={`/businesses/${i.business_id}`} className="text-foreground hover:text-brand-link hover:underline">
              {i.business_name}
            </Link>
            <div className="truncate text-xs text-foreground-lighter">{i.title}</div>
          </div>
        ),
        issued: <span className="text-xs tabular-nums">{formatIsoDate(i.issue_date)}</span>,
        due: <span className="text-xs tabular-nums">{formatIsoDate(i.due_date)}</span>,
        subtotal: <span className="tabular-nums">{formatAudCents(i.subtotal_cents)}</span>,
        gst: <span className="tabular-nums">{formatAudCents(i.gst_cents)}</span>,
        total: <span className="tabular-nums">{formatAudCents(i.total_cents)}</span>,
        paid: <span className="tabular-nums">{formatAudCents(i.paid_cents)}</span>,
        outstanding: <span className="tabular-nums">{owing === null ? "—" : formatAudCents(owing)}</span>,
        status: (
          <div className="flex flex-wrap gap-1">
            <StatusBadge tone={toneForStatus(i.status)}>{humanise(i.status)}</StatusBadge>
            {i.reminders_paused ? <StatusBadge tone="neutral">Reminders paused</StatusBadge> : null}
            {i.payment_arrangement ? <StatusBadge tone="info">Arrangement</StatusBadge> : null}
          </div>
        ),
      },
    };
  });

  return (
    <>
      <PageHeader
        title="Invoices"
        description="One invoice per agreement and billing cycle, drafted automatically when a removal is verified. Issuing numbers the invoice, freezes the approved bank details onto it and emails it from an approved template. Invoices are paid only from bank statement evidence."
      />
      <ViewTabs
        label="Invoice views"
        value={view}
        tabs={(Object.keys(VIEWS) as View[]).map((v) => ({ value: v, label: VIEWS[v].label, href: v === "open" ? "/invoices" : `/invoices?view=${v}` }))}
      />
      <StatCardGrid>
        {stats.map((s) => (
          <StatCard key={s.label} label={s.label} value={s.value} icon={s.icon} tone={s.tone} hint={s.hint} />
        ))}
      </StatCardGrid>
      <DataTable
        noun="invoices"
        searchPlaceholder="Invoice number, client or reference"
        columns={[
          { key: "invoice", header: "Invoice", sortable: true },
          { key: "client", header: "Client", sortable: true },
          { key: "issued", header: "Issued", sortable: true, hideBelow: "md", format: "date" },
          { key: "due", header: "Due", sortable: true, format: "date" },
          { key: "subtotal", header: "Subtotal", align: "right", format: "aud_cents", summary: "sum", hidden: true },
          { key: "gst", header: "GST", align: "right", format: "aud_cents", summary: "sum", hidden: true },
          { key: "total", header: "Total", align: "right", sortable: true, format: "aud_cents", summary: "sum" },
          { key: "paid", header: "Paid", align: "right", format: "aud_cents", summary: "sum", hidden: true },
          { key: "outstanding", header: "Outstanding", align: "right", sortable: true, format: "aud_cents", summary: "sum" },
          { key: "status", header: "Status", sortable: true },
        ]}
        facets={[
          ...(statuses.length > 1
            ? [{ key: "status", label: "Status", allLabel: "Any status", options: statuses.map((s) => ({ value: s, label: humanise(s) })) }]
            : []),
          ...(anyPaused
            ? [
                {
                  key: "reminders",
                  label: "Reminders",
                  allLabel: "Any reminders",
                  options: [
                    { value: "on", label: "Reminders on" },
                    { value: "paused", label: "Reminders paused" },
                  ],
                },
              ]
            : []),
          ...(anyArrangement
            ? [
                {
                  key: "arrangement",
                  label: "Arrangement",
                  allLabel: "With or without arrangement",
                  options: [
                    { value: "arrangement", label: "Payment arrangement" },
                    { value: "none", label: "No arrangement" },
                  ],
                },
              ]
            : []),
        ]}
        rows={tableRows}
        empty={<EmptyState icon={ReceiptTextIcon} title={EMPTY_COPY[view].title} description={EMPTY_COPY[view].description} />}
      />
    </>
  );
}
