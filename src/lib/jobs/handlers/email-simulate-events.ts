import { z } from "zod";
import { outcomeKey, SIMULATED_CLICK_URL, simulateOutcome, simulationSettingsSchema } from "@/lib/email/simulation";
import { normaliseWebhookEvent, type EmailWebhookEvent } from "@/lib/email/webhook";
import { PermanentError } from "../errors";
import { defineHandler } from "../types";

const contextSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("skip"), reason: z.string() }),
  z.object({
    action: z.literal("simulate"),
    message_id: z.uuid(),
    kind: z.string(),
    provider_message_id: z.string(),
    message_id_header: z.string().nullable(),
    to_address: z.string(),
    from_address: z.string(),
    reply_to: z.string().nullable(),
    subject: z.string().nullable(),
    settings: z.unknown(),
  }),
]);

const ingestSchema = z.object({ stored: z.boolean() }).loose();

/**
 * email.simulate_events (simulation only): after a simulated send, produces
 * the delivery outcome and, sometimes, a synthetic reply, and feeds them
 * through the same ingestion path a provider webhook uses. Each event is
 * delivered twice to exercise webhook deduplication.
 */
export const emailSimulateEventsHandler = defineHandler({
  key: "email.simulate_events",
  description: "Simulation only: produces delivery outcomes and replies for a simulated email.",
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
    subscribesTo: ["email.sent"],
  },
  payloadSchema: z.object({ event_id: z.uuid() }),
  async run(ctx, payload) {
    const event = ctx.job.event;
    if (!event || event.id !== payload.event_id || event.event_type !== "email.sent") {
      throw new PermanentError("Simulation job is not linked to its email.sent event.");
    }
    const c = await ctx.rpc.call(
      "email_simulation_context",
      { p_message_id: event.entity_id, p_job_id: ctx.job.jobId, p_lease_token: ctx.job.leaseToken },
      contextSchema,
    );
    if (c.action === "skip") return { result: { skipped: c.reason } };

    const settings = simulationSettingsSchema.parse(c.settings ?? {});
    const outcome = simulateOutcome(outcomeKey(c.message_id, c.to_address, settings), c.kind, settings);
    const ingest = async (e: EmailWebhookEvent) => {
      const args = { p_provider: "simulated", p_event: normaliseWebhookEvent(e), p_is_synthetic: true };
      const first = await ctx.rpc.call("ingest_email_event", args, ingestSchema);
      await ctx.rpc.call("ingest_email_event", args, ingestSchema); // duplicate delivery, deduplicated
      return first;
    };

    const now = new Date().toISOString();
    await ingest({
      type: "delivery",
      event_id: `sim:${c.message_id}:delivery`,
      provider_message_id: c.provider_message_id,
      ...(outcome.delivery.status === "bounced"
        ? { status: "bounced" as const, bounce_type: outcome.delivery.bounce_type }
        : { status: "delivered" as const }),
      occurred_at: now,
    });
    // Opens and clicks (campaign email): counts and first times on the message, never a status.
    if (outcome.opened) {
      await ingest({
        type: "delivery",
        event_id: `sim:${c.message_id}:opened`,
        provider_message_id: c.provider_message_id,
        status: "opened",
        occurred_at: now,
      });
    }
    if (outcome.clicked) {
      await ingest({
        type: "delivery",
        event_id: `sim:${c.message_id}:clicked`,
        provider_message_id: c.provider_message_id,
        status: "clicked",
        occurred_at: now,
        url: SIMULATED_CLICK_URL,
      });
    }
    if (outcome.complaint) {
      await ingest({
        type: "delivery",
        event_id: `sim:${c.message_id}:complaint`,
        provider_message_id: c.provider_message_id,
        status: "complained",
        occurred_at: now,
      });
    }
    if (outcome.reply) {
      const base = (c.subject ?? "").replace(/^\[Synthetic\]\s*/, "");
      await ingest({
        type: "inbound",
        event_id: `sim:${c.message_id}:reply`,
        message: {
          message_id: `<sim-reply-${c.message_id}@${c.to_address.split("@")[1] ?? "reply.example"}>`,
          in_reply_to: c.message_id_header,
          references: c.message_id_header ? [c.message_id_header] : [],
          from_address: c.to_address,
          from_name: null,
          to: [c.reply_to ?? c.from_address],
          subject: `${outcome.reply.subjectPrefix}${base}`.slice(0, 998),
          text: `${outcome.reply.text}\n\nOn a previous day, ${c.from_address} wrote:\n> ${base}`,
          html: null,
          auto_submitted: outcome.reply.autoSubmitted,
          attachments: [],
        },
      });
    }
    return {
      result: {
        delivery: outcome.delivery.status,
        complaint: outcome.complaint,
        opened: outcome.opened,
        clicked: outcome.clicked,
        replied: Boolean(outcome.reply),
      },
    };
  },
});
