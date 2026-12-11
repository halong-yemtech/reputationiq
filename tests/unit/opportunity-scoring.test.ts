import { describe, expect, it } from "vitest";
import { PROBABILITY_STAGE_KEYS } from "@/lib/intelligence/stages";
import {
  DEFAULT_SCORING_CONFIG,
  SCORE_COMPONENTS,
  chooseEstimates,
  computeOpportunityScore,
  scoringConfigSchema,
  type ScoreInput,
  type ScoringConfig,
  type StageEstimate,
} from "@/lib/intelligence/scoring";

const input = (over: Partial<ScoreInput> = {}): ScoreInput => ({
  industry_key: "plumbing",
  has_phone: true,
  has_website: false,
  reported_review_count: 30,
  retrieved_count: 30,
  dataset: "complete",
  negative_share: 0.2,
  recent_negative_count: 2,
  confirmed_cases: 2,
  flagged_unverified: 2,
  costs_to_date_micros: 75_000,
  ...over,
});

const fixed = (means: Partial<Record<(typeof PROBABILITY_STAGE_KEYS)[number], number>>) =>
  Object.fromEntries(
    PROBABILITY_STAGE_KEYS.map((s) => [
      s,
      { mean: means[s] ?? 0.5, n: 100, low_evidence: false, segment_type: "organisation" } satisfies StageEstimate,
    ]),
  ) as Record<(typeof PROBABILITY_STAGE_KEYS)[number], StageEstimate>;

describe("scoring configuration", () => {
  it("accepts the default and rejects unknown keys, zero weights and bad ranges", () => {
    expect(scoringConfigSchema.parse(DEFAULT_SCORING_CONFIG)).toEqual(DEFAULT_SCORING_CONFIG);
    expect(scoringConfigSchema.safeParse({ ...DEFAULT_SCORING_CONFIG, extra: 1 }).success).toBe(false);
    const zero = Object.fromEntries(SCORE_COMPONENTS.map((c) => [c, 0]));
    expect(scoringConfigSchema.safeParse({ ...DEFAULT_SCORING_CONFIG, weights: zero }).success).toBe(false);
    expect(
      scoringConfigSchema.safeParse({
        ...DEFAULT_SCORING_CONFIG,
        economics: { ...DEFAULT_SCORING_CONFIG.economics, price_per_case_cents: 12.5 },
      }).success,
    ).toBe(false);
    expect(
      scoringConfigSchema.safeParse({
        ...DEFAULT_SCORING_CONFIG,
        industry_suitability: { default: 50, by_industry: { not_an_industry: 10 } },
      }).success,
    ).toBe(false);
  });
});

