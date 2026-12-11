import { z } from "zod";
import { INDUSTRY_KEYS, type IndustryKey } from "@/lib/discovery/reference";
import { PROBABILITY_STAGE_KEYS, type ProbabilityStage } from "./stages";

/**
 * Opportunity scoring (specification §8, STATISTICAL_MODELS.md §6).
 *
 * - The score (0–100) is a configurable weighted mean of ten components.
 * - The expected monetary value uses the separated stage probabilities, each a
 *   conditional probability with its own unit (stages.ts). They are chained
 *   only along the documented funnel: P(agreement) = P(delivery) ×
 *   P(reply | delivery) × P(positive | reply) × P(agreement | positive).
 * - P(suitable prospect) is shown on its own and feeds the "historical
 *   conversion" component; it is never multiplied into the expected value.
 * - Expected cases count only reviews actually retrieved and assessed. A
 *   provider's sample is never scaled up to the reported review count.
 * - Compliance eligibility is separate. Nothing here can make an opportunity
 *   eligible, and the database refuses to qualify one that is not.
 *
 * Money: the planning price is integer cents (customer money); every cost and
 * expected value is integer AUD micros. Probabilities are only multiplied as
 * floats and rounded once, to whole micros.
 */
/** Version of this scoring code, stored with every score next to the model version it used. */
export const SCORER_VERSION = "1.0.0";

export const SCORE_COMPONENTS = [
  "industry_suitability",
  "business_size",
  "contact_availability",
  "reputation_indicators",
  "legitimate_cases",
  "service_revenue",
  "acquisition_cost",
  "operational_cost",
  "historical_conversion",
  "contribution_margin",
] as const;
export type ScoreComponent = (typeof SCORE_COMPONENTS)[number];

export const SCORE_COMPONENT_LABELS: Record<ScoreComponent, string> = {
  industry_suitability: "Industry suitability",
  business_size: "Business size",
  contact_availability: "Contact details on record",
  reputation_indicators: "Reputation indicators",
  legitimate_cases: "Potential legitimate cases",
  service_revenue: "Expected service revenue",
  acquisition_cost: "Acquisition cost (lower is better)",
  operational_cost: "Operational cost (lower is better)",
  historical_conversion: "Historical conversion",
  contribution_margin: "Expected contribution",
};

export const SCORE_FLAGS = ["sample_only", "no_reviews", "prior_only", "low_evidence", "unverified_cases"] as const;
export type ScoreFlag = (typeof SCORE_FLAGS)[number];

export const SCORE_FLAG_LABELS: Record<ScoreFlag, string> = {
  sample_only: "Reviews are a provider sample, not the full set",
  no_reviews: "No reviews retrieved",
  prior_only: "Some probabilities are assumptions with no observed outcomes yet",
  low_evidence: "Some probabilities rest on little data",
  unverified_cases: "Includes flags a person has not verified",
};

const MAX_MICROS = 1_000_000_000_000; // $1,000,000
const score100 = z.number().int().min(0).max(100);
const micros = z.number().int().min(0).max(MAX_MICROS);
const betaPrior = z.strictObject({
  alpha: z.number().positive().max(10_000),
  beta: z.number().positive().max(10_000),
});

const weightsShape = Object.fromEntries(SCORE_COMPONENTS.map((c) => [c, score100])) as Record<ScoreComponent, typeof score100>;
const priorsShape = Object.fromEntries(PROBABILITY_STAGE_KEYS.map((s) => [s, betaPrior])) as Record<
  ProbabilityStage,
  typeof betaPrior
>;

/** Mirror of private.validate_scoring_config(); tests/db/parity.test.ts checks both accept and reject alike. */
export const scoringConfigSchema = z.strictObject({
  weights: z
    .strictObject(weightsShape)
    .refine((w) => Object.values(w).some((v) => v > 0), { message: "At least one weight must be above zero." }),
  industry_suitability: z.strictObject({
    default: score100,
    by_industry: z.partialRecord(z.enum(INDUSTRY_KEYS as [IndustryKey, ...IndustryKey[]]), score100),
  }),
  references: z.strictObject({
    /** Review count at which "business size" reaches 100 (log scale). */
    size_reviews: z.number().int().min(1).max(100_000),
    /** Expected legitimate cases at which "potential legitimate cases" reaches 100. */
    full_cases: z.number().min(0.1).max(100),
    full_revenue_micros: micros.min(1),
    full_contribution_micros: micros.min(1),
    /** Expected cost at which the cost components fall to 0. */
    zero_acquisition_micros: micros.min(1),
    zero_operational_micros: micros.min(1),
  }),
  economics: z.strictObject({
    /** A planning assumption for scoring only, excluding GST. Never a quoted price or term. */
    price_per_case_cents: z.number().int().min(0).max(10_000_000),
    expected_messages: z.number().min(0).max(20),
    email_cost_micros: micros,
    contact_lookup_cost_micros: micros,
    ai_negotiation_cost_micros: micros,
    support_minutes: z.number().min(0).max(600),
    labour_rate_micros_per_hour: micros,
    assessment_minutes_per_case: z.number().min(0).max(600),
    reporting_minutes_per_case: z.number().min(0).max(600),
    checks_per_case: z.number().min(0).max(100),
    check_cost_micros: micros,
    payment_processing_micros: micros,
    reminders_per_invoice: z.number().min(0).max(20),
  }),
  priors: z.strictObject(priorsShape),
  /** m, the shrinkage strength for segment estimates, in pseudo-observations. */
  shrinkage_strength: z.number().min(1).max(1000),
});
export type ScoringConfig = z.infer<typeof scoringConfigSchema>;

