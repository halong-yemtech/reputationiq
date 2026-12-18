import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { QueryError } from "@/lib/data/queries";

/**
 * Read queries for the order flow: offer link → visit → order → approval →
 * report to Google → Google's decision → invoice → payment. They run with the
 * caller's session, so row-level security decides what is visible (orders,
 * visits and reports need orders.read; calls and notes businesses.read), and
 * every row is parsed.
 */

function check<T>(source: string, result: { data: T | null; error: { code?: string; message: string } | null }): T {
  if (result.error) throw new QueryError(source, result.error.code, result.error.message);
  return result.data as T;
}

const cents = z.coerce.number().int();

export const ORDER_STATUSES = ["received", "accepted", "completed", "declined", "cancelled"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
export const OPEN_ORDER_STATUSES = ["received", "accepted"] as const;

export const ORDER_STATUS_LABELS: Record<string, string> = {
  received: "New order",
  accepted: "In progress",
  completed: "Completed",
  declined: "Declined",
  cancelled: "Cancelled",
};

export const ITEM_STATUSES = ["pending", "approved", "declined", "reported", "removed", "stays_online"] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

export const ITEM_STATUS_LABELS: Record<ItemStatus, string> = {
  pending: "To check",
  approved: "Approved",
  declined: "Declined",
  reported: "Reported to Google",
  removed: "Removed",
  stays_online: "Stays online",
};

/* -------------------------------------------------------------------------- */
/* Orders                                                                      */
/* -------------------------------------------------------------------------- */

const billingSchema = z
  .object({
    name: z.string().optional(),
    line1: z.string().optional(),
    locality: z.string().optional(),
    state: z.string().optional(),
    postcode: z.string().optional(),
  })
  .loose();
export type Billing = z.infer<typeof billingSchema>;

export function formatBilling(b: Billing | null): string {
  if (!b) return "";
  return [b.name, b.line1, [b.locality, b.state, b.postcode].filter(Boolean).join(" ")].filter(Boolean).join(", ");
}

export const ORDER_COLUMNS =
  "id, order_number, order_label, business_id, status, contact_name, contact_email, contact_phone, billing, abn, authority_confirmed, terms_accepted_at, unit_price_cents, item_count, is_test, decision_reason, decided_at, completed_at, created_at, status_token, client_ip, client_user_agent";

const ORDER_ITEM_SUMMARY = "items:review_order_items(status, invoice_id)";
const BUSINESS_EMBED = "business:businesses(display_name, suburb, state, phone_e164)";

const orderBusinessSchema = z.object({
  display_name: z.string(),
  suburb: z.string().nullable(),
  state: z.string().nullable(),
  phone_e164: z.string().nullable(),
});

export const orderRowSchema = z.object({
  id: z.uuid(),
  order_number: z.number().int(),
  order_label: z.string(),
  business_id: z.uuid(),
  status: z.string(),
  contact_name: z.string(),
  contact_email: z.string(),
  contact_phone: z.string().nullable(),
  billing: billingSchema.nullable(),
  abn: z.string().nullable(),
  authority_confirmed: z.boolean(),
  terms_accepted_at: z.string().nullable(),
  unit_price_cents: cents,
  item_count: z.number().int(),
  is_test: z.boolean(),
  decision_reason: z.string().nullable(),
  decided_at: z.string().nullable(),
  completed_at: z.string().nullable(),
  created_at: z.string(),
  status_token: z.string(),
  client_ip: z.string().nullable(),
  client_user_agent: z.string().nullable(),
});

const orderListRowSchema = orderRowSchema.extend({
  business: orderBusinessSchema.nullable(),
  items: z.array(z.object({ status: z.enum(ITEM_STATUSES), invoice_id: z.uuid().nullable() })),
});

export interface ItemCounts {
  total: number;
  pending: number;
  approved: number;
  declined: number;
  reported: number;
  removed: number;
  stays_online: number;
  /** Removed reviews not yet on an invoice. */
  uninvoiced: number;
}

export function countItems(items: readonly { status: ItemStatus; invoice_id: string | null }[]): ItemCounts {
  const c: ItemCounts = { total: items.length, pending: 0, approved: 0, declined: 0, reported: 0, removed: 0, stays_online: 0, uninvoiced: 0 };
  for (const i of items) {
    c[i.status] += 1;
    if (i.status === "removed" && !i.invoice_id) c.uninvoiced += 1;
  }
  return c;
}

/** The next thing staff do for an order, worked out from its reviews. */
export type NextStep = "check_reviews" | "report" | "await_google" | "invoice" | "await_payment" | "none";

export const NEXT_STEP_LABELS: Record<NextStep, string> = {
  check_reviews: "Check the reviews",
  report: "Report to Google",
  await_google: "Waiting for Google",
  invoice: "Invoice removed reviews",
  await_payment: "Waiting for payment",
  none: "Nothing to do",
};

export function nextStep(status: string, c: ItemCounts, unpaidInvoices = 0): NextStep {
  if (status === "declined" || status === "cancelled") return "none";
  if (c.pending > 0) return "check_reviews";
  if (c.approved > 0) return "report";
  if (c.uninvoiced > 0) return "invoice";
  if (c.reported > 0) return "await_google";
  if (unpaidInvoices > 0) return "await_payment";
  return "none";
}

export type OrderListRow = z.infer<typeof orderRowSchema> & {
  business_name: string;
  business_location: string;
  business_phone: string | null;
  counts: ItemCounts;
};

function toListRow(r: z.infer<typeof orderListRowSchema>): OrderListRow {
  const { business, items, ...rest } = r;
  return {
    ...rest,
    business_name: business?.display_name ?? "Unknown business",
    business_location: [business?.suburb, business?.state].filter(Boolean).join(" "),
    business_phone: business?.phone_e164 ?? null,
    counts: countItems(items),
  };
}

export async function fetchOrders(
  client: SupabaseClient,
  orgId: string,
  opts: { statuses?: readonly string[]; businessId?: string; since?: string; limit?: number } = {},
): Promise<OrderListRow[]> {
  let q = client
    .from("review_orders")
    .select(`${ORDER_COLUMNS}, ${BUSINESS_EMBED}, ${ORDER_ITEM_SUMMARY}`)
    .eq("organisation_id", orgId)
    .order("created_at", { ascending: false })
    .limit(opts.limit ?? 500);
  if (opts.statuses && opts.statuses.length > 0) q = q.in("status", [...opts.statuses]);
  if (opts.businessId) q = q.eq("business_id", opts.businessId);
  if (opts.since) q = q.gte("created_at", opts.since);
  return z.array(orderListRowSchema).parse(check("review_orders", await q)).map(toListRow);
}

export const ORDER_ITEM_COLUMNS =
  "id, order_id, review_id, provider_review_id, rating, published_at, author_label, assessment_id, flagged, status, policy_key, decision_reason, decided_at, report_id, reported_at, outcome_basis, outcome_note, outcome_at, invoice_id";

export const orderItemSchema = z.object({
  id: z.uuid(),
  order_id: z.uuid(),
  review_id: z.uuid().nullable(),
  provider_review_id: z.string(),
  rating: z.number().int(),
  published_at: z.string(),
  author_label: z.string().nullable(),
  assessment_id: z.uuid().nullable(),
  flagged: z.boolean(),
  status: z.enum(ITEM_STATUSES),
  policy_key: z.string().nullable(),
  decision_reason: z.string().nullable(),
  decided_at: z.string().nullable(),
  report_id: z.uuid().nullable(),
  reported_at: z.string().nullable(),
  outcome_basis: z.string().nullable(),
  outcome_note: z.string().nullable(),
  outcome_at: z.string().nullable(),
  invoice_id: z.uuid().nullable(),
  /** The review while it is retained (reviews.read); never copied onto the order. */
  review: z
    .object({
      review_text: z.string().nullable(),
      last_observation: z.string(),
      last_observed_at: z.string(),
      assessment: z
        .object({
          classification: z.string(),
          eligibility: z.string(),
          verified_classification: z.string().nullable(),
          verification_status: z.string(),
        })
        .nullable()
        .optional(),
    })
    .nullable(),
});
export type OrderItem = z.infer<typeof orderItemSchema>;

export const GOOGLE_REPORT_COLUMNS = "id, order_id, part, channel, google_reference, note, reported_by, reported_at";
export const googleReportSchema = z.object({
  id: z.uuid(),
  order_id: z.uuid(),
  part: z.number().int(),
  channel: z.string(),
  google_reference: z.string().nullable(),
  note: z.string().nullable(),
  reported_by: z.uuid().nullable(),
  reported_at: z.string(),
});
export type GoogleReport = z.infer<typeof googleReportSchema>;

export const ORDER_INVOICE_COLUMNS = "id, number_label, status, issue_date, due_date, total_cents, paid_cents, payment_reference, order_id";
export const orderInvoiceSchema = z.object({
  id: z.uuid(),
  number_label: z.string().nullable(),
  status: z.string(),
  issue_date: z.string().nullable(),
  due_date: z.string().nullable(),
  total_cents: cents,
  paid_cents: cents,
  payment_reference: z.string().nullable(),
  order_id: z.uuid().nullable(),
});
export type OrderInvoice = z.infer<typeof orderInvoiceSchema>;

export const ORDER_DOCUMENT_COLUMNS = "id, order_id, kind, file_name, byte_size, sha256, created_via, created_by, created_at";
export const orderDocumentSchema = z.object({
  id: z.uuid(),
  order_id: z.uuid(),
  kind: z.literal("authorisation"),
  file_name: z.string(),
  byte_size: z.number().int(),
  sha256: z.string(),
  created_via: z.enum(["order", "staff"]),
  created_by: z.uuid().nullable(),
  created_at: z.string(),
});
export type OrderDocument = z.infer<typeof orderDocumentSchema>;

export interface OrderFile {
  order: z.infer<typeof orderRowSchema>;
  items: OrderItem[];
  reports: GoogleReport[];
  invoices: OrderInvoice[];
  /** Documents made for the order (the letter of authorisation), without their bytes. */
  documents: OrderDocument[];
  counts: ItemCounts;
}

/**
 * One order with its reviews, reports to Google and invoices. Review text and
 * assessments come only for members who may read reviews; invoices only for
 * members who may read them.
 */
export async function fetchOrderFile(
  client: SupabaseClient,
  orderId: string,
  opts: { reviews: boolean; invoices: boolean },
): Promise<OrderFile | null> {
  const order = check("review_orders", await client.from("review_orders").select(ORDER_COLUMNS).eq("id", orderId).maybeSingle());
  if (!order) return null;
  const reviewEmbed = opts.reviews
    ? ", review:review_cache(review_text, last_observation, last_observed_at, assessment:review_assessments!review_cache_current_assessment_fk(classification, eligibility, verified_classification, verification_status))"
    : "";
  const [items, reports, invoices, documents] = await Promise.all([
    client.from("review_order_items").select(`${ORDER_ITEM_COLUMNS}${reviewEmbed}`).eq("order_id", orderId).order("published_at", { ascending: false }),
    client.from("google_reports").select(GOOGLE_REPORT_COLUMNS).eq("order_id", orderId).order("part"),
    opts.invoices
      ? client.from("invoices").select(ORDER_INVOICE_COLUMNS).eq("order_id", orderId).order("created_at")
      : Promise.resolve({ data: [], error: null }),
    client.from("order_documents").select(ORDER_DOCUMENT_COLUMNS).eq("order_id", orderId).order("created_at"),
  ]);
  const parsedItems = z
    .array(orderItemSchema.extend({ review: orderItemSchema.shape.review.optional() }))
    .parse(check("review_order_items", items))
    .map((i) => ({ ...i, review: i.review ?? null }));
  return {
    order: orderRowSchema.parse(order),
    items: parsedItems,
    reports: z.array(googleReportSchema).parse(check("google_reports", reports)),
    invoices: z.array(orderInvoiceSchema).parse(check("invoices", invoices)),
    documents: z.array(orderDocumentSchema).parse(check("order_documents", documents)),
    counts: countItems(parsedItems),
  };
}

/** Reported reviews still waiting for Google's decision, oldest report first (the Cases "Reported" view). */
export async function fetchReportedItems(client: SupabaseClient, orgId: string, limit = 500) {
  const rows = check(
    "review_order_items",
    await client
      .from("review_order_items")
      .select("id, order_id, rating, published_at, author_label, reported_at, policy_key, report:google_reports(part, channel, google_reference)")
      .eq("organisation_id", orgId)
      .eq("status", "reported")
      .order("reported_at", { ascending: true })
      .limit(limit),
  );
  return z
    .array(
      z.object({
        id: z.uuid(),
        order_id: z.uuid(),
        rating: z.number().int(),
        published_at: z.string(),
        author_label: z.string().nullable(),
        reported_at: z.string().nullable(),
        policy_key: z.string().nullable(),
        report: z.object({ part: z.number().int(), channel: z.string(), google_reference: z.string().nullable() }).nullable(),
      }),
    )
    .parse(rows);
}

/* -------------------------------------------------------------------------- */
/* Visits to the personal order page                                           */
/* -------------------------------------------------------------------------- */

export const VISIT_STAGES = ["viewed", "selected", "details", "ordered"] as const;
export type VisitStage = (typeof VISIT_STAGES)[number];
export const VISIT_STAGE_LABELS: Record<VisitStage, string> = {
  viewed: "Only viewed",
  selected: "Reviews selected, no details",
  details: "Details entered",
  ordered: "Ordered",
};
export const VISIT_SOURCE_LABELS: Record<string, string> = { email: "Offer email", check: "Free check", direct: "Direct link" };

export const VISIT_COLUMNS = "id, business_id, source, stage, selected_count, view_count, order_id, is_test, first_seen_at, last_seen_at";
export const visitRowSchema = z.object({
  id: z.uuid(),
  business_id: z.uuid(),
  source: z.string(),
  stage: z.enum(VISIT_STAGES),
  selected_count: z.number().int(),
  view_count: z.number().int(),
  order_id: z.uuid().nullable(),
  is_test: z.boolean(),
  first_seen_at: z.string(),
  last_seen_at: z.string(),
});
export type VisitRow = z.infer<typeof visitRowSchema>;

export async function fetchVisits(
  client: SupabaseClient,
  orgId: string,
  opts: { businessId?: string; since?: string; limit?: number } = {},
): Promise<(VisitRow & { business_name: string; business_location: string; business_phone: string | null })[]> {
  let q = client
    .from("order_page_visits")
    .select(`${VISIT_COLUMNS}, ${BUSINESS_EMBED}`)
    .eq("organisation_id", orgId)
    .order("last_seen_at", { ascending: false })
    .limit(opts.limit ?? 1000);
  if (opts.businessId) q = q.eq("business_id", opts.businessId);
  if (opts.since) q = q.gte("last_seen_at", opts.since);
  return z
    .array(visitRowSchema.extend({ business: orderBusinessSchema.nullable() }))
    .parse(check("order_page_visits", await q))
    .map(({ business, ...v }) => ({
      ...v,
      business_name: business?.display_name ?? "Unknown business",
      business_location: [business?.suburb, business?.state].filter(Boolean).join(" "),
      business_phone: business?.phone_e164 ?? null,
    }));
}

/* -------------------------------------------------------------------------- */
/* Calls and notes                                                             */
/* -------------------------------------------------------------------------- */

export const LEAD_CALL_COLUMNS = "id, business_id, outcome, note, callback_at, called_by, called_at";
export const leadCallRowSchema = z.object({
  id: z.uuid(),
  business_id: z.uuid(),
  outcome: z.enum(["reached", "no_answer", "callback", "not_interested", "wrong_number"]),
  note: z.string().nullable(),
  callback_at: z.string().nullable(),
  called_by: z.uuid().nullable(),
  called_at: z.string(),
});
export type LeadCallRow = z.infer<typeof leadCallRowSchema>;

export async function fetchLeadCalls(
  client: SupabaseClient,
  orgId: string,
  opts: { businessId?: string; businessIds?: readonly string[]; since?: string; limit?: number } = {},
): Promise<LeadCallRow[]> {
  let q = client
    .from("lead_calls")
    .select(LEAD_CALL_COLUMNS)
    .eq("organisation_id", orgId)
    .order("called_at", { ascending: false })
    .limit(opts.limit ?? 2000);
  if (opts.businessId) q = q.eq("business_id", opts.businessId);
  if (opts.businessIds) q = q.in("business_id", [...opts.businessIds]);
  if (opts.since) q = q.gte("called_at", opts.since);
  return z.array(leadCallRowSchema).parse(check("lead_calls", await q));
}

export const BUSINESS_NOTE_COLUMNS = "id, business_id, body, created_by, created_at";
export const businessNoteRowSchema = z.object({
  id: z.uuid(),
  business_id: z.uuid(),
  body: z.string(),
  created_by: z.uuid().nullable(),
  created_at: z.string(),
});
export type BusinessNoteRow = z.infer<typeof businessNoteRowSchema>;

export async function fetchBusinessNotes(client: SupabaseClient, businessId: string): Promise<BusinessNoteRow[]> {
  return z
    .array(businessNoteRowSchema)
    .parse(
      check(
        "business_notes",
        await client.from("business_notes").select(BUSINESS_NOTE_COLUMNS).eq("business_id", businessId).order("created_at", { ascending: false }).limit(200),
      ),
    );
}

/* -------------------------------------------------------------------------- */
/* Emails about a business (offers, order and invoice emails)                  */
/* -------------------------------------------------------------------------- */

export const BUSINESS_EMAIL_COLUMNS = "id, kind, status, to_address, subject, campaign_id, order_id, invoice_id, sent_at, delivered_at, bounced_at, created_at";
export const businessEmailSchema = z.object({
  id: z.uuid(),
  kind: z.string(),
  status: z.string(),
  to_address: z.string(),
  subject: z.string().nullable(),
  campaign_id: z.uuid().nullable(),
  order_id: z.uuid().nullable(),
  invoice_id: z.uuid().nullable(),
  sent_at: z.string().nullable(),
  delivered_at: z.string().nullable(),
  bounced_at: z.string().nullable(),
  created_at: z.string(),
});
export type BusinessEmail = z.infer<typeof businessEmailSchema>;

export async function fetchBusinessEmails(client: SupabaseClient, businessId: string, limit = 100): Promise<BusinessEmail[]> {
  return z
    .array(businessEmailSchema)
    .parse(
      check(
        "email_messages",
        await client.from("email_messages").select(BUSINESS_EMAIL_COLUMNS).eq("business_id", businessId).order("created_at", { ascending: false }).limit(limit),
      ),
    );
}

/** Offer emails (campaign messages) with their business, newest first: the Sales "Offers" list. */
export async function fetchOfferEmails(client: SupabaseClient, orgId: string, opts: { since?: string; limit?: number } = {}) {
  let q = client
    .from("email_messages")
    .select(`id, business_id, campaign_id, step_number, status, to_address, sent_at, delivered_at, bounced_at, created_at, is_test, ${BUSINESS_EMBED}`)
    .eq("organisation_id", orgId)
    .eq("kind", "campaign")
    .order("created_at", { ascending: false })
    .limit(opts.limit ?? 2000);
  if (opts.since) q = q.gte("created_at", opts.since);
  return z
    .array(
      z.object({
        id: z.uuid(),
        business_id: z.uuid().nullable(),
        campaign_id: z.uuid().nullable(),
        step_number: z.number().int().nullable(),
        status: z.string(),
        to_address: z.string(),
        sent_at: z.string().nullable(),
        delivered_at: z.string().nullable(),
        bounced_at: z.string().nullable(),
        created_at: z.string(),
        is_test: z.boolean(),
        business: orderBusinessSchema.nullable(),
      }),
    )
    .parse(check("email_messages", await q))
    .map(({ business, ...m }) => ({
      ...m,
      business_name: business?.display_name ?? "Unknown business",
      business_location: [business?.suburb, business?.state].filter(Boolean).join(" "),
    }));
}

/* -------------------------------------------------------------------------- */
/* Invoices for follow-up and collection                                       */
/* -------------------------------------------------------------------------- */

/** Unpaid issued invoices with the order's contact (for follow-up calls and the collection export). */
export async function fetchUnpaidInvoices(client: SupabaseClient, orgId: string) {
  const rows = check(
    "invoices",
    await client
      .from("invoices")
      .select(
        `id, number_label, status, business_id, order_id, issue_date, due_date, total_cents, paid_cents, payment_reference, customer, reminders_paused, ${BUSINESS_EMBED}, order:review_orders(order_label, contact_name, contact_email, contact_phone, billing, abn), reminders:invoice_reminders(kind, status, created_at)`,
      )
      .eq("organisation_id", orgId)
      .in("status", ["issued", "sent", "partially_paid", "overdue"])
      .order("due_date", { ascending: true })
      .limit(1000),
  );
  return z
    .array(
      z.object({
        id: z.uuid(),
        number_label: z.string().nullable(),
        status: z.string(),
        business_id: z.uuid(),
        order_id: z.uuid().nullable(),
        issue_date: z.string().nullable(),
        due_date: z.string().nullable(),
        total_cents: cents,
        paid_cents: cents,
        payment_reference: z.string().nullable(),
        customer: z.record(z.string(), z.unknown()),
        reminders_paused: z.boolean(),
        business: orderBusinessSchema.nullable(),
        order: z
          .object({
            order_label: z.string(),
            contact_name: z.string(),
            contact_email: z.string(),
            contact_phone: z.string().nullable(),
            billing: billingSchema.nullable(),
            abn: z.string().nullable(),
          })
          .nullable(),
        reminders: z.array(z.object({ kind: z.string(), status: z.string(), created_at: z.string() })),
      }),
    )
    .parse(rows)
    .map(({ business, ...i }) => ({
      ...i,
      business_name: business?.display_name ?? "Unknown business",
      business_phone: business?.phone_e164 ?? null,
    }));
}
export type UnpaidInvoice = Awaited<ReturnType<typeof fetchUnpaidInvoices>>[number];

/** The furthest reminder sent for an invoice: before_due < overdue_1 (past-due notice) < overdue_2 (final). */
export const REMINDER_LABELS: Record<string, string> = {
  before_due: "Reminder",
  overdue_1: "Past-due notice",
  overdue_2: "Final notice",
};
export function lastReminder(reminders: readonly { kind: string; status: string }[]): string | null {
  const order = ["before_due", "overdue_1", "overdue_2"];
  let best = -1;
  for (const r of reminders) if (r.status === "sent") best = Math.max(best, order.indexOf(r.kind));
  return best >= 0 ? order[best]! : null;
}

/* -------------------------------------------------------------------------- */
/* Sales figures                                                               */
/* -------------------------------------------------------------------------- */

const count = z.coerce.number().int();
export const salesBucketSchema = z.object({
  start: z.string(),
  end: z.string(),
  link_clicks: count,
  orders: count,
  reviews_ordered: count,
  order_value_cents: cents,
  removed: count,
  removed_value_cents: cents,
  offers: count,
  emails_sent: count,
  charged_cents: cents,
  paid_cents: cents,
});
export type SalesBucket = z.infer<typeof salesBucketSchema>;
export type SalesBucketSize = "day" | "week" | "month";

/** Sales figures per day, week or month (dates in the company's time zone, inclusive). */
export async function fetchSalesStats(
  client: SupabaseClient,
  orgId: string,
  from: string,
  to: string,
  bucket: SalesBucketSize,
): Promise<SalesBucket[]> {
  const data = check(
    "get_sales_stats",
    await client.rpc("get_sales_stats", { p_organisation_id: orgId, p_from: from, p_to: to, p_bucket: bucket }),
  );
  return z.array(salesBucketSchema).parse(data);
}

export function sumBuckets(rows: readonly SalesBucket[]): Omit<SalesBucket, "start" | "end"> {
  const total = {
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
  };
  for (const r of rows) for (const k of Object.keys(total) as (keyof typeof total)[]) total[k] += r[k];
  return total;
}

/** Calendar date (YYYY-MM-DD) in a time zone. */
export function dateInZone(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/* -------------------------------------------------------------------------- */
/* New-order signal: the sidebar's red count and the toast for a new order.    */
/* -------------------------------------------------------------------------- */

/** Orders waiting for a person to check their reviews (status `received`). */
export async function fetchNewOrderCount(client: SupabaseClient, orgId: string): Promise<number> {
  const r = await client
    .from("review_orders")
    .select("id", { count: "exact", head: true })
    .eq("organisation_id", orgId)
    .eq("status", "received");
  if (r.error) throw new QueryError("review_orders", r.error.code, r.error.message);
  return r.count ?? 0;
}

export const orderSignalSchema = z.object({
  id: z.uuid(),
  order_label: z.string(),
  business_id: z.uuid(),
  item_count: z.number().int(),
  is_test: z.boolean(),
  business: z.object({ display_name: z.string() }).nullable(),
});
export type OrderSignalRow = z.infer<typeof orderSignalSchema>;

/** The few facts a new-order toast shows, read through RLS. */
export async function fetchOrderSignal(client: SupabaseClient, orgId: string, orderId: string): Promise<OrderSignalRow | null> {
  const r = await client
    .from("review_orders")
    .select("id, order_label, business_id, item_count, is_test, business:businesses(display_name)")
    .eq("organisation_id", orgId)
    .eq("id", orderId)
    .maybeSingle();
  if (r.error) throw new QueryError("review_orders", r.error.code, r.error.message);
  return r.data ? orderSignalSchema.parse(r.data) : null;
}

/* -------------------------------------------------------------------------- */
/* Our company on documents                                                    */
/* -------------------------------------------------------------------------- */

const companyFields = {
  brand_name: z.string().nullable(),
  legal_name: z.string().nullable(),
  abn: z.string().nullable(),
  address: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  website: z.string().nullable(),
};
export const companyProfileSchema = z.object({
  /** What an owner set (company.profile). */
  profile: z.object(companyFields),
  /** What an empty brand, legal name or ABN falls back to: the organisation's own. */
  fallback: z.object({ brand_name: z.string(), legal_name: z.string().nullable(), abn: z.string().nullable() }),
  is_owner: z.boolean(),
  timezone: z.string(),
});
export type CompanyProfile = z.infer<typeof companyProfileSchema>;

export async function fetchCompanyProfile(client: SupabaseClient, orgId: string): Promise<CompanyProfile> {
  return companyProfileSchema.parse(check("get_company_profile", await client.rpc("get_company_profile", { p_organisation_id: orgId })));
}
