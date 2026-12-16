import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { OutboundEmail } from "./provider";
import type { EmailWebhookEvent } from "./webhook";

/**
 * MailerSend (EMAIL_ENGINE.md §5): the request we send, how its answer is
 * read, and how its webhooks are verified and normalised. Pure: the network
 * call lives in src/server/email/mailersend.ts, so this module can be tested
 * without credentials or a connection.
 *
 * MailerSend has no idempotency key, so a send whose outcome is unknown (a
 * timeout or a dropped connection after the request left) is never retried
 * automatically: the message is blocked for a person to check MailerSend's
 * activity log. Requests that certainly did not arrive, and 429 and 5xx
 * answers, are retried.
 */
export const MAILERSEND_API_URL = "https://api.mailersend.com/v1/email";
export const MAILERSEND_SIGNATURE_HEADER = "signature";
/**
 * MailerSend validates a new webhook URL with a "webhook.test" ping signed by
 * this fixed secret, published in its documentation. A ping signed with it is
 * acknowledged and ignored; it can never store anything.
 */
export const MAILERSEND_TEST_SIGNING_SECRET = "test_Am3L1GuOIc4blLUuHqAPxxwkZaJyEk8G";
/** MailerSend retries a failed webhook for about three days; anything older is refused. */
export const MAILERSEND_WEBHOOK_MAX_AGE_SECONDS = 4 * 24 * 3600;

export interface MailerSendRequest {
  from: { email: string; name?: string };
  to: { email: string; name?: string }[];
  reply_to?: { email: string };
  subject: string;
  text: string;
  html?: string;
  tags: string[];
  list_unsubscribe?: string;
  in_reply_to?: string;
  references?: string[];
  headers?: { name: string; value: string }[];
  settings: { track_clicks: boolean; track_opens: boolean; track_content: false };
}

/** Headers MailerSend sets itself or takes as their own fields. */
const RESERVED_HEADERS = new Set(["message-id", "reply-to", "list-unsubscribe", "in-reply-to", "references", "from", "to", "subject"]);
const HEADER_NAME = /^[A-Za-z0-9_-]{1,100}$/;

