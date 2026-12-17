"use server";

import { refresh } from "next/cache";
import { fail, ok, type ActionResult } from "@/lib/errors/action-result";
import { fetchGoogleEmailBody, fetchGoogleEmailSignal, fetchPendingGoogleEmailCount, type GoogleEmailBody } from "@/lib/data/google-emails";
import { fetchOrderSignal } from "@/lib/data/orders";
import type { GoogleEmailKind } from "@/lib/google/report-email";
import { createClient } from "@/lib/supabase/server";
import { can, getSession } from "@/server/auth/session";
import {
  assignGoogleEmailSchema,
  confirmGoogleEmailSchema,
  dismissGoogleEmailSchema,
  fieldErrors,
  googleEmailReferenceSchema,
  googleInboundAddressSchema,
  isUuid,
} from "@/lib/validation/schemas";
import { callAsUser } from "./rpc";

/*
 * Google's emails about review reports (owner decisions of 2026-12-17). The
 * CRM only suggests what Google decided; these actions let a person confirm it
 * (recorded through the existing review outcome), match an email to a report
 * by hand, set it aside, or keep its reference. The database decides every rule.
 */

const done = <T>(result: ActionResult<T>) => {
  if (result.ok) refresh();
  return result;
};
const invalid = (error: Parameters<typeof fieldErrors>[0]) => fail("Check the highlighted fields.", fieldErrors(error));

/** Settings › Email: the MailerSend inbound route's address that Gmail forwards Google's emails to (empty clears it). */
export async function setGoogleInboundAddress(input: unknown): Promise<ActionResult<{ inbound_address: string | null }>> {
  const parsed = googleInboundAddressSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  return done(
    await callAsUser<{ inbound_address: string | null }>("set_google_inbound_address", {
      p_organisation_id: parsed.data.organisationId,
      p_address: parsed.data.address || null,
    }),
  );
}

/** Records Google's decision, from its email, for the chosen reported reviews of the matched order. */
export async function confirmGoogleReportEmail(input: unknown): Promise<ActionResult<{ items: number; outcome: string }>> {
  const parsed = confirmGoogleEmailSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const v = parsed.data;
  return done(
    await callAsUser<{ items: number; outcome: string }>("confirm_google_report_email", {
      p_email_id: v.emailId,
      p_item_ids: v.itemIds,
      p_outcome: v.outcome,
      p_note: v.note || null,
    }),
  );
}

export async function assignGoogleReportEmail(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = assignGoogleEmailSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  return done(await callAsUser("assign_google_report_email", { p_email_id: parsed.data.emailId, p_report_id: parsed.data.reportId }));
}

export async function dismissGoogleReportEmail(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = dismissGoogleEmailSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  return done(await callAsUser("dismiss_google_report_email", { p_email_id: parsed.data.emailId, p_reason: parsed.data.reason }));
}

/** Stores one of the email's references on its report, which has none yet. */
export async function saveGoogleReferenceFromEmail(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = googleEmailReferenceSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  return done(
    await callAsUser("save_google_reference_from_email", { p_email_id: parsed.data.emailId, p_reference: parsed.data.reference }),
  );
}

/** One email's text, for "View email". Read with the member's own permissions. */
export async function getGoogleEmailBody(emailId: unknown): Promise<ActionResult<GoogleEmailBody>> {
  const org = (await getSession())?.active;
  if (!org) return fail("Your session has expired. Please sign in again.");
  if (!can(org, "orders.read")) return fail("You do not have permission to read Google's emails.");
  if (typeof emailId !== "string" || !isUuid(emailId)) return fail("Email not found.");
  try {
    const body = await fetchGoogleEmailBody(await createClient(), org.organisation_id, emailId);
    return body ? ok(body) : fail("Email not found.");
  } catch {
    return fail("Could not read the email. Try again.");
  }
}

export interface GoogleEmailSignal {
  /** Google emails waiting for a person to confirm. */
  pending: number;
  /** The email the signal is about, when one was asked for and may be read. */
  email: {
    id: string;
    kind: GoogleEmailKind;
    status: string;
    isTest: boolean;
    order: { id: string; label: string; businessId: string; businessName: string | null } | null;
  } | null;
}

/**
 * For the live Google-email signal (sidebar count and toast): the number of
 * emails waiting to be confirmed and, when given, one email's summary. Members
 * who may not see orders get nothing.
 */
export async function getGoogleEmailSignal(emailId?: unknown): Promise<ActionResult<GoogleEmailSignal>> {
  const org = (await getSession())?.active;
  if (!org) return fail("Your session has expired. Please sign in again.");
  if (!can(org, "orders.read")) return ok({ pending: 0, email: null });
  const client = await createClient();
  const id = typeof emailId === "string" && isUuid(emailId) ? emailId : null;
  try {
    const [pending, row] = await Promise.all([
      fetchPendingGoogleEmailCount(client, org.organisation_id),
      id ? fetchGoogleEmailSignal(client, org.organisation_id, id) : Promise.resolve(null),
    ]);
    const order = row?.matched_order_id ? await fetchOrderSignal(client, org.organisation_id, row.matched_order_id) : null;
    return ok({
      pending,
      email: row
        ? {
            id: row.id,
            kind: row.kind,
            status: row.status,
            isTest: row.is_test,
            order: order
              ? { id: order.id, label: order.order_label, businessId: order.business_id, businessName: order.business?.display_name ?? null }
              : null,
          }
        : null,
    });
  } catch {
    return fail("Could not read Google's emails. Try again.");
  }
}
