"use server";

import { refresh } from "next/cache";
import { authorisationSnapshotSchema } from "@/lib/documents/authorisation";
import { fail, ok, type ActionResult } from "@/lib/errors/action-result";
import { fetchPendingGoogleEmailCount } from "@/lib/data/google-emails";
import { fetchNewOrderCount, fetchOrderSignal } from "@/lib/data/orders";
import { createClient } from "@/lib/supabase/server";
import { can, getSession } from "@/server/auth/session";
import {
  businessNoteSchema,
  cancelOrderSchema,
  companyProfileSchema,
  createAuthorisationSchema,
  fieldErrors,
  googleReferenceSchema,
  googleReportSchema,
  leadCallSchema,
  orderItemDecisionSchema,
  orderPageSchema,
  reviewOutcomeSchema,
} from "@/lib/validation/schemas";
import { callAsUser } from "./rpc";

/*
 * The order flow, as staff work it: approve the ordered reviews, report them
 * to Google by hand (in parts, with Google's reference), record Google's
 * decision per review, and keep the customer file's calls and notes. The
 * database decides every rule; these actions only shape the input.
 */

const done = <T>(result: ActionResult<T>) => {
  if (result.ok) refresh();
  return result;
};
const invalid = (error: Parameters<typeof fieldErrors>[0]) => fail("Check the highlighted fields.", fieldErrors(error));

export async function setOrderPage(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = orderPageSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const v = parsed.data;
  return done(
    await callAsUser("set_order_page", {
      p_organisation_id: v.organisationId,
      p_enabled: v.enabled,
      p_base_url: v.baseUrl || null,
      p_reason: v.reason,
    }),
  );
}

/** Owner only: our company as documents name it (the letter of authorisation). */
export async function setCompanyProfile(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = companyProfileSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const v = parsed.data;
  return done(
    await callAsUser("set_company_profile", {
      p_organisation_id: v.organisationId,
      p_profile: {
        brand_name: v.brandName || null,
        legal_name: v.legalName || null,
        abn: v.abn || null,
        address: v.address || null,
        email: v.email || null,
        phone: v.phone || null,
        website: v.website || null,
      },
    }),
  );
}

/**
 * Makes an order's letter of authorisation when the worker has not (it is not
 * running everywhere yet): the same snapshot, PDF and checks as the job.
 */
export async function createOrderAuthorisation(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = createAuthorisationSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const begin = await callAsUser<{ exists: boolean; snapshot?: Record<string, unknown> }>("get_order_authorisation_snapshot", {
    p_order_id: parsed.data.orderId,
  });
  if (!begin.ok) return begin;
  if (begin.data.exists) return done(ok(null, "The letter of authorisation is already made."));
  const snapshot = authorisationSnapshotSchema.safeParse(begin.data.snapshot);
  if (!snapshot.success) return fail("This order's details cannot be put in a letter of authorisation.");
  const { renderAuthorisationPdf } = await import("@/lib/documents/authorisation-pdf");
  const { bytes } = await renderAuthorisationPdf(snapshot.data);
  return done(
    await callAsUser("create_order_authorisation", {
      p_order_id: parsed.data.orderId,
      p_document: { snapshot: begin.data.snapshot, content_base64: Buffer.from(bytes).toString("base64") },
    }),
  );
}

/** Approve (with the Google policy it breaches), decline (with a reason) or reset one ordered review. */
export async function decideOrderItem(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = orderItemDecisionSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const v = parsed.data;
  return done(
    await callAsUser("decide_order_item", {
      p_item_id: v.itemId,
      p_decision: v.decision,
      p_policy_key: v.policyKey || null,
      p_reason: v.reason || null,
    }),
  );
}

export async function cancelReviewOrder(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = cancelOrderSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  return done(await callAsUser("cancel_review_order", { p_order_id: parsed.data.orderId, p_reason: parsed.data.reason }));
}

/** Records that a person reported approved reviews to Google by hand (one part of the order). */
export async function recordGoogleReport(input: unknown): Promise<ActionResult<{ report_id: string; part: number }>> {
  const parsed = googleReportSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const v = parsed.data;
  return done(
    await callAsUser<{ report_id: string; part: number }>("record_google_report", {
      p_order_id: v.orderId,
      p_item_ids: v.itemIds,
      p_channel: v.channel,
      p_reference: v.reference || null,
      p_note: v.note || null,
    }),
  );
}

export async function setGoogleReference(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = googleReferenceSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  return done(await callAsUser("set_google_reference", { p_report_id: parsed.data.reportId, p_reference: parsed.data.reference }));
}

/** Google's decision on one reported review. A removal is never assumed from a missing review. */
export async function recordReviewOutcome(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = reviewOutcomeSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const v = parsed.data;
  return done(
    await callAsUser("record_review_outcome", { p_item_id: v.itemId, p_outcome: v.outcome, p_basis: v.basis, p_note: v.note }),
  );
}

export async function logLeadCall(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = leadCallSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const v = parsed.data;
  let callbackAt: string | null = null;
  if (v.callbackAt) {
    const t = new Date(v.callbackAt);
    if (Number.isNaN(t.getTime())) return fail("Check the highlighted fields.", { callbackAt: ["Enter a date and time."] });
    callbackAt = t.toISOString();
  }
  return done(
    await callAsUser("log_lead_call", {
      p_business_id: v.businessId,
      p_outcome: v.outcome,
      p_note: v.note || null,
      p_callback_at: callbackAt,
    }),
  );
}

export async function addBusinessNote(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = businessNoteSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  return done(await callAsUser("add_business_note", { p_business_id: parsed.data.businessId, p_body: parsed.data.body }));
}

export interface OrderSignal {
  /** Orders waiting for their reviews to be checked. */
  newOrders: number;
  /** Google emails waiting for a person to confirm Google's decision (0 before that migration). */
  googleEmails: number;
  /** The order the signal is about, when one was asked for and may be read. */
  order: { id: string; label: string; businessId: string; businessName: string | null; reviews: number; isTest: boolean } | null;
}

/**
 * For the live new-order signal (sidebar count and toast): the number of orders waiting to be
 * checked, of Google emails waiting to be confirmed and, when given, one order's summary. Read with
 * the member's own permissions; members who may not see orders get nothing.
 */
export async function getOrderSignal(orderId?: unknown): Promise<ActionResult<OrderSignal>> {
  const org = (await getSession())?.active;
  if (!org) return fail("Your session has expired. Please sign in again.");
  if (!can(org, "orders.read")) return ok({ newOrders: 0, googleEmails: 0, order: null });
  const client = await createClient();
  const id = typeof orderId === "string" && /^[0-9a-f-]{36}$/i.test(orderId) ? orderId : null;
  try {
    const [newOrders, googleEmails, row] = await Promise.all([
      fetchNewOrderCount(client, org.organisation_id),
      fetchPendingGoogleEmailCount(client, org.organisation_id),
      id ? fetchOrderSignal(client, org.organisation_id, id) : Promise.resolve(null),
    ]);
    return ok({
      newOrders,
      googleEmails,
      order: row
        ? { id: row.id, label: row.order_label, businessId: row.business_id, businessName: row.business?.display_name ?? null, reviews: row.item_count, isTest: row.is_test }
        : null,
    });
  } catch {
    return fail("Could not read new orders. Try again.");
  }
}
