import { emailWebhookEventSchema, normaliseWebhookEvent, SIGNATURE_HEADER, TIMESTAMP_HEADER, verifyWebhookSignature } from "@/lib/email/webhook";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Email provider webhooks (EMAIL_ENGINE.md §6). Does as little as possible:
 * verify the signature over the raw body (5-minute tolerance), validate the
 * normalised event, store it with ingest_email_event (deduplicated by event
 * id) and return. Matching, classification and effects run in jobs. Bodies
 * are never logged.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PROVIDERS = new Set(["simulated"]);
const MAX_BODY_BYTES = 2_000_000;

export async function POST(request: Request, ctx: RouteContext<"/api/webhooks/email/[provider]">): Promise<Response> {
  const { provider } = await ctx.params;
  if (!PROVIDERS.has(provider)) return Response.json({ error: "Unknown provider." }, { status: 404 });
  const secret = process.env.EMAIL_WEBHOOK_SECRET;
  if (!secret || secret.length < 32) return Response.json({ error: "Webhook not configured." }, { status: 503 });

  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > MAX_BODY_BYTES) return Response.json({ error: "Payload too large." }, { status: 413 });
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) return Response.json({ error: "Payload too large." }, { status: 413 });

  const verified = verifyWebhookSignature(secret, raw, request.headers.get(TIMESTAMP_HEADER), request.headers.get(SIGNATURE_HEADER));
  if (!verified.ok) return Response.json({ error: "Invalid signature." }, { status: 401 });

  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return Response.json({ error: "Invalid JSON." }, { status: 400 });
  }
  const parsed = emailWebhookEventSchema.safeParse(json);
  if (!parsed.success) return Response.json({ error: "Unrecognised event." }, { status: 422 });

  const { data, error } = await createAdminClient().rpc("ingest_email_event", {
    p_provider: provider,
    p_event: normaliseWebhookEvent(parsed.data),
    p_is_synthetic: provider === "simulated",
  });
  if (error) {
    console.error(JSON.stringify({ level: "error", message: "email webhook ingest failed", provider, code: error.code }));
    // 5xx so the provider retries; the event id makes the retry idempotent.
    return Response.json({ error: "Could not store the event." }, { status: 500 });
  }
  return Response.json({ ok: true, result: data }, { headers: { "cache-control": "no-store" } });
}
