import { z } from "zod";
import { parseEventMetadata } from "@/lib/events/catalog";
import { PermanentError, RetryableError } from "../errors";
import { defineHandler } from "../types";

export const completeSelfTestResultSchema = z.object({
  execution_id: z.uuid(),
  status: z.string(),
  duration_ms: z.number().int().nullable(),
  attempts: z.number().int().optional(),
  duplicate: z.boolean(),
});

/**
 * Pipeline self-test: proves that an event published in the database reaches
 * a worker through the outbox and queue, and that the worker can write back.
 * `simulated_failures` makes the first N attempts fail so operators can watch
 * retries, backoff and (when N >= max attempts) dead-lettering work end to end.
 */
export const selfTestHandler = defineHandler({
  key: "system.self_test",
  description: "Round-trips an event through outbox, queue, worker and back to verify the automation pipeline.",
  config: {
    category: "system",
    queue: "jobs_critical",
    maxAttempts: 3,
    backoffBaseSeconds: 2,
    backoffMaxSeconds: 30,
    leaseSeconds: 60,
    timeoutMs: 20_000,
    controlKeys: [],
    dependencyKey: null,
    subscribesTo: ["system.self_test_requested"],
  },
  payloadSchema: z.object({ event_id: z.uuid() }),
  async run(ctx, payload) {
    const event = ctx.job.event;
    if (!event || event.id !== payload.event_id || event.event_type !== "system.self_test_requested") {
      throw new PermanentError("Self-test job is not linked to its triggering event.");
    }
    const { simulated_failures: simulatedFailures } = parseEventMetadata("system.self_test_requested", event.metadata);
    if (ctx.job.attempt <= simulatedFailures) {
      throw new RetryableError(`Simulated failure ${ctx.job.attempt} of ${simulatedFailures}.`);
    }
    if (!ctx.job.workflowExecutionId) {
      throw new PermanentError("Self-test job has no workflow execution.");
    }
    const result = await ctx.rpc.call(
      "complete_self_test",
      {
        p_execution_id: ctx.job.workflowExecutionId,
        p_job_id: ctx.job.jobId,
        p_lease_token: ctx.job.leaseToken,
      },
      completeSelfTestResultSchema,
    );
    return { result };
  },
});
