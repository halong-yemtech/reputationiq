import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

/**
 * Normalised email webhook events and their signature (EMAIL_ENGINE.md §6).
 * The simulated provider signs `${timestamp}.${rawBody}` with HMAC-SHA256;
 * a real provider's scheme is added with its adapter. Verification uses a
 * 5-minute timestamp tolerance and a constant-time comparison.
 */
export const WEBHOOK_TOLERANCE_SECONDS = 300;
export const SIGNATURE_HEADER = "x-riq-signature";
export const TIMESTAMP_HEADER = "x-riq-timestamp";

export function signWebhook(secret: string, timestamp: number, rawBody: string): string {
  return `v1=${createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex")}`;
}

export type WebhookVerification = { ok: true } | { ok: false; reason: "missing" | "stale" | "mismatch" };

export function verifyWebhookSignature(
  secret: string,
  rawBody: string,
  timestampHeader: string | null,
  signatureHeader: string | null,
  nowSeconds = Math.floor(Date.now() / 1000),
): WebhookVerification {
  if (!timestampHeader || !signatureHeader || !/^\d{1,12}$/.test(timestampHeader)) return { ok: false, reason: "missing" };
  const ts = Number(timestampHeader);
  if (Math.abs(nowSeconds - ts) > WEBHOOK_TOLERANCE_SECONDS) return { ok: false, reason: "stale" };
  const expected = Buffer.from(signWebhook(secret, ts, rawBody));
  // Several signatures may be sent during secret rotation: "v1=…, v1=…".
  for (const candidate of signatureHeader.split(",").map((s) => s.trim())) {
    const given = Buffer.from(candidate);
    if (given.length === expected.length && timingSafeEqual(given, expected)) return { ok: true };
  }
  return { ok: false, reason: "mismatch" };
}

const address = z.string().trim().min(3).max(254);

export const deliveryEventSchema = z.strictObject({
  type: z.literal("delivery"),
  event_id: z.string().min(1).max(300),
  provider_message_id: z.string().min(1).max(300),
  /** opened and clicked come only from identities with tracking on; they are counts, never a status. */
  status: z.enum(["delivered", "bounced", "complained", "opened", "clicked"]),
  bounce_type: z.enum(["hard", "soft"]).optional(),
  occurred_at: z.iso.datetime({ offset: true }).optional(),
  /** The link clicked, for clicked events. */
  url: z.string().max(2000).optional(),
});

export const inboundEventSchema = z.strictObject({
  type: z.literal("inbound"),
  event_id: z.string().min(1).max(300),
  message: z.strictObject({
    message_id: z.string().max(998).nullish(),
    in_reply_to: z.string().max(998).nullish(),
    references: z.array(z.string().max(998)).max(50).default([]),
    from_address: address,
    from_name: z.string().max(200).nullish(),
    to: z.array(address).min(1).max(50),
    subject: z.string().max(998).nullish(),
    text: z.string().max(200_000).nullish(),
    html: z.string().max(1_000_000).nullish(),
    auto_submitted: z.boolean().default(false),
    attachments: z
      .array(z.strictObject({ filename: z.string().max(255), content_type: z.string().max(100), size: z.number().int().min(0) }))
      .max(20)
      .default([]),
  }),
});

export const emailWebhookEventSchema = z.discriminatedUnion("type", [deliveryEventSchema, inboundEventSchema]);
export type EmailWebhookEvent = z.infer<typeof emailWebhookEventSchema>;

/** HTML to plain text for storage. The app never renders inbound HTML. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** The event as ingest_email_event expects it: text only, bounded. */
export function normaliseWebhookEvent(event: EmailWebhookEvent): Record<string, unknown> {
  if (event.type === "delivery") return event;
  const m = event.message;
  const text = (m.text && m.text.trim() !== "" ? m.text : m.html ? htmlToText(m.html) : "").slice(0, 100_000);
  return {
    type: "inbound",
    event_id: event.event_id,
    message: {
      message_id: m.message_id ?? null,
      in_reply_to: m.in_reply_to ?? null,
      references: m.references,
      from_address: m.from_address,
      from_name: m.from_name ?? null,
      to: m.to,
      subject: m.subject ?? null,
      text,
      auto_submitted: m.auto_submitted,
      attachments: m.attachments,
    },
  };
}
