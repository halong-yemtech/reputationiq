import { z } from "zod";
import { isPermanentProviderError, ProviderError } from "@/lib/providers/errors";
import { providerCredentialSchema } from "@/lib/providers/registry";
import {
  placeCountSchema,
  placeIdPageSchema,
  providerRuntimeSchema,
  ratedPlaceListSchema,
  type BusinessDataProvider,
} from "@/lib/providers/types";
import { resolveExecutionMode } from "@/lib/safety/live-mode";
import { DeferJob, PermanentError } from "../errors";
import { defineHandler, type HandlerContext } from "../types";
import { callProvider, defaultProviderDeps, failProviderCall, isFinalAttempt, type ProviderDeps } from "./provider-call";

const callSchema = z.object({
  action: z.literal("call"),
  run_id: z.uuid(),
  seq: z.number().int().min(1),
  kind: z.enum(["ids", "rated"]),
  request_id: z.number().int(),
  step: z.enum(["page", "count", "list"]),
  page: z.number().int().min(1).max(3),
  cell: z.object({
    id: z.number().int(),
    industry_key: z.string(),
    depth: z.number().int(),
    rect: z.object({ south: z.number(), west: z.number(), north: z.number(), east: z.number() }),
  }),
  area: z.object({
    key: z.string(),
    latitude: z.coerce.number(),
    longitude: z.coerce.number(),
    radius_m: z.number().int(),
    population_estimate: z.number().int().nullable(),
  }),
  text_query: z.string(),
  included_type: z.string().nullable(),
  included_types: z.array(z.string()),
  min_rating: z.coerce.number().nullable(),
  max_rating: z.coerce.number().nullable(),
  provider: providerRuntimeSchema,
  execution_mode: z.string().nullable(),
  is_synthetic: z.boolean(),
});
type Call = z.infer<typeof callSchema>;

const stopSchema = z.object({ action: z.literal("stop"), reason: z.string(), message: z.string().nullish() });
const deferSchema = z.object({
  action: z.literal("defer"),
  reason: z.string(),
  delay_seconds: z.number().int().min(1),
  message: z.string().nullish(),
});

/** What place_sweep_begin and place_sweep_record answer: the next call, or why there is none. */
const nextStepSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("skip"), reason: z.string() }),
  z.object({ action: z.literal("done"), run_status: z.string(), children: z.number().int().optional() }).loose(),
  stopSchema,
  deferSchema,
  callSchema,
]);

const payloadSchema = z.object({ run_id: z.uuid(), seq: z.number().int().min(1) });

/** Kinds that will fail every cell the same way: end the run instead of failing cell by cell. */
const SYSTEMIC = new Set(["unauthorised", "not_supported"]);

/** At most three result pages, or a count and a list: one cell per job. */
const MAX_CALLS = 3;

/**
 * place.sweep_cell: works through one box of a place sweep. For an ID sweep
 * that is up to three ID-only result pages (the page token stays in memory);
 * for the low-rated finder, a count and, when 100 or fewer match, the list.
 * place_sweep_record stores the place IDs (and flags), splits the box when
 * the provider's limit is hit, and queues the next box.
 */
export function createPlaceSweepCellHandler(deps: ProviderDeps = defaultProviderDeps) {
  return defineHandler({
    key: "place.sweep_cell",
    description:
      "Searches one box of a place sweep (ID pages, or a rated count and list), splits it if the provider's limit is hit, and queues the next box.",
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
        return await sweepCell(ctx, payload, deps);
      } catch (error) {
        if (isFinalAttempt(ctx, error)) {
          const systemic = error instanceof ProviderError ? SYSTEMIC.has(error.kind) : false;
          await failCell(ctx, payload.run_id, payload.seq, error instanceof Error ? error.message : "", systemic).catch(
            () => undefined,
          );
        }
        throw error;
      }
    },
  });
}

function failCell(ctx: HandlerContext, runId: string, seq: number, reason: string, systemic: boolean) {
  return ctx.rpc.call(
    "place_sweep_fail_cell",
    {
      p_run_id: runId,
      p_seq: seq,
      p_job_id: ctx.job.jobId,
      p_lease_token: ctx.job.leaseToken,
      p_reason: reason.slice(0, 400) || "The box could not be searched.",
      p_systemic: systemic,
    },
    z.unknown(),
  );
}

