import { z } from "zod";
import { betaPosterior, isLowEvidence, shrinkagePrior, summariseBeta, type BetaParameters } from "@/lib/statistics/beta";
import { PROBABILITY_STAGE_KEYS, SEGMENT_TYPES, type ProbabilityStage, type SegmentType } from "./stages";

/**
 * Turns outcome counts into stored probability estimates
 * (STATISTICAL_MODELS.md §5.2–5.3):
 *
 * - organisation level: the model version's configured prior plus the data;
 * - industry and state segments: a shrinkage prior centred on the
 *   organisation's rate without the segment (leave-one-out), with the model's
 *   strength m, plus the segment's data.
 *
 * Pending outcomes are reported but never counted as failures.
 */
export const outcomeCountsSchema = z.strictObject({
  successes: z.number().int().min(0),
  failures: z.number().int().min(0),
  pending: z.number().int().min(0),
});
export type OutcomeCounts = z.infer<typeof outcomeCountsSchema>;

export const stageCountsSchema = z.strictObject({
  stage: z.enum(PROBABILITY_STAGE_KEYS as [ProbabilityStage, ...ProbabilityStage[]]),
  /** False until the phase that records this stage's outcomes exists. */
  has_data_source: z.boolean(),
  organisation: outcomeCountsSchema,
  industries: z.array(outcomeCountsSchema.extend({ key: z.string().min(1).max(40) })).max(100),
  states: z.array(outcomeCountsSchema.extend({ key: z.string().min(1).max(3) })).max(20),
});
export type StageCounts = z.infer<typeof stageCountsSchema>;

export interface ProbabilityEstimate {
  stage: ProbabilityStage;
  segment_type: SegmentType;
  segment_key: string;
  prior_alpha: number;
  prior_beta: number;
  prior_source: "configured" | "shrinkage";
  successes: number;
  failures: number;
  pending: number;
  posterior_alpha: number;
  posterior_beta: number;
  posterior_mean: number;
  ci_low: number;
  ci_high: number;
  low_evidence: boolean;
  data_status: "observed" | "no_data_source";
}

const round = (value: number, places = 6) => Number(value.toFixed(places));

function estimate(
  stage: ProbabilityStage,
  segmentType: SegmentType,
  segmentKey: string,
  prior: BetaParameters,
  priorSource: ProbabilityEstimate["prior_source"],
  counts: OutcomeCounts,
  hasDataSource: boolean,
): ProbabilityEstimate {
  const posterior = betaPosterior(prior, counts.successes, counts.failures);
  const summary = summariseBeta(posterior);
  const n = counts.successes + counts.failures;
  return {
    stage,
    segment_type: segmentType,
    segment_key: segmentKey,
    prior_alpha: round(prior.alpha),
    prior_beta: round(prior.beta),
    prior_source: priorSource,
    successes: counts.successes,
    failures: counts.failures,
    pending: counts.pending,
    posterior_alpha: round(posterior.alpha),
    posterior_beta: round(posterior.beta),
    posterior_mean: round(summary.mean),
    ci_low: round(summary.interval.low),
    ci_high: round(summary.interval.high),
    low_evidence: isLowEvidence(n, summary.interval),
    data_status: hasDataSource ? "observed" : "no_data_source",
  };
}

export function computeStageEstimates(
  counts: StageCounts,
  prior: BetaParameters,
  shrinkageStrength: number,
): ProbabilityEstimate[] {
  const org = counts.organisation;
  const out = [estimate(counts.stage, "organisation", "", prior, "configured", org, counts.has_data_source)];
  const segments: [SegmentType, readonly (OutcomeCounts & { key: string })[]][] = [
    ["industry", counts.industries],
    ["state", counts.states],
  ];
  for (const [type, rows] of segments) {
    for (const row of [...rows].sort((a, b) => a.key.localeCompare(b.key))) {
      if (row.successes + row.failures + row.pending === 0) continue;
      const segmentPrior = shrinkagePrior({
        parentSuccesses: org.successes,
        parentFailures: org.failures,
        segmentSuccesses: row.successes,
        segmentFailures: row.failures,
        strength: shrinkageStrength,
        base: prior,
      });
      out.push(estimate(counts.stage, type, row.key, segmentPrior, "shrinkage", row, counts.has_data_source));
    }
  }
  return out;
}

/** Wire shape accepted by public.record_probability_estimates. */
export const probabilityEstimateSchema = z.strictObject({
  stage: z.enum(PROBABILITY_STAGE_KEYS as [ProbabilityStage, ...ProbabilityStage[]]),
  segment_type: z.enum(SEGMENT_TYPES),
  segment_key: z.string().max(40),
  prior_alpha: z.number().positive(),
  prior_beta: z.number().positive(),
  prior_source: z.enum(["configured", "shrinkage"]),
  successes: z.number().int().min(0),
  failures: z.number().int().min(0),
  pending: z.number().int().min(0),
  posterior_alpha: z.number().positive(),
  posterior_beta: z.number().positive(),
  posterior_mean: z.number().min(0).max(1),
  ci_low: z.number().min(0).max(1),
  ci_high: z.number().min(0).max(1),
  low_evidence: z.boolean(),
  data_status: z.enum(["observed", "no_data_source"]),
});
