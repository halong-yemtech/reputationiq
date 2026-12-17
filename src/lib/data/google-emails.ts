import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { isMissingSchema, QueryError } from "@/lib/data/queries";
import { GOOGLE_EMAIL_KINDS, GOOGLE_EMAIL_STATUSES, GOOGLE_MATCH_METHODS } from "@/lib/google/report-email";

/**
 * Read queries for Google's emails about review reports (owner decisions of
 * 2026-12-17): the list (Orders › Google emails, and one order's emails in the
 * customer file), one email's text, the organisation's Google inbound address
 * and the live signal. They run with the caller's session, so the database
 * decides what is visible (orders.read; the settings need email.settings), and
 * every row is parsed. Before the migration is applied they report "not
 * available" instead of failing the page.
 */

function check<T>(source: string, result: { data: T | null; error: { code?: string; message: string } | null }): T {
  if (result.error) throw new QueryError(source, result.error.code, result.error.message);
  return result.data as T;
}

const count = z.coerce.number().int();

export const googleEmailHintsSchema = z.object({
  business_name: z.string().nullable().optional(),
  reviewer_name: z.string().nullable().optional(),
  review_text: z.string().nullable().optional(),
});

export const googleEmailRowSchema = z.object({
  id: z.uuid(),
  received_at: z.string(),
  from_address: z.string(),
  google_sender: z.boolean(),
  subject: z.string().nullable(),
  snippet: z.string(),
  kind: z.enum(GOOGLE_EMAIL_KINDS),
  references: z.array(z.string()),
  hints: googleEmailHintsSchema,
  reasons: z.array(z.string()),
  match_method: z.enum(GOOGLE_MATCH_METHODS).nullable(),
  match_note: z.string().nullable(),
  status: z.enum(GOOGLE_EMAIL_STATUSES),
  decided_by: z.uuid().nullable(),
  decided_at: z.string().nullable(),
  decision_note: z.string().nullable(),
  confirmed_outcome: z.enum(["removed", "stays_online"]).nullable(),
  confirmed_item_ids: z.array(z.uuid()),
  is_test: z.boolean(),
  order: z
    .object({
      id: z.uuid(),
      order_label: z.string(),
      business_id: z.uuid(),
      business_name: z.string().nullable(),
      status: z.string(),
    })
    .nullable(),
  report: z
    .object({
      id: z.uuid(),
      part: z.number().int(),
      channel: z.string(),
      google_reference: z.string().nullable(),
    })
    .nullable(),
});
export type GoogleEmailRow = z.infer<typeof googleEmailRowSchema>;

export const googleReportedItemSchema = z.object({
  id: z.uuid(),
  order_id: z.uuid(),
  report_id: z.uuid().nullable(),
  rating: z.number().int(),
  published_at: z.string(),
  author_label: z.string().nullable(),
});
export type GoogleReportedItem = z.infer<typeof googleReportedItemSchema>;

export const googleOpenReportSchema = z.object({
  id: z.uuid(),
  order_id: z.uuid(),
  order_label: z.string(),
  business_name: z.string().nullable(),
  part: z.number().int(),
  channel: z.string(),
  google_reference: z.string().nullable(),
  reported_at: z.string(),
  waiting: count,
});
export type GoogleOpenReport = z.infer<typeof googleOpenReportSchema>;

export const googleEmailsSchema = z.object({
  emails: z.array(googleEmailRowSchema),
  /** Reported reviews still waiting for Google, in the orders of emails still open. */
  reported_items: z.array(googleReportedItemSchema),
  /** Every part of every open order (the list only): what an email can be assigned to. */
  open_reports: z.array(googleOpenReportSchema),
  counts: z.object({
    total: count,
    pending: count,
    info: count,
    confirmed: count,
    dismissed: count,
    unmatched: count,
    needs_info: count,
  }),
  last_received_at: z.string().nullable(),
});
export type GoogleEmails = z.infer<typeof googleEmailsSchema>;

/** The Google emails list, or `null` when this database does not have the Google report emails migration yet. */
export async function fetchGoogleReportEmails(
  client: SupabaseClient,
  orgId: string,
  opts: { orderId?: string; limit?: number } = {},
): Promise<GoogleEmails | null> {
  try {
    const data = check(
      "get_google_report_emails",
      await client.rpc("get_google_report_emails", {
        p_organisation_id: orgId,
        p_order_id: opts.orderId ?? null,
        p_limit: opts.limit ?? 500,
      }),
    );
    return googleEmailsSchema.parse(data);
  } catch (error) {
    if (isMissingSchema(error)) return null;
    throw error;
  }
}

