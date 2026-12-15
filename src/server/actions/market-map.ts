"use server";

import { refresh } from "next/cache";
import { fail, type ActionResult } from "@/lib/errors/action-result";
import { audToMicros } from "@/lib/money";
import { cancelMarketMapSchema, fieldErrors, startMarketMapSchema } from "@/lib/validation/schemas";
import { callAsUser } from "./rpc";

/*
 * Market map (discovery.manage): counts of listings by area, industry and
 * rating band. The database checks the provider's licence (analysis and
 * storage) before a run starts.
 */

export interface MarketMapStartResult {
  run_id: string;
  cells_total: number;
  cells_fresh: number;
  cells_pending: number;
}

export async function startMarketMapRun(input: unknown): Promise<ActionResult<MarketMapStartResult>> {
  const parsed = startMarketMapSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  const budget = audToMicros(v.budget);
  if (budget === null) return fail("Check the highlighted fields.", { budget: ["Enter a budget in dollars."] });
  const result = await callAsUser<MarketMapStartResult>("start_market_map_run", {
    p_organisation_id: v.organisationId,
    p_provider_config_id: v.providerConfigId,
    p_area_keys: v.areaKeys,
    p_industry_keys: v.industryKeys,
    p_budget_micros: budget,
    p_recount: v.recount,
  });
  if (result.ok) refresh();
  return result;
}

export async function cancelMarketMapRun(input: unknown): Promise<ActionResult<{ run_id: string; status: string }>> {
  const parsed = cancelMarketMapSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const result = await callAsUser<{ run_id: string; status: string }>("cancel_market_map_run", {
    p_run_id: parsed.data.runId,
    p_reason: parsed.data.reason,
  });
  if (result.ok) refresh();
  return result;
}
