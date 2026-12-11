"use server";

import { refresh } from "next/cache";
import { fail, type ActionResult } from "@/lib/errors/action-result";
import { audToCents } from "@/lib/money";
import {
  createExperimentSchema,
  experimentActionSchema,
  fieldErrors,
  requestForecastSchema,
} from "@/lib/validation/schemas";
import { getSession } from "@/server/auth/session";
import { callAsUser } from "./rpc";

/*
 * Analytics (STATISTICAL_MODELS.md). Experiments are pre-registered and lock
 * when they start; forecasts snapshot their inputs in the database and run as a
 * background job. The database checks permissions and every rule.
 */

const done = <T>(result: ActionResult<T>) => {
  if (result.ok) refresh();
  return result;
};

const invalid = (error: Parameters<typeof fieldErrors>[0]) => fail("Check the highlighted fields.", fieldErrors(error));

async function activeOrganisationId(): Promise<string | null> {
  return (await getSession())?.active?.organisation_id ?? null;
}

/** "5" or "2.5" percent to a rate with at most five decimals. */
const percentToRate = (v: string) => Math.round(Number(v) * 1000) / 100_000;

export async function createExperiment(input: unknown): Promise<ActionResult<string>> {
  const parsed = createExperimentSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const orgId = await activeOrganisationId();
  if (!orgId) return fail("Your session has expired. Please sign in again.");
  const v = parsed.data;
  return done(
    await callAsUser<string>("create_experiment", {
      p_organisation_id: orgId,
      p_details: {
        name: v.name,
        campaign_id: v.campaignId,
        hypothesis: v.hypothesis,
        primary_metric: v.primaryMetric,
        secondary_metrics: v.secondaryMetrics.filter((m) => m !== v.primaryMetric),
        baseline_rate: percentToRate(v.baselineRate),
        minimum_detectable_effect: percentToRate(v.minimumDetectableEffect),
        alpha: Number(v.alpha),
        power: Number(v.power),
        min_duration_days: v.minDurationDays,
        arms: v.arms.map((a, i) => ({ key: "ABCD"[i], label: a.label, weight: a.weight, template_version_id: a.templateVersionId })),
      },
    }),
  );
}

export async function updateExperimentStatus(input: unknown): Promise<ActionResult<null>> {
  const parsed = experimentActionSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const v = parsed.data;
  return done(
    await callAsUser<null>("update_experiment_status", {
      p_experiment_id: v.experimentId,
      p_action: v.action,
      p_reason: v.reason || null,
    }),
  );
}

export async function requestForecast(input: unknown): Promise<ActionResult<string>> {
  const parsed = requestForecastSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const orgId = await activeOrganisationId();
  if (!orgId) return fail("Your session has expired. Please sign in again.");
  const v = parsed.data;
  return done(
    await callAsUser<string>("request_forecast", {
      p_organisation_id: orgId,
      p_name: v.name,
      p_discovered: v.discovered,
      p_scenario: v.scenario,
      p_iterations: v.iterations,
      p_seed: v.seed === "" ? null : Number(v.seed),
      p_target_cents: v.target === "" ? null : audToCents(v.target),
    }),
  );
}
