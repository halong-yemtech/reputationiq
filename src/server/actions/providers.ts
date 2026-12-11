"use server";

import { refresh } from "next/cache";
import { fail, type ActionResult } from "@/lib/errors/action-result";
import {
  fieldErrors,
  providerConfigPayload,
  providerFormSchema,
  setAllowedHostSchema,
  setProviderCredentialSchema,
  setProviderStatusSchema,
} from "@/lib/validation/schemas";
import { callAsUser } from "./rpc";

/*
 * Provider configuration (providers.manage; destinations are owner-only).
 * Credentials go straight to Vault through set_provider_credential and are
 * never returned, logged or echoed back to the browser.
 */

export async function saveProviderConfig(input: unknown): Promise<ActionResult<string>> {
  const parsed = providerFormSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  const result = await callAsUser<string>("upsert_provider_config", {
    p_organisation_id: v.organisationId,
    p_provider_config_id: v.providerConfigId ?? null,
    p_config: providerConfigPayload(v),
  });
  if (result.ok) refresh();
  return result;
}

export async function setProviderStatus(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = setProviderStatusSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const result = await callAsUser("set_provider_status", {
    p_provider_config_id: parsed.data.providerConfigId,
    p_status: parsed.data.status,
    p_reason: parsed.data.reason ?? null,
  });
  if (result.ok) refresh();
  return result;
}

export async function setProviderCredential(input: unknown): Promise<ActionResult<{ setAt: string }>> {
  const parsed = setProviderCredentialSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const result = await callAsUser<string>("set_provider_credential", {
    p_provider_config_id: parsed.data.providerConfigId,
    p_secret: parsed.data.secret,
  });
  if (!result.ok) return result;
  refresh();
  return { ok: true, data: { setAt: result.data } };
}

export async function setAllowedHost(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = setAllowedHostSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const result = await callAsUser("set_provider_allowed_host", {
    p_organisation_id: parsed.data.organisationId,
    p_host: parsed.data.host,
    p_allowed: parsed.data.allowed,
    p_note: parsed.data.note ?? null,
  });
  if (result.ok) refresh();
  return result;
}