async function sweepCell(ctx: HandlerContext, payload: z.infer<typeof payloadSchema>, deps: ProviderDeps) {
  let next = await ctx.rpc.call(
    "place_sweep_begin",
    { p_run_id: payload.run_id, p_seq: payload.seq, p_job_id: ctx.job.jobId, p_lease_token: ctx.job.leaseToken },
    nextStepSchema,
  );
  if (next.action === "skip") return { result: { skipped: next.reason } };

  let pageToken: string | null = null;
  let adapter: BusinessDataProvider | null = null;
  const steps: string[] = [];
  for (let i = 0; i < MAX_CALLS && next.action === "call"; i++) {
    const call: Call = next;
    if (!adapter) {
      const mode = resolveExecutionMode(call.execution_mode, deps.deploymentLive()).mode;
      adapter = deps.resolveProvider(call.provider, mode, {
        credential: () => ctx.rpc.call("provider_live_credential", { p_request_id: call.request_id }, providerCredentialSchema),
      });
    }
    const outcome = await runStep(ctx, adapter, call, pageToken);
    if (outcome.kind === "stopped") return { result: { stopped: outcome.reason, message: outcome.message, steps } };
    pageToken = outcome.nextPageToken;
    steps.push(`${call.step}${call.step === "page" ? call.page : ""}:${outcome.items}`);
    next = await ctx.rpc.call(
      "place_sweep_record",
      {
        p_run_id: call.run_id,
        p_seq: call.seq,
        p_job_id: ctx.job.jobId,
        p_lease_token: ctx.job.leaseToken,
        p_request_id: call.request_id,
        p_latency_ms: outcome.latencyMs,
        p_result: outcome.result,
        p_is_synthetic: call.is_synthetic || call.provider.is_synthetic,
      },
      nextStepSchema,
    );
  }
  if (next.action === "stop") return { result: { stopped: next.reason, message: next.message ?? null, steps } };
  if (next.action === "defer") throw new DeferJob(next.reason, next.delay_seconds);
  if (next.action === "call") {
    // The database asked for a fourth call for one box: a bug, not a provider fault.
    throw new PermanentError("A sweep box needed more provider calls than allowed.");
  }
  if (next.action === "skip") return { result: { skipped: next.reason, steps } };
  return { result: { run_status: next.run_status, children: next.children ?? 0, steps } };
}

type StepOutcome =
  | { kind: "ok"; result: Record<string, unknown>; items: number; latencyMs: number; nextPageToken: string | null }
  | { kind: "stopped"; reason: string; message: string };

async function runStep(
  ctx: HandlerContext,
  adapter: BusinessDataProvider,
  call: Call,
  pageToken: string | null,
): Promise<StepOutcome> {
  const runtime = { ...call.provider, timeout_ms: Math.min(call.provider.timeout_ms, 10_000) };
  const isSynthetic = call.is_synthetic || call.provider.is_synthetic;
  try {
    if (call.step === "page") {
      if (call.page > 1 && !pageToken) {
        throw new ProviderError("invalid_request", "The next page was requested without a page token.");
      }
      const response = await callProvider(ctx, runtime, (c) =>
        adapter.sweepPlaceIds(
          {
            area: call.area,
            rect: call.cell.rect,
            industry_key: call.cell.industry_key,
            text_query: call.text_query,
            included_type: call.included_type,
            page_token: call.page > 1 ? pageToken : null,
          },
          c,
        ),
      );
      if (response.kind !== "ok") {
        throw new ProviderError("invalid_response", "The provider did not return a result page.", { latencyMs: response.latencyMs });
      }
      const parsed = placeIdPageSchema.safeParse(response.data);
      if (!parsed.success) {
        throw new ProviderError("invalid_response", "The provider's result page was malformed.", { latencyMs: response.latencyMs });
      }
      return {
        kind: "ok",
        result: { place_ids: parsed.data.place_ids, has_more: parsed.data.next_page_token !== null },
        items: parsed.data.place_ids.length,
        latencyMs: response.latencyMs,
        nextPageToken: parsed.data.next_page_token,
      };
    }

    if (call.min_rating === null || call.max_rating === null) {
      throw new PermanentError("A low-rated search has no rating bounds.");
    }
    const query = {
      area: call.area,
      rect: call.cell.rect,
      industry_key: call.cell.industry_key,
      min_rating: call.min_rating,
      max_rating: call.max_rating,
      included_types: call.included_types,
    };
    if (call.step === "count") {
      const response = await callProvider(ctx, runtime, (c) => adapter.countPlacesInRect(query, c));
      if (response.kind !== "ok") {
        throw new ProviderError("invalid_response", "The provider did not return a count.", { latencyMs: response.latencyMs });
      }
      const parsed = placeCountSchema.safeParse(response.data);
      if (!parsed.success) {
        throw new ProviderError("invalid_response", "The provider's count was not a whole number.", { latencyMs: response.latencyMs });
      }
      return { kind: "ok", result: { count: parsed.data.count }, items: parsed.data.count, latencyMs: response.latencyMs, nextPageToken: null };
    }

    const response = await callProvider(ctx, runtime, (c) => adapter.listPlacesInRect(query, c));
    if (response.kind !== "ok") {
      throw new ProviderError("invalid_response", "The provider did not return a list.", { latencyMs: response.latencyMs });
    }
    const parsed = ratedPlaceListSchema.safeParse(response.data);
    if (!parsed.success) {
      throw new ProviderError("invalid_response", "The provider's list was malformed.", { latencyMs: response.latencyMs });
    }
    return {
      kind: "ok",
      result: { place_ids: parsed.data.place_ids },
      items: parsed.data.place_ids.length,
      latencyMs: response.latencyMs,
      nextPageToken: null,
    };
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    if (isPermanentProviderError(error.kind) && SYSTEMIC.has(error.kind)) {
      // Record the failed request first, then end the run: every box would fail the same way.
      await failProviderCall(ctx, call.request_id, call.provider.key, error, isSynthetic).catch((e: unknown) => {
        if (!(e instanceof PermanentError)) throw e;
      });
      await failCell(ctx, call.run_id, call.seq, error.message, true);
      return { kind: "stopped", reason: error.kind, message: error.message };
    }
    return failProviderCall(ctx, call.request_id, call.provider.key, error, isSynthetic);
  }
}

export const placeSweepCellHandler = createPlaceSweepCellHandler();
