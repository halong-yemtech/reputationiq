import { z } from "zod";
import { defineHandler } from "../types";

/**
 * payments.reconcile: matches imported bank transactions to invoices, at most
 * 200 per run (a follow-up job takes the rest). Matching is deterministic: an
 * invoice's payment reference in the transaction text, else one open invoice
 * for the same payer and amount is proposed to staff. Ambiguity, duplicates
 * and overpayments become exceptions for people.
 */
export const paymentsReconcileHandler = defineHandler({
  key: "payments.reconcile",
  description: "Matches imported bank transactions to invoices deterministically, in bounded batches.",
  config: {
    category: "business",
    queue: "jobs_default",
    maxAttempts: 5,
    backoffBaseSeconds: 10,
    backoffMaxSeconds: 600,
    leaseSeconds: 60,
    timeoutMs: 30_000,
    controlKeys: ["all_automation"],
    dependencyKey: null,
    subscribesTo: [],
  },
  payloadSchema: z.object({}).loose(),
  async run(ctx) {
    const result = await ctx.rpc.call(
      "payments_reconcile_batch",
      { p_job_id: ctx.job.jobId, p_lease_token: ctx.job.leaseToken },
      z.object({ processed: z.number().int(), more: z.boolean() }),
    );
    return { result };
  },
});