/**
 * Seeded as each organisation's first model version. Priors are deliberately
 * weak (α + β = 10 at most) planning assumptions, shown as such until outcome
 * data replaces them. The planning price is an assumption for ranking, not a
 * price: AI and automation never set prices or terms.
 */
export const DEFAULT_SCORING_CONFIG: ScoringConfig = {
  weights: {
    industry_suitability: 10,
    business_size: 5,
    contact_availability: 5,
    reputation_indicators: 10,
    legitimate_cases: 20,
    service_revenue: 10,
    acquisition_cost: 5,
    operational_cost: 5,
    historical_conversion: 10,
    contribution_margin: 20,
  },
  industry_suitability: { default: 50, by_industry: {} },
  references: {
    size_reviews: 200,
    full_cases: 5,
    full_revenue_micros: 1_000_000_000,
    full_contribution_micros: 500_000_000,
    zero_acquisition_micros: 20_000_000,
    zero_operational_micros: 200_000_000,
  },
  economics: {
    price_per_case_cents: 25_000,
    expected_messages: 3,
    email_cost_micros: 1_000,
    contact_lookup_cost_micros: 0,
    ai_negotiation_cost_micros: 50_000,
    support_minutes: 20,
    labour_rate_micros_per_hour: 45_000_000,
    assessment_minutes_per_case: 15,
    reporting_minutes_per_case: 10,
    checks_per_case: 6,
    check_cost_micros: 25_000,
    payment_processing_micros: 500_000,
    reminders_per_invoice: 1,
  },
  priors: {
    suitable_prospect: { alpha: 1, beta: 1 },
    email_delivery: { alpha: 9, beta: 1 },
    reply: { alpha: 1, beta: 9 },
    positive_reply: { alpha: 3, beta: 7 },
    agreement: { alpha: 3, beta: 7 },
    dispute_success: { alpha: 2, beta: 8 },
    payment: { alpha: 9, beta: 1 },
    flag_confirmation: { alpha: 1, beta: 1 },
  },
  shrinkage_strength: 20,
};

/** The estimate a score uses for one stage (segment-specific where one exists). */
export const stageEstimateSchema = z.strictObject({
  mean: z.number().min(0).max(1),
  n: z.number().int().min(0),
  low_evidence: z.boolean(),
  segment_type: z.enum(["organisation", "industry", "state", "prior"]),
});
export type StageEstimate = z.infer<typeof stageEstimateSchema>;

export const scoreInputSchema = z.strictObject({
  industry_key: z.string().nullable(),
  has_phone: z.boolean(),
  has_website: z.boolean(),
  reported_review_count: z.number().int().min(0).nullable(),
  retrieved_count: z.number().int().min(0),
  dataset: z.enum(["complete", "sample", "none"]),
  negative_share: z.number().min(0).max(1).nullable(),
  recent_negative_count: z.number().int().min(0),
  confirmed_cases: z.number().int().min(0),
  flagged_unverified: z.number().int().min(0),
  costs_to_date_micros: z.number().int().min(0),
});
export type ScoreInput = z.infer<typeof scoreInputSchema>;

export interface ScoreResult {
  score: number;
  components: Record<ScoreComponent, number>;
  probabilities: Record<ProbabilityStage, StageEstimate> & { agreement_chain: number };
  expected_cases: number;
  expected_revenue_micros: number;
  expected_costs_micros: {
    acquisition: number;
    negotiation: number;
    delivery: number;
    monitoring: number;
    collection: number;
  };
  expected_contribution_micros: number;
  flags: ScoreFlag[];
}

const clamp100 = (value: number) => Math.max(0, Math.min(100, Math.round(value)));
const roundTo = (value: number, places: number) => Number(value.toFixed(places));

/** Picks the most specific estimate available for each stage: industry, then organisation, then the prior. */
export function chooseEstimates(
  config: ScoringConfig,
  available: readonly {
    stage: string;
    segment_type: string;
    segment_key: string;
    posterior_mean: number;
    successes: number;
    failures: number;
    low_evidence: boolean;
  }[],
  industryKey: string | null,
): Record<ProbabilityStage, StageEstimate> {
  const out = {} as Record<ProbabilityStage, StageEstimate>;
  for (const stage of PROBABILITY_STAGE_KEYS) {
    const rows = available.filter((r) => r.stage === stage);
    const row =
      (industryKey && rows.find((r) => r.segment_type === "industry" && r.segment_key === industryKey)) ||
      rows.find((r) => r.segment_type === "organisation");
    if (row) {
      out[stage] = {
        mean: row.posterior_mean,
        n: row.successes + row.failures,
        low_evidence: row.low_evidence,
        segment_type: row.segment_type as StageEstimate["segment_type"],
      };
    } else {
      const prior = config.priors[stage];
      out[stage] = { mean: prior.alpha / (prior.alpha + prior.beta), n: 0, low_evidence: true, segment_type: "prior" };
    }
  }
  return out;
}

