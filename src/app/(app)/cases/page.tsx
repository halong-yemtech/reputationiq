import { CircleCheckIcon, FlagIcon, FolderOpenIcon, HourglassIcon, InfoIcon, ReceiptTextIcon, ShoppingCartIcon, type LucideIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { StarRating } from "@/components/common/star-rating";
import { StatCard, StatCardGrid, type StatTone } from "@/components/common/stat-card";
import { ViewTabs } from "@/components/common/view-tabs";
import { itemSummary, NextStepBadge, OrderStatusBadge, TestBadge } from "@/components/orders/order-status";
import { ReviewOutcomeDialog } from "@/components/orders/order-workflow";
import {
  fetchOrders,
  fetchReportedItems,
  NEXT_STEP_LABELS,
  nextStep,
  ORDER_STATUS_LABELS,
  type OrderListRow,
} from "@/lib/data/orders";
import { classificationLabel } from "@/lib/intelligence/classification";
import { createClient } from "@/lib/supabase/server";
import { GOOGLE_REPORT_CHANNEL_LABELS } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Orders" };

/*
 * Cases are website orders as staff work them: check the ordered reviews,
 * report the approved ones to Google by hand (in parts, with Google's
 * reference), record Google's decision per review, then invoice the removed
 * ones. Each order opens in its customer file.
 */

const VIEWS = {
  todo: { label: "To do" },
  reported: { label: "Reported" },
  invoice: { label: "To invoice" },
  closed: { label: "Closed" },
  all: { label: "All" },
} as const;
type View = keyof typeof VIEWS;

const EMPTY_COPY: Record<View, { title: string; description: string }> = {
  todo: { title: "Nothing to do", description: "New orders with reviews to check, and approved reviews to report to Google, appear here." },
  reported: { title: "Nothing waiting for Google", description: "Reviews you reported to Google wait here until you record Google's decision." },
  invoice: { title: "Nothing to invoice", description: "Orders with removed reviews that are not on an invoice yet appear here." },
  closed: { title: "No closed orders", description: "Completed, declined and cancelled orders appear here." },
  all: { title: "No orders yet", description: "Orders arrive from the website's order page." },
};

const CLOSED = new Set(["completed", "declined", "cancelled"]);
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const n = (v: number) => v.toLocaleString("en-AU");
const orderHref = (o: { id: string; business_id: string }) => `/businesses/${o.business_id}?order=${o.id}`;

function inView(view: View, o: OrderListRow): boolean {
  switch (view) {
    case "todo":
      return (o.status === "received" || o.status === "accepted") && (o.counts.pending > 0 || o.counts.approved > 0);
    case "invoice":
      return o.counts.uninvoiced > 0;
    case "closed":
      return CLOSED.has(o.status);
    case "all":
      return true;
    case "reported":
      return o.counts.reported > 0;
  }
}

function daysSince(iso: string | null): number | null {
  if (!iso) return null;
  return Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000));
}

