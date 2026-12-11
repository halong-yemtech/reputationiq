import { z } from "zod";
import { ProviderError } from "@/lib/providers/errors";
import { providerRuntimeSchema, searchPageSchema } from "@/lib/providers/types";
import { resolveExecutionMode } from "@/lib/safety/live-mode";
import { DeferJob } from "../errors";
import { defineHandler, type HandlerContext } from "../types";
import { callProvider, defaultProviderDeps, failProviderCall, isFinalAttempt, type ProviderDeps } from "./provider-call";

const beginSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("skip"), reason: z.string() }),
  z.object({ action: z.literal("stop"), reason: z.string(), message: z.string().nullish() }),
  z.object({
    action: z.literal("defer"),
    reason: z.string(),
    delay_seconds: z.number().int().min(1),
    message: z.string().nullish(),
  }),
  z.object({
    action: z.literal("fetch"),
    run_id: z.uuid(),
    page_seq: z.number().int().min(1),
    request_id: z.number().int(),
    segment: z.object({
      index: z.number().int().min(0),
      state: z.string(),
      industry_key: z.string(),
      page_token: z.string().nullable(),
    }),
    criteria: z.record(z.string(), z.unknown()),
    page_size: z.number().int().min(1).max(50),
    provider: providerRuntimeSchema,
    execution_mode: z.string().nullable(),
    is_synthetic: z.boolean(),
  }),
]);

const recordSchema = z
  .object({
    duplicate: z.boolean(),
    run_status: z.string(),
    businesses_new: z.number().int().optional(),
    businesses_matched: z.number().int().optional(),
    businesses_filtered: z.number().int().optional(),
    candidates_created: z.number().int().optional(),
    segment_stop_reason: z.string().nullable().optional(),
    next_page_seq: z.number().int().nullable().optional(),
  })
  .loose();

const payloadSchema = z.object({ run_id: z.uuid(), page_seq: z.number().int().min(1) });

/**
 * discovery.fetch_page: one provider page of one discovery run.
 *
 *   discovery_begin_page   checks the run, its budget and the provider gate,
 *                          fails over to the fallback provider if the primary's
 *                          circuit is open, and opens a provider request
 *   adapter call           mock in simulation; live adapters are not installed
 *   discovery_record_page  deduplicates and stores the page, advances the
 *                          checkpoint and queues the next page
 *
 * Idempotent: a page that was already recorded is skipped; a retried attempt
 * opens a new provider request (the old one is abandoned and costed).
 */
export function createDiscoveryFetchPageHandler(deps: ProviderDeps = defaultProviderDeps) {
  return defineHandler({
    key: "discovery.fetch_page",
    description:
      "Fetches one page of discovery results from a data provider, deduplicates and records it, then queues the next page.",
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
          // Mark the run failed (resumable from its checkpoint) before the job dead-letters.
          await ctx.rpc
            .call(
              "discovery_fail_run",
              {
                p_run_id: payload.run_id,
                p_job_id: ctx.job.jobId,
                p_lease_token: ctx.job.leaseToken,
                p_reason: error instanceof Error ? error.message.slice(0, 400) : "The page could not be fetched.",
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
    "discovery_begin_page",
    { p_run_id: payload.run_id, p_page_seq: payload.page_seq, p_job_id: ctx.job.jobId, p_lease_token: ctx.job.leaseToken },
    beginSchema,
  );
  if (begin.action === "skip") return { result: { skipped: begin.reason } };
  if (begin.action === "stop") return { result: { stopped: begin.reason, message: begin.message ?? null } };
  if (begin.action === "defer") throw new DeferJob(begin.reason, begin.delay_seconds);

  const { provider: runtime, segment } = begin;
  let page: z.infer<typeof searchPageSchema>;
  let latencyMs = 0;
  try {
    const mode = resolveExecutionMode(begin.execution_mode, deps.deploymentLive()).mode;
    const adapter = deps.resolveProvider(runtime, mode);
    const response = await callProvider(ctx, runtime, (c) =>
      adapter.searchBusinesses(
        {
          state: segment.state,
          industry_key: segment.industry_key,
          criteria: begin.criteria,
          page_size: begin.page_size,
          page_token: segment.page_token,
        },
        c,
      ),
    );
    latencyMs = response.latencyMs;
    if (response.kind === "pending") {
      throw new ProviderError("invalid_response", "The provider answered asynchronously; asynchronous search is not supported.");
    }
    if (response.kind === "not_found") {
      page = { items: [], next_page_token: null, completeness: "complete" };
    } else {
      const parsed = searchPageSchema.safeParse(response.data);
      if (!parsed.success) {
        throw new ProviderError("invalid_response", `The provider's page did not match the expected shape: ${parsed.error.issues[0]?.message ?? "invalid"}.`, {
          latencyMs,
        });
      }
      page = parsed.data;
    }
  } catch (error) {
    if (error instanceof ProviderError) {
      return failProviderCall(ctx, begin.request_id, runtime.key, error, begin.is_synthetic || runtime.is_synthetic);
    }
    throw error;
  }

  const recorded = await ctx.rpc.call(
    "discovery_record_page",
    {
      p_run_id: begin.run_id,
      p_page_seq: begin.page_seq,
      p_segment_index: segment.index,
      p_job_id: ctx.job.jobId,
      p_lease_token: ctx.job.leaseToken,
      p_request_id: begin.request_id,
      p_latency_ms: latencyMs,
      p_items: page.items,
      p_next_page_token: page.next_page_token,
      p_completeness: page.completeness,
      p_is_synthetic: begin.is_synthetic || runtime.is_synthetic,
    },
    recordSchema,
  );
  return { result: { ...recorded, provider_key: runtime.key, segment: `${segment.state}/${segment.industry_key}` } };
}

export const discoveryFetchPageHandler = createDiscoveryFetchPageHandler();
