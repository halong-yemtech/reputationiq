import {
  BadgeDollarSignIcon,
  CalculatorIcon,
  CircleCheckBigIcon,
  HandCoinsIcon,
  LandmarkIcon,
  MailIcon,
  MousePointerClickIcon,
  ReceiptTextIcon,
  SendIcon,
  ShoppingCartIcon,
  StarIcon,
  TrophyIcon,
  type LucideIcon,
} from "lucide-react";
import { StatCard, StatCardGrid, type StatTone, toneWhen } from "@/components/common/stat-card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { SalesBucket } from "@/lib/data/orders";
import { averageOrderCents, relativeChange } from "@/lib/data/today";
import { formatAudCents } from "@/lib/money";

/**
 * The sales figures shown on Today and Analytics, from public.get_sales_stats:
 * money in integer cents, counts as integers. One definition per figure so
 * both pages read the same.
 */

type Figures = Omit<SalesBucket, "start" | "end">;

export type MetricKey =
  | "order_value"
  | "orders"
  | "avg_order"
  | "reviews_ordered"
  | "link_clicks"
  | "removed"
  | "removed_value"
  | "offers"
  | "emails_sent"
  | "charged"
  | "paid"
  | "removed_unpaid";

export interface Metric {
  key: MetricKey;
  label: string;
  format: "count" | "aud_cents";
  icon: LucideIcon;
  tone: StatTone;
  /** What the figure counts, in a few words. */
  hint: string;
  value: (f: Figures) => number | null;
}

export const METRICS: Record<MetricKey, Metric> = {
  order_value: {
    key: "order_value",
    label: "Order value",
    format: "aud_cents",
    icon: BadgeDollarSignIcon,
    tone: "brand",
    hint: "Reviews ordered × price, if all were removed",
    value: (f) => f.order_value_cents,
  },
  orders: { key: "orders", label: "Orders", format: "count", icon: ShoppingCartIcon, tone: "brand", hint: "Orders placed (not cancelled)", value: (f) => f.orders },
  avg_order: {
    key: "avg_order",
    label: "Average order",
    format: "aud_cents",
    icon: CalculatorIcon,
    tone: "default",
    hint: "Order value per order",
    value: (f) => averageOrderCents(f),
  },
  reviews_ordered: {
    key: "reviews_ordered",
    label: "Reviews ordered",
    format: "count",
    icon: StarIcon,
    tone: "rating",
    hint: "Reviews selected in orders",
    value: (f) => f.reviews_ordered,
  },
  link_clicks: {
    key: "link_clicks",
    label: "Order links opened",
    format: "count",
    icon: MousePointerClickIcon,
    tone: "info",
    hint: "New visits to an order page",
    value: (f) => f.link_clicks,
  },
  removed: {
    key: "removed",
    label: "Reviews removed",
    format: "count",
    icon: CircleCheckBigIcon,
    tone: "info",
    hint: "Google's removals recorded",
    value: (f) => f.removed,
  },
  removed_value: {
    key: "removed_value",
    label: "Removed value",
    format: "aud_cents",
    icon: TrophyIcon,
    tone: "info",
    hint: "Removed reviews × price",
    value: (f) => f.removed_value_cents,
  },
  offers: { key: "offers", label: "Offers sent", format: "count", icon: SendIcon, tone: "default", hint: "Businesses sent their first offer", value: (f) => f.offers },
  emails_sent: {
    key: "emails_sent",
    label: "Emails sent",
    format: "count",
    icon: MailIcon,
    tone: "default",
    hint: "Campaign emails, follow-ups included",
    value: (f) => f.emails_sent,
  },
  charged: {
    key: "charged",
    label: "Charged",
    format: "aud_cents",
    icon: ReceiptTextIcon,
    tone: "default",
    hint: "Invoices issued",
    value: (f) => f.charged_cents,
  },
  paid: { key: "paid", label: "Paid", format: "aud_cents", icon: LandmarkIcon, tone: "info", hint: "Payments matched from bank statements", value: (f) => f.paid_cents },
  removed_unpaid: {
    key: "removed_unpaid",
    label: "Unpaid removals (estimate)",
    format: "aud_cents",
    icon: HandCoinsIcon,
    tone: "warning",
    hint: "Removed value less payments in the period; an estimate, not a balance",
    value: (f) => Math.max(f.removed_value_cents - f.paid_cents, 0),
  },
};

export function formatMetric(metric: Metric, value: number | null): string {
  if (value === null) return "—";
  return metric.format === "aud_cents" ? formatAudCents(value) : value.toLocaleString("en-AU");
}

/**
 * Stat cards for a period, each compared with an earlier one when given
 * (`compareLabel` reads after "vs", e.g. "last Tuesday").
 */
export function SalesStatCards({
  metrics,
  figures,
  compare,
  compareLabel,
}: {
  metrics: readonly MetricKey[];
  figures: Figures;
  compare?: Figures;
  compareLabel?: string;
}) {
  return (
    <StatCardGrid>
      {metrics.map((key) => {
        const m = METRICS[key];
        const now = m.value(figures);
        const before = compare ? m.value(compare) : null;
        const change = compare && now !== null && before !== null && before > 0 ? { value: relativeChange(now, before), label: compareLabel } : undefined;
        const hint = compare ? `${compareLabel ? `${compareLabel[0]!.toUpperCase()}${compareLabel.slice(1)}` : "Before"}: ${formatMetric(m, before)}` : m.hint;
        return <StatCard key={key} label={m.label} value={formatMetric(m, now)} icon={m.icon} tone={toneWhen(m.tone, now)} change={change} hint={hint} />;
      })}
    </StatCardGrid>
  );
}

/** Figures side by side for a few periods (rows are figures, columns periods). */
export function PeriodComparisonTable({
  metrics,
  periods,
}: {
  metrics: readonly MetricKey[];
  periods: readonly { label: string; figures: Figures }[];
}) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Figure</TableHead>
          {periods.map((p) => (
            <TableHead key={p.label} className="text-right">
              {p.label}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {metrics.map((key) => {
          const m = METRICS[key];
          return (
            <TableRow key={key}>
              <TableCell className="font-medium text-foreground">{m.label}</TableCell>
              {periods.map((p) => (
                <TableCell key={p.label} className="text-right tabular-nums">
                  {formatMetric(m, m.value(p.figures))}
                </TableCell>
              ))}
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