export default async function CasesPage(props: PageProps<"/cases">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "orders.read")) return <AccessDenied permission="orders.read" />;
  const param = first((await props.searchParams).view) ?? "todo";
  const view: View = param in VIEWS ? (param as View) : "todo";

  const client = await createClient();
  const [orders, reported] = await Promise.all([
    fetchOrders(client, org.organisation_id, { limit: 1000 }),
    view === "reported" ? fetchReportedItems(client, org.organisation_id) : Promise.resolve(null),
  ]);
  const byId = new Map(orders.map((o) => [o.id, o]));
  const counts = Object.fromEntries((Object.keys(VIEWS) as View[]).map((v) => [v, orders.filter((o) => inView(v, o)).length])) as Record<View, number>;

  const totals = orders.reduce(
    (t, o) => {
      if (o.status === "received" || o.status === "accepted") {
        t.toCheck += o.counts.pending;
        t.toReport += o.counts.approved;
      }
      t.waiting += o.counts.reported;
      t.uninvoiced += o.counts.uninvoiced;
      return t;
    },
    { toCheck: 0, toReport: 0, waiting: 0, uninvoiced: 0 },
  );
  const stats: { label: string; value: number; icon: LucideIcon; tone: StatTone; hint: string; href: string }[] = [
    { label: "Reviews to check", value: totals.toCheck, icon: ShoppingCartIcon, tone: totals.toCheck ? "warning" : "default", hint: "Approve or decline", href: "/cases" },
    { label: "Reviews to report", value: totals.toReport, icon: FlagIcon, tone: totals.toReport ? "warning" : "default", hint: "Approved, not reported yet", href: "/cases" },
    { label: "Waiting for Google", value: totals.waiting, icon: HourglassIcon, tone: totals.waiting ? "info" : "default", hint: "Reported, no decision yet", href: "/cases?view=reported" },
    { label: "Removed, not invoiced", value: totals.uninvoiced, icon: ReceiptTextIcon, tone: totals.uninvoiced ? "brand" : "default", hint: "Ready for an invoice", href: "/cases?view=invoice" },
  ];

  const canVerify = can(org, "cases.verify");

  return (
    <>
      <PageHeader
        title="Orders"
        description="Website orders as you work them: check each ordered review, report the approved ones to Google yourself, record Google's decision, then invoice the removed reviews."
      >
        <StatCardGrid>
          {stats.map((s) => (
            <StatCard key={s.label} label={s.label} value={n(s.value)} icon={s.icon} tone={s.tone} hint={s.hint} href={s.href} />
          ))}
        </StatCardGrid>
      </PageHeader>
      <ViewTabs
        label="Case views"
        value={view}
        tabs={(Object.keys(VIEWS) as View[]).map((v) => ({
          value: v,
          label: VIEWS[v].label,
          href: v === "todo" ? "/cases" : `/cases?view=${v}`,
          count: v === "all" || v === "closed" ? null : counts[v],
        }))}
      />
      {view === "reported" && reported ? (
        <DataTable
          noun="reported reviews"
          searchPlaceholder="Order, business, reference or author"
          columns={[
            { key: "review", header: "Review" },
            { key: "order", header: "Order", sortable: true },
            { key: "report", header: "Report", sortable: true },
            { key: "reported", header: "Reported", sortable: true, format: "date" },
            { key: "waiting", header: "Waiting", align: "right", sortable: true, format: "count", summary: "avg" },
            ...(canVerify ? [{ key: "decide", header: "Record Google's decision", align: "right" as const, srOnlyHeader: true }] : []),
          ]}
          rows={reported.map((r): DataRow => {
            const o = byId.get(r.order_id);
            const label = `${r.rating}★ review by ${r.author_label ?? "an anonymous reviewer"}, ${new Date(r.published_at).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" })}`;
            const waiting = daysSince(r.reported_at);
            return {
              id: r.id,
              search: `${o?.order_label ?? ""} ${o?.business_name ?? ""} ${r.author_label ?? ""} ${r.report?.google_reference ?? ""}`,
              sort: { order: o?.order_label, report: r.report?.part ?? null, reported: r.reported_at, waiting },
              export: {
                review: label,
                order: o?.order_label ?? "",
                report: r.report ? `Part ${r.report.part}, ${GOOGLE_REPORT_CHANNEL_LABELS[r.report.channel as keyof typeof GOOGLE_REPORT_CHANNEL_LABELS] ?? r.report.channel}` : "",
              },
              cells: {
                review: (
                  <div className="min-w-0 space-y-0.5">
                    <StarRating value={r.rating} precision={0} size="xs" />
                    <div className="text-xs text-foreground-lighter">
                      {r.author_label ?? "Anonymous"} · <DateTime value={r.published_at} relative={false} />
                    </div>
                    {r.policy_key ? <div className="text-xs text-foreground-light">{classificationLabel(r.policy_key)}</div> : null}
                  </div>
                ),
                order: o ? (
                  <div className="min-w-0">
                    <Link href={orderHref(o)} className="font-medium text-brand-link tabular-nums hover:underline">
                      {o.order_label}
                    </Link>
                    <div className="truncate text-xs text-foreground-lighter">{o.business_name}</div>
                  </div>
                ) : (
                  <span className="text-foreground-lighter">Older order</span>
                ),
                report: r.report ? (
                  <div className="min-w-0 text-xs">
                    <div className="text-foreground">Part {r.report.part}</div>
                    <div className="text-foreground-lighter">
                      {GOOGLE_REPORT_CHANNEL_LABELS[r.report.channel as keyof typeof GOOGLE_REPORT_CHANNEL_LABELS] ?? r.report.channel}
                    </div>
                    <div className="font-mono text-foreground-light">{r.report.google_reference ?? "No reference yet"}</div>
                  </div>
                ) : (
                  "—"
                ),
                reported: <DateTime value={r.reported_at} />,
                waiting: <span className="tabular-nums">{waiting === null ? "—" : `${waiting} d`}</span>,
                decide: canVerify ? <ReviewOutcomeDialog itemId={r.id} label={label} /> : null,
              },
            };
          })}
          defaultSort={{ key: "reported", dir: "asc" }}
          empty={<EmptyState icon={HourglassIcon} title={EMPTY_COPY.reported.title} description={EMPTY_COPY.reported.description} />}
        />
      ) : (
        <OrderTable orders={orders.filter((o) => inView(view, o))} view={view} />
      )}
      <SectionCard title="Reporting by hand" icon={InfoIcon}>
        <ol className="list-decimal space-y-1.5 pl-5 text-sm text-foreground-light">
          <li>Open the order in the customer file and approve only reviews that appear to breach a Google policy. A low rating is never grounds.</li>
          <li>
            Report each approved review yourself, from the customer&apos;s Business Profile or Google Maps, using Google&apos;s own forms. Nothing
            is reported automatically and reports are never sent in bulk.
          </li>
          <li>Record which reviews went in the part, and add Google&apos;s reference when its confirmation email arrives.</li>
          <li>
            When Google decides, record it per review. A review that is simply missing is never counted as removed: you need Google&apos;s decision
            or the customer&apos;s confirmation.
          </li>
          <li>Removed reviews are invoiced from the order, at the price the customer saw.</li>
        </ol>
      </SectionCard>
    </>
  );
}

