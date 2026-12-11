import { z } from "zod";
import { reviewAssessmentSchema, type ReviewAssessor } from "@/lib/intelligence/assessment";
import { rulesAssessor } from "@/lib/intelligence/rules-assessor";
import { PermanentError } from "../errors";
import { defineHandler } from "../types";

const batchSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("skip"), reason: z.string() }),
  z.object({
    action: z.literal("assess"),
    business_id: z.uuid(),
    as_of: z.string(),
    is_synthetic: z.boolean(),
    reviews: z
      .array(
        z.object({
          review_id: z.uuid(),
          rating: z.number().int().min(1).max(5),
          text: z.string().nullable(),
          published_at: z.string(),
          input_sha256: z.string().regex(/^[0-9a-f]{64}$/),
        }),
      )
      .min(1)
      .max(200),
  }),
]);

const recordSchema = z
  .object({ recorded: z.number().int(), skipped: z.number().int(), remaining: z.number().int() })
  .loose();

export const REVIEW_ASSESS_BATCH_SIZE = 100;

/**
 * review.assess: assesses one batch of a business's unassessed reviews.
 *
 * The assessor is the deterministic, versioned rules assessor. Review text is
 * third-party data: it is matched against rules, never executed or followed.
 * Every output is validated against the strict schema here and again in SQL
 * (record_review_assessments), which also refuses a result for a review whose
 * text changed after the batch was read. The next batch is chained by the
 * database, so a batch never does unbounded work.
 */
export function createReviewAssessHandler(assessor: ReviewAssessor = rulesAssessor) {
  return defineHandler({
    key: "review.assess",
    description: "Assesses a batch of retrieved reviews with the versioned rules assessor and records the structured results.",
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
      subscribesTo: [],
    },
    payloadSchema: z.object({ business_id: z.uuid() }),
    async run(ctx, payload) {
      const batch = await ctx.rpc.call(
        "review_assessment_batch",
        {
          p_business_id: payload.business_id,
          p_job_id: ctx.job.jobId,
          p_lease_token: ctx.job.leaseToken,
          p_limit: REVIEW_ASSESS_BATCH_SIZE,
        },
        batchSchema,
      );
      if (batch.action === "skip") return { result: { skipped: batch.reason } };

      const now = new Date(batch.as_of);
      if (Number.isNaN(now.getTime())) throw new PermanentError("The batch has no valid assessment time.");
      const items = batch.reviews.map((review) => {
        const assessment = reviewAssessmentSchema.parse(
          assessor.assess(
            { review_id: review.review_id, rating: review.rating, text: review.text, published_at: review.published_at },
            now,
          ),
        );
        return { input_sha256: review.input_sha256, assessment };
      });

      const recorded = await ctx.rpc.call(
        "record_review_assessments",
        {
          p_business_id: batch.business_id,
          p_job_id: ctx.job.jobId,
          p_lease_token: ctx.job.leaseToken,
          p_assessor_key: assessor.key,
          p_assessor_version: assessor.version,
          p_items: items,
        },
        recordSchema,
      );
      return { result: { ...recorded, assessor: `${assessor.key}@${assessor.version}` } };
    },
  });
}

export const reviewAssessHandler = createReviewAssessHandler();
