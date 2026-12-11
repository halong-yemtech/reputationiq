/**
 * The separated stage probabilities of specification §8 (and the review-flag
 * confirmation rate used for expected cases). Each is a conditional
 * probability with its own unit of analysis (STATISTICAL_MODELS.md §2, §6.1).
 * Mirrored by the check constraint on public.probability_estimates.stage and
 * by private.probability_stages() and public.statistics_outcome_counts (tests/db/parity.test.ts).
 *
 * `dataPhase` is the phase that brings the stage's outcome data. Until then
 * the estimate is the configured prior alone (n = 0), and the UI says so.
 */
export const PROBABILITY_STAGES = [
  {
    key: "suitable_prospect",
    label: "Suitable prospect",
    condition: "Qualified, among assessed opportunities a person decided on",
    unit: "business",
    dataPhase: 3,
  },
  {
    key: "email_delivery",
    label: "Email delivered",
    condition: "Delivered, given sent",
    unit: "message",
    dataPhase: 4,
  },
  {
    key: "reply",
    label: "Reply",
    condition: "Replied, given an email was delivered",
    unit: "business",
    dataPhase: 4,
  },
  {
    key: "positive_reply",
    label: "Positive reply",
    condition: "Positive, given a reply",
    unit: "business",
    dataPhase: 5,
  },
  {
    key: "agreement",
    label: "Commercial agreement",
    condition: "Agreement accepted, given a positive reply",
    unit: "business",
    dataPhase: 5,
  },
  {
    key: "dispute_success",
    label: "Eligible dispute succeeds",
    condition: "Verified success, given an agreed eligible case",
    unit: "review_case",
    dataPhase: 6,
  },
  {
    key: "payment",
    label: "Payment received",
    condition: "Paid, given a verified success was invoiced",
    unit: "invoice",
    dataPhase: 7,
  },
  {
    key: "flag_confirmation",
    label: "Flag confirmed by a person",
    condition: "A person confirmed a potential violation the assessor flagged",
    unit: "review_assessment",
    dataPhase: 3,
  },
] as const;

export type ProbabilityStage = (typeof PROBABILITY_STAGES)[number]["key"];
export const PROBABILITY_STAGE_KEYS = PROBABILITY_STAGES.map((s) => s.key) as ProbabilityStage[];

export const SEGMENT_TYPES = ["organisation", "industry", "state"] as const;
export type SegmentType = (typeof SEGMENT_TYPES)[number];

const BY_KEY = new Map<string, (typeof PROBABILITY_STAGES)[number]>(PROBABILITY_STAGES.map((s) => [s.key, s]));

export function stageInfo(key: string) {
  return BY_KEY.get(key);
}

export function isProbabilityStage(value: string): value is ProbabilityStage {
  return BY_KEY.has(value);
}
