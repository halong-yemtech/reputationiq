import { FileDownIcon, HandCoinsIcon, ReceiptTextIcon, ShieldAlertIcon, type LucideIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { StatCard, StatCardGrid, type StatTone } from "@/components/common/stat-card";
import { formatIsoDate } from "@/components/finance/format";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { dateInZone, fetchUnpaidInvoices, formatBilling } from "@/lib/data/orders";
import { formatAudCents } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Collection export" };

const TIME_ZONE = "Australia/Sydney";
const n = (v: number) => v.toLocaleString("en-AU");

function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / 86_400_000);
}

const text = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v : null);

/**
 * Invoices still unpaid after the final notice: the list a person may export
 * for a collection agency. Nothing is sent from here; handing a debt over is
 * a person's decision, made outside the CRM.
 */
export default async function CollectionExportPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "invoices.read")) return <AccessDenied permission="invoices.read" />;

  const today = dateInZone(new Date(), TIME_ZONE);
  const invoices = (await fetchUnpaidInvoices(await createClient(), org.organisation_id)).filter((i) =>
    i.reminders.some((r) => r.kind === "overdue_2" && r.status === "sent"),
  );
  const owing = (i: (typeof invoices)[number]) => Math.max(i.total_cents - i.paid_cents, 0);
  const total = invoices.reduce((s, i) => s + owing(i), 0);
  const oldest = invoices.reduce<string | null>((m, i) => (i.due_date && (!m || i.due_date < m) ? i.due_date : m), null);

  const stats: { label: string; value: string; icon: LucideIcon; tone: StatTone; hint: string }[] = [
    { label: "Invoices", value: n(invoices.length), icon: ReceiptTextIcon, tone: "brand", hint: "Unpaid after the final notice" },
    { label: "Outstanding", value: formatAudCents(total), icon: HandCoinsIcon, tone: total > 0 ? "critical" : "default", hint: "Total owed on these invoices" },
    {
      label: "Oldest due date",
      value: oldest ? formatIsoDate(oldest) : "—",
      icon: FileDownIcon,
      tone: "default",
      hint: oldest ? `${n(Math.max(daysBetween(oldest, today), 0))} days ago` : "Nothing overdue",
    },
  ];

  const rows: DataRow[] = invoices.map((i) => {
    const amount = owing(i);
    const customerName = i.order?.billing?.name ?? text(i.customer.business_name) ?? i.business_name;
    const address = formatBilling(i.order?.billing ?? null) || text(i.customer.address) || "";
    const abn = i.order?.abn ?? text(i.customer.abn);
    const email = i.order?.contact_email ?? null;
    const phone = i.order?.contact_phone ?? i.business_phone;
    const finalAt = i.reminders.find((r) => r.kind === "overdue_2" && r.status === "sent")?.created_at ?? null;
    const overdueDays = i.due_date ? Math.max(daysBetween(i.due_date, today), 0) : 0;
    return {
      id: i.id,
      search: `${i.number_label ?? ""} ${customerName} ${i.business_name} ${email ?? ""} ${phone ?? ""} ${abn ?? ""} ${i.payment_reference ?? ""}`,
      sort: {
        invoice: i.number_label,
        customer: customerName,
        issued: i.issue_date,
        due: i.due_date,
        overdue: overdueDays,
        final: finalAt,
        outstanding: amount,
        total: i.total_cents,
      },
      export: {
        invoice: i.number_label,
        customer: customerName,
        contact: i.order?.contact_name ?? null,
        address,
        abn,
        email,
        phone,
        reference: i.payment_reference,
        order: i.order?.order_label ?? null,
        final: finalAt ? finalAt.slice(0, 10) : null,
      },
      cells: {
        invoice: (
          <Link href={`/invoices/${i.id}`} className="font-medium text-brand-link tabular-nums hover:underline">
            {i.number_label ?? "Invoice"}
          </Link>
        ),
        customer: (
          <div className="min-w-0 max-w-72 whitespace-normal">
            <Link href={`/businesses/${i.business_id}`} className="text-foreground hover:text-brand-link hover:underline">
              {customerName}
            </Link>
            {address ? <div className="text-xs text-foreground-lighter">{address}</div> : null}
            {abn ? <div className="text-xs text-foreground-lighter tabular-nums">ABN {abn}</div> : null}
          </div>
        ),
        contact: (
          <div className="min-w-0 text-xs">
            {i.order?.contact_name ? <div className="text-sm text-foreground">{i.order.contact_name}</div> : null}
            {email ? <div className="break-all text-foreground-light">{email}</div> : null}
            {phone ? <div className="tabular-nums text-foreground-light">{phone}</div> : null}
          </div>
        ),
        address: <span className="text-xs">{address}</span>,
        abn: <span className="text-xs tabular-nums">{abn ?? "—"}</span>,
        email: <span className="text-xs">{email ?? "—"}</span>,
        phone: <span className="text-xs tabular-nums">{phone ?? "—"}</span>,
        order: <span className="text-xs">{i.order?.order_label ?? "—"}</span>,
        issued: <span className="text-xs tabular-nums">{formatIsoDate(i.issue_date)}</span>,
        due: <span className="text-xs tabular-nums">{formatIsoDate(i.due_date)}</span>,
        overdue: <span className="tabular-nums">{n(overdueDays)}</span>,
        final: <span className="text-xs tabular-nums">{finalAt ? formatIsoDate(finalAt.slice(0, 10)) : "—"}</span>,
        total: <span className="tabular-nums">{formatAudCents(i.total_cents)}</span>,
        outstanding: <span className="font-medium tabular-nums">{formatAudCents(amount)}</span>,
        reference: <span className="font-mono text-[11px]">{i.payment_reference ?? "—"}</span>,
      },
    };
  });

  return (
    <>
      <PageHeader
        title="Collection export"
        description="Invoices still unpaid after the final notice, with everything a collection agency needs. Export the list as CSV from the table."
      >
        <StatCardGrid>
          {stats.map((s) => (
            <StatCard key={s.label} label={s.label} value={s.value} icon={s.icon} tone={s.tone} hint={s.hint} />
          ))}
        </StatCardGrid>
      </PageHeader>
      <Alert>
        <ShieldAlertIcon />
        <AlertTitle>A person decides</AlertTitle>
        <AlertDescription>
          Nothing leaves the CRM from this page. Before handing a debt to a collection agency, call the customer (Follow-up calls), check
          the bank statements for a late payment, and share only the invoices you have decided to pass on.
        </AlertDescription>
      </Alert>
      <DataTable
        noun="invoices"
        searchPlaceholder="Invoice, customer, email, phone, ABN or reference"
        defaultSort={{ key: "overdue", dir: "desc" }}
        columns={[
          { key: "invoice", header: "Invoice", sortable: true },
          { key: "customer", header: "Customer", sortable: true },
          { key: "contact", header: "Contact", hideBelow: "md" },
          { key: "address", header: "Billing address", hidden: true },
          { key: "abn", header: "ABN", hidden: true },
          { key: "email", header: "Email", hidden: true },
          { key: "phone", header: "Phone", hidden: true },
          { key: "order", header: "Order", hidden: true },
          { key: "issued", header: "Issued", sortable: true, format: "date", hideBelow: "lg" },
          { key: "due", header: "Due", sortable: true, format: "date" },
          { key: "overdue", header: "Days overdue", align: "right", sortable: true, format: "count" },
          { key: "final", header: "Final notice", sortable: true, format: "date", hideBelow: "lg" },
          { key: "total", header: "Total", align: "right", sortable: true, format: "aud_cents", summary: "sum", hidden: true },
          { key: "outstanding", header: "Outstanding", align: "right", sortable: true, format: "aud_cents", summary: "sum" },
          { key: "reference", header: "Payment reference", hideBelow: "lg" },
        ]}
        rows={rows}
        empty={
          <EmptyState
            icon={FileDownIcon}
            title="Nothing for collection"
            description="Invoices appear here only when they are still unpaid after the final notice has been sent."
          />
        }
      />
    </>
  );
}
