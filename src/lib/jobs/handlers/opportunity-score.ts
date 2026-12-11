import { z } from "zod";
import { parseEventMetadata } from "@/lib/events/catalog";
import {
  SCORER_VERSION,
  chooseEstimates,
  computeOpportunityScore,
  scoreInputSchema,
  scoringConfigSchema,
} from "@/lib/intelligence/scoring";
import { PermanentError } from "../errors";
import { defineHandler, type HandlerContext } from "../types";

const beginSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("skip"), reason: z.string() }),
  z.object({
    action: z.literal("score"),
    opportunity_id: z.uuid(),
    business_id: z.uuid(),
    model_version_id: z.uuid(),
    config: z.unknown(),
    industry_key: z.string().nullable(),
    input: scoreInputSchema,
    estimates: z.array(
      z.object({
        stage: z.string(),
        segment_type: z.string(),
        segment_key: z.string(),
        posterior_mean: z.coerce.number().min(0).max(1),
        successes: z.number().int().min(0),
        failures: z.number().int().min(0),
        low_evidence: z.boolean(),
      }),
    ),
    is_synthetic: z.boolean(),
  }),
]);

const recordSchema = z.object({ duplicate: z.boolean(), score: z.number().int().nullable() }).loose();

const payloadSchema = z.union([z.object({ event_id: z.uuid() }), z.object({ business_id: z.uuid() })]);

/** The business a scoring job is about: from its triggering event, or from the payload. */
function businessIdFor(ctx: HandlerContext, payload: z.infer<typeof payloadSchema>): string {
  if ("business_id" in payload) return payload.business_id;
  const event = ctx.job.event;
  if (!event || event.id !== payload.event_id) throw new PermanentError("Scoring job is not linked to its triggering event.");
  if (event.event_type === "review.assessment_completed") return event.entity_id;
  if (event.event_type === "review.assessment_verified") {
    return parseEventMetadata("review.assessment_verified", event.metadata).business_id;
  }
  throw new PermanentError(`Scoring does not handle ${event.event_type} events.`);
}

/**
 * opportunity.score: scores one business's opportunity with the active
 * scoring model and the current probability estimates (most specific
 * segment first). Creates the opportunity on first sight of a potential
 * case. Compliance is evaluated in the database, separately: nothing here
 * can make an opportunity eligible or qualified.
 */
export const opportunityScoreHandler = defineHandler({
  key: "opportunity.score",
  description: "Scores one business's opportunity with the active scoring model and current probability estimates.",
  config: {
    category: "business",
    queue: "jobs_default",
    maxAttempts: 5,
    backoffBaseSeconds: 10,
    backoffMaxSeconds: 600,
    leaseSeconds: 60,
    timeoutMs: 20_000,
    controlKeys: ["all_automation"],
    dependencyKey: null,
    subscribesTo: ["review.assessment_completed", "review.assessment_verified"],
  },
  payloadSchema,
  async run(ctx, payload) {
    const businessId = businessIdFor(ctx, payload);
    const begin = await ctx.rpc.call(
      "opportunity_score_begin",
      { p_business_id: businessId, p_job_id: ctx.job.jobId, p_lease_token: ctx.job.leaseToken },
      beginSchema,
    );
    if (begin.action === "skip") return { result: { skipped: begin.reason } };

    const config = scoringConfigSchema.safeParse(begin.config);
    if (!config.success) throw new PermanentError("The active scoring model's configuration is not valid.");
    const estimates = chooseEstimates(config.data, begin.estimates, begin.industry_key);
    const result = computeOpportunityScore(config.data, begin.input, estimates);

    const recorded = await ctx.rpc.call(
      "record_opportunity_score",
      {
        p_opportunity_id: begin.opportunity_id,
        p_job_id: ctx.job.jobId,
        p_lease_token: ctx.job.leaseToken,
        p_model_version_id: begin.model_version_id,
        p_scorer_version: SCORER_VERSION,
        p_result: result,
        p_inputs: begin.input,
      },
      recordSchema,
    );
    return { result: { ...recorded, opportunity_id: begin.opportunity_id } };
  },
});
