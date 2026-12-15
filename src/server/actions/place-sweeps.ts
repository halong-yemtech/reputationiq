"use server";

import { refresh } from "next/cache";
import { fail, type ActionResult } from "@/lib/errors/action-result";
import { audToMicros } from "@/lib/money";
import { cancelPlaceSweepSchema, fieldErrors, startPlaceSweepSchema } from "@/lib/validation/schemas";
import { callAsUser } from "./rpc";

/*
 * Place sweeps (discovery.manage): an ID-only sweep of every place of an
 * industry in an area, or a search for places rated at or below a threshold.
 * Only place IDs (and, for the finder, a dated low-rated flag kept under the
 * provider's licence) are stored. The database checks the licence first.
 */

export interface PlaceSweepStartResult {
  run_id: string;
  cells_total: number;
}

export async function startPlaceSweep(input: unknown): Promise<ActionResult<PlaceSweepStartResult>> {
  const parsed = startPlaceSweepSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  const budget = audToMicros(v.budget);
  if (budget === null) return fail("Check the highlighted fields.", { budget: ["Enter a budget in dollars."] });
  const result = await callAsUser<PlaceSweepStartResult>("start_place_sweep", {
    p_organisation_id: v.organisationId,
    p_provider_config_id: v.providerConfigId,
    p_kind: v.kind,
    p_area_key: v.areaKey,
    p_industry_keys: v.industryKeys,
    p_max_rating: v.kind === "rated" ? Number(v.maxRating) : null,
    p_budget_micros: budget,
  });
  if (result.ok) refresh();
  return result;
}

export async function cancelPlaceSweep(input: unknown): Promise<ActionResult<{ run_id: string; status: string }>> {
  const parsed = cancelPlaceSweepSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const result = await callAsUser<{ run_id: string; status: string }>("cancel_place_sweep", {
    p_run_id: parsed.data.runId,
    p_reason: parsed.data.reason,
  });
  if (result.ok) refresh();
  return result;
}
