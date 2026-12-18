import { z } from "zod";
import { authorisationSnapshotSchema, type AuthorisationSnapshot } from "@/lib/documents/authorisation";
import { parseEventMetadata } from "@/lib/events/catalog";
import { PermanentError } from "../errors";
import { defineHandler } from "../types";

const beginSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("skip"), reason: z.string() }),
  // The raw snapshot goes back to the database unchanged: it checks the
  // document was made from the order as it still is.
  z.object({ action: z.literal("render"), snapshot: z.record(z.string(), z.unknown()) }),
]);

const recordSchema = z.object({ recorded: z.boolean() }).loose();

export interface OrderAuthorisationDeps {
  render: (snapshot: AuthorisationSnapshot) => Promise<{ bytes: Uint8Array }>;
}

/**
 * order.create_authorisation: makes the letter of authorisation (PDF) a
 * business granted with its website order (order.received) and stores it
 * with the order, once. Nothing is sent anywhere.
 */
export function createOrderCreateAuthorisationHandler(
  deps: OrderAuthorisationDeps = {
    // Loaded on first use: the PDF renderer is large and most worker runs never need it.
    render: async (snapshot) => (await import("@/lib/documents/authorisation-pdf")).renderAuthorisationPdf(snapshot),
  },
) {
  return defineHandler({
    key: "order.create_authorisation",
    description: "Makes and stores the letter of authorisation (PDF) for a new website order.",
    config: {
      category: "business",
      queue: "jobs_default",
      maxAttempts: 5,
      backoffBaseSeconds: 30,
      backoffMaxSeconds: 900,
      leaseSeconds: 60,
      // Well inside one worker run (WORKER_BUDGET_MS): a render takes about a second.
      timeoutMs: 20_000,
      controlKeys: ["all_automation"],
      dependencyKey: null,
      subscribesTo: ["order.received"],
    },
    payloadSchema: z.object({ event_id: z.uuid() }),
    async run(ctx, payload) {
      const event = ctx.job.event;
      if (!event || event.id !== payload.event_id || event.event_type !== "order.received") {
        throw new PermanentError("Authorisation job is not linked to its triggering event.");
      }
      parseEventMetadata("order.received", event.metadata);
      const lease = { p_job_id: ctx.job.jobId, p_lease_token: ctx.job.leaseToken };
      const begin = await ctx.rpc.call("order_authorisation_begin", { p_order_id: event.entity_id, ...lease }, beginSchema);
      if (begin.action === "skip") return { result: { skipped: begin.reason } };

      const parsed = authorisationSnapshotSchema.safeParse(begin.snapshot);
      if (!parsed.success) throw new PermanentError(`The order's authorisation details are not valid: ${parsed.error.message}`);
      const { bytes } = await deps.render(parsed.data);
      const recorded = await ctx.rpc.call(
        "order_authorisation_record",
        {
          p_order_id: event.entity_id,
          ...lease,
          p_document: { snapshot: begin.snapshot, content_base64: Buffer.from(bytes).toString("base64") },
        },
        recordSchema,
      );
      return { result: { ...recorded, byte_size: bytes.byteLength } };
    },
  });
}

export const orderCreateAuthorisationHandler = createOrderCreateAuthorisationHandler();
