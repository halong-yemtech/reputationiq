import { CircleCheckIcon, FolderOpenIcon } from "lucide-react";
import Link from "next/link";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { EmptyState } from "@/components/common/empty-state";
import { NextAction, OrderTrackerView, ReviewMixBar } from "@/components/orders/order-board";
import { itemSummary, TestBadge } from "@/components/orders/order-status";
import type { OrderListRow } from "@/lib/data/orders";
import { PIPELINE, STAGES, type OrderInvoices, type OrderStage, type orderTracker } from "@/lib/orders/stage";

export type OrderFilter = OrderStage | "active" | "all";

export interface StagedOrder {
  order: OrderListRow;
  inv: OrderInvoices;
  stage: OrderStage;
  stages: OrderStage[];
  tracker: ReturnType<typeof orderTracker>;
}

const orderHref = (o: { id: string; business_id: string }) => `/businesses/${o.business_id}?order=${o.id}`;

/** The Orders page's list: each order with its tracker, review mix and next action. */
export function OrderList({
  rows,
  filter,
  empty,
}: {
  rows: StagedOrder[];
  filter: OrderFilter;
  empty: { title: string; description: string };
}) {
  const stageIndex = (s: OrderStage) => (s === "closed" ? 99 : PIPELINE.indexOf(s));
  const data: DataRow[] = rows.map(({ order: o, inv, stage, tracker }) => ({
    id: o.id,
    search: `${o.order_label} ${o.business_name} ${o.business_location} ${o.contact_name} ${o.contact_email} ${o.contact_phone ?? ""}`,
    facets: { test: o.is_test ? "test" : "real", stage },
    // Progress sorts by stage, then oldest first within a stage.
    sort: { order: o.order_number, business: o.business_name, progress: stageIndex(stage) * 1e13 + new Date(o.created_at).getTime(), ordered: o.created_at },
    export: {
      order: o.order_label,
      business: o.business_name,
      progress: STAGES[stage].label,
      reviews: itemSummary(o.counts),
      next: STAGES[stage].label,
    },
    cells: {
      order: (
        <div className="min-w-0">
          <Link href={orderHref(o)} className="font-medium text-brand-link tabular-nums hover:underline">
            {o.order_label}
          </Link>
          <div className="mt-0.5 flex items-center gap-1.5 text-xs text-foreground-lighter">
            <DateTime value={o.created_at} />
            {o.is_test ? <TestBadge /> : null}
          </div>
        </div>
      ),
      business: (
        <div className="max-w-64 min-w-32 whitespace-normal sm:min-w-44">
          <Link href={orderHref(o)} className="line-clamp-2 font-medium text-foreground hover:text-brand-link hover:underline" title={o.business_name}>
            {o.business_name}
          </Link>
          <div className="truncate text-xs text-foreground-lighter">{[o.business_location, o.contact_name].filter(Boolean).join(" · ")}</div>
        </div>
      ),
      progress: <OrderTrackerView tracker={tracker} />,
      ordered: <DateTime value={o.created_at} />,
      reviews: <ReviewMixBar counts={o.counts} />,
      next: <NextAction stage={stage} href={orderHref(o)} counts={o.counts} unitPriceCents={o.unit_price_cents} invoices={inv} />,
    },
  }));
  return (
    <DataTable
      noun="orders"
      searchPlaceholder="Order, business, name, email or phone"
      columns={[
        { key: "order", header: "Order", sortable: true },
        { key: "business", header: "Business", sortable: true },
        { key: "progress", header: "Progress", sortable: true, hideBelow: "lg" },
        { key: "reviews", header: "Reviews", hideBelow: "md" },
        { key: "next", header: "Next", align: "right" },
        { key: "ordered", header: "Ordered", sortable: true, format: "date", hidden: true },
      ]}
      facets={
        rows.some((r) => r.order.is_test)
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
          : []
      }
      rows={data}
      defaultSort={filter === "active" ? { key: "progress", dir: "asc" } : { key: "ordered", dir: "desc" }}
      empty={
        <EmptyState
          icon={filter === "done" || filter === "closed" ? CircleCheckIcon : FolderOpenIcon}
          title={empty.title}
          description={empty.description}
        />
      }
    />
  );
}
