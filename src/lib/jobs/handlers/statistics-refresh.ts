import { z } from "zod";
import { computeStageEstimates, stageCountsSchema } from "@/lib/intelligence/estimates";
import { scoringConfigSchema } from "@/lib/intelligence/scoring";
import { PermanentError } from "../errors";
import { defineHandler } from "../types";

const countsSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("skip"), reason: z.string() }),
  z.object({
    action: z.literal("compute"),
    model_version_id: z.uuid(),
    config: z.unknown(),
    stages: z.array(stageCountsSchema),
    is_synthetic: z.boolean(),
  }),
]);

/**
 * statistics.refresh_estimates: recomputes the Beta-Binomial estimate of
 * every stage, for the organisation and for each industry and state segment
 * (STATISTICAL_MODELS.md §5). Segment priors shrink towards the organisation's
 * rate without the segment, so a segment with one success from one
 * observation is never reported as 100%. Stages whose outcome data arrives in
 * a later phase are stored as the configured prior with n = 0, and labelled.
 */
export const statisticsRefreshHandler = defineHandler({
  key: "statistics.refresh_estimates",
  description: "Recomputes Beta-Binomial probability estimates per stage and segment from recorded outcomes.",
  config: {
    category: "business",
    queue: "jobs_default",
    maxAttempts: 5,
    backoffBaseSeconds: 10,
    backoffMaxSeconds: 600,
    leaseSeconds: 120,
    timeoutMs: 30_000,
    controlKeys: ["all_automation"],
    dependencyKey: null,
    subscribesTo: ["statistics.refresh_requested", "scoring.model_changed"],
  },
  payloadSchema: z.object({ event_id: z.uuid() }),
  async run(ctx) {
    const counts = await ctx.rpc.call(
      "statistics_outcome_counts",
      { p_job_id: ctx.job.jobId, p_lease_token: ctx.job.leaseToken },
      countsSchema,
    );
    if (counts.action === "skip") return { result: { skipped: counts.reason } };
    const config = scoringConfigSchema.safeParse(counts.config);
    if (!config.success) throw new PermanentError("The active scoring model's configuration is not valid.");

    const estimates = counts.stages.flatMap((stage) =>
      computeStageEstimates(stage, config.data.priors[stage.stage], config.data.shrinkage_strength),
    );
    const recorded = await ctx.rpc.call(
      "record_probability_estimates",
      {
        p_job_id: ctx.job.jobId,
        p_lease_token: ctx.job.leaseToken,
        p_model_version_id: counts.model_version_id,
        p_estimates: estimates,
        p_is_synthetic: counts.is_synthetic,
      },
      z.object({ recorded: z.number().int(), material_change: z.boolean() }),
    );
    return { result: recorded };
  },
});