/** Reported reviews of one order, for a confirmation dialog. */
export function reportedItemsOf(data: GoogleEmails, orderId: string | null | undefined): GoogleReportedItem[] {
  return orderId ? data.reported_items.filter((i) => i.order_id === orderId) : [];
}

/* -------------------------------------------------------------------------- */
/* One email's text ("View email")                                             */
/* -------------------------------------------------------------------------- */

export const GOOGLE_EMAIL_BODY_COLUMNS = "id, received_at, from_address, google_sender, subject, body_text, kind";
export const googleEmailBodySchema = z.object({
  id: z.uuid(),
  received_at: z.string(),
  from_address: z.string(),
  google_sender: z.boolean(),
  subject: z.string().nullable(),
  body_text: z.string().nullable(),
  kind: z.enum(GOOGLE_EMAIL_KINDS),
});
export type GoogleEmailBody = z.infer<typeof googleEmailBodySchema>;

export async function fetchGoogleEmailBody(client: SupabaseClient, orgId: string, emailId: string): Promise<GoogleEmailBody | null> {
  const data = check(
    "google_report_emails",
    await client.from("google_report_emails").select(GOOGLE_EMAIL_BODY_COLUMNS).eq("organisation_id", orgId).eq("id", emailId).maybeSingle(),
  );
  return data ? googleEmailBodySchema.parse(data) : null;
}

/* -------------------------------------------------------------------------- */
/* Settings › Email: the Google inbound address                                */
/* -------------------------------------------------------------------------- */

export const GOOGLE_EMAIL_SETTINGS_COLUMNS =
  "inbound_address, changed_at, forwarding_code, forwarding_link, forwarding_requested_by, forwarding_received_at";
export const googleEmailSettingsSchema = z.object({
  inbound_address: z.string().nullable(),
  changed_at: z.string().nullable(),
  forwarding_code: z.string().nullable(),
  forwarding_link: z.string().nullable(),
  forwarding_requested_by: z.string().nullable(),
  forwarding_received_at: z.string().nullable(),
});
export type GoogleEmailSettings = z.infer<typeof googleEmailSettingsSchema>;

/** `available: false` when this database does not have the migration yet; `settings: null` when nothing is set. */
export async function fetchGoogleEmailSettings(
  client: SupabaseClient,
  orgId: string,
): Promise<{ available: boolean; settings: GoogleEmailSettings | null }> {
  try {
    const data = check(
      "google_email_settings",
      await client.from("google_email_settings").select(GOOGLE_EMAIL_SETTINGS_COLUMNS).eq("organisation_id", orgId).maybeSingle(),
    );
    return { available: true, settings: data ? googleEmailSettingsSchema.parse(data) : null };
  } catch (error) {
    if (isMissingSchema(error)) return { available: false, settings: null };
    throw error;
  }
}

/* -------------------------------------------------------------------------- */
/* Live signal: the red count and the toast                                    */
/* -------------------------------------------------------------------------- */

/** Google emails waiting for a person to confirm (status `pending`); 0 before the migration. */
export async function fetchPendingGoogleEmailCount(client: SupabaseClient, orgId: string): Promise<number> {
  const r = await client
    .from("google_report_emails")
    .select("id", { count: "exact", head: true })
    .eq("organisation_id", orgId)
    .eq("status", "pending");
  if (r.error) {
    const error = new QueryError("google_report_emails", r.error.code, r.error.message);
    if (isMissingSchema(error)) return 0;
    throw error;
  }
  return r.count ?? 0;
}

export const GOOGLE_EMAIL_SIGNAL_COLUMNS = "id, kind, status, matched_order_id, is_test";
export const googleEmailSignalSchema = z.object({
  id: z.uuid(),
  kind: z.enum(GOOGLE_EMAIL_KINDS),
  status: z.enum(GOOGLE_EMAIL_STATUSES),
  matched_order_id: z.uuid().nullable(),
  is_test: z.boolean(),
});
export type GoogleEmailSignalRow = z.infer<typeof googleEmailSignalSchema>;

/** The few facts a Google-email toast shows, read through RLS. */
export async function fetchGoogleEmailSignal(client: SupabaseClient, orgId: string, emailId: string): Promise<GoogleEmailSignalRow | null> {
  const r = await client.from("google_report_emails").select(GOOGLE_EMAIL_SIGNAL_COLUMNS).eq("organisation_id", orgId).eq("id", emailId).maybeSingle();
  if (r.error) {
    const error = new QueryError("google_report_emails", r.error.code, r.error.message);
    if (isMissingSchema(error)) return null;
    throw error;
  }
  return r.data ? googleEmailSignalSchema.parse(r.data) : null;
}
