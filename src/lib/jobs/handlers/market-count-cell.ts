import { z } from "zod";
import { isPermanentProviderError, ProviderError } from "@/lib/providers/errors";
import { providerCredentialSchema } from "@/lib/providers/registry";
import { placeCountSchema, providerRuntimeSchema } from "@/lib/providers/types";
import { resolveExecutionMode } from "@/lib/safety/live-mode";
import { DeferJob, PermanentError } from "../errors";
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
    action: z.literal("count"),
    run_id: z.uuid(),
    seq: z.number().int().min(1),
    request_id: z.number().int(),
    cell: z.object({ area_key: z.string(), industry_key: z.string(), band: z.number().int().min(0).max(4) }),
    bounds: z.object({ min_rating: z.coerce.number(), max_rating: z.coerce.number() }),
    area: z.object({
      key: z.string(),
      latitude: z.coerce.number(),
      longitude: z.coerce.number(),
      radius_m: z.number().int(),
      population_estimate: z.number().int().nullable(),
    }),
    included_types: z.array(z.string()),
    provider: providerRuntimeSchema,
    execution_mode: z.string().nullable(),
    is_synthetic: z.boolean(),
  }),
]);

const recordSchema = z.object({ duplicate: z.boolean(), run_status: z.string() }).loose();
const payloadSchema = z.object({ run_id: z.uuid(), seq: z.number().int().min(1) });

/** Kinds that will fail every cell the same way: end the run instead of failing cell by cell. */
const SYSTEMIC = new Set(["unauthorised", "not_supported"]);

/**
 * market.count_cell: counts one market-map cell (area x industry x rating
 * band) and queues the next. One provider call per job, like discovery
 * pages; only the number is stored, by market_map_record.
 */
export function createMarketCountCellHandler(deps: ProviderDeps = defaultProviderDeps) {
  return defineHandler({
    key: "market.count_cell",
    description:
      "Counts the provider's listings for one market-map cell (area, industry and rating band) and queues the next cell.",
    config: {
      category: "business",
      queue: "jobs_bulk",
      maxAttempts: 5,
      backoffBaseSeconds: 15,
      backoffMaxSeconds: 900,
      leaseSeconds: 60,
      timeoutMs: 15_000,
      controlKeys: ["all_automation", "provider_calls"],
      dependencyKey: null,
      subscribesTo: [],
    },
    payloadSchema,
    async run(ctx, payload) {
      try {
        return await countCell(ctx, payload, deps);
      } catch (error) {
        if (isFinalAttempt(ctx, error)) {
          const systemic = error instanceof ProviderError ? SYSTEMIC.has(error.kind) : false;
          await ctx.rpc
            .call(
              "market_map_fail_cell",
              {
                p_run_id: payload.run_id,
                p_seq: payload.seq,
                p_job_id: ctx.job.jobId,
                p_lease_token: ctx.job.leaseToken,
                p_reason: error instanceof Error ? error.message.slice(0, 400) : "The cell could not be counted.",
                p_systemic: systemic,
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

async function countCell(ctx: HandlerContext, payload: z.infer<typeof payloadSchema>, deps: ProviderDeps) {
  const begin = await ctx.rpc.call(
    "market_map_begin",
    { p_run_id: payload.run_id, p_seq: payload.seq, p_job_id: ctx.job.jobId, p_lease_token: ctx.job.leaseToken },
    beginSchema,
  );
  if (begin.action === "skip") return { result: { skipped: begin.reason } };
  if (begin.action === "stop") return { result: { stopped: begin.reason, message: begin.message ?? null } };
  if (begin.action === "defer") throw new DeferJob(begin.reason, begin.delay_seconds);

  let count: number;
  let latencyMs = 0;
  try {
    const mode = resolveExecutionMode(begin.execution_mode, deps.deploymentLive()).mode;
    const adapter = deps.resolveProvider(begin.provider, mode, {
      credential: () => ctx.rpc.call("provider_live_credential", { p_request_id: begin.request_id }, providerCredentialSchema),
    });
    const runtime = { ...begin.provider, timeout_ms: Math.min(begin.provider.timeout_ms, 10_000) };
    const response = await callProvider(ctx, runtime, (c) =>
      adapter.countPlaces(
        {
          area: begin.area,
          industry_key: begin.cell.industry_key,
          min_rating: begin.bounds.min_rating,
          max_rating: begin.bounds.max_rating,
          included_types: begin.included_types,
        },
        c,
      ),
    );
    latencyMs = response.latencyMs;
    if (response.kind !== "ok") {
      throw new ProviderError("invalid_response", "The provider did not return a count.", { latencyMs });
    }
    const parsed = placeCountSchema.safeParse(response.data);
    if (!parsed.success) throw new ProviderError("invalid_response", "The provider's count was not a whole number.", { latencyMs });
    count = parsed.data.count;
  } catch (error) {
    if (error instanceof ProviderError) {
      if (isPermanentProviderError(error.kind) && SYSTEMIC.has(error.kind)) {
        // Record the failed request first, then end the run: every cell would fail the same way.
        await failProviderCall(ctx, begin.request_id, begin.provider.key, error, begin.is_synthetic || begin.provider.is_synthetic).catch(
          (e: unknown) => {
            if (!(e instanceof PermanentError)) throw e;
          },
        );
        await ctx.rpc.call(
          "market_map_fail_cell",
          {
            p_run_id: begin.run_id,
            p_seq: begin.seq,
            p_job_id: ctx.job.jobId,
            p_lease_token: ctx.job.leaseToken,
            p_reason: error.message.slice(0, 400),
            p_systemic: true,
          },
          z.unknown(),
        );
        return { result: { stopped: error.kind, message: error.message } };
      }
      return failProviderCall(ctx, begin.request_id, begin.provider.key, error, begin.is_synthetic || begin.provider.is_synthetic);
    }
    throw error;
  }

  const recorded = await ctx.rpc.call(
    "market_map_record",
    {
      p_run_id: begin.run_id,
      p_seq: begin.seq,
      p_job_id: ctx.job.jobId,
      p_lease_token: ctx.job.leaseToken,
      p_request_id: begin.request_id,
      p_latency_ms: latencyMs,
      p_count: count,
      p_is_synthetic: begin.is_synthetic || begin.provider.is_synthetic,
    },
    recordSchema,
  );
  return {
    result: { ...recorded, cell: `${begin.cell.area_key}/${begin.cell.industry_key}/${begin.cell.band}`, count },
  };
}

export const marketCountCellHandler = createMarketCountCellHandler();
