"use server";

import { refresh } from "next/cache";
import { fail, type ActionResult } from "@/lib/errors/action-result";
import {
  aiSettingsFormSchema,
  fieldErrors,
  pricingActivateSchema,
  pricingFormSchema,
  pricingPayload,
  serviceFactFormSchema,
  termsActionSchema,
  termsFormSchema,
} from "@/lib/validation/schemas";
import { getSession } from "@/server/auth/session";
import { callAsUser } from "./rpc";

/*
 * Pricing versions (pricing.manage), terms versions (terms.manage), AI
 * autonomy and service facts (ai.configure). The database validates and
 * audits every change; prices are integer cents computed there.
 */

const done = <T>(result: ActionResult<T>) => {
  if (result.ok) refresh();
  return result;
};

async function activeOrganisationId(): Promise<string | null> {
  return (await getSession())?.active?.organisation_id ?? null;
}

export async function savePricingVersion(input: unknown): Promise<ActionResult<string>> {
  const parsed = pricingFormSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const orgId = await activeOrganisationId();
  if (!orgId) return fail("Your session has expired. Please sign in again.");
  return done(
    await callAsUser<string>("upsert_pricing_version", {
      p_organisation_id: orgId,
      p_version_id: parsed.data.versionId,
      p_config: pricingPayload(parsed.data),
    }),
  );
}

export async function activatePricingVersion(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = pricingActivateSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  return done(await callAsUser("activate_pricing_version", { p_version_id: parsed.data.versionId, p_reason: parsed.data.reason }));
}

export async function saveTermsVersion(input: unknown): Promise<ActionResult<string>> {
  const parsed = termsFormSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const orgId = await activeOrganisationId();
  if (!orgId) return fail("Your session has expired. Please sign in again.");
  return done(
    await callAsUser<string>("save_terms_version", {
      p_organisation_id: orgId,
      p_terms_id: parsed.data.termsId,
      p_title: parsed.data.title,
      p_body: parsed.data.body,
    }),
  );
}

export async function setTermsVersionStatus(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = termsActionSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  return done(
    await callAsUser("set_terms_version_status", {
      p_terms_id: parsed.data.termsId,
      p_action: parsed.data.action,
      p_reference: parsed.data.reference ?? null,
    }),
  );
}

export async function saveAiSettings(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = aiSettingsFormSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const orgId = await activeOrganisationId();
  if (!orgId) return fail("Your session has expired. Please sign in again.");
  const v = parsed.data;
  return done(
    await callAsUser("set_ai_settings", {
      p_organisation_id: orgId,
      p_settings: {
        autonomy_mode: v.autonomyMode,
        unattended_intents: v.unattendedIntents,
        confidence_threshold: v.confidenceThreshold,
        effort: v.effort,
        reason: v.reason,
      },
    }),
  );
}

export async function saveServiceFact(input: unknown): Promise<ActionResult<string>> {
  const parsed = serviceFactFormSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const orgId = await activeOrganisationId();
  if (!orgId) return fail("Your session has expired. Please sign in again.");
  return done(
    await callAsUser<string>("save_service_fact", {
      p_organisation_id: orgId,
      p_key: parsed.data.key,
      p_title: parsed.data.title,
      p_body: parsed.data.body,
    }),
  );
}

export async function retireServiceFact(factId: unknown): Promise<ActionResult<unknown>> {
  if (typeof factId !== "string") return fail("Fact not found.");
  return done(await callAsUser("retire_service_fact", { p_fact_id: factId }));
}
