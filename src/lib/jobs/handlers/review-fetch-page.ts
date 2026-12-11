import { z } from "zod";
import { ProviderError } from "@/lib/providers/errors";
import { providerRuntimeSchema, reviewPageSchema } from "@/lib/providers/types";
import { resolveExecutionMode } from "@/lib/safety/live-mode";
import { DeferJob } from "../errors";
import { defineHandler, type HandlerContext } from "../types";
import { callProvider, defaultProviderDeps, failProviderCall, isFinalAttempt, type ProviderDeps } from "./provider-call";

const beginSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("skip"), reason: z.string() }),
  z.object({ action: z.literal("stop"), reason: z.string().nullish(), message: z.string().nullish() }),
  z.object({
    action: z.literal("defer"),
    reason: z.string(),
    delay_seconds: z.number().int().min(1),
    message: z.string().nullish(),
  }),
  z.object({
    action: z.literal("fetch"),
    retrieval_id: z.uuid(),
    page_seq: z.number().int().min(1),
    request_id: z.number().int(),
    business_id: z.uuid(),
    provider_business_id: z.string(),
    page_token: z.string().nullable(),
    provider: providerRuntimeSchema,
    execution_mode: z.string().nullable(),
    is_synthetic: z.boolean(),
  }),
]);

const recordSchema = z
  .object({
    duplicate: z.boolean(),
    retrieval_status: z.string().nullable(),
    recorded: z.number().int(),
    next_page_seq: z.number().int().nullable().optional(),
  })
  .loose();

const payloadSchema = z.object({ retrieval_id: z.uuid(), page_seq: z.number().int().min(1) });

/**
 * review.fetch_page: one provider page of one review retrieval.
 *
 *   review_fetch_begin    checks the retrieval, the business and the licence
 *                         (analysis use, storage, retention), then opens a
 *                         guarded provider request
 *   adapter call          mock in simulation; live adapters are not installed
 *   review_fetch_record   stores the page until the licence's retention ends,
 *                         records observations, queues the next page or, on
 *                         the last page, the assessment
 *
 * Idempotent: a page already recorded is skipped, and the record call is
 * keyed by its provider request.
 */
export function createReviewFetchPageHandler(deps: ProviderDeps = defaultProviderDeps) {
  return defineHandler({
    key: "review.fetch_page",
    description:
      "Fetches one page of a business's reviews from a data provider, stores it within the licence's retention period, then queues the next page or the assessment.",
    config: {
      category: "business",
      queue: "jobs_default",
      maxAttempts: 5,
      backoffBaseSeconds: 15,
      backoffMaxSeconds: 900,
      leaseSeconds: 120,
      timeoutMs: 40_000,
      controlKeys: ["all_automation", "provider_calls"],
      dependencyKey: null,
      subscribesTo: [],
    },
    payloadSchema,
    async run(ctx, payload) {
      try {
        return await fetchPage(ctx, payload, deps);
      } catch (error) {
        if (isFinalAttempt(ctx, error)) {
          await ctx.rpc
            .call(
              "review_fetch_fail",
              {
                p_retrieval_id: payload.retrieval_id,
                p_job_id: ctx.job.jobId,
                p_lease_token: ctx.job.leaseToken,
                p_reason: error instanceof Error ? error.message.slice(0, 400) : "The reviews could not be retrieved.",
              },
              z.unknown(),
            )
            .catch(() => undefined);
        }
        throw error;
      }
    },
  });
}

async function fetchPage(ctx: HandlerContext, payload: z.infer<typeof payloadSchema>, deps: ProviderDeps) {
  const begin = await ctx.rpc.call(
    "review_fetch_begin",
    {
      p_retrieval_id: payload.retrieval_id,
      p_page_seq: payload.page_seq,
      p_job_id: ctx.job.jobId,
      p_lease_token: ctx.job.leaseToken,
    },
    beginSchema,
  );
  if (begin.action === "skip") return { result: { skipped: begin.reason } };
  if (begin.action === "stop") return { result: { stopped: begin.reason ?? null, message: begin.message ?? null } };
  if (begin.action === "defer") throw new DeferJob(begin.reason, begin.delay_seconds);

  const runtime = begin.provider;
  const isSynthetic = begin.is_synthetic || runtime.is_synthetic;
  let outcome: "ok" | "not_found" = "ok";
  let page: z.infer<typeof reviewPageSchema> = { items: [], next_page_token: null, completeness: "complete" };
  let latencyMs = 0;
  try {
    const mode = resolveExecutionMode(begin.execution_mode, deps.deploymentLive()).mode;
    const adapter = deps.resolveProvider(runtime, mode);
    const response = await callProvider(ctx, runtime, (c) =>
      adapter.getBusinessReviews(begin.provider_business_id, begin.page_token, c),
    );
    latencyMs = response.latencyMs;
    if (response.kind === "pending") {
      throw new ProviderError("invalid_response", "The provider answered asynchronously; asynchronous review retrieval is not supported.");
    }
    if (response.kind === "not_found") {
      outcome = "not_found";
    } else {
      const parsed = reviewPageSchema.safeParse(response.data);
      if (!parsed.success) {
        throw new ProviderError(
          "invalid_response",
          `The provider's review page did not match the expected shape: ${parsed.error.issues[0]?.message ?? "invalid"}.`,
          { latencyMs },
        );
      }
      page = parsed.data;
    }
  } catch (error) {
    if (error instanceof ProviderError) return failProviderCall(ctx, begin.request_id, runtime.key, error, isSynthetic);
    throw error;
  }

  const recorded = await ctx.rpc.call(
    "review_fetch_record",
    {
      p_retrieval_id: begin.retrieval_id,
      p_page_seq: begin.page_seq,
      p_job_id: ctx.job.jobId,
      p_lease_token: ctx.job.leaseToken,
      p_request_id: begin.request_id,
      p_outcome: outcome,
      p_latency_ms: latencyMs,
      // Reviews are third-party content: passed through as data, never interpreted here.
      p_items: page.items.map((r) => ({
        provider_review_id: r.provider_review_id,
        rating: r.rating,
        text: r.text,
        published_at: r.published_at,
        author_label: r.author_label,
      })),
      p_next_page_token: page.next_page_token,
      p_completeness: outcome === "ok" ? page.completeness : null,
      p_is_synthetic: isSynthetic,
    },
    recordSchema,
  );
  return { result: { ...recorded, provider_key: runtime.key } };
}

export const reviewFetchPageHandler = createReviewFetchPageHandler();
