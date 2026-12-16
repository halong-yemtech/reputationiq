import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
  addDays,
  dateInZone,
  lastReminder,
  type LeadCallRow,
  type OrderListRow,
  type SalesBucket,
  type SalesBucketSize,
  type UnpaidInvoice,
  type VisitRow,
} from "@/lib/data/orders";
import { QueryError } from "@/lib/data/queries";

/**
 * Helpers for the Today and Analytics pages: the company's time zone, the
 * periods the sales figures cover, and the day's to-do counts worked out from
 * rows the member may read.
 */

export const DEFAULT_TIME_ZONE = "Australia/Sydney";

/** The company's time zone (members may read their own organisation). Falls back to Sydney. */
export async function fetchOrgTimeZone(client: SupabaseClient, orgId: string): Promise<string> {
  const { data, error } = await client.from("organisations").select("timezone").eq("id", orgId).maybeSingle();
  if (error) throw new QueryError("organisations", error.code, error.message);
  const parsed = z.object({ timezone: z.string() }).nullable().safeParse(data);
  const tz = parsed.success ? parsed.data?.timezone : undefined;
  if (!tz) return DEFAULT_TIME_ZONE;
  try {
    new Intl.DateTimeFormat("en-AU", { timeZone: tz });
    return tz;
  } catch {
    return DEFAULT_TIME_ZONE;
  }
}

/** First day of the month `offset` months from the month of `isoDate` (YYYY-MM-DD). */
export function monthStart(isoDate: string, offset = 0): string {
  const [y, m] = isoDate.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + offset, 1));
  return d.toISOString().slice(0, 10);
}

/** Monday of the week of `isoDate` (weeks start on Monday, as in the database's date_trunc). */
export function weekStart(isoDate: string): string {
  const dow = new Date(`${isoDate}T00:00:00Z`).getUTCDay();
  return addDays(isoDate, -((dow + 6) % 7));
}

/** The history each Analytics view shows, ending today: 30 days, 12 weeks or 12 months (the last one so far). */
export function historyRange(by: SalesBucketSize, today: string): { from: string; to: string } {
  if (by === "day") return { from: addDays(today, -29), to: today };
  if (by === "week") return { from: addDays(weekStart(today), -7 * 11), to: today };
  return { from: monthStart(today, -11), to: today };
}

/** The same length of history just before historyRange(), for comparison. */
export function previousRange(by: SalesBucketSize, today: string): { from: string; to: string } {
  const current = historyRange(by, today);
  const to = addDays(current.from, -1);
  if (by === "day") return { from: addDays(current.from, -30), to };
  if (by === "week") return { from: addDays(current.from, -7 * 12), to };
  return { from: monthStart(today, -23), to };
}

/** Bucket labels in plain words: "Tue 16 Dec", "Week of 15 Dec", "December 2026". */
export function bucketLabel(by: SalesBucketSize, start: string): string {
  const d = new Date(`${start}T00:00:00Z`);
  if (by === "day") return d.toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  if (by === "week") return `Week of ${d.toLocaleDateString("en-AU", { day: "numeric", month: "short", timeZone: "UTC" })}`;
  return d.toLocaleDateString("en-AU", { month: "long", year: "numeric", timeZone: "UTC" });
}

export function weekdayName(isoDate: string): string {
  return new Date(`${isoDate}T00:00:00Z`).toLocaleDateString("en-AU", { weekday: "long", timeZone: "UTC" });
}

/** The bucket that starts on a date, or an all-zero one (a day with nothing in it). */
export function bucketOn(rows: readonly SalesBucket[], start: string): SalesBucket {
  return (
    rows.find((r) => r.start === start) ?? {
      start,
      end: start,
      link_clicks: 0,
      orders: 0,
      reviews_ordered: 0,
      order_value_cents: 0,
      removed: 0,
      removed_value_cents: 0,
      offers: 0,
      emails_sent: 0,
      charged_cents: 0,
      paid_cents: 0,
    }
  );
}

