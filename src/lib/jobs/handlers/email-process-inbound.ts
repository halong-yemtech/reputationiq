import { z } from "zod";
import { classifyInbound } from "@/lib/email/inbound-rules";
import { parseForwardingConfirmation, parseGoogleReportEmail, recogniseGoogleEmail } from "@/lib/google/report-email";
import { PermanentError } from "../errors";
import { defineHandler } from "../types";

const beginSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("skip"), reason: z.string() }),
  z.object({
    action: z.literal("classify"),
    inbound: z.object({
      id: z.uuid(),
      subject: z.string().nullable(),
      text: z.string().nullable(),
      from_address: z.string(),
      auto_submitted: z.boolean(),
      match_status: z.string(),
      conversation_id: z.uuid().nullable(),
      received_at: z.string(),
      // Before the Google report emails migration the database sends no route: every email is a reply.
      route: z.enum(["reply", "google"]).default("reply"),
      match_method: z.string().nullable().default(null),
    }),
  }),
]);

/**
 * email.process_inbound: classifies one inbound email with deterministic
 * rules and records the result. The database applies the effects in the same
 * transaction: any real reply stops the business's sequences, automatic
 * replies pause them, unsubscribe and complaint suppress the address, and a
 * request to change payment details is escalated as a security threat.
 *
 * Google's emails about review reports (sent to the organisation's Google
 * inbound address, or from a Google address about reviews and not a reply in
 * one of our threads) and Gmail's forwarding confirmation are never replies: they are read
 * here (src/lib/google/report-email.ts) and recorded by google_email_record,
 * which checks the same conditions again and has none of the reply effects.
 */
export const emailProcessInboundHandler = defineHandler({
  key: "email.process_inbound",
  description: "Classifies one inbound email with deterministic rules and applies the outreach effects.",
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
    subscribesTo: ["email.received"],
  },
  payloadSchema: z.object({ event_id: z.uuid() }),
  async run(ctx, payload) {
    const event = ctx.job.event;
    if (!event || event.id !== payload.event_id || event.event_type !== "email.received") {
      throw new PermanentError("Inbound processing job is not linked to its email.received event.");
    }
    const lease = { p_job_id: ctx.job.jobId, p_lease_token: ctx.job.leaseToken };
    const begin = await ctx.rpc.call("inbound_process_begin", { p_inbound_id: event.entity_id, ...lease }, beginSchema);
    if (begin.action === "skip") return { result: { skipped: begin.reason } };
    const inbound = begin.inbound;

    const google = recogniseGoogleEmail({
      route: inbound.route,
      conversationId: inbound.conversation_id,
      matchMethod: inbound.match_method,
      fromAddress: inbound.from_address,
      subject: inbound.subject,
      text: inbound.text,
    });
    if (google) {
      const parsed =
        google === "setup"
          ? parseForwardingConfirmation({ subject: inbound.subject, text: inbound.text })
          : parseGoogleReportEmail({ subject: inbound.subject, text: inbound.text });
      const recorded = await ctx.rpc.call(
        "google_email_record",
        { p_inbound_id: inbound.id, ...lease, p_parsed: parsed },
        z.object({ duplicate: z.boolean() }).loose(),
      );
      return { result: { google: parsed.type, ...(parsed.type === "report" ? { kind: parsed.kind } : {}), ...recorded } };
    }

    const classification = classifyInbound({
      subject: inbound.subject,
      text: inbound.text,
      autoSubmitted: inbound.auto_submitted,
    });
    const recorded = await ctx.rpc.call(
      "inbound_process_record",
      { p_inbound_id: inbound.id, ...lease, p_classification: classification },
      z.object({ duplicate: z.boolean() }).loose(),
    );
    return { result: { category: classification.category, ...recorded } };
  },
});
