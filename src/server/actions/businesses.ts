"use server";

import { refresh } from "next/cache";
import { fail, type ActionResult } from "@/lib/errors/action-result";
import {
  fieldErrors,
  mergeBusinessesSchema,
  requestBusinessRefreshSchema,
  resolveMatchCandidateSchema,
} from "@/lib/validation/schemas";
import { callAsUser } from "./rpc";

/* Business record mutations: merges, duplicate decisions and refresh requests (businesses.manage). */

export async function mergeBusinesses(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = mergeBusinessesSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const result = await callAsUser("merge_businesses", {
    p_keep_business_id: parsed.data.keepBusinessId,
    p_merge_business_id: parsed.data.mergeBusinessId,
    p_reason: parsed.data.reason,
  });
  if (result.ok) refresh();
  return result;
}

export async function resolveMatchCandidate(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = resolveMatchCandidateSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const result = await callAsUser("resolve_match_candidate", {
    p_candidate_id: parsed.data.candidateId,
    p_decision: parsed.data.decision,
    p_note: parsed.data.note ?? null,
  });
  if (result.ok) refresh();
  return result;
}

export async function requestBusinessRefresh(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = requestBusinessRefreshSchema.safeParse(input);
  if (!parsed.success) return fail("The refresh request was not valid.");
  const result = await callAsUser("request_business_refresh", {
    p_business_id: parsed.data.businessId,
    p_provider_key: parsed.data.providerKey ?? null,
  });
  if (result.ok) refresh();
  return result;
}
