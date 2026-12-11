import { z } from "zod";
import { PermanentError } from "../errors";
import { defineHandler } from "../types";

/**
 * invoice.create_for_outcomes: when a removal is verified, drafts an invoice
 * for the agreement's chargeable outcomes that are not on a live invoice yet
 * (one line per case; a partial unique index prevents billing a case twice),
 * and issues it once the company bank details are active. Redelivery finds
 * nothing left to bill.
 */
export const invoiceCreateForOutcomesHandler = defineHandler({
  key: "invoice.create_for_outcomes",
  description: "Drafts an invoice for an agreement's chargeable outcomes and issues it when bank details are active.",
  config: {
    category: "business",
    queue: "jobs_default",
    maxAttempts: 5,
    backoffBaseSeconds: 10,
    backoffMaxSeconds: 600,
    leaseSeconds: 60,
    timeoutMs: 20_000,
    controlKeys: ["all_automation"],
    dependencyKey: null,
    subscribesTo: ["case.removal_verified"],
  },
  payloadSchema: z.object({ event_id: z.uuid() }),
  async run(ctx, payload) {
    const event = ctx.job.event;
    if (!event || event.id !== payload.event_id || event.event_type !== "case.removal_verified") {
      throw new PermanentError("Invoice job is not linked to its case.removal_verified event.");
    }
    const result = await ctx.rpc.call(
      "invoices_create_for_case",
      { p_case_id: event.entity_id, p_job_id: ctx.job.jobId, p_lease_token: ctx.job.leaseToken },
      z.object({ outcome: z.string(), invoice_id: z.uuid().optional(), issued: z.boolean().optional() }),
    );
    return { result };
  },
});
