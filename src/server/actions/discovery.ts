"use server";

import { refresh } from "next/cache";
import { discoveryCriteriaSchema } from "@/lib/discovery/criteria";
import { fail, type ActionResult } from "@/lib/errors/action-result";
import { audToMicros } from "@/lib/money";
import {
  campaignCriteria,
  campaignFormSchema,
  controlDiscoveryRunSchema,
  fieldErrors,
  setCampaignStatusSchema,
  startDiscoveryRunSchema,
} from "@/lib/validation/schemas";
import { callAsUser } from "./rpc";

/*
 * Discovery mutations. The database checks discovery.manage, validates the
 * campaign and criteria again, writes the audit log and publishes events.
 * Nothing here calls a provider: runs are processed by the worker.
 */

const CRITERIA_FIELDS: Record<string, string> = {
  states: "states",
  industry_keys: "industryKeys",
  min_rating: "minRating",
  max_rating: "maxRating",
  min_reviews: "minReviews",
  max_reviews: "maxReviews",
  postcodes: "postcodes",
};

export async function saveCampaign(input: unknown): Promise<ActionResult<string>> {
  const parsed = campaignFormSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  const criteria = discoveryCriteriaSchema.safeParse(campaignCriteria(v));
  if (!criteria.success) {
    const errors: Record<string, string[]> = {};
    for (const issue of criteria.error.issues) {
      const key = CRITERIA_FIELDS[String(issue.path[0])] ?? "form";
      (errors[key] ??= []).push(issue.message);
    }
    return fail("Check the highlighted fields.", errors);
  }
  const result = await callAsUser<string>("upsert_discovery_campaign", {
    p_organisation_id: v.organisationId,
    p_campaign_id: v.campaignId ?? null,
    p_campaign: {
      name: v.name,
      description: v.description || null,
      provider_config_id: v.providerConfigId,
      fallback_provider_config_id: v.fallbackProviderConfigId || null,
      criteria: criteria.data,
      schedule_mode: v.scheduleMode,
      schedule_interval_minutes: v.scheduleMode === "on_demand" ? null : Number(v.scheduleIntervalMinutes),
      page_size: Number(v.pageSize),
      max_pages_per_segment: Number(v.maxPagesPerSegment),
      run_budget_micros: audToMicros(v.runBudgetAud),
      incremental: v.incremental,
    },
  });
  if (result.ok) refresh();
  return result;
}

export async function setCampaignStatus(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = setCampaignStatusSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const result = await callAsUser("set_discovery_campaign_status", {
    p_campaign_id: parsed.data.campaignId,
    p_status: parsed.data.status,
    p_reason: parsed.data.reason ?? null,
  });
  if (result.ok) refresh();
  return result;
}

export async function startDiscoveryRun(input: unknown): Promise<ActionResult<string>> {
  const parsed = startDiscoveryRunSchema.safeParse(input);
  if (!parsed.success) return fail("The run request was not valid.");
  const result = await callAsUser<string>("start_discovery_run", {
    p_campaign_id: parsed.data.campaignId,
    p_ignore_freshness: parsed.data.ignoreFreshness,
  });
  if (result.ok) refresh();
  return result;
}

export async function controlDiscoveryRun(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = controlDiscoveryRunSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  const result = await callAsUser("control_discovery_run", {
    p_run_id: v.runId,
    p_action: v.action,
    p_reason: v.reason ?? null,
    p_additional_budget_micros: v.additionalBudgetAud ? audToMicros(v.additionalBudgetAud) : 0,
  });
  if (result.ok) refresh();
  return result;
}
