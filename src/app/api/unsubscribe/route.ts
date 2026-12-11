import { verifyUnsubscribeToken } from "@/lib/email/unsubscribe-token";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * RFC 8058 one-click unsubscribe (List-Unsubscribe-Post). Mail clients POST
 * `List-Unsubscribe=One-Click` here; the signed token identifies the
 * recipient. Processed immediately (the Spam Act allows five working days).
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const token = new URL(request.url).searchParams.get("token") ?? "";
  const secret = process.env.UNSUBSCRIBE_TOKEN_SECRET ?? "";
  const payload = verifyUnsubscribeToken(secret, token);
  if (!payload) return Response.json({ error: "Invalid or expired link." }, { status: 400 });
  const { error } = await createAdminClient().rpc("process_unsubscribe", {
    p_organisation_id: payload.organisationId,
    p_contact_id: payload.contactId,
    p_message_id: payload.messageId,
    p_channel: "one_click",
  });
  if (error) {
    console.error(JSON.stringify({ level: "error", message: "one-click unsubscribe failed", code: error.code }));
    return Response.json({ error: "Could not process the request. Please try the link in the email." }, { status: 500 });
  }
  return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
}