/** MailerSend rejects "<" and ">" in names. */
const cleanName = (name: string | null) => {
  const v = name?.replace(/[<>"\r\n]/g, "").trim();
  return v ? v.slice(0, 191) : undefined;
};

export function buildMailerSendRequest(message: OutboundEmail): MailerSendRequest {
  const headerValue = (name: string) =>
    Object.entries(message.headers).find(([k]) => k.toLowerCase() === name)?.[1]?.trim() || undefined;
  // A test message to the organisation's own test inbox leaves out the fields
  // that need a MailerSend Professional plan (list_unsubscribe and custom
  // headers), so tests work on any plan. Its body still carries the working
  // unsubscribe link. Email to anyone else always keeps them.
  const planFields = message.isTest !== true;
  const custom = Object.entries(message.headers)
    .filter(([k, v]) => planFields && !RESERVED_HEADERS.has(k.toLowerCase()) && HEADER_NAME.test(k) && v.trim() !== "")
    .map(([name, value]) => ({ name, value: value.replace(/[\r\n]+/g, " ").slice(0, 998) }));
  const references = headerValue("references")?.split(/\s+/).filter(Boolean).slice(0, 20);
  const fromName = cleanName(message.from.name);
  const toName = cleanName(message.to.name);
  const replyTo = message.replyTo ?? headerValue("reply-to");
  const listUnsubscribe = planFields ? headerValue("list-unsubscribe") : undefined;
  const inReplyTo = headerValue("in-reply-to");

  return {
    from: fromName ? { email: message.from.address, name: fromName } : { email: message.from.address },
    to: [toName ? { email: message.to.address, name: toName } : { email: message.to.address }],
    ...(replyTo ? { reply_to: { email: replyTo } } : {}),
    subject: message.subject,
    text: message.text,
    ...(message.html ? { html: message.html } : {}),
    tags: ["reputationiq"],
    ...(listUnsubscribe ? { list_unsubscribe: listUnsubscribe.slice(0, 990) } : {}),
    ...(inReplyTo ? { in_reply_to: inReplyTo } : {}),
    ...(references && references.length > 0 ? { references } : {}),
    ...(custom.length > 0 ? { headers: custom } : {}),
    // Off unless the sending identity turns it on (owner decision of
    // 2026-12-16: on for the test inbox, off for prospects until decided).
    // Open pixels and rewritten links hurt the deliverability of one-to-one
    // business email and track people who did not ask for it.
    settings: {
      track_clicks: message.tracking?.clicks === true,
      track_opens: message.tracking?.opens === true,
      track_content: false,
    },
  };
}

export type MailerSendOutcome =
  | { kind: "sent"; providerMessageId: string; paused: boolean }
  /** Certainly not accepted; safe to retry later. */
  | { kind: "retry"; detail: string; retryAfterSeconds: number | null }
  /** Will not succeed as it is: block the message for a person. */
  | { kind: "rejected"; detail: string };
export type MailerSendFailure = Exclude<MailerSendOutcome, { kind: "sent" }>;

const errorBodySchema = z
  .object({ message: z.string().optional(), errors: z.record(z.string(), z.array(z.string())).optional() })
  .loose();

/** The first validation message, without the recipient's address. */
function errorDetail(bodyText: string): string {
  let parsed: z.infer<typeof errorBodySchema> | null = null;
  try {
    const r = errorBodySchema.safeParse(JSON.parse(bodyText));
    parsed = r.success ? r.data : null;
  } catch {
    parsed = null;
  }
  const first = parsed?.errors ? Object.values(parsed.errors).flat()[0] : undefined;
  const text = first ?? parsed?.message ?? "no details";
  return text.replace(/[^\s@<>]+@[^\s@<>]+/g, "<address>").slice(0, 240);
}

export function interpretMailerSendResponse(status: number, headers: Headers, bodyText: string): MailerSendOutcome {
  if (status === 202) {
    const id = headers.get("x-message-id")?.trim();
    if (!id) {
      return { kind: "rejected", detail: "MailerSend accepted the request but sent nothing: the recipient is on MailerSend's suppression list." };
    }
    return { kind: "sent", providerMessageId: id, paused: headers.get("x-send-paused") === "true" };
  }
  if (status === 429) {
    const after = Number(headers.get("retry-after"));
    return {
      kind: "retry",
      detail: `MailerSend rate limit or daily quota reached (${errorDetail(bodyText)}).`,
      retryAfterSeconds: Number.isFinite(after) && after > 0 ? Math.min(after, 86_400) : null,
    };
  }
  if (status >= 500) return { kind: "retry", detail: `MailerSend answered ${status}.`, retryAfterSeconds: null };
  if (status === 401 || status === 403) {
    return { kind: "rejected", detail: `MailerSend refused the API token (${status}). Check MAILERSEND_API_TOKEN and its permissions.` };
  }
  return { kind: "rejected", detail: `MailerSend refused the email (${status}): ${errorDetail(bodyText)}` };
}

/**
 * A failed fetch. Connection set-up errors mean the request never arrived and
 * can be retried; anything else (a timeout, a reset mid-request) leaves the
 * outcome unknown, and without an idempotency key a retry could send twice.
 */
export function classifyNetworkError(error: unknown): MailerSendFailure {
  const code = (e: unknown): string | undefined =>
    e && typeof e === "object" && "code" in e && typeof (e as { code: unknown }).code === "string" ? (e as { code: string }).code : undefined;
  const cause = error && typeof error === "object" && "cause" in error ? (error as { cause: unknown }).cause : undefined;
  const c = code(cause) ?? code(error);
  if (c && ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT"].includes(c)) {
    return { kind: "retry", detail: `Could not reach MailerSend (${c}).`, retryAfterSeconds: null };
  }
  return {
    kind: "rejected",
    detail: "MailerSend did not answer in time, so the email may or may not have been sent. Check MailerSend's activity log before sending it again.",
  };
}

// -----------------------------------------------------------------------------
// Webhooks
// -----------------------------------------------------------------------------

/** HMAC-SHA256 of the raw body, hex, in the Signature header. */
export function signMailerSendWebhook(secret: string, rawBody: string): string {
  return createHmac("sha256", secret).update(rawBody).digest("hex");
}

export function verifyMailerSendSignature(secret: string, rawBody: string, signature: string | null): boolean {
  if (!secret || !signature) return false;
  const given = Buffer.from(signature.trim().toLowerCase());
  const expected = Buffer.from(signMailerSendWebhook(secret, rawBody));
  return given.length === expected.length && timingSafeEqual(given, expected);
}

const activitySchema = z
  .object({
    type: z.string(),
    created_at: z.string().optional(),
    data: z
      .object({
        id: z.string().min(1).max(300),
        message_id: z.string().min(1).max(300).optional(),
        email: z.object({ message: z.object({ id: z.string().min(1).max(300) }).loose().optional() }).loose().optional(),
        created_at: z.string().optional(),
        meta: z.unknown().optional(),
        url: z.string().optional(),
        morph: z.object({ url: z.string().optional() }).loose().nullish(),
      })
      .loose(),
  })
  .loose();

const emailAddress = z.object({ email: z.string().max(254), name: z.string().max(200).nullish() }).loose();
const inboundSchema = z
  .object({
    type: z.literal("inbound.message"),
    created_at: z.string().optional(),
    data: z
      .object({
        id: z.string().min(1).max(300),
        from: emailAddress,
        recipients: z
          .object({
            to: z.object({ data: z.array(emailAddress).max(100).optional() }).loose().optional(),
            rcptTo: z.array(emailAddress).max(100).optional(),
          })
          .loose()
          .optional(),
        subject: z.string().max(998).nullish(),
        text: z.string().nullish(),
        html: z.string().nullish(),
        headers: z.record(z.string(), z.union([z.string(), z.array(z.string())])).optional(),
        attachments: z
          .array(
            z
              .object({
                filename: z.string().max(255).nullish(),
                content_type: z.string().max(100).nullish(),
                size: z.number().int().min(0).nullish(),
              })
              .loose(),
          )
          .max(20)
          .optional(),
      })
      .loose(),
  })
  .loose();

export type MailerSendWebhook =
  | { kind: "ignore"; reason: string }
  | { kind: "delivery"; event: Extract<EmailWebhookEvent, { type: "delivery" }> }
  | { kind: "unsubscribe"; eventId: string; providerMessageId: string; occurredAt: string | null }
  | { kind: "inbound"; event: Extract<EmailWebhookEvent, { type: "inbound" }> }
  | { kind: "invalid"; reason: string };

const isoOrNull = (v: string | undefined) => {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

/** True when the body's own timestamp (covered by the signature) is recent enough. */
export function isFreshWebhook(createdAt: string | undefined, nowMs = Date.now()): boolean {
  const iso = isoOrNull(createdAt);
  if (!iso) return false;
  const age = (nowMs - new Date(iso).getTime()) / 1000;
  return age <= MAILERSEND_WEBHOOK_MAX_AGE_SECONDS && age >= -300;
}

function header(headers: Record<string, string | string[]> | undefined, name: string): string | null {
  if (!headers) return null;
  const hit = Object.entries(headers).find(([k]) => k.toLowerCase() === name);
  const v = Array.isArray(hit?.[1]) ? hit[1][0] : hit?.[1];
  return v && v.trim() !== "" ? v.trim().slice(0, 998) : null;
}

const DELIVERY: Record<string, { status: "delivered" | "bounced" | "complained" | "opened" | "clicked"; bounce?: "hard" | "soft" }> = {
  "activity.delivered": { status: "delivered" },
  "activity.hard_bounced": { status: "bounced", bounce: "hard" },
  "activity.soft_bounced": { status: "bounced", bounce: "soft" },
  "activity.spam_complaint": { status: "complained" },
  // Only identities with tracking on produce these. The "_unique" variants are
  // ignored, so an account subscribed to both does not count twice.
  "activity.opened": { status: "opened" },
  "activity.clicked": { status: "clicked" },
};

/** A clicked link, if it is an http(s) URL; stored for staff to read, never fetched. */
function clickedUrl(raw: string | undefined): string | undefined {
  const v = raw?.trim();
  if (!v || !/^https?:\/\//i.test(v)) return undefined;
  return v.slice(0, 2000);
}

export function parseMailerSendWebhook(json: unknown): MailerSendWebhook {
  const type = json && typeof json === "object" && "type" in json ? String((json as { type: unknown }).type) : "";
  if (type === "webhook.test") return { kind: "ignore", reason: "test" };

  if (type === "inbound.message") {
    const r = inboundSchema.safeParse(json);
    if (!r.success) return { kind: "invalid", reason: "inbound_shape" };
    const d = r.data.data;
    const to = [
      ...(d.recipients?.to?.data ?? []).map((a) => a.email),
      ...(d.recipients?.rcptTo ?? []).map((a) => a.email),
    ]
      .map((a) => a.trim().toLowerCase())
      .filter((a, i, all) => a.length >= 3 && all.indexOf(a) === i)
      .slice(0, 50);
    if (to.length === 0 || d.from.email.trim().length < 3) return { kind: "invalid", reason: "inbound_addresses" };
    const autoSubmitted = header(d.headers, "auto-submitted");
    const precedence = header(d.headers, "precedence")?.toLowerCase();
    return {
      kind: "inbound",
      event: {
        type: "inbound",
        event_id: d.id,
        message: {
          message_id: header(d.headers, "message-id"),
          in_reply_to: header(d.headers, "in-reply-to"),
          references: (header(d.headers, "references") ?? "").split(/\s+/).filter(Boolean).slice(0, 50),
          from_address: d.from.email.trim().toLowerCase(),
          from_name: d.from.name?.trim() || null,
          to,
          subject: d.subject ?? null,
          text: d.text?.slice(0, 200_000) ?? null,
          html: d.html?.slice(0, 1_000_000) ?? null,
          auto_submitted:
            (autoSubmitted !== null && autoSubmitted.toLowerCase() !== "no") ||
            precedence === "auto_reply" ||
            header(d.headers, "x-autoreply") !== null,
          attachments: (d.attachments ?? []).map((a) => ({
            filename: (a.filename ?? "attachment").slice(0, 255),
            content_type: (a.content_type ?? "application/octet-stream").slice(0, 100),
            size: a.size ?? 0,
          })),
        },
      },
    };
  }

  if (!type.startsWith("activity.")) return { kind: "ignore", reason: type || "unknown" };
  const r = activitySchema.safeParse(json);
  if (!r.success) return { kind: "invalid", reason: "activity_shape" };
  const d = r.data.data;
  const providerMessageId = d.message_id ?? d.email?.message?.id;
  if (!providerMessageId) return { kind: "invalid", reason: "no_message_id" };
  const occurredAt = isoOrNull(d.created_at ?? r.data.created_at);

  if (type === "activity.unsubscribed") return { kind: "unsubscribe", eventId: d.id, providerMessageId, occurredAt };
  const mapped = DELIVERY[type];
  // sent, deferred, opened_unique, clicked_unique, suppressed, surveys: nothing to apply.
  if (!mapped) return { kind: "ignore", reason: type };
  const url = mapped.status === "clicked" ? clickedUrl(d.morph?.url ?? d.url) : undefined;
  return {
    kind: "delivery",
    event: {
      type: "delivery",
      event_id: d.id,
      provider_message_id: providerMessageId,
      status: mapped.status,
      ...(mapped.bounce ? { bounce_type: mapped.bounce } : {}),
      ...(occurredAt ? { occurred_at: occurredAt } : {}),
      ...(url ? { url } : {}),
    },
  };
}
