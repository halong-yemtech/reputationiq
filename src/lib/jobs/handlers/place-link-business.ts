import { z } from "zod";
import { ProviderError } from "@/lib/providers/errors";
import { providerCredentialSchema } from "@/lib/providers/registry";
import { placeCandidatesSchema, placeMatchSchema, providerRuntimeSchema, type PlaceQuery } from "@/lib/providers/types";
import { resolveExecutionMode } from "@/lib/safety/live-mode";
import { DeferJob, PermanentError } from "../errors";
import { defineHandler, type HandlerContext } from "../types";
import { callProvider, defaultProviderDeps, failProviderCall, isFinalAttempt, type ProviderDeps } from "./provider-call";

const placeQuerySchema = z.object({
  name: z.string(),
  street: z.string().nullable(),
  suburb: z.string().nullable(),
  state: z.string().nullable(),
  postcode: z.string().nullable(),
  latitude: z.coerce.number().nullable(),
  longitude: z.coerce.number().nullable(),
});

const stepSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("skip"), reason: z.string() }),
  z.object({ action: z.literal("done"), status: z.string(), duplicate: z.boolean().optional() }),
  z.object({ action: z.literal("stop"), reason: z.string(), message: z.string().nullish() }),
  z.object({
    action: z.literal("defer"),
    reason: z.string(),
    delay_seconds: z.number().int().min(1),
    message: z.string().nullish(),
  }),
  z.object({
    action: z.literal("call"),
    step: z.enum(["find", "check"]),
    request_id: z.number().int(),
    place_id: z.string().nullable(),
    business: placeQuerySchema,
    provider: providerRuntimeSchema,
    execution_mode: z.string().nullable(),
    is_synthetic: z.boolean(),
  }),
]);
type Step = z.infer<typeof stepSchema>;

const payloadSchema = z.object({ business_id: z.uuid() });

/** At most: one search and two address checks. */
const MAX_STEPS = 4;
/** Per call, so three calls and their recording fit inside timeoutMs. */
const CALL_CAP_MS = 10_000;

/**
 * place.link_business: links one CRM business to its Google place ID.
 *
 *   place_link_begin   checks the link is still queued and opens the
 *                      provider request for the next step
 *   find               ID-only text search by the business's own name and
 *                      address (Google: free "IDs Only" SKU)
 *   check              compares the top candidate's address with ours in the
 *                      adapter; only a verdict comes back
 *   place_link_record  finishes the request and either links, asks a person
 *                      (uncertain), records no match, or opens the next call
 *
 * Idempotent: a link that is no longer queued is skipped, and a retried
 * attempt resumes from the stored candidates.
 */
export function createPlaceLinkBusinessHandler(deps: ProviderDeps = defaultProviderDeps) {
  return defineHandler({
    key: "place.link_business",
    description: "Finds a business's Google place ID: an ID-only text search, then an address check of the top candidates.",
    config: {
      category: "business",
      queue: "jobs_bulk",
      maxAttempts: 5,
      backoffBaseSeconds: 15,
      backoffMaxSeconds: 900,
      leaseSeconds: 90,
      timeoutMs: 40_000,
      controlKeys: ["all_automation", "provider_calls"],
      dependencyKey: null,
      subscribesTo: [],
    },
    payloadSchema,
    async run(ctx, payload) {
      try {
        return await link(ctx, payload.business_id, deps);
      } catch (error) {
        if (isFinalAttempt(ctx, error)) {
          await ctx.rpc
            .call(
              "place_link_fail",
              {
                p_business_id: payload.business_id,
                p_job_id: ctx.job.jobId,
                p_lease_token: ctx.job.leaseToken,
                p_reason: error instanceof Error ? error.message.slice(0, 400) : "The lookup failed.",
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

async function link(ctx: HandlerContext, businessId: string, deps: ProviderDeps) {
  let step: Step = await ctx.rpc.call(
    "place_link_begin",
    { p_business_id: businessId, p_job_id: ctx.job.jobId, p_lease_token: ctx.job.leaseToken },
    stepSchema,
  );
  for (let i = 0; i < MAX_STEPS; i += 1) {
    if (step.action === "skip") return { result: { skipped: step.reason } };
    if (step.action === "done") return { result: { status: step.status } };
    if (step.action === "stop") return { result: { stopped: step.reason, message: step.message ?? null } };
    if (step.action === "defer") throw new DeferJob(step.reason, step.delay_seconds);

    const call = step;
    const query: PlaceQuery = call.business;
    const runtime = { ...call.provider, timeout_ms: Math.min(call.provider.timeout_ms, CALL_CAP_MS) };
    let result: unknown;
    let latencyMs = 0;
    try {
      const mode = resolveExecutionMode(call.execution_mode, deps.deploymentLive()).mode;
      const adapter = deps.resolveProvider(call.provider, mode, {
        credential: () => ctx.rpc.call("provider_live_credential", { p_request_id: call.request_id }, providerCredentialSchema),
      });
      if (call.step === "find") {
        const response = await callProvider(ctx, runtime, (c) => adapter.findPlaceIds(query, c));
        latencyMs = response.latencyMs;
        if (response.kind === "pending") throw new ProviderError("invalid_response", "Asynchronous place search is not supported.");
        result = response.kind === "not_found" ? { place_ids: [] } : placeCandidatesSchema.parse(response.data);
      } else {
        if (!call.place_id) throw new ProviderError("invalid_request", "No candidate place to check.");
        const placeId = call.place_id;
        const response = await callProvider(ctx, runtime, (c) => adapter.checkPlaceMatch(placeId, query, c));
        latencyMs = response.latencyMs;
        if (response.kind === "pending") throw new ProviderError("invalid_response", "Asynchronous place checks are not supported.");
        // A candidate the provider no longer knows is simply not this business.
        result =
          response.kind === "not_found"
            ? { verdict: "mismatch", same_postcode: null, same_street_number: null, same_street: null, distance_band: null }
            : placeMatchSchema.parse(response.data);
      }
    } catch (error) {
      const providerError =
        error instanceof ProviderError
          ? error
          : error instanceof z.ZodError
            ? new ProviderError("invalid_response", `The provider's answer did not match the expected shape: ${error.issues[0]?.message ?? "invalid"}.`, { latencyMs })
            : null;
      if (providerError) {
        return failProviderCall(ctx, call.request_id, call.provider.key, providerError, call.is_synthetic || call.provider.is_synthetic);
      }
      throw error;
    }

    step = await ctx.rpc.call(
      "place_link_record",
      {
        p_business_id: businessId,
        p_job_id: ctx.job.jobId,
        p_lease_token: ctx.job.leaseToken,
        p_request_id: call.request_id,
        p_step: call.step,
        p_latency_ms: latencyMs,
        p_result: result,
        p_is_synthetic: call.is_synthetic || call.provider.is_synthetic,
      },
      stepSchema,
    );
  }
  throw new PermanentError("The place lookup took more steps than allowed.");
}

export const placeLinkBusinessHandler = createPlaceLinkBusinessHandler();
