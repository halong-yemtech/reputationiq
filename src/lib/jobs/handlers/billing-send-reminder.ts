import { z } from "zod";
import { defineHandler } from "../types";

/**
 * billing.send_reminder: one payment reminder, rendered from an approved
 * template. Stop conditions (paid, cancelled, disputed, paused, payment
 * arrangement) are checked again at send time; the payment_reminders switch
 * pauses the whole workflow and the email itself passes every send gate.
 */
export const billingSendReminderHandler = defineHandler({
  key: "billing.send_reminder",
  description: "Sends one payment reminder from an approved template, unless the invoice no longer needs it.",
  config: {
    category: "business",
    queue: "jobs_default",
    maxAttempts: 5,
    backoffBaseSeconds: 30,
    backoffMaxSeconds: 1800,
    leaseSeconds: 60,
    timeoutMs: 20_000,
    controlKeys: ["all_automation", "payment_reminders"],
    dependencyKey: null,
    subscribesTo: [],
  },
  payloadSchema: z.object({ reminder_id: z.uuid() }),
  async run(ctx, payload) {
    const result = await ctx.rpc.call(
      "billing_send_reminder",
      { p_reminder_id: payload.reminder_id, p_job_id: ctx.job.jobId, p_lease_token: ctx.job.leaseToken },
      z.object({ outcome: z.string(), reason: z.string().optional(), message_id: z.uuid().optional() }),
    );
    return { result };
  },
});
