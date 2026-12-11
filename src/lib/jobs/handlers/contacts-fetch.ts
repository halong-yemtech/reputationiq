import { z } from "zod";
import { parseEventMetadata } from "@/lib/events/catalog";
import { ProviderError } from "@/lib/providers/errors";
import { businessContactSchema, providerRuntimeSchema, type BusinessContact } from "@/lib/providers/types";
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

const recordSchema = z.object({ duplicate: z.boolean(), outcome: z.string(), added: z.number().int() }).loose();

/**
 * contacts.fetch: fetches a business's published contact points from a
 * provider when staff ask (business.contacts_requested). The database skips
 * the call while the last fetch is fresh, stores contacts only when the
 * licence allows storage, and never records consent: a published address is
 * not consent, and outreach also needs the licence to permit 'outreach'.
 */
export function createContactsFetchHandler(deps: ProviderDeps = defaultProviderDeps) {
  return defineHandler({
    key: "contacts.fetch",
    description: "Fetches a business's published contact points from a data provider unless they are still fresh.",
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
      subscribesTo: ["business.contacts_requested"],
    },
    payloadSchema: z.object({ event_id: z.uuid() }),
    async run(ctx, payload) {
      const event = ctx.job.event;
      if (!event || event.id !== payload.event_id || event.event_type !== "business.contacts_requested") {
        throw new PermanentError("Contact fetch job is not linked to its triggering event.");
      }
      const { provider_key: providerKey } = parseEventMetadata("business.contacts_requested", event.metadata);
      const begin = await ctx.rpc.call(
        "contacts_fetch_begin",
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
      let items: BusinessContact[] = [];
      let latencyMs = 0;
      try {
        const mode = resolveExecutionMode(begin.execution_mode, deps.deploymentLive()).mode;
        const adapter = deps.resolveProvider(runtime, mode);
        const response = await callProvider(ctx, runtime, (c) => adapter.getBusinessContacts(begin.provider_business_id, c));
        latencyMs = response.latencyMs;
        if (response.kind === "pending") {
          throw new ProviderError("invalid_response", "The provider answered asynchronously; asynchronous contact fetches are not supported.");
        }
        if (response.kind === "not_found") {
          outcome = "not_found";
        } else {
          const parsed = z.array(businessContactSchema).max(50).safeParse(response.data);
          if (!parsed.success) {
            throw new ProviderError("invalid_response", "The provider's contacts did not match the expected shape.", { latencyMs });
          }
          outcome = "ok";
          items = parsed.data;
        }
      } catch (error) {
        if (error instanceof ProviderError) return failProviderCall(ctx, begin.request_id, runtime.key, error, isSynthetic);
        throw error;
      }

      const recorded = await ctx.rpc.call(
        "contacts_fetch_record",
        {
          p_business_id: begin.business_id,
          p_job_id: ctx.job.jobId,
          p_lease_token: ctx.job.leaseToken,
          p_request_id: begin.request_id,
          p_outcome: outcome,
          p_latency_ms: latencyMs,
          // Passed through as data. Only email and phone are kept; consent is never taken from a provider.
          p_items: items.map((c) => ({ kind: c.kind, value: c.value })),
          p_is_synthetic: isSynthetic,
        },
        recordSchema,
      );
      return { result: { ...recorded, provider_key: runtime.key } };
    },
  });
}

export const contactsFetchHandler = createContactsFetchHandler();
