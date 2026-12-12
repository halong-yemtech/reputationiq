import { z } from "zod";

/**
 * A simulation scenario (specification §39): the synthetic world and the
 * behaviour of everyone outside the system (prospects, Google, the bank,
 * the email provider). Every knob has a default, so `{}` is a valid
 * scenario; the seed makes a run reproducible.
 */
const rate = (fallback: number) => z.number().min(0).max(1).default(fallback);

export const scenarioSchema = z
  .object({
    name: z.string().min(1).max(80).default("Baseline"),
    seed: z.number().int().min(0).max(2_147_483_647).default(20261211),

    // The market (mock business data provider).
    states: z.array(z.enum(["NSW", "VIC", "QLD", "WA", "SA", "TAS", "ACT", "NT"])).min(1).max(8).default(["NSW"]),
    industry_keys: z.array(z.string().min(1)).min(1).max(5).default(["plumbing"]),
    businesses_per_segment: z.number().int().min(5).max(2000).default(30),
    max_pages_per_segment: z.number().int().min(1).max(100).default(2),
    page_size: z.number().int().min(5).max(50).default(20),
    api_failure_rate: rate(0.05),
    duplicate_rate: rate(0.15),
    missing_review_rate: rate(0.05),
    /** A second discovery run while the provider is down (circuit breaker, failover, no data invented). */
    provider_downtime: z.boolean().default(true),

    // Staff decisions.
    max_qualified: z.number().int().min(1).max(10_000).default(25),

    // Email provider and prospects.
    hard_bounce_rate: rate(0.04),
    soft_bounce_rate: rate(0.02),
    complaint_rate: rate(0.01),
    reply_rate: rate(0.6),
    /** Share of delivery webhooks the provider sends again (must be deduplicated). */
    duplicate_webhook_rate: rate(0.3),
    /** Share of quoted prospects who push back on price (the system may offer an approved discount). */
    counteroffer_rate: rate(0.3),
    /** Share of quotes the prospect accepts and signs. */
    acceptance_rate: rate(0.7),

    // Google.
    removal_rate: rate(0.55),
    appeal_rate: rate(0.5),
    appeal_success_rate: rate(0.4),

    // The client's bank.
    on_time_payment_rate: rate(0.6),
    late_payment_rate: rate(0.25),
    /** Share of statement files the bank exports twice (must be deduplicated). */
    duplicate_statement_rate: rate(0.5),
  })
  .strict();
export type Scenario = z.infer<typeof scenarioSchema>;
export type ScenarioInput = z.input<typeof scenarioSchema>;

/** Named scenarios for the CLI and tests. Each stresses one part of §39. */
export const PRESET_SCENARIOS: Record<string, ScenarioInput> = {
  baseline: {},
  /** Wider market, more leads: exercises every branch (discounts, appeals, late and unpaid invoices). */
  full: {
    name: "Full lifecycle",
    states: ["NSW", "VIC"],
    industry_keys: ["plumbing", "electrical"],
    businesses_per_segment: 40,
    max_pages_per_segment: 2,
    max_qualified: 80,
  },
  low_delivery: { name: "Low delivery", hard_bounce_rate: 0.3, soft_bounce_rate: 0.15, complaint_rate: 0.03 },
  hostile_market: { name: "Hostile market", reply_rate: 0.8, acceptance_rate: 0.2, complaint_rate: 0.05 },
  unreliable_providers: { name: "Unreliable providers", api_failure_rate: 0.3, duplicate_rate: 0.35, missing_review_rate: 0.25 },
  // Test data for a development project (`pnpm seed:hosted`): many businesses and reviews, every stage populated.
  seed: {
    name: "Seed data", states: ["NSW", "VIC", "QLD", "WA"], industry_keys: ["plumbing", "electrical", "dental", "cafes", "beauty"],
    businesses_per_segment: 100, max_pages_per_segment: 5, page_size: 20, max_qualified: 200,
    reply_rate: 0.6, acceptance_rate: 0.7, on_time_payment_rate: 0.6, late_payment_rate: 0.25,
  },
  // These two need enough agreements for their rates to show, so prospects reply and accept readily.
  tough_google: {
    name: "Tough Google", removal_rate: 0.15, appeal_rate: 0.8, appeal_success_rate: 0.1,
    max_qualified: 40, reply_rate: 0.7, acceptance_rate: 0.9,
  },
  slow_payers: {
    name: "Slow payers", on_time_payment_rate: 0.2, late_payment_rate: 0.4, removal_rate: 0.9,
    max_qualified: 40, reply_rate: 0.7, acceptance_rate: 0.9,
  },
};

/** Payment behaviour drawn for one invoice. */
export type PaymentBehaviour = "on_time" | "late" | "unpaid";

export function paymentBehaviour(u: number, s: Pick<Scenario, "on_time_payment_rate" | "late_payment_rate">): PaymentBehaviour {
  if (u < s.on_time_payment_rate) return "on_time";
  if (u < s.on_time_payment_rate + s.late_payment_rate) return "late";
  return "unpaid";
}
