import { z } from "zod";
import { parseEventMetadata } from "@/lib/events/catalog";
import { ProviderError } from "@/lib/providers/errors";
import { businessDetailsSchema, providerRuntimeSchema, type BusinessDetails } from "@/lib/providers/types";
import { resolveExecutionMode } from "@/lib/safety/live-mode";
import { DeferJob, PermanentError } from "../errors";
import { defineHandler } from "../types";
import { callProvider, defaultProviderDeps, failProviderCall, type ProviderDeps } from "./provider-call";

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
    request_id: z.number().int(),
    business_id: z.uuid(),
    provider_business_id: z.string(),
    provider: providerRuntimeSchema,
    execution_mode: z.string().nullable(),
  }),
]);

const recordSchema = z
  .object({ duplicate: z.boolean(), outcome: z.string(), changed_fields: z.number().int() })
  .loose();

/**
 * business.refresh: re-fetches one business from a provider when staff ask
 * for it (business.refresh_requested). The database skips the call when the
 * cached details are still fresh, so the same data is never paid for twice.
 * A listing the provider no longer returns changes nothing.
 */
export function createBusinessRefreshHandler(deps: ProviderDeps = defaultProviderDeps) {
  return defineHandler({
    key: "business.refresh",
    description: "Refreshes one business from its data provider unless its cached data is still fresh.",
    config: {
      category: "business",
      queue: "jobs_default",
      maxAttempts: 5,
      backoffBaseSeconds: 15,
      backoffMaxSeconds: 900,
      leaseSeconds: 90,
      timeoutMs: 35_000,
      controlKeys: ["all_automation", "provider_calls"],
      dependencyKey: null,
      subscribesTo: ["business.refresh_requested"],
    },
    payloadSchema: z.object({ event_id: z.uuid() }),
    async run(ctx, payload) {
      const event = ctx.job.event;
      if (!event || event.id !== payload.event_id || event.event_type !== "business.refresh_requested") {
        throw new PermanentError("Refresh job is not linked to its triggering event.");
      }
      const { provider_key: providerKey } = parseEventMetadata("business.refresh_requested", event.metadata);
      const begin = await ctx.rpc.call(
        "business_refresh_begin",
        {
          p_business_id: event.entity_id,
          p_provider_key: providerKey,
          p_job_id: ctx.job.jobId,
          p_lease_token: ctx.job.leaseToken,
        },
        beginSchema,
      );
      if (begin.action === "skip") return { result: { skipped: begin.reason } };
      if (begin.action === "stop") return { result: { stopped: begin.reason, message: begin.message ?? null } };
      if (begin.action === "defer") throw new DeferJob(begin.reason, begin.delay_seconds);

      const runtime = begin.provider;
      const isSynthetic = event.is_synthetic || runtime.is_synthetic;
      let outcome: "ok" | "not_found";
      let details: BusinessDetails | null = null;
      let latencyMs = 0;
      try {
        const mode = resolveExecutionMode(begin.execution_mode, deps.deploymentLive()).mode;
        const adapter = deps.resolveProvider(runtime, mode);
        const response = await callProvider(ctx, runtime, (c) => adapter.getBusinessDetails(begin.provider_business_id, c));
        latencyMs = response.latencyMs;
        if (response.kind === "pending") {
          throw new ProviderError("invalid_response", "The provider answered asynchronously; asynchronous refresh is not supported.");
        }
        if (response.kind === "not_found") {
          outcome = "not_found";
        } else {
          const parsed = businessDetailsSchema.safeParse(response.data);
          if (!parsed.success) {
            throw new ProviderError("invalid_response", "The provider's business details did not match the expected shape.", {
              latencyMs,
            });
          }
          outcome = "ok";
          details = parsed.data;
        }
      } catch (error) {
        if (error instanceof ProviderError) return failProviderCall(ctx, begin.request_id, runtime.key, error, isSynthetic);
        throw error;
      }

      const recorded = await ctx.rpc.call(
        "business_refresh_record",
        {
          p_business_id: begin.business_id,
          p_job_id: ctx.job.jobId,
          p_lease_token: ctx.job.leaseToken,
          p_request_id: begin.request_id,
          p_outcome: outcome,
          p_latency_ms: latencyMs,
          p_details: details,
          p_completeness: details?.completeness ?? null,
          p_is_synthetic: isSynthetic,
        },
        recordSchema,
      );
      return { result: { ...recorded, provider_key: runtime.key } };
    },
  });
}

export const businessRefreshHandler = createBusinessRefreshHandler();
