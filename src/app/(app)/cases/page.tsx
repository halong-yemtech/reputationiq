import { ChevronDownIcon, HourglassIcon, InfoIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { StarRating } from "@/components/common/star-rating";
import { OrderPipeline, stageHref } from "@/components/orders/order-board";
import { OrderList, type OrderFilter } from "@/components/orders/order-list";
import { ReviewOutcomeDialog } from "@/components/orders/order-workflow";
import { fetchOrderInvoices } from "@/lib/data/order-invoices";
import { fetchOrders, fetchReportedItems, type OrderListRow } from "@/lib/data/orders";
import { NO_INVOICES, orderStage, orderStages, orderTracker, STAGES, type OrderInvoices, type OrderStage } from "@/lib/orders/stage";
import { classificationLabel } from "@/lib/intelligence/classification";
import { createClient } from "@/lib/supabase/server";
import { GOOGLE_REPORT_CHANNEL_LABELS } from "@/lib/validation/schemas";
import { cn } from "@/lib/utils";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Orders" };

/*
 * Website orders as staff work them, at a glance: the pipeline of stages across the top (each a
 * filter), then each order with its five-step tracker, the mix of its reviews and the one next
 * action. "With Google" lists the reported reviews so Google's decisions can be recorded. Each
 * order opens in its customer file.
 */

type Filter = OrderFilter;
const ACTIVE: readonly OrderStage[] = ["check", "report", "google", "invoice", "payment"];
/** Links from before the redesign (?view=…) still land on the matching stage. */
const LEGACY_VIEWS: Record<string, Filter> = { todo: "active", reported: "google", invoice: "invoice", closed: "closed", all: "all" };

const EMPTY_COPY: Record<Filter, { title: string; description: string }> = {
  active: { title: "Nothing to work on", description: "New orders from the website's order page appear here." },
  check: { title: "No reviews to check", description: "New orders with reviews to approve or decline appear here." },
  report: { title: "Nothing to report", description: "Approved reviews waiting to be reported to Google appear here." },
  google: { title: "Nothing waiting for Google", description: "Reviews you reported to Google wait here until you record Google's decision." },
  invoice: { title: "Nothing to invoice", description: "Orders with removed reviews that are not on an invoice yet appear here." },
  payment: { title: "Nothing awaiting payment", description: "Orders with an invoice sent and not yet paid appear here." },
  done: { title: "No finished orders", description: "Orders that are decided and paid, or had nothing to charge, appear here." },
  closed: { title: "No declined or cancelled orders", description: "Declined and cancelled orders appear here." },
  all: { title: "No orders yet", description: "Orders arrive from the website's order page." },
};

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const n = (v: number) => v.toLocaleString("en-AU");
const orderHref = (o: { id: string; business_id: string }) => `/businesses/${o.business_id}?order=${o.id}`;

function daysSince(iso: string | null): number | null {
  if (!iso) return null;
  return Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000));
}

