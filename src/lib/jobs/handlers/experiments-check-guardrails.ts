import { z } from "zod";
import { betaCdf } from "@/lib/statistics/beta";
import { defineHandler } from "../types";

const GUARDRAIL_METRICS = ["complaint", "unsubscribe", "bounce"] as const;
/** An arm is judged only once it has this many exposed units and at least one harmful event. */
export const GUARDRAIL_MIN_EXPOSED = 20;

const armSchema = z.object({
  key: z.string(),
  exposed: z.number().int().min(0),
  complaint: z.number().int().min(0),
  unsubscribe: z.number().int().min(0),
  bounce: z.number().int().min(0),
}).loose();

const countsSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("skip") }),
  z.object({
    action: z.literal("check"),
    arms: z.array(armSchema),
    guardrails: z.object({
      complaint: z.number().min(0).max(1),
      unsubscribe: z.number().min(0).max(1),
      bounce: z.number().min(0).max(1),
      probability: z.number().min(0.5).max(0.9999),
    }),
  }),
]);

/** P(rate > threshold) under a Beta(1 + x, 1 + n − x) posterior. */
export function probabilityAbove(x: number, n: number, threshold: number): number {
  return 1 - betaCdf(threshold, 1 + x, 1 + n - x);
}

/**
 * experiments.check_guardrails: guardrails stop harm, never declare winners
 * (STATISTICAL_MODELS.md §8.5). When an arm's complaint, unsubscribe or
 * bounce rate exceeds its threshold with high posterior probability, the
 * whole experiment stops and a person is told.
 */
export const experimentsCheckGuardrailsHandler = defineHandler({
  key: "experiments.check_guardrails",
  description: "Stops an experiment when an arm's complaint, unsubscribe or bounce rate is harmful.",
  config: {
    category: "business",
    queue: "jobs_default",
    maxAttempts: 5,
    backoffBaseSeconds: 30,
    backoffMaxSeconds: 1800,
    leaseSeconds: 60,
    timeoutMs: 20_000,
    controlKeys: ["all_automation"],
    dependencyKey: null,
    subscribesTo: [],
  },
  payloadSchema: z.object({ experiment_id: z.uuid() }),
  async run(ctx, payload) {
    const lease = { p_experiment_id: payload.experiment_id, p_job_id: ctx.job.jobId, p_lease_token: ctx.job.leaseToken };
    const counts = await ctx.rpc.call("experiment_guardrail_counts", lease, countsSchema);
    if (counts.action === "skip") return { result: { skipped: true } };
    for (const arm of counts.arms) {
      if (arm.exposed < GUARDRAIL_MIN_EXPOSED) continue;
      for (const metric of GUARDRAIL_METRICS) {
        const x = Math.min(arm[metric], arm.exposed);
        if (x === 0) continue;
        const probability = probabilityAbove(x, arm.exposed, counts.guardrails[metric]);
        if (probability > counts.guardrails.probability) {
          await ctx.rpc.call(
            "experiment_guardrail_stop",
            { ...lease, p_arm: arm.key, p_metric: metric, p_probability: Number(probability.toFixed(6)) },
            z.unknown(),
          );
          return { result: { stopped: true, arm: arm.key, metric } };
        }
      }
    }
    return { result: { stopped: false } };
  },
});
