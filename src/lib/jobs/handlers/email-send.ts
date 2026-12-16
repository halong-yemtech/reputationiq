import { z } from "zod";
import { composeEmail, EMAIL_LOGO, type SendContext, type UnsubscribeLinks } from "@/lib/email/compose";
import {
  EmailProviderUnavailableError,
  resolveEmailProvider,
  type EmailProviderResolver,
} from "@/lib/email/provider";
import { createUnsubscribeToken } from "@/lib/email/unsubscribe-token";
import { deploymentLiveFlag, resolveExecutionMode } from "@/lib/safety/live-mode";
import { DeferJob, RetryableError } from "../errors";
import { defineHandler } from "../types";

export interface EmailSendDeps {
  resolveProvider: EmailProviderResolver;
  deploymentLive: () => boolean;
  /** Signed unsubscribe links, or null when not configured (commercial mail is then blocked). */
  unsubscribeLinks: (p: { organisationId: string; contactId: string; messageId: string }) => UnsubscribeLinks | null;
  /** Absolute URL of the hosted email logo, or null to send HTML without it. */
  logoUrl: () => string | null;
}

export function unsubscribeLinksFromEnv(env: Record<string, string | undefined> = process.env): EmailSendDeps["unsubscribeLinks"] {
  return (p) => {
    const secret = env.UNSUBSCRIBE_TOKEN_SECRET;
    const base = env.APP_BASE_URL?.replace(/\/+$/, "");
    if (!secret || secret.length < 32 || !base || !/^https?:\/\//.test(base)) return null;
    const token = createUnsubscribeToken(secret, p);
    return { url: `${base}/u/${token}`, oneClickUrl: `${base}/api/unsubscribe?token=${encodeURIComponent(token)}` };
  };
}

/** The logo is served from the app's public folder, so it needs the same public base URL as unsubscribe links. */
export function logoUrlFromEnv(env: Record<string, string | undefined> = process.env): EmailSendDeps["logoUrl"] {
  return () => {
    const base = env.APP_BASE_URL?.replace(/\/+$/, "");
    return base && /^https?:\/\//.test(base) ? `${base}${EMAIL_LOGO.path}` : null;
  };
}

export const defaultEmailSendDeps: EmailSendDeps = {
  resolveProvider: resolveEmailProvider,
  deploymentLive: () => deploymentLiveFlag(),
  unsubscribeLinks: unsubscribeLinksFromEnv(),
  logoUrl: logoUrlFromEnv(),
};

const sendContextSchema: z.ZodType<SendContext> = z.object({
  message: z.object({
    id: z.uuid(),
    kind: z.enum(["campaign", "reply", "test"]),
    organisation_id: z.uuid(),
    contact_id: z.uuid().nullable(),
    to_address: z.string(),
    to_name: z.string().nullable(),
    staff_body: z.string().nullable(),
    conversation_subject: z.string().nullable(),
    is_synthetic: z.boolean(),
    is_test: z.boolean().default(false),
    intended_to_address: z.string().nullable().default(null),
  }),
  identity: z.object({
    id: z.uuid(),
    provider_key: z.string(),
    from_name: z.string(),
    from_address: z.string(),
    reply_domain: z.string(),
    company_name: z.string(),
    company_abn: z.string().nullable(),
    postal_address: z.string(),
    track_opens: z.boolean().default(false),
    track_clicks: z.boolean().default(false),
  }),
  reply_token: z.string().nullable(),
  template: z
    .object({
      version_id: z.uuid(),
      subject: z.string(),
      text_body: z.string(),
      html_body: z.string().nullable(),
      variables: z.array(z.object({ name: z.string(), required: z.boolean() })),
      is_commercial: z.boolean(),
    })
    .nullable(),
  variables: z.record(z.string(), z.string().nullable()),
  is_commercial: z.boolean(),
});

const beginSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("skip"), reason: z.string() }).loose(),
  z.object({ action: z.literal("hold"), reason: z.string() }),
  z.object({ action: z.literal("blocked"), reason: z.string() }),
  z.object({ action: z.literal("defer"), reason: z.string(), delay_seconds: z.number().int().min(1), message: z.string().nullish() }),
  z.object({ action: z.literal("send"), execution_mode: z.string().nullable() }).loose(),
]);

const recordSchema = z.object({ duplicate: z.boolean(), status: z.string() }).loose();

