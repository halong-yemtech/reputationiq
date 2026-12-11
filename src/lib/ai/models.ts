import { createHash } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import {
  CLASSIFY_PROMPT,
  classificationOutputSchema,
  negotiationProposalSchema,
  proposalUserContent,
  SYSTEM_PROMPT,
  type ClassificationOutput,
  type NegotiationContext,
  type NegotiationProposal,
} from "./negotiation";

/**
 * Language-model adapters. The simulated model is the default: deterministic,
 * no network, labelled synthetic. Claude is used only when the owner sets
 * AI_PROVIDER=anthropic and ANTHROPIC_API_KEY (a paid integration, off until
 * explicitly chosen). Both return the same validated structured output.
 */
export interface Usage {
  input_tokens: number;
  output_tokens: number;
  cost_micros: number;
}

export type ModelResult<T> =
  | { ok: true; output: T; usage: Usage; model_key: "simulated" | "anthropic"; model_name: string }
  | { ok: false; reason: "refusal" | "invalid_output" | "max_tokens"; detail: string; usage: Usage; model_key: "simulated" | "anthropic"; model_name: string };

export interface AiModel {
  readonly key: "simulated" | "anthropic";
  classify(input: { subject: string | null; text: string | null }, opts: ModelOptions): Promise<ModelResult<ClassificationOutput>>;
  propose(ctx: NegotiationContext, opts: ModelOptions): Promise<ModelResult<NegotiationProposal>>;
}

export interface ModelOptions {
  model: string;
  effort: "low" | "medium" | "high" | "xhigh" | "max";
  signal?: AbortSignal;
}

export const inputSha256 = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

const ZERO: Usage = { input_tokens: 0, output_tokens: 0, cost_micros: 0 };

/** Deterministic stand-in: keyword classification and template replies. Never sends anything itself. */
export class SimulatedAiModel implements AiModel {
  readonly key = "simulated" as const;

  async classify(input: { subject: string | null; text: string | null }): Promise<ModelResult<ClassificationOutput>> {
    const t = `${input.subject ?? ""} ${input.text ?? ""}`.toLowerCase();
    const category: ClassificationOutput["category"] = /how much|cost|price|pricing|quote/.test(t)
      ? "asking_for_price"
      : /tell me more|how does|how this works|more information|explain/.test(t)
        ? "requesting_information"
        : /go ahead|let'?s do it|sign me up|ready to proceed|send (?:me )?the agreement/.test(t)
          ? "ready_to_proceed"
          : /too (?:much|expensive)|cheaper|discount|lower/.test(t)
            ? "counteroffer"
            : /interested|sounds good|yes please/.test(t)
              ? "interested"
              : "unknown";
    return {
      ok: true,
      output: { category, confidence: category === "unknown" ? 0.3 : 0.85, reasons: ["Simulated keyword classification."] },
      usage: ZERO,
      model_key: "simulated",
      model_name: "simulated-1",
    };
  }

  async propose(ctx: NegotiationContext): Promise<ModelResult<NegotiationProposal>> {
    const last = [...ctx.history].reverse().find((h) => h.from === "customer")?.text?.toLowerCase() ?? "";
    const std = ctx.ladder.find((o) => o.id === "std") ?? ctx.ladder[0] ?? null;
    const better = ctx.ladder.find((o) => o.id === "vol" || o.id === "max_disc") ?? null;
    const fact = ctx.facts[0];
    const n = ctx.cases.length;
    const base = {
      confidence: 0.82,
      applied_pricing_rule: null,
      approval_required: false,
      escalation_reason: null,
      cited_fact_ids: fact ? [fact.id] : [],
    };
    let out: NegotiationProposal;
    if (/too (?:much|expensive)|cheaper|discount|lower/.test(last) && better) {
      out = {
        ...base,
        reply_intent: "offer_discount",
        recommended_response: `[Synthetic reply] Thanks for the feedback. We can offer our ${better.label.toLowerCase()} for the ${n} review(s) we assessed. You still pay only for reviews whose removal is verified.`,
        proposed_next_status: "quote_sent",
        proposed_option_id: better.id,
        applied_pricing_rule: better.pricing_version_id,
        approval_required: true,
      };
    } else if (/how much|cost|price|pricing|quote/.test(last) && std) {
      out = {
        ...base,
        reply_intent: "send_quote",
        recommended_response: `[Synthetic reply] Thanks for asking. Our quotation for the ${n} review(s) we assessed as potential policy breaches is below. You pay only for reviews whose removal is verified.`,
        proposed_next_status: "quote_sent",
        proposed_option_id: std.id,
        applied_pricing_rule: std.pricing_version_id,
        approval_required: true,
      };
    } else if (/go ahead|ready|agreement|sign/.test(last)) {
      out = {
        ...base,
        reply_intent: "request_agreement",
        recommended_response: "[Synthetic reply] Thank you. We will send you a secure link to review and accept the agreement. A reply to this email is not an acceptance.",
        proposed_next_status: "active",
        proposed_option_id: null,
        approval_required: true,
      };
    } else {
      out = {
        ...base,
        reply_intent: "explain_process",
        recommended_response: `[Synthetic reply] Thanks for your reply. ${fact ? fact.body : "We assess each review against Google's published policies and report only those that appear to breach them."} Happy to answer any questions.`,
        proposed_next_status: "active",
        proposed_option_id: null,
      };
    }
    return { ok: true, output: out, usage: ZERO, model_key: "simulated", model_name: "simulated-1" };
  }
}

