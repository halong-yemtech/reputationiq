import { z } from "zod";
import { PermanentError } from "../errors";
import { defineHandler } from "../types";

const EVENTS = new Set(["agreement.confirmed", "authorisation.verified"]);

/**
 * cases.open_for_agreement: when a customer accepts an agreement, opens one
 * independent review case per agreed review (with an immutable snapshot of
 * the review as evidence). When authority to act is verified the cases move
 * on to evidence preparation; when it is rejected, or the agreement ends,
 * cases that were never reported are closed. Idempotent: a case is opened
 * once per agreement item and moves are state-checked in the database.
 */
export const casesOpenForAgreementHandler = defineHandler({
  key: "cases.open_for_agreement",
  description: "Opens one review case per agreed review and moves cases on when authority is verified or rejected.",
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
    subscribesTo: ["agreement.confirmed", "authorisation.verified"],
  },
  payloadSchema: z.object({ event_id: z.uuid() }),
  async run(ctx, payload) {
    const event = ctx.job.event;
    if (!event || event.id !== payload.event_id || !EVENTS.has(event.event_type)) {
      throw new PermanentError("Case job is not linked to an agreement event.");
    }
    const result = await ctx.rpc.call(
      "cases_open_for_agreement",
      { p_agreement_id: event.entity_id, p_job_id: ctx.job.jobId, p_lease_token: ctx.job.leaseToken },
      z.object({ outcome: z.string(), opened: z.number().int().optional(), moved: z.number().int().optional() }),
    );
    return { result };
  },
});
