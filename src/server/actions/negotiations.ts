"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { textFailures } from "@/lib/ai/negotiation";
import { fetchNegotiation } from "@/lib/data/queries";
import { serverEnv } from "@/lib/env/server";
import { fail, ok, type ActionResult } from "@/lib/errors/action-result";
import { toUserMessage } from "@/lib/errors/database-errors";
import { audToCents } from "@/lib/money";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import {
  acceptAgreementSchema,
  approveDecisionSchema,
  createAgreementSchema,
  fieldErrors,
  negotiationActionSchema,
  rejectDecisionSchema,
  staffQuoteSchema,
  terminateAgreementSchema,
  verifyAuthoritySchema,
} from "@/lib/validation/schemas";
import { callAsUser } from "./rpc";

/*
 * Negotiations (negotiations.manage), agreements (agreements.manage /
 * agreements.verify) and the public acceptance link. The AI never sends a
 * price it chose: options come from the database's ladder, and staff edits of
 * a draft go through the same text rules as the model's own proposals.
 */

const done = <T>(result: ActionResult<T>) => {
  if (result.ok) refresh();
  return result;
};

const isId = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v);

export async function startNegotiation(conversationId: unknown): Promise<ActionResult<string>> {
  if (!isId(conversationId)) return fail("Conversation not found.");
  return done(await callAsUser<string>("start_negotiation_for_conversation", { p_conversation_id: conversationId }));
}

export async function requestAiDraft(negotiationId: unknown): Promise<ActionResult<string>> {
  if (!isId(negotiationId)) return fail("Negotiation not found.");
  return done(await callAsUser<string>("request_ai_draft", { p_negotiation_id: negotiationId }));
}

export async function approveAiDecision(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = approveDecisionSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const text = parsed.data.text?.trim();
  if (text) {
    // Staff edits pass the same text rules as the model's proposals.
    const supabase = await createClient();
    const { data } = await supabase.from("ai_decisions").select("negotiation_id").eq("id", parsed.data.decisionId).maybeSingle();
    if (!data?.negotiation_id) return fail("AI draft not found.");
    const detail = await fetchNegotiation(supabase, data.negotiation_id as string);
    const decision = detail.decisions.find((d) => d.id === parsed.data.decisionId);
    const failures = textFailures(text, decision?.proposed_option ?? null, detail.cases.length > 0);
    if (failures.length > 0) return fail(failures[0] ?? "The edited reply breaks the reply rules.", { text: failures });
  }
  return done(await callAsUser("approve_ai_decision", { p_decision_id: parsed.data.decisionId, p_text: text || null }));
}

export async function rejectAiDecision(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = rejectDecisionSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  return done(await callAsUser("reject_ai_decision", { p_decision_id: parsed.data.decisionId, p_reason: parsed.data.reason }));
}

export async function createStaffQuote(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = staffQuoteSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  if (v.message) {
    const failures = textFailures(v.message, null, true).filter((f) => !f.startsWith("The reply states"));
    if (failures.length > 0) return fail(failures[0] ?? "The message breaks the reply rules.", { message: failures });
  }
  return done(
    await callAsUser("create_staff_quote", {
      p_negotiation_id: v.negotiationId,
      p_option_id: v.mode === "ladder" ? v.optionId : null,
      p_special:
        v.mode === "special" ? { quantity: v.quantity, unit_price_cents: audToCents(v.unitPrice ?? ""), reason: v.reason } : null,
      p_message: v.message || null,
    }),
  );
}

export async function updateNegotiation(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = negotiationActionSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  return done(
    await callAsUser("update_negotiation", {
      p_negotiation_id: parsed.data.negotiationId,
      p_action: parsed.data.action,
      p_reason: parsed.data.reason,
    }),
  );
}

export async function createAgreement(input: unknown): Promise<ActionResult<string>> {
  const parsed = createAgreementSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  return done(
    await callAsUser<string>("create_agreement", {
      p_quotation_id: parsed.data.quotationId,
      p_contact_id: parsed.data.contactId,
      p_details: parsed.data.scope ? { scope: parsed.data.scope } : {},
    }),
  );
}

export async function sendAgreement(agreementId: unknown): Promise<ActionResult<null>> {
  if (!isId(agreementId)) return fail("Agreement not found.");
  const base = serverEnv().APP_BASE_URL?.replace(/\/+$/, "") ?? "";
  if (!base) return fail("Set APP_BASE_URL so the acceptance link can be built.");
  const result = await callAsUser<string>("send_agreement", { p_agreement_id: agreementId, p_base_url: base });
  // The token is emailed to the customer only; staff never see it.
  if (!result.ok) return result;
  refresh();
  return ok(null);
}

export async function verifyAgreementAuthority(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = verifyAuthoritySchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  return done(
    await callAsUser("verify_agreement_authority", {
      p_agreement_id: parsed.data.agreementId,
      p_decision: parsed.data.decision,
      p_note: parsed.data.note,
    }),
  );
}

export async function terminateAgreement(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = terminateAgreementSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  return done(await callAsUser("terminate_agreement", { p_agreement_id: parsed.data.agreementId, p_reason: parsed.data.reason }));
}

/** Public: explicit acceptance through the secure link (no sign-in). Records IP and user agent. */
export async function acceptAgreement(input: unknown): Promise<ActionResult<{ authority_status: string }>> {
  const parsed = acceptAgreementSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const h = await headers();
  const ip = h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || "unknown";
  const { data, error } = await createAdminClient().rpc("accept_agreement", {
    p_token: parsed.data.token,
    p_name: parsed.data.name,
    p_confirms_authority: parsed.data.confirmsAuthority,
    p_authorises_action: parsed.data.authorisesAction,
    p_ip: ip.slice(0, 100),
    p_user_agent: (h.get("user-agent") ?? "unknown").slice(0, 500),
  });
  if (error) return fail(toUserMessage(error));
  const status = (data as { authority_status?: string } | null)?.authority_status ?? "pending";
  return ok({ authority_status: status });
}