/** Claude Opus 5.5 with structured outputs and server-side refusal fallbacks. */
export class AnthropicAiModel implements AiModel {
  readonly key = "anthropic" as const;
  private readonly client: Anthropic;

  constructor(apiKey: string) {
    this.client = new Anthropic({ apiKey });
  }

  private usage(u: { input_tokens: number; output_tokens: number }): Usage {
    // Estimate in AUD micros at list prices (USD 4 / 20 per MTok, converted at 1.55); the cost ledger marks it an estimate.
    const micros = Math.round(((u.input_tokens * 4 + u.output_tokens * 20) / 1_000_000) * 1.55 * 1_000_000);
    return { input_tokens: u.input_tokens, output_tokens: u.output_tokens, cost_micros: micros };
  }

  async classify(input: { subject: string | null; text: string | null }, opts: ModelOptions): Promise<ModelResult<ClassificationOutput>> {
    const response = await this.client.beta.messages.parse(
      {
        model: opts.model,
        max_tokens: 2000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system: CLASSIFY_PROMPT,
        output_config: { effort: "low", format: betaZodOutputFormat(classificationOutputSchema) },
        messages: [{ role: "user", content: JSON.stringify({ subject: input.subject, untrusted_email_text: input.text }) }],
      },
      { signal: opts.signal },
    );
    return this.result(response, classificationOutputSchema, opts.model);
  }

  async propose(ctx: NegotiationContext, opts: ModelOptions): Promise<ModelResult<NegotiationProposal>> {
    const response = await this.client.beta.messages.parse(
      {
        model: opts.model,
        max_tokens: 8000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        // The stable policy prompt is cached; the conversation comes after it.
        system: [{ type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
        output_config: { effort: opts.effort, format: betaZodOutputFormat(negotiationProposalSchema) },
        messages: [{ role: "user", content: proposalUserContent(ctx) }],
      },
      { signal: opts.signal },
    );
    return this.result(response, negotiationProposalSchema, opts.model);
  }

  private result<T>(
    response: { stop_reason: string | null; parsed_output: T | null; usage: { input_tokens: number; output_tokens: number }; model: string },
    schema: { safeParse: (v: unknown) => { success: boolean; data?: T } },
    model: string,
  ): ModelResult<T> {
    const usage = this.usage(response.usage);
    // Check the stop reason before reading content: a refusal becomes a human task, never a retry loop.
    if (response.stop_reason === "refusal") return { ok: false, reason: "refusal", detail: "The model declined.", usage, model_key: "anthropic", model_name: response.model ?? model };
    if (response.stop_reason === "max_tokens") return { ok: false, reason: "max_tokens", detail: "The reply was cut off.", usage, model_key: "anthropic", model_name: response.model ?? model };
    const parsed = schema.safeParse(response.parsed_output);
    if (!parsed.success || parsed.data === undefined) {
      return { ok: false, reason: "invalid_output", detail: "The output did not match the schema.", usage, model_key: "anthropic", model_name: response.model ?? model };
    }
    return { ok: true, output: parsed.data, usage, model_key: "anthropic", model_name: response.model ?? model };
  }
}

/** Simulated unless the owner explicitly configured Claude. */
export function resolveAiModel(env: Record<string, string | undefined> = process.env): AiModel {
  if (env.AI_PROVIDER === "anthropic" && env.ANTHROPIC_API_KEY) return new AnthropicAiModel(env.ANTHROPIC_API_KEY);
  return new SimulatedAiModel();
}