export function computeOpportunityScore(
  config: ScoringConfig,
  input: ScoreInput,
  estimates: Record<ProbabilityStage, StageEstimate>,
): ScoreResult {
  const e = config.economics;
  const r = config.references;
  const p = (stage: ProbabilityStage) => estimates[stage].mean;

  const reachPositive = p("email_delivery") * p("reply") * p("positive_reply");
  const pAgreement = reachPositive * p("agreement");
  const pSuccess = p("dispute_success");
  // Only retrieved, assessed reviews count; flags awaiting a person are discounted by the confirmation rate.
  const expectedCases = input.confirmed_cases + input.flagged_unverified * p("flag_confirmation");
  const labourPerMinute = e.labour_rate_micros_per_hour / 60;

  const revenue = Math.round(pAgreement * expectedCases * pSuccess * p("payment") * e.price_per_case_cents * 10_000);
  const costs = {
    acquisition: Math.round(input.costs_to_date_micros + e.expected_messages * e.email_cost_micros + e.contact_lookup_cost_micros),
    negotiation: Math.round(reachPositive * (e.ai_negotiation_cost_micros + e.support_minutes * labourPerMinute)),
    delivery: Math.round(
      pAgreement * expectedCases * (e.assessment_minutes_per_case + e.reporting_minutes_per_case) * labourPerMinute,
    ),
    monitoring: Math.round(pAgreement * expectedCases * e.checks_per_case * e.check_cost_micros),
    // One invoice per business, raised once at least one case succeeds.
    collection: Math.round(
      pAgreement *
        (1 - Math.pow(1 - pSuccess, expectedCases)) *
        (e.payment_processing_micros + e.reminders_per_invoice * e.email_cost_micros),
    ),
  };
  const operational = costs.negotiation + costs.delivery + costs.monitoring + costs.collection;
  const contribution = revenue - costs.acquisition - operational;

  const reviewCount = input.reported_review_count ?? input.retrieved_count;
  const industry = input.industry_key as IndustryKey | null;
  const components: Record<ScoreComponent, number> = {
    industry_suitability: clamp100(
      (industry && config.industry_suitability.by_industry[industry]) ?? config.industry_suitability.default,
    ),
    business_size: clamp100((100 * Math.log1p(reviewCount)) / Math.log1p(r.size_reviews)),
    // Contact details on record, which is not consent to contact (COMPLIANCE.md).
    contact_availability: (input.has_phone ? 50 : 0) + (input.has_website ? 50 : 0),
    reputation_indicators:
      input.retrieved_count === 0
        ? 0
        : clamp100(70 * Math.min(1, (input.negative_share ?? 0) / 0.3) + 30 * Math.min(1, input.recent_negative_count / 3)),
    legitimate_cases: clamp100((100 * expectedCases) / r.full_cases),
    service_revenue: clamp100((100 * revenue) / r.full_revenue_micros),
    acquisition_cost: clamp100(100 - (100 * costs.acquisition) / r.zero_acquisition_micros),
    operational_cost: clamp100(100 - (100 * operational) / r.zero_operational_micros),
    historical_conversion: clamp100(100 * p("suitable_prospect")),
    contribution_margin: contribution <= 0 ? 0 : clamp100((100 * contribution) / r.full_contribution_micros),
  };

  const totalWeight = SCORE_COMPONENTS.reduce((sum, c) => sum + config.weights[c], 0);
  const score = clamp100(SCORE_COMPONENTS.reduce((sum, c) => sum + config.weights[c] * components[c], 0) / totalWeight);

  const used: ProbabilityStage[] = [
    "email_delivery",
    "reply",
    "positive_reply",
    "agreement",
    "dispute_success",
    "payment",
    "flag_confirmation",
    "suitable_prospect",
  ];
  const flags: ScoreFlag[] = [];
  if (input.dataset === "sample") flags.push("sample_only");
  if (input.retrieved_count === 0) flags.push("no_reviews");
  if (used.some((s) => estimates[s].n === 0)) flags.push("prior_only");
  if (used.some((s) => estimates[s].n > 0 && estimates[s].low_evidence)) flags.push("low_evidence");
  if (input.flagged_unverified > 0) flags.push("unverified_cases");

  return {
    score,
    components,
    probabilities: { ...estimates, agreement_chain: roundTo(pAgreement, 8) },
    expected_cases: roundTo(expectedCases, 4),
    expected_revenue_micros: revenue,
    expected_costs_micros: costs,
    expected_contribution_micros: contribution,
    flags,
  };
}
