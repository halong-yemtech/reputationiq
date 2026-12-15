"use server";

import { refresh } from "next/cache";
import { fail, type ActionResult } from "@/lib/errors/action-result";
import {
  addContactSchema,
  addSuppressionSchema,
  consentDecisionSchema,
  consentEvidence,
  contactFetchSchema,
  emailLookupSchema,
  emailLookupsSchema,
  fieldErrors,
  outreachPolicyFormSchema,
  recordConsentSchema,
  removeSuppressionSchema,
  updateContactSchema,
  websiteLookupPolicySchema,
} from "@/lib/validation/schemas";
import { callAsUser } from "./rpc";

/*
 * Contacts, consent evidence and suppression (contacts.manage; verification,
 * suppression removal and the consent policy need compliance.manage). The
 * database decides eligibility; nothing here can make an address eligible
 * without recorded evidence.
 */

const done = <T>(result: ActionResult<T>) => {
  if (result.ok) refresh();
  return result;
};

export async function addBusinessContact(input: unknown): Promise<ActionResult<string>> {
  const parsed = addContactSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  return done(
    await callAsUser<string>("add_business_contact", {
      p_business_id: v.businessId,
      p_contact: {
        kind: v.kind,
        value: v.value,
        display_name: v.displayName || null,
        role_title: v.roleTitle || null,
        source: v.source,
        source_detail: v.sourceDetail,
      },
    }),
  );
}

export async function updateBusinessContact(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = updateContactSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  const changes: Record<string, unknown> = {};
  if (v.status) {
    changes.status = v.status;
    changes.status_reason = v.statusReason ?? null;
  }
  if (v.isHarvested !== undefined) changes.is_harvested = v.isHarvested;
  return done(await callAsUser("update_business_contact", { p_contact_id: v.contactId, p_changes: changes }));
}

export async function recordMarketingConsent(input: unknown): Promise<ActionResult<string>> {
  const parsed = recordConsentSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const { basis, evidence } = consentEvidence(parsed.data);
  return done(
    await callAsUser<string>("record_marketing_consent", { p_contact_id: parsed.data.contactId, p_basis: basis, p_evidence: evidence }),
  );
}

export async function verifyMarketingConsent(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = consentDecisionSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  return done(await callAsUser("verify_marketing_consent", { p_consent_id: parsed.data.consentId, p_note: parsed.data.note }));
}

export async function withdrawMarketingConsent(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = consentDecisionSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  return done(await callAsUser("withdraw_marketing_consent", { p_consent_id: parsed.data.consentId, p_reason: parsed.data.note }));
}

export async function addSuppression(input: unknown): Promise<ActionResult<string>> {
  const parsed = addSuppressionSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  return done(
    await callAsUser<string>("add_suppression_entry", {
      p_organisation_id: v.organisationId,
      p_kind: v.kind,
      p_value: v.value,
      p_reason: v.reason,
      p_note: v.note || null,
    }),
  );
}

export async function removeSuppression(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = removeSuppressionSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  return done(
    await callAsUser("remove_suppression_entry", {
      p_suppression_id: parsed.data.suppressionId,
      p_reason: parsed.data.reason,
      p_consent_id: parsed.data.consentId ?? null,
    }),
  );
}

export async function setOutreachPolicy(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = outreachPolicyFormSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  return done(
    await callAsUser("set_outreach_policy", {
      p_organisation_id: v.organisationId,
      p_allow_conspicuous_publication: v.allow,
      p_legal_review_reference: v.legalReviewReference || null,
      p_reason: v.reason,
    }),
  );
}

export async function requestContactFetch(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = contactFetchSchema.safeParse(input);
  if (!parsed.success) return fail("The request was not valid.");
  return done(await callAsUser("request_contact_fetch", { p_business_id: parsed.data.businessId, p_provider_key: null }));
}

/* Website email lookups: an owner turns them on; contacts.manage requests them. */

export async function setWebsiteLookupPolicy(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = websiteLookupPolicySchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  return done(
    await callAsUser("set_website_lookup_policy", { p_organisation_id: v.organisationId, p_enabled: v.enabled, p_reason: v.reason }),
  );
}

export async function requestEmailLookup(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = emailLookupSchema.safeParse(input);
  if (!parsed.success) return fail("The request was not valid.");
  return done(await callAsUser("request_email_lookup", { p_business_id: parsed.data.businessId }));
}

export async function requestEmailLookups(input: unknown): Promise<ActionResult<{ requested: number; more: boolean }>> {
  const parsed = emailLookupsSchema.safeParse(input);
  if (!parsed.success) return fail("The request was not valid.");
  return done(
    await callAsUser<{ requested: number; more: boolean }>("request_email_lookups", {
      p_organisation_id: parsed.data.organisationId,
      p_limit: parsed.data.limit,
    }),
  );
}