describe("expected value (STATISTICAL_MODELS.md §6)", () => {
  // Hand-computed case: every stage 0.5 except those set below.
  const estimates = fixed({
    email_delivery: 0.9,
    reply: 0.2,
    positive_reply: 0.5,
    agreement: 0.5,
    dispute_success: 0.4,
    payment: 0.9,
    flag_confirmation: 0.5,
    suitable_prospect: 0.3,
  });
  const result = computeOpportunityScore(DEFAULT_SCORING_CONFIG, input(), estimates);

  it("chains only the documented funnel and discounts unverified flags", () => {
    expect(result.probabilities.agreement_chain).toBeCloseTo(0.9 * 0.2 * 0.5 * 0.5, 10);
    expect(result.expected_cases).toBe(3); // 2 confirmed + 2 × 0.5
  });

  it("computes revenue and each cost in whole micros", () => {
    const pAgree = 0.045;
    // 0.045 × 3 × 0.4 × 0.9 × $250
    expect(result.expected_revenue_micros).toBe(Math.round(pAgree * 3 * 0.4 * 0.9 * 250_000_000));
    expect(result.expected_revenue_micros).toBe(12_150_000);
    const perMinute = 45_000_000 / 60;
    expect(result.expected_costs_micros).toEqual({
      acquisition: 75_000 + 3 * 1_000,
      negotiation: Math.round(0.09 * (50_000 + 20 * perMinute)),
      delivery: Math.round(pAgree * 3 * 25 * perMinute),
      monitoring: Math.round(pAgree * 3 * 6 * 25_000),
      collection: Math.round(pAgree * (1 - 0.6 ** 3) * (500_000 + 1_000)),
    });
    const c = result.expected_costs_micros;
    expect(result.expected_contribution_micros).toBe(
      result.expected_revenue_micros - c.acquisition - c.negotiation - c.delivery - c.monitoring - c.collection,
    );
    for (const value of [result.expected_revenue_micros, result.expected_contribution_micros, ...Object.values(c)]) {
      expect(Number.isInteger(value)).toBe(true);
    }
  });

  it("produces a bounded weighted score with every component in range", () => {
    expect(result.score).toBeGreaterThanOrEqual(0);
    expect(result.score).toBeLessThanOrEqual(100);
    for (const c of SCORE_COMPONENTS) {
      expect(result.components[c]).toBeGreaterThanOrEqual(0);
      expect(result.components[c]).toBeLessThanOrEqual(100);
    }
    expect(result.components.historical_conversion).toBe(30);
    expect(result.components.contact_availability).toBe(50);
    expect(result.components.legitimate_cases).toBe(60);
  });

  it("follows the configured weights", () => {
    const onlyCases: ScoringConfig = {
      ...DEFAULT_SCORING_CONFIG,
      weights: Object.fromEntries(SCORE_COMPONENTS.map((c) => [c, c === "legitimate_cases" ? 1 : 0])) as ScoringConfig["weights"],
    };
    expect(computeOpportunityScore(onlyCases, input(), estimates).score).toBe(60);
  });
});

describe("evidence limits", () => {
  it("never scales a provider sample up to the reported review count", () => {
    const sample = computeOpportunityScore(
      DEFAULT_SCORING_CONFIG,
      input({ reported_review_count: 400, retrieved_count: 40, dataset: "sample" }),
      fixed({}),
    );
    const complete = computeOpportunityScore(DEFAULT_SCORING_CONFIG, input(), fixed({}));
    expect(sample.expected_cases).toBe(complete.expected_cases);
    expect(sample.flags).toContain("sample_only");
  });

  it("is worth nothing without cases, and costs are still counted", () => {
    const none = computeOpportunityScore(
      DEFAULT_SCORING_CONFIG,
      input({ confirmed_cases: 0, flagged_unverified: 0, retrieved_count: 0, dataset: "none", negative_share: null }),
      fixed({}),
    );
    expect(none.expected_revenue_micros).toBe(0);
    expect(none.expected_contribution_micros).toBeLessThan(0);
    expect(none.components.contribution_margin).toBe(0);
    expect(none.components.reputation_indicators).toBe(0);
    expect(none.flags).toEqual(expect.arrayContaining(["no_reviews"]));
    expect(none.flags).not.toContain("unverified_cases");
  });

  it("falls back from industry to organisation to the prior, and says so", () => {
    const chosen = chooseEstimates(
      DEFAULT_SCORING_CONFIG,
      [
        { stage: "suitable_prospect", segment_type: "organisation", segment_key: "", posterior_mean: 0.3, successes: 3, failures: 7, low_evidence: true },
        { stage: "suitable_prospect", segment_type: "industry", segment_key: "plumbing", posterior_mean: 0.35, successes: 1, failures: 1, low_evidence: true },
        { stage: "email_delivery", segment_type: "organisation", segment_key: "", posterior_mean: 0.95, successes: 0, failures: 0, low_evidence: true },
      ],
      "plumbing",
    );
    expect(chosen.suitable_prospect).toMatchObject({ mean: 0.35, n: 2, segment_type: "industry" });
    expect(chosen.email_delivery).toMatchObject({ mean: 0.95, n: 0, segment_type: "organisation" });
    expect(chosen.reply).toMatchObject({ mean: 0.1, n: 0, segment_type: "prior" });
    const result = computeOpportunityScore(DEFAULT_SCORING_CONFIG, input(), chosen);
    expect(result.flags).toEqual(expect.arrayContaining(["prior_only", "low_evidence", "unverified_cases"]));
  });
});
