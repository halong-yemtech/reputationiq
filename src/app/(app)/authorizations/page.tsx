import { ExternalLinkIcon, FileSignatureIcon, TriangleAlertIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge } from "@/components/common/status-badge";
import { OrderStatusBadge, TestBadge } from "@/components/orders/order-status";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { fetchOrders, ORDER_STATUS_LABELS } from "@/lib/data/orders";
import { fetchOrderPageSettings } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Google authorisations" };

/*
 * Every order carries the customer's authorisation: they confirmed they may
 * act for the business and accepted the terms, which lets us report the
 * reviews they chose to Google on their behalf. The printable document is on
 * the website, behind the order's secret status link.
 */

export default async function AuthorizationsPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "orders.read")) return <AccessDenied permission="orders.read" />;

  const client = await createClient();
  const [orders, settings] = await Promise.all([
    fetchOrders(client, org.organisation_id, { limit: 1000 }),
    fetchOrderPageSettings(client, org.organisation_id),
  ]);
  const base = settings?.base_url ?? null;
  const statuses = [...new Set(orders.map((o) => o.status))].sort();

  const rows: DataRow[] = orders.map((o) => {
    const complete = o.authority_confirmed && o.terms_accepted_at !== null;
    return {
      id: o.id,
      search: `${o.order_label} ${o.business_name} ${o.contact_name} ${o.contact_email} ${o.client_ip ?? ""}`,
      facets: { status: o.status, authorisation: complete ? "complete" : "incomplete", test: o.is_test ? "test" : "real" },
      sort: {
        order: o.order_number,
        business: o.business_name,
        signed: o.contact_name,
        accepted: o.terms_accepted_at ?? o.created_at,
        ip: o.client_ip,
        status: o.status,
      },
      export: {
        order: o.order_label,
        signed: `${o.contact_name} <${o.contact_email}>`,
        authorisation: complete ? "Authority confirmed, terms accepted" : "Incomplete",
        status: ORDER_STATUS_LABELS[o.status] ?? o.status,
        document: "",
      },
      cells: {
        order: (
          <div className="min-w-0">
            <Link href={`/businesses/${o.business_id}?order=${o.id}`} className="font-medium text-brand-link tabular-nums hover:underline">
              {o.order_label}
            </Link>
            {o.is_test ? (
              <div className="mt-0.5">
                <TestBadge />
              </div>
            ) : null}
          </div>
        ),
        business: (
          <div className="max-w-64 min-w-52 whitespace-normal">
            <Link href={`/businesses/${o.business_id}`} className="text-foreground hover:text-brand-link hover:underline">
              {o.business_name}
            </Link>
            {o.business_location ? <div className="truncate text-xs text-foreground-lighter">{o.business_location}</div> : null}
          </div>
        ),
        signed: (
          <div className="min-w-0">
            <div className="truncate">{o.contact_name}</div>
            <div className="truncate text-xs text-foreground-lighter">{o.contact_email}</div>
          </div>
        ),
        authorisation: complete ? (
          <StatusBadge tone="ok">Authority confirmed · terms accepted</StatusBadge>
        ) : (
          <StatusBadge tone="warning">{o.authority_confirmed ? "Terms not recorded" : "Authority not confirmed"}</StatusBadge>
        ),
        accepted: <DateTime value={o.terms_accepted_at ?? o.created_at} />,
        ip: <span className="font-mono text-xs">{o.client_ip ?? "—"}</span>,
        status: <OrderStatusBadge status={o.status} />,
        document: base ? (
          <a
            href={`${base}/status/${o.status_token}/authorization`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-brand-link hover:underline"
          >
            Open <ExternalLinkIcon className="size-3" aria-hidden />
          </a>
        ) : (
          <span className="text-xs text-foreground-lighter">No website address</span>
        ),
      },
    };
  });

  return (
    <>
      <PageHeader
        title="Google authorisations"
        description="With each order the customer confirms they may act for the business and accepts the terms, which authorises us to report the reviews they chose to Google on their behalf. The printable authorisation is on the website, behind the order's private status link: do not share it."
      />
      {!base ? (
        <Alert>
          <TriangleAlertIcon />
          <AlertTitle>The website address is not set</AlertTitle>
          <AlertDescription>
            <span>
              Set the website address in{" "}
              <Link href="/admin/email" className="text-brand-link hover:underline">
                Settings → Email
              </Link>{" "}
              to open the printable authorisations.
            </span>
          </AlertDescription>
        </Alert>
      ) : null}
      <DataTable
        noun="authorisations"
        searchPlaceholder="Order, business, name, email or IP address"
        columns={[
          { key: "order", header: "Order", sortable: true },
          { key: "business", header: "Business", sortable: true },
          { key: "signed", header: "Given by", sortable: true },
          { key: "authorisation", header: "Authorisation" },
          { key: "accepted", header: "Accepted", sortable: true, format: "date" },
          { key: "ip", header: "IP address", hideBelow: "lg", hidden: true },
          { key: "status", header: "Order status", sortable: true, hideBelow: "md" },
          { key: "document", header: "Document", align: "right" },
        ]}
        facets={[
          ...(statuses.length > 1
            ? [{ key: "status", label: "Order status", allLabel: "Any order status", options: statuses.map((s) => ({ value: s, label: ORDER_STATUS_LABELS[s] ?? s })) }]
            : []),
          ...(orders.some((o) => !(o.authority_confirmed && o.terms_accepted_at))
            ? [
                {
                  key: "authorisation",
                  label: "Authorisation",
                  allLabel: "Complete or incomplete",
                  options: [
                    { value: "complete", label: "Complete" },
                    { value: "incomplete", label: "Incomplete" },
                  ],
                },
              ]
            : []),
          ...(orders.some((o) => o.is_test)
            ? [
                {
                  key: "test",
                  label: "Test",
                  allLabel: "Real and test orders",
                  options: [
                    { value: "real", label: "Real orders" },
                    { value: "test", label: "Test orders" },
                  ],
                },
              ]
            : []),
        ]}
        rows={rows}
        defaultSort={{ key: "accepted", dir: "desc" }}
        empty={
          <EmptyState icon={FileSignatureIcon} title="No authorisations yet" description="Each order from the website's order page brings its authorisation." />
        }
      />
    </>
  );
}