function OrderTable({ orders, view }: { orders: OrderListRow[]; view: View }) {
  const statuses = [...new Set(orders.map((o) => o.status))].sort();
  const steps = [...new Set(orders.map((o) => nextStep(o.status, o.counts)))];
  const rows: DataRow[] = orders.map((o) => {
    const step = nextStep(o.status, o.counts);
    return {
      id: o.id,
      search: `${o.order_label} ${o.business_name} ${o.business_location} ${o.contact_name} ${o.contact_email} ${o.contact_phone ?? ""}`,
      facets: { status: o.status, step, test: o.is_test ? "test" : "real" },
      sort: {
        order: o.order_number,
        business: o.business_name,
        contact: o.contact_name,
        reviews: o.item_count,
        removed: o.counts.removed,
        next: NEXT_STEP_LABELS[step],
        ordered: o.created_at,
        status: o.status,
      },
      export: {
        order: o.order_label,
        reviews: itemSummary(o.counts),
        status: ORDER_STATUS_LABELS[o.status] ?? o.status,
      },
      cells: {
        order: (
          <div className="min-w-0">
            <Link href={orderHref(o)} className="font-medium text-brand-link tabular-nums hover:underline">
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
            <Link href={orderHref(o)} className="text-foreground hover:text-brand-link hover:underline">
              {o.business_name}
            </Link>
            {o.business_location ? <div className="truncate text-xs text-foreground-lighter">{o.business_location}</div> : null}
          </div>
        ),
        contact: (
          <div className="min-w-0">
            <div className="truncate">{o.contact_name}</div>
            <div className="truncate text-xs text-foreground-lighter">{o.contact_email}</div>
          </div>
        ),
        reviews: (
          <div className="min-w-0 text-xs">
            <div className="text-foreground tabular-nums">{n(o.item_count)} ordered</div>
            <div className="text-foreground-lighter">{itemSummary(o.counts)}</div>
          </div>
        ),
        removed: <span className="tabular-nums">{n(o.counts.removed)}</span>,
        next: <NextStepBadge step={step} />,
        ordered: <DateTime value={o.created_at} />,
        status: <OrderStatusBadge status={o.status} />,
      },
    };
  });
  return (
    <DataTable
      noun="orders"
      searchPlaceholder="Order, business, name, email or phone"
      columns={[
        { key: "order", header: "Order", sortable: true },
        { key: "business", header: "Business", sortable: true },
        { key: "contact", header: "Contact", sortable: true, hideBelow: "md" },
        { key: "reviews", header: "Reviews", sortable: true },
        { key: "removed", header: "Removed", align: "right", format: "count", summary: "sum", hidden: true },
        { key: "next", header: "Next step", sortable: true },
        { key: "ordered", header: "Ordered", sortable: true, format: "date", hideBelow: "md" },
        { key: "status", header: "Status", sortable: true, hidden: view === "todo" },
      ]}
      facets={[
        ...(statuses.length > 1
          ? [{ key: "status", label: "Status", allLabel: "Any status", options: statuses.map((s) => ({ value: s, label: ORDER_STATUS_LABELS[s] ?? s })) }]
          : []),
        ...(steps.length > 1
          ? [{ key: "step", label: "Next step", allLabel: "Any next step", options: steps.map((s) => ({ value: s, label: NEXT_STEP_LABELS[s] })) }]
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
      defaultSort={{ key: "ordered", dir: view === "todo" ? "asc" : "desc" }}
      empty={
        <EmptyState
          icon={view === "closed" ? CircleCheckIcon : FolderOpenIcon}
          title={EMPTY_COPY[view].title}
          description={EMPTY_COPY[view].description}
        />
      }
    />
  );
}