/** Average order value in whole cents, or null with no orders. */
export function averageOrderCents(b: Pick<SalesBucket, "orders" | "order_value_cents">): number | null {
  return b.orders > 0 ? Math.round(b.order_value_cents / b.orders) : null;
}

/** Relative change, or null when there is nothing to compare with. */
export function relativeChange(now: number, before: number): number | null {
  return before > 0 ? (now - before) / before : null;
}

/* -------------------------------------------------------------------------- */
/* To do                                                                       */
/* -------------------------------------------------------------------------- */

export interface TodoCounts {
  /** Open orders with reviews still to approve or decline, and how many reviews. */
  toCheck: { orders: number; reviews: number };
  /** Approved reviews of accepted orders not yet reported to Google. */
  toReport: { orders: number; reviews: number };
  /** Reviews reported to Google and waiting for its decision. */
  awaitingGoogle: { orders: number; reviews: number };
  /** Removed reviews not yet on an invoice. */
  toInvoice: { orders: number; reviews: number };
}

export function orderTodo(orders: readonly OrderListRow[]): TodoCounts {
  const t: TodoCounts = {
    toCheck: { orders: 0, reviews: 0 },
    toReport: { orders: 0, reviews: 0 },
    awaitingGoogle: { orders: 0, reviews: 0 },
    toInvoice: { orders: 0, reviews: 0 },
  };
  const add = (slot: { orders: number; reviews: number }, n: number) => {
    if (n > 0) {
      slot.orders += 1;
      slot.reviews += n;
    }
  };
  for (const o of orders) {
    if (o.status !== "received" && o.status !== "accepted") continue;
    add(t.toCheck, o.counts.pending);
    if (o.status === "accepted") add(t.toReport, o.counts.approved);
    add(t.awaitingGoogle, o.counts.reported);
    add(t.toInvoice, o.counts.uninvoiced);
  }
  return t;
}

/** Issued invoices past their due date (the overdue run marks them; a due date before today counts too). */
export function overdueInvoices(invoices: readonly UnpaidInvoice[], today: string) {
  const rows = invoices.filter((i) => i.status === "overdue" || (i.due_date !== null && i.due_date < today));
  return {
    count: rows.length,
    owingCents: rows.reduce((s, i) => s + Math.max(i.total_cents - i.paid_cents, 0), 0),
    finalNotices: rows.filter((i) => lastReminder(i.reminders) === "overdue_2").length,
  };
}

/** The latest call per business. */
export function latestCalls(calls: readonly LeadCallRow[]): Map<string, LeadCallRow> {
  const latest = new Map<string, LeadCallRow>();
  for (const c of calls) {
    const seen = latest.get(c.business_id);
    if (!seen || c.called_at > seen.called_at) latest.set(c.business_id, c);
  }
  return latest;
}

/** Businesses whose latest call asked for a callback due today or earlier (in the company's time zone). */
export function callbacksDue(calls: readonly LeadCallRow[], today: string, timeZone: string): number {
  let n = 0;
  for (const c of latestCalls(calls).values()) {
    if (c.outcome === "callback" && c.callback_at && dateInZone(new Date(c.callback_at), timeZone) <= today) n += 1;
  }
  return n;
}

/**
 * Businesses that opened their order page without ordering, and have not been
 * called since their last visit: the people to call.
 */
export function peopleToCall(visits: readonly VisitRow[], calls: readonly LeadCallRow[]): number {
  const lastVisit = new Map<string, string>();
  const ordered = new Map<string, string>();
  for (const v of visits) {
    if (v.stage === "ordered") {
      if ((ordered.get(v.business_id) ?? "") < v.last_seen_at) ordered.set(v.business_id, v.last_seen_at);
    } else if ((lastVisit.get(v.business_id) ?? "") < v.last_seen_at) {
      lastVisit.set(v.business_id, v.last_seen_at);
    }
  }
  const latest = latestCalls(calls);
  let n = 0;
  for (const [business, seen] of lastVisit) {
    if ((ordered.get(business) ?? "") >= seen) continue;
    const call = latest.get(business);
    if (call && call.called_at >= seen) continue;
    n += 1;
  }
  return n;
}
