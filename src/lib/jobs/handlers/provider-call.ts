import { z } from "zod";
import { isPermanentProviderError, outcomeForProviderError, ProviderError } from "@/lib/providers/errors";
import { resolveBusinessDataProvider, type ProviderResolver } from "@/lib/providers/registry";
import type { CallContext, ProviderRuntime } from "@/lib/providers/types";
import { deploymentLiveFlag } from "@/lib/safety/live-mode";
import { DeferJob, PermanentError, RetryableError } from "../errors";
import type { HandlerContext } from "../types";

/**
 * Shared plumbing for handlers that call a data provider. The database
 * decides whether a call may happen (provider_call_begin: approval, permitted
 * use, rate limits, budgets, circuit breaker) and records its outcome; this
 * module runs the call itself with a time limit and turns failures into the
 * job's next step.
 */
export interface ProviderDeps {
  resolveProvider: ProviderResolver;
  /** Deployment flag LIVE_SIDE_EFFECTS_ENABLED (both it and the organisation must be live). */
  deploymentLive: () => boolean;
}

export const defaultProviderDeps: ProviderDeps = {
  resolveProvider: resolveBusinessDataProvider,
  deploymentLive: () => deploymentLiveFlag(),
};

/** Per-call cap so a call, plus recording it, fits inside the handler's time limit. */
export const PROVIDER_CALL_CAP_MS = 25_000;

export const providerFinishSchema = z
  .object({ duplicate: z.boolean().optional(), status: z.string().optional(), cost_micros: z.number().optional() })
  .loose();

/** Runs one adapter call with the provider's timeout; anything thrown becomes a ProviderError. */
export async function callProvider<T>(
  ctx: HandlerContext,
  runtime: ProviderRuntime,
  call: (callCtx: CallContext) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(runtime.timeout_ms, PROVIDER_CALL_CAP_MS));
  const signal = AbortSignal.any([ctx.signal, controller.signal]);
  try {
    return await call({ signal, attempt: ctx.job.attempt });
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    if (signal.aborted) throw new ProviderError("timeout", "The provider did not answer in time.");
    throw new ProviderError("unavailable", error instanceof Error ? error.message : "The provider call failed.");
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Records a failed (or unsent) call against its provider request, then
 * throws the job's next step: defer on rate limits, stop on errors that will
 * not improve, otherwise retry with backoff.
 */
export async function failProviderCall(
  ctx: HandlerContext,
  requestId: number,
  providerKey: string,
  error: ProviderError,
  isSynthetic: boolean,
): Promise<never> {
  await ctx.rpc.call(
    "finish_provider_request",
    {
      p_request_id: requestId,
      p_job_id: ctx.job.jobId,
      p_lease_token: ctx.job.leaseToken,
      p_outcome: outcomeForProviderError(error.kind),
      p_http_status: error.options.httpStatus ?? null,
      p_latency_ms: error.options.latencyMs ?? null,
      p_error: error.message.slice(0, 500),
      p_is_synthetic: isSynthetic,
    },
    providerFinishSchema,
  );
  if (error.kind === "rate_limited") {
    throw new DeferJob(`rate_limited:provider:${providerKey}`, error.options.retryAfterSeconds ?? 30);
  }
  if (isPermanentProviderError(error.kind)) throw new PermanentError(error.message);
  throw new RetryableError(error.message, error.options.retryAfterSeconds);
}

/** True when this attempt is the job's last chance (a failure now dead-letters it). */
export function isFinalAttempt(ctx: HandlerContext, error: unknown): boolean {
  if (error instanceof DeferJob) return false;
  return error instanceof PermanentError || ctx.job.attempt >= ctx.job.maxAttempts;
}