/**
 * email.send: one outbound email. The database runs the pre-send gate
 * (email_send_begin); this handler renders, adds the compliance footer and
 * headers, hands the message to the provider and records it. The provider is
 * the simulated one unless the gate answers "live" (a live organisation, or
 * outreach phase 1's test message to the owner's test inbox) and the
 * deployment allows live side effects too. A missing required variable or an
 * unavailable unsubscribe link blocks the message and raises an exception.
 */
export function createEmailSendHandler(deps: EmailSendDeps = defaultEmailSendDeps) {
  return defineHandler({
    key: "email.send",
    description: "Sends one outbound email after the pre-send gate (eligibility, suppression, window, limits, budget).",
    config: {
      category: "business",
      queue: "jobs_default",
      maxAttempts: 5,
      backoffBaseSeconds: 15,
      backoffMaxSeconds: 900,
      leaseSeconds: 60,
      timeoutMs: 30_000,
      controlKeys: ["all_automation", "outbound_email"],
      dependencyKey: null,
      subscribesTo: [],
    },
    payloadSchema: z.object({ message_id: z.uuid() }),
    async run(ctx, payload) {
      const lease = { p_job_id: ctx.job.jobId, p_lease_token: ctx.job.leaseToken };
      const begin = await ctx.rpc.call("email_send_begin", { p_message_id: payload.message_id, ...lease }, beginSchema);
      if (begin.action === "defer") throw new DeferJob(begin.reason, begin.delay_seconds);
      if (begin.action !== "send") return { result: { outcome: begin.action, reason: begin.reason } };

      const send = sendContextSchema.parse(begin);
      const block = (reason: "render_failed" | "unsubscribe_unavailable" | "provider_unavailable", detail: string) =>
        ctx.rpc.call("email_send_block", { p_message_id: send.message.id, ...lease, p_reason: reason, p_detail: detail.slice(0, 500) },
          z.object({ action: z.string() }).loose());

      const links =
        send.message.contact_id && send.message.kind !== "test"
          ? deps.unsubscribeLinks({
              organisationId: send.message.organisation_id,
              contactId: send.message.contact_id,
              messageId: send.message.id,
            })
          : null;
      const composed = composeEmail(send, links, deps.logoUrl());
      if (!composed.ok) {
        await block(composed.reason, composed.detail);
        return { result: { outcome: "blocked", reason: composed.reason } };
      }

      const mode = resolveExecutionMode(begin.execution_mode, deps.deploymentLive()).mode;
      let providerMessageId: string;
      try {
        const provider = deps.resolveProvider(send.identity.provider_key, mode);
        const sent = await provider.send({
          messageId: send.message.id,
          idempotencyKey: `email_message:${send.message.id}`,
          messageIdHeader: composed.messageIdHeader,
          from: { name: send.identity.from_name, address: send.identity.from_address },
          to: { name: send.message.to_name, address: send.message.to_address },
          replyTo: composed.replyTo,
          subject: composed.subject,
          text: composed.text,
          html: composed.html,
          headers: composed.headers,
          tracking: { opens: send.identity.track_opens === true, clicks: send.identity.track_clicks === true },
          isTest: send.message.is_test === true,
        });
        providerMessageId = sent.providerMessageId;
      } catch (error) {
        const detail = error instanceof Error ? error.message : "The email provider failed.";
        if (error instanceof EmailProviderUnavailableError || ctx.job.attempt >= ctx.job.maxAttempts) {
          await block("provider_unavailable", detail);
          return { result: { outcome: "blocked", reason: "provider_unavailable" } };
        }
        await ctx.rpc.call("email_send_release", { p_message_id: send.message.id, ...lease, p_reason: detail.slice(0, 300) }, z.unknown());
        throw new RetryableError(detail);
      }

      const recorded = await ctx.rpc.call(
        "email_send_record",
        {
          p_message_id: send.message.id,
          ...lease,
          p_provider_key: send.identity.provider_key === "simulated" || mode === "simulation" ? "simulated" : send.identity.provider_key,
          p_provider_message_id: providerMessageId,
          p_message_id_header: composed.messageIdHeader,
          p_subject: composed.subject,
          p_text_body: composed.text,
          p_html_body: composed.html,
        },
        recordSchema,
      );
      return { result: { outcome: "sent", ...recorded, ...(send.message.is_test ? { test_inbox: true } : {}) } };
    },
  });
}

export const emailSendHandler = createEmailSendHandler();