export default async function OrdersPage(props: PageProps<"/cases">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "orders.read")) return <AccessDenied permission="orders.read" />;
  const params = await props.searchParams;
  const asked = first(params.stage) ?? LEGACY_VIEWS[first(params.view) ?? ""] ?? "active";
  const filter: Filter = asked in STAGES || asked === "active" || asked === "all" ? (asked as Filter) : "active";

  const client = await createClient();
  const [orders, invoices, reported] = await Promise.all([
    fetchOrders(client, org.organisation_id, { limit: 1000 }),
    fetchOrderInvoices(client, org.organisation_id).catch(() => new Map<string, OrderInvoices>()),
    filter === "google" ? fetchReportedItems(client, org.organisation_id) : Promise.resolve(null),
  ]);
  const staged = orders.map((o) => {
    const inv = invoices.get(o.id) ?? NO_INVOICES;
    return {
      order: o,
      inv,
      stage: orderStage(o.status, o.counts, inv),
      stages: orderStages(o.status, o.counts, inv),
      tracker: orderTracker(o.status, o.counts, inv),
    };
  });
  // An order counts in every stage where it has work (it can need checking and invoicing at once).
  const counts = Object.fromEntries((Object.keys(STAGES) as OrderStage[]).map((s) => [s, staged.filter((x) => x.stages.includes(s)).length])) as Record<
    OrderStage,
    number
  >;
  const reviewTotals: Partial<Record<OrderStage, number>> = {
    check: orders.reduce((t, o) => t + (o.status === "declined" || o.status === "cancelled" ? 0 : o.counts.pending), 0),
    report: orders.reduce((t, o) => t + (o.status === "declined" || o.status === "cancelled" ? 0 : o.counts.approved), 0),
    google: orders.reduce((t, o) => t + o.counts.reported, 0),
    invoice: orders.reduce((t, o) => t + o.counts.uninvoiced, 0),
  };
  const shown = staged.filter((x) => (filter === "all" ? true : filter === "active" ? ACTIVE.includes(x.stage) : x.stages.includes(filter)));
  const activeCount = staged.filter((x) => ACTIVE.includes(x.stage)).length;
  const byId = new Map(orders.map((o) => [o.id, o]));
  const canVerify = can(org, "cases.verify");

  return (
    <>
      <PageHeader
        title="Orders"
        description="Every website order and where it stands: check the reviews, report the approved ones to Google, record Google's decision, then invoice what was removed."
      >
        <OrderPipeline counts={counts} reviews={reviewTotals} selected={filter} />
      </PageHeader>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 rounded-lg border bg-card p-0.5 text-[13px] shadow-card" role="group" aria-label="Show">
          {(
            [
              ["active", `Active · ${n(activeCount)}`],
              ["all", `All · ${n(orders.length)}`],
              ["closed", `Declined or cancelled · ${n(counts.closed)}`],
            ] as const
          ).map(([key, label]) => (
            <Link
              key={key}
              href={stageHref(key)}
              aria-current={filter === key ? "page" : undefined}
              className={cn(
                "rounded-md px-2.5 py-1 transition-colors",
                filter === key ? "bg-surface-200 font-medium text-foreground" : "text-foreground-lighter hover:text-foreground",
              )}
            >
              {label}
            </Link>
          ))}
        </div>
        {filter in STAGES && filter !== "closed" ? (
          <p className="text-[13px] text-foreground-lighter">
            Showing <span className="font-medium text-foreground">{STAGES[filter as OrderStage].label.toLowerCase()}</span>: {STAGES[filter as OrderStage].hint.toLowerCase()}.{" "}
            <Link href={stageHref("active")} className="text-brand-link hover:underline">
              Show all active
            </Link>
          </p>
        ) : null}
      </div>

      {filter === "google" && reported ? (
        <ReportedReviews reported={reported} byId={byId} canVerify={canVerify} />
      ) : (
        <OrderList rows={shown} filter={filter} empty={EMPTY_COPY[filter]} />
      )}

      <details className="group rounded-lg border bg-card shadow-card">
        <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-[13px] font-medium text-foreground-light select-none hover:text-foreground [&::-webkit-details-marker]:hidden">
          <InfoIcon className="size-4 text-foreground-lighter" aria-hidden />
          How reporting to Google works
          <ChevronDownIcon className="ml-auto size-4 text-foreground-lighter transition-transform group-open:rotate-180" aria-hidden />
        </summary>
        <ol className="list-decimal space-y-1.5 border-t px-4 py-3 pl-9 text-[13px] leading-5 text-foreground-light">
          <li>Open the order and approve only reviews that appear to breach a Google policy. A low rating is never grounds.</li>
          <li>
            Report each approved review yourself, from the customer&apos;s Business Profile or Google Maps, using Google&apos;s own forms. Nothing is
            reported automatically and reports are never sent in bulk.
          </li>
          <li>Record which reviews went in the part, and add Google&apos;s reference when its confirmation email arrives.</li>
          <li>
            When Google decides, record it per review. A review that is simply missing is never counted as removed: you need Google&apos;s decision or
            the customer&apos;s confirmation.
          </li>
          <li>Removed reviews are invoiced from the order, at the price the customer saw.</li>
        </ol>
      </details>
    </>
  );
}

function ReportedReviews({
  reported,
  byId,
  canVerify,
}: {
  reported: Awaited<ReturnType<typeof fetchReportedItems>>;
  byId: Map<string, OrderListRow>;
  canVerify: boolean;
}) {
  return (
    <DataTable
      noun="reviews with Google"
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
            waiting: (
              <span className={cn("tabular-nums", waiting !== null && waiting >= 14 ? "font-medium text-warning" : "")}>
                {waiting === null ? "—" : `${waiting} d`}
              </span>
            ),
            decide: canVerify ? <ReviewOutcomeDialog itemId={r.id} label={label} /> : null,
          },
        };
      })}
      defaultSort={{ key: "reported", dir: "asc" }}
      empty={<EmptyState icon={HourglassIcon} title={EMPTY_COPY.google.title} description={EMPTY_COPY.google.description} />}
    />
  );
}
