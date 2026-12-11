import { z } from "zod";
import { parseEventMetadata } from "@/lib/events/catalog";
import { PermanentError } from "../errors";
import { defineHandler } from "../types";

const payloadSchema = z.union([z.object({ event_id: z.uuid() }), z.object({ after: z.uuid() })]);

/**
 * opportunity.rescore_sweep: after estimates changed materially (or a new
 * scoring model was activated, which refreshes them), queues a scoring job
 * for every open opportunity, 200 at a time. Each batch chains the next in
 * the database, so no request does unbounded work.
 */
export const opportunityRescoreSweepHandler = defineHandler({
  key: "opportunity.rescore_sweep",
  description: "Queues rescoring for every opportunity, in batches, after the model or its estimates changed materially.",
  config: {
    category: "business",
    queue: "jobs_bulk",
    maxAttempts: 5,
    backoffBaseSeconds: 10,
    backoffMaxSeconds: 600,
    leaseSeconds: 60,
    timeoutMs: 20_000,
    controlKeys: ["all_automation"],
    dependencyKey: null,
    subscribesTo: ["statistics.estimates_refreshed"],
  },
  payloadSchema,
  async run(ctx, payload) {
    let after: string | null = null;
    if ("event_id" in payload) {
      const event = ctx.job.event;
      if (!event || event.id !== payload.event_id || event.event_type !== "statistics.estimates_refreshed") {
        throw new PermanentError("Rescore sweep is not linked to its triggering event.");
      }
      const { material_change: material } = parseEventMetadata("statistics.estimates_refreshed", event.metadata);
      if (!material) return { result: { skipped: "no_material_change" } };
    } else {
      after = payload.after;
    }
    const swept = await ctx.rpc.call(
      "opportunity_rescore_sweep",
      { p_job_id: ctx.job.jobId, p_lease_token: ctx.job.leaseToken, p_after: after },
      z.object({ enqueued: z.number().int(), done: z.boolean() }),
    );
    return { result: swept };
  },
});
