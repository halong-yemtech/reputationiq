import { z } from "zod";
import { inputSha256, resolveAiModel } from "@/lib/ai/models";
import { CLASSIFY_PROMPT, PROMPT_VERSION } from "@/lib/ai/negotiation";
import { PermanentError } from "../errors";
import { defineHandler } from "../types";

const beginSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("skip"), reason: z.string() }),
  z.object({
    action: z.literal("classify"),
    category: z.string(),
    subject: z.string().nullable(),
    text: z.string().nullable(),
    in_negotiation: z.boolean(),
    is_synthetic: z.boolean(),
    model: z.string(),
    effort: z.enum(["low", "medium", "high", "xhigh", "max"]),
  }),
]);

const recordSchema = z.object({ outcome: z.string() }).loose();

/**
 * ai.classify_inbound: runs after the rules classified a matched reply. When
 * the rules could not tell (category unknown), the model classifies it; the
 * text is passed as untrusted data, never as instructions. Either way the
 * database applies the commercial effect: a commercial reply on a qualified,
 * eligible lead starts a negotiation (stopping sequences) and asks for a
 * reply proposal; unsubscribe, complaint and decline close it.
 */
export const aiClassifyInboundHandler = defineHandler({
  key: "ai.classify_inbound",
  description: "Classifies a reply that the rules could not (AI, structured output) and starts or updates negotiations.",
  config: {
    category: "business",
    queue: "jobs_default",
    maxAttempts: 5,
    backoffBaseSeconds: 15,
    backoffMaxSeconds: 900,
    leaseSeconds: 90,
    timeoutMs: 40_000,
    controlKeys: ["all_automation"],
    dependencyKey: null,
    subscribesTo: ["email.replied"],
  },
  payloadSchema: z.object({ event_id: z.uuid() }),
  async run(ctx, payload) {
    const event = ctx.job.event;
    if (!event || event.id !== payload.event_id || event.event_type !== "email.replied") {
      throw new PermanentError("Classification job is not linked to its email.replied event.");
    }
    const lease = { p_job_id: ctx.job.jobId, p_lease_token: ctx.job.leaseToken };
    const begin = await ctx.rpc.call("ai_classify_begin", { p_inbound_id: event.entity_id, ...lease }, beginSchema);
    if (begin.action === "skip") return { result: { skipped: begin.reason } };

    if (begin.category !== "unknown") {
      const recorded = await ctx.rpc.call(
        "ai_classify_record",
        { p_inbound_id: event.entity_id, ...lease, p_result: { category: begin.category, model_key: "rules" } },
        recordSchema,
      );
      return { result: { source: "rules", ...recorded } };
    }

    const model = resolveAiModel();
    const input = { subject: begin.subject, text: begin.text };
    const out = await model.classify(input, { model: begin.model, effort: begin.effort, signal: ctx.signal });
    const result = out.ok
      ? { category: out.output.category, reasons: out.output.reasons, output: out.output }
      : { category: "unknown", reasons: [`Model did not classify: ${out.reason}.`], output: { category: "unknown", failure: out.reason } };
    const recorded = await ctx.rpc.call(
      "ai_classify_record",
      {
        p_inbound_id: event.entity_id,
        ...lease,
        p_result: {
          ...result,
          model_key: out.model_key,
          model_name: out.model_name,
          prompt_version: PROMPT_VERSION,
          input_sha256: inputSha256({ prompt: CLASSIFY_PROMPT, ...input }),
          usage: out.usage,
        },
      },
      recordSchema,
    );
    return { result: { source: out.model_key, ...recorded } };
  },
});
