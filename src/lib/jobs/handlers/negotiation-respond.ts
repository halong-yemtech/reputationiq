import { z } from "zod";
import { inputSha256, resolveAiModel } from "@/lib/ai/models";
import { PROMPT_VERSION, SYSTEM_PROMPT, validateProposal, type NegotiationContext, type NegotiationProposal } from "@/lib/ai/negotiation";
import { PermanentError } from "../errors";
import { defineHandler } from "../types";

const optionSchema = z
  .object({
    id: z.string(),
    label: z.string(),
    quantity: z.number().int(),
    base_unit_price_cents: z.number().int(),
    discount_bps: z.number().int(),
    unit_price_cents: z.number().int(),
    subtotal_cents: z.number().int(),
    gst_cents: z.number().int(),
    gst_rate_bps: z.number().int(),
    total_cents: z.number().int(),
    below_floor: z.boolean(),
    above_auto_discount: z.boolean(),
    below_minimum_order: z.boolean(),
    pricing_version_id: z.string(),
  })
  .loose();

const beginSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("skip"), reason: z.string() }),
  z.object({
    action: z.literal("propose"),
    negotiation: z.object({ id: z.uuid(), status: z.string() }),
    business: z.object({ name: z.string(), industry_key: z.string().nullable(), location: z.string() }),
    cases: z.array(z.object({ assessment_id: z.string(), classification: z.string().nullable(), rating: z.number() }).loose()),
    ladder: z.array(optionSchema),
    facts: z.array(z.object({ id: z.string(), title: z.string(), body: z.string() })),
    quotes: z.array(
      z.object({ quote_number: z.number(), option_id: z.string(), unit_price_cents: z.number(), total_cents: z.number(), status: z.string() }),
    ),
    history: z.array(z.object({ from: z.enum(["us", "customer"]), text: z.string().nullable() })),
    settings: z.object({ model: z.string(), effort: z.enum(["low", "medium", "high", "xhigh", "max"]) }),
    is_synthetic: z.boolean(),
  }),
]);

/** What is recorded when the model gives no usable proposal: a person takes it. */
const ESCALATE: NegotiationProposal = {
  reply_intent: "escalate",
  confidence: 0,
  recommended_response: "",
  proposed_next_status: "escalated",
  proposed_option_id: null,
  applied_pricing_rule: null,
  approval_required: true,
  escalation_reason: "other",
  cited_fact_ids: [],
};

/**
 * negotiation.respond: builds the context the database allows the model to see
 * (never the floor price), asks the model for a structured proposal, validates
 * it deterministically, and records it. The database decides from the
 * autonomy mode, kill switches, takeover and suppression whether it becomes a
 * draft, waits for approval, is sent, or is escalated.
 */
export const negotiationRespondHandler = defineHandler({
  key: "negotiation.respond",
  description: "Drafts a negotiation reply with the AI, validates it deterministically and routes it by autonomy mode.",
  config: {
    category: "business",
    queue: "jobs_default",
    maxAttempts: 5,
    backoffBaseSeconds: 15,
    backoffMaxSeconds: 900,
    leaseSeconds: 90,
    timeoutMs: 40_000,
    controlKeys: ["all_automation", "ai_replies"],
    dependencyKey: null,
    subscribesTo: ["negotiation.reply_requested"],
  },
  payloadSchema: z.object({ event_id: z.uuid() }),
  async run(ctx, payload) {
    const event = ctx.job.event;
    if (!event || event.id !== payload.event_id || event.event_type !== "negotiation.reply_requested") {
      throw new PermanentError("Reply job is not linked to its negotiation.reply_requested event.");
    }
    const lease = { p_job_id: ctx.job.jobId, p_lease_token: ctx.job.leaseToken };
    const begin = await ctx.rpc.call("negotiation_respond_begin", { p_negotiation_id: event.entity_id, ...lease }, beginSchema);
    if (begin.action === "skip") return { result: { skipped: begin.reason } };

    const context: NegotiationContext = {
      negotiation: begin.negotiation,
      business: begin.business,
      cases: begin.cases,
      ladder: begin.ladder,
      facts: begin.facts,
      quotes: begin.quotes,
      history: begin.history,
    };
    const model = resolveAiModel();
    const out = await model.propose(context, { model: begin.settings.model, effort: begin.settings.effort, signal: ctx.signal });
    const output = out.ok ? out.output : ESCALATE;
    const validation = out.ok
      ? validateProposal(output, context)
      : { ok: true, failures: [], derived: { option_id: null, escalation: "other" }, note: `No usable proposal: ${out.detail}` };

    const recorded = await ctx.rpc.call(
      "negotiation_respond_record",
      {
        p_negotiation_id: begin.negotiation.id,
        ...lease,
        p_decision: {
          output,
          validation,
          model_key: out.model_key,
          model_name: out.model_name,
          prompt_version: PROMPT_VERSION,
          input_sha256: inputSha256({ prompt: SYSTEM_PROMPT, context }),
          usage: out.usage,
        },
      },
      z.object({ decision_id: z.uuid(), status: z.string() }),
    );
    return { result: { ...recorded, model_key: out.model_key, failures: validation.failures.length } };
  },
});
