import {
  isFreshWebhook,
  MAILERSEND_SIGNATURE_HEADER,
  MAILERSEND_TEST_SIGNING_SECRET,
  parseMailerSendWebhook,
  verifyMailerSendSignature,
} from "@/lib/email/mailersend";
import {
  emailWebhookEventSchema,
  normaliseWebhookEvent,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  verifyWebhookSignature,
  type EmailWebhookEvent,
} from "@/lib/email/webhook";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Email provider webhooks (EMAIL_ENGINE.md §6). Does as little as possible:
 * verify the signature over the raw body, validate the normalised event,
 * store it with ingest_email_event (deduplicated by event id) and return.
 * Matching, classification and effects run in jobs. Bodies are never logged.
 *
 *   simulated   x-riq-signature over `${timestamp}.${body}`, 5-minute tolerance
 *   mailersend  Signature: HMAC-SHA256 of the body (hex). Activity webhooks are
 *               signed with MAILERSEND_WEBHOOK_SECRET, inbound routes with
 *               MAILERSEND_INBOUND_SECRET. The body's created_at must be within
 *               MailerSend's retry window; the event id makes replays harmless.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PROVIDERS = new Set(["simulated", "mailersend"]);
const MAX_BODY_BYTES = 2_000_000;

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

async function ingest(provider: string, event: EmailWebhookEvent): Promise<Response> {
  const { data, error } = await createAdminClient().rpc("ingest_email_event", {
    p_provider: provider,
    p_event: normaliseWebhookEvent(event),
    p_is_synthetic: provider === "simulated",
  });
  if (error) {
    console.error(JSON.stringify({ level: "error", message: "email webhook ingest failed", provider, code: error.code }));
    // 5xx so the provider retries; the event id makes the retry idempotent.
    return json({ error: "Could not store the event." }, 500);
  }
  return json({ ok: true, result: data });
}

function parseJson(raw: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false };
  }
}

async function handleMailerSend(request: Request, raw: string): Promise<Response> {
  const activitySecret = process.env.MAILERSEND_WEBHOOK_SECRET ?? "";
  const inboundSecret = process.env.MAILERSEND_INBOUND_SECRET ?? "";
  if (activitySecret.length < 16 && inboundSecret.length < 16) return json({ error: "Webhook not configured." }, 503);
  const signature = request.headers.get(MAILERSEND_SIGNATURE_HEADER);
  const byActivity = activitySecret.length >= 16 && verifyMailerSendSignature(activitySecret, raw, signature);
  const byInbound = inboundSecret.length >= 16 && verifyMailerSendSignature(inboundSecret, raw, signature);
  const body = parseJson(raw);
  if (!byActivity && !byInbound) {
    const isPing =
      body.ok && body.value !== null && typeof body.value === "object" && (body.value as { type?: unknown }).type === "webhook.test";
    if (isPing && verifyMailerSendSignature(MAILERSEND_TEST_SIGNING_SECRET, raw, signature)) return json({ ok: true, ignored: "test" });
    return json({ error: "Invalid signature." }, 401);
  }
  if (!body.ok) return json({ error: "Invalid JSON." }, 400);
  const createdAt =
    body.value && typeof body.value === "object" && "created_at" in body.value
      ? String((body.value as { created_at: unknown }).created_at)
      : undefined;
  const parsed = parseMailerSendWebhook(body.value);
  // Each kind must carry the signature of its own secret.
  if (parsed.kind === "inbound" ? !byInbound : !byActivity && parsed.kind !== "ignore") {
    return json({ error: "Invalid signature." }, 401);
  }
  if (parsed.kind === "ignore") return json({ ok: true, ignored: parsed.reason });
  if (!isFreshWebhook(createdAt)) return json({ error: "Stale event." }, 400);
  // 4xx (other than 429) is not retried by MailerSend: right for a payload we cannot read.
  if (parsed.kind === "invalid") return json({ error: "Unrecognised event." }, 422);

  if (parsed.kind === "unsubscribe") {
    const { data, error } = await createAdminClient().rpc("ingest_provider_unsubscribe", {
      p_provider: "mailersend",
      p_event_id: parsed.eventId,
      p_provider_message_id: parsed.providerMessageId,
      p_occurred_at: parsed.occurredAt,
      p_is_synthetic: false,
    });
    if (error) {
      console.error(JSON.stringify({ level: "error", message: "email webhook unsubscribe failed", provider: "mailersend", code: error.code }));
      return json({ error: "Could not store the event." }, 500);
    }
    return json({ ok: true, result: data });
  }

  const checked = emailWebhookEventSchema.safeParse(parsed.event);
  if (!checked.success) return json({ error: "Unrecognised event." }, 422);
  return ingest("mailersend", checked.data);
}

export async function POST(request: Request, ctx: RouteContext<"/api/webhooks/email/[provider]">): Promise<Response> {
  const { provider } = await ctx.params;
  if (!PROVIDERS.has(provider)) return json({ error: "Unknown provider." }, 404);

  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > MAX_BODY_BYTES) return json({ error: "Payload too large." }, 413);
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) return json({ error: "Payload too large." }, 413);

  if (provider === "mailersend") return handleMailerSend(request, raw);

  const secret = process.env.EMAIL_WEBHOOK_SECRET;
  if (!secret || secret.length < 32) return json({ error: "Webhook not configured." }, 503);
  const verified = verifyWebhookSignature(secret, raw, request.headers.get(TIMESTAMP_HEADER), request.headers.get(SIGNATURE_HEADER));
  if (!verified.ok) return json({ error: "Invalid signature." }, 401);

  const body = parseJson(raw);
  if (!body.ok) return json({ error: "Invalid JSON." }, 400);
  const parsed = emailWebhookEventSchema.safeParse(body.value);
  if (!parsed.success) return json({ error: "Unrecognised event." }, 422);
  return ingest(provider, parsed.data);
}
