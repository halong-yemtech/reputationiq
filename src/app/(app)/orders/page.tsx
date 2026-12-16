import {
  ArchiveIcon,
  BadgeCheckIcon,
  BanIcon,
  FlaskConicalIcon,
  InboxIcon,
  LayersIcon,
  SearchCheckIcon,
  ShoppingCartIcon,
  ThumbsDownIcon,
  type LucideIcon,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { ViewTabs } from "@/components/common/view-tabs";
import { formatAud } from "@/lib/commercial/pricing";
import { fetchOrderPageSettings, fetchReviewOrders, ORDER_STATUSES, type OrderStatus } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Orders" };

const TABS = ["open", "all", ...ORDER_STATUSES] as const;
type Tab = (typeof TABS)[number];
const TAB_ICONS: Record<Tab, LucideIcon> = {
  open: InboxIcon,
  all: LayersIcon,
  received: InboxIcon,
  in_review: SearchCheckIcon,
  accepted: BadgeCheckIcon,
  declined: ThumbsDownIcon,
  cancelled: BanIcon,
};
const n = (v: number) => v.toLocaleString("en-AU");

export default async function OrdersPage(props: PageProps<"/orders">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "orders.read")) return <AccessDenied permission="orders.read" />;
  const raw = String((await props.searchParams).status ?? "open");
  const tab: Tab = (TABS as readonly string[]).includes(raw) ? (raw as Tab) : "open";
  const client = await createClient();
  const [all, settings] = await Promise.all([
    fetchReviewOrders(client, org.organisation_id, tab === "all" || tab === "open" ? undefined : (tab as OrderStatus)),
    fetchOrderPageSettings(client, org.organisation_id),
  ]);
  const rows = tab === "open" ? all.filter((o) => o.status === "received" || o.status === "in_review") : all;

  const waiting = rows.filter((o) => o.status === "received").length;
  const reviews = rows.reduce((s, o) => s + o.item_count, 0);
  const accepted = rows.filter((o) => o.status === "accepted");
  const acceptedReviews = accepted.reduce((s, o) => s + o.accepted_count, 0);
  const tests = rows.filter((o) => o.is_test).length;

  const tableRows: DataRow[] = rows.map((o) => ({
    id: o.id,
    search: `O-${o.order_number} ${o.order_number} ${o.business_name} ${o.contact_name} ${o.contact_email} ${humanise(o.status)}`,
    facets: { status: o.status, kind: o.is_test ? "test" : "real" },
    sort: {
      order: o.order_number,
      business: o.business_name,
      contact: o.contact_name,
      reviews: o.item_count,
      value: o.item_count * o.unit_price_cents,
      status: o.status,
      received: o.created_at,
    },
    export: { order: `O-${o.order_number}`, status: humanise(o.status), contact: `${o.contact_name} <${o.contact_email}>` },
    cells: {
      order: (
        <div>
          <Link href={`/orders/${o.id}`} className="font-medium text-foreground tabular-nums hover:text-brand-link hover:underline">
            O-{o.order_number}
          </Link>
          {o.is_test ? <div className="text-xs text-foreground-lighter">Test order</div> : null}
        </div>
      ),
      business: (
        <div className="max-w-64 whitespace-normal">
          <Link href={`/businesses/${o.business_id}`} className="text-foreground hover:text-brand-link hover:underline">
            {o.business_name}
          </Link>
        </div>
      ),
      contact: (
        <div className="max-w-56 whitespace-normal">
          <div className="text-foreground">{o.contact_name}</div>
          <div className="truncate text-xs text-foreground-lighter">{o.contact_email}</div>
        </div>
      ),
      reviews: (
        <div className="tabular-nums">
          {n(o.item_count)}
          <div className="text-xs text-foreground-lighter">
            {o.pending_count > 0 ? `${n(o.pending_count)} to decide` : `${n(o.accepted_count)} accepted`}
            {o.flagged_count > 0 ? ` · ${n(o.flagged_count)} flagged` : ""}
          </div>
        </div>
      ),
      value: (
        <span className="tabular-nums" title="If every selected review is removed, at the price the page showed">
          {formatAud(o.item_count * o.unit_price_cents)}
        </span>
      ),
      status: <StatusBadge tone={toneForStatus(o.status)}>{humanise(o.status)}</StatusBadge>,
      received: (
        <span className="text-xs">
          <DateTime value={o.created_at} />
        </span>
      ),
    },
  }));

  return (
    <>
      <PageHeader
        title="Orders"
        description="Orders clients placed on the website's order page. Check each selected review against Google's policies: accept only a review a person verified as a potential breach, never a review for being negative."
      >
        <StatCardGrid>
          <StatCard label="Orders" value={n(rows.length)} icon={ShoppingCartIcon} tone="brand" hint={rows.length >= 200 ? "Showing the latest 200" : undefined} />
          <StatCard label="Waiting" value={n(waiting)} icon={InboxIcon} tone={waiting > 0 ? "warning" : "default"} hint="Received, not yet reviewed" />
          <StatCard label="Reviews selected" value={n(reviews)} icon={LayersIcon} tone="info" hint={`${n(acceptedReviews)} accepted`} />
          <StatCard
            label="Test orders"
            value={n(tests)}
            icon={FlaskConicalIcon}
            tone="default"
            hint={settings?.enabled ? "Order page is taking orders" : "Order page is off"}
          />
        </StatCardGrid>
      </PageHeader>
      <ViewTabs
        label="Order status"
        value={tab}
        tabs={TABS.map((s) => ({
          value: s,
          label: s === "open" ? "Open" : s === "all" ? "All" : humanise(s),
          icon: TAB_ICONS[s],
          href: s === "open" ? "/orders" : `/orders?status=${s}`,
        }))}
      />
      <DataTable
        noun="orders"
        searchPlaceholder="Order number, business or contact"
        columns={[
          { key: "order", header: "Order", sortable: true },
          { key: "business", header: "Business", sortable: true },
          { key: "contact", header: "Ordered by", sortable: true, hideBelow: "md" },
          { key: "reviews", header: "Reviews", align: "right", sortable: true, format: "count", summary: "sum" },
          { key: "value", header: "If all removed", align: "right", sortable: true, format: "aud_cents", summary: "sum", hideBelow: "lg" },
          { key: "status", header: "Status", sortable: true },
          { key: "received", header: "Received", sortable: true, format: "date" },
        ]}
        facets={[
          {
            key: "kind",
            label: "Kind",
            allLabel: "Real and test",
            options: [
              { value: "real", label: "Real orders" },
              { value: "test", label: "Test orders" },
            ],
          },
        ]}
        rows={tableRows}
        defaultSort={{ key: "order", dir: "desc" }}
        empty={
          <EmptyState
            icon={tab === "open" || tab === "all" ? ShoppingCartIcon : ArchiveIcon}
            title={tab === "open" ? "No open orders" : tab === "all" ? "No orders yet" : `No ${humanise(tab).toLowerCase()} orders`}
            description={
              settings?.enabled
                ? "Orders arrive here when a client orders on the website. Put {{order_url}} in an outreach template to link to the page."
                : "The order page is off. An owner turns it on under Administration, Email."
            }
          />
        }
      />
    </>
  );
}
