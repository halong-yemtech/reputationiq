import { z } from "zod";
import { ProviderError } from "@/lib/providers/errors";
import { providerRuntimeSchema, reviewPageSchema } from "@/lib/providers/types";
import { resolveExecutionMode } from "@/lib/safety/live-mode";
import { DeferJob } from "../errors";
import { defineHandler, type HandlerContext } from "../types";
import { callProvider, defaultProviderDeps, failProviderCall, isFinalAttempt, type ProviderDeps } from "./provider-call";

const beginSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("skip"), reason: z.string() }),
  z.object({
    action: z.literal("check"),
    check_id: z.uuid(),
    provider_business_id: z.string().nullable(),
    provider_review_id: z.string(),
    max_pages: z.number().int().min(1),
    next_page_seq: z.number().int().min(1),
    done: z.boolean(),
  }),
]);

const pageSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("skip"), reason: z.string() }),
  z.object({ action: z.literal("stop"), reason: z.string().nullish(), message: z.string().nullish() }),
  z.object({ action: z.literal("defer"), reason: z.string(), delay_seconds: z.number().int().min(1), message: z.string().nullish() }),
  z.object({
    action: z.literal("fetch"),
    request_id: z.number().int(),
    provider: providerRuntimeSchema,
    execution_mode: z.string().nullable(),
    page_token: z.string().nullable(),
    provider_business_id: z.string(),
    is_synthetic: z.boolean(),
  }),
]);

const finishSchema = z.object({ status: z.string().nullable(), case_status: z.string().optional(), duplicate: z.boolean().optional() }).loose();

const payloadSchema = z.object({ case_id: z.uuid() });

/** Pages are recorded one at a time, so a long check continues in a fresh attempt rather than overrun its time limit. */
const CONTINUE_AFTER_MS = 15_000;

type Begin = Extract<z.infer<typeof beginSchema>, { action: "check" }>;

/**
 * case.check_status: a permitted ("monitoring" use) check of whether a
 * reported review is still returned by the licensed data provider.
 *
 *   case_check_begin        is the case monitored? opens (or resumes) the check
 *   case_check_page         guarded provider request (approval, use, limits)
 *   adapter call            mock in simulation; only the review ids are compared
 *   case_check_page_record  records whether the review was among them
 *   case_check_finish       interprets the check (never as "removed"), moves
 *                           the case, schedules the next check
 *
 * A missing review is at most "temporarily unavailable" or "removal
 * suspected"; only a person, with official decision evidence or the agreed
 * method, can verify a removal.
 */
export function createCaseCheckStatusHandler(deps: ProviderDeps = defaultProviderDeps) {
  return defineHandler({
    key: "case.check_status",
    description: "Checks whether a reported review is still returned by the licensed data provider (monitoring use).",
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
      const lease = { p_job_id: ctx.job.jobId, p_lease_token: ctx.job.leaseToken };
      const begin = await ctx.rpc.call("case_check_begin", { p_case_id: payload.case_id, ...lease }, beginSchema);
      if (begin.action === "skip") return { result: { skipped: begin.reason } };
      try {
        return await runCheck(ctx, begin, deps);
      } catch (error) {
        if (isFinalAttempt(ctx, error)) {
          await finish(ctx, begin.check_id, "request_failed", error instanceof Error ? error.message : "The check failed.").catch(
            () => undefined,
          );
        }
        throw error;
      }
    },
  });
}

function finish(ctx: HandlerContext, checkId: string, status: string | null, detail: string | null) {
  return ctx.rpc.call(
    "case_check_finish",
    {
      p_check_id: checkId,
      p_job_id: ctx.job.jobId,
      p_lease_token: ctx.job.leaseToken,
      p_status: status,
      p_detail: detail ? detail.slice(0, 500) : null,
    },
    finishSchema,
  );
}

async function runCheck(ctx: HandlerContext, begin: Begin, deps: ProviderDeps) {
  const lease = { p_job_id: ctx.job.jobId, p_lease_token: ctx.job.leaseToken };
  const started = Date.now();
  let seq = begin.next_page_seq;
  let more = !begin.done;
  while (more) {
    if (Date.now() - started > CONTINUE_AFTER_MS) throw new DeferJob("case_check_continue", 1);
    const page = await ctx.rpc.call("case_check_page", { p_check_id: begin.check_id, p_page_seq: seq, ...lease }, pageSchema);
    if (page.action === "skip") return { result: { skipped: page.reason } };
    if (page.action === "defer") throw new DeferJob(page.reason, page.delay_seconds);
    if (page.action === "stop") {
      const status = page.reason === "listing_unknown" ? "listing_unavailable" : "provider_unavailable";
      return { result: await finish(ctx, begin.check_id, status, page.message ?? page.reason ?? null) };
    }

    const runtime = page.provider;
    const isSynthetic = page.is_synthetic || runtime.is_synthetic;
    let outcome: "ok" | "not_found" = "ok";
    let found = false;
    let returned = 0;
    let next: string | null = null;
    let completeness: "complete" | "partial" | null = null;
    let latencyMs = 0;
    try {
      const mode = resolveExecutionMode(page.execution_mode, deps.deploymentLive()).mode;
      const adapter = deps.resolveProvider(runtime, mode);
      const response = await callProvider(ctx, runtime, (c) => adapter.getBusinessReviews(page.provider_business_id, page.page_token, c));
      latencyMs = response.latencyMs;
      if (response.kind === "pending") {
        throw new ProviderError("invalid_response", "The provider answered asynchronously; asynchronous status checks are not supported.");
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
        // Only ids are compared: review content is not stored by a status check.
        found = parsed.data.items.some((r) => r.provider_review_id === begin.provider_review_id);
        returned = parsed.data.items.length;
        next = parsed.data.next_page_token;
        completeness = parsed.data.completeness;
      }
    } catch (error) {
      if (error instanceof ProviderError) return failProviderCall(ctx, page.request_id, runtime.key, error, isSynthetic);
      throw error;
    }

    const recorded = await ctx.rpc.call(
      "case_check_page_record",
      {
        p_check_id: begin.check_id,
        p_page_seq: seq,
        ...lease,
        p_request_id: page.request_id,
        p_outcome: outcome,
        p_latency_ms: latencyMs,
        p_found: found,
        p_returned: returned,
        p_next_page_token: next,
        p_completeness: completeness,
        p_is_synthetic: isSynthetic,
      },
      z.object({ continue: z.boolean(), stale: z.boolean().optional() }),
    );
    if (recorded.stale) return { result: { skipped: "stale" } };
    more = recorded.continue;
    seq += 1;
  }
  return { result: await finish(ctx, begin.check_id, null, null) };
}

export const caseCheckStatusHandler = createCaseCheckStatusHandler();
