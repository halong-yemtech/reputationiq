import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

/**
 * Signed, per-recipient unsubscribe tokens (EMAIL_ENGINE.md §4.6; Spam Act:
 * the facility keeps working for at least 30 days after sending). Tokens
 * identify the organisation, contact and message, and are valid for 400 days.
 */
const payloadSchema = z.strictObject({
  v: z.literal(1),
  o: z.uuid(),
  c: z.uuid(),
  m: z.uuid().nullable(),
  t: z.number().int().positive(),
});
export type UnsubscribePayload = { organisationId: string; contactId: string; messageId: string | null; issuedAt: number };

export const UNSUBSCRIBE_TOKEN_MAX_AGE_SECONDS = 400 * 24 * 3600;

const b64 = (buf: Buffer) => buf.toString("base64url");
const sign = (secret: string, body: string) => createHmac("sha256", secret).update(`unsubscribe.v1.${body}`).digest();

export function createUnsubscribeToken(
  secret: string,
  p: { organisationId: string; contactId: string; messageId: string | null },
  nowSeconds = Math.floor(Date.now() / 1000),
): string {
  if (secret.length < 32) throw new Error("The unsubscribe secret must be at least 32 characters.");
  const body = b64(Buffer.from(JSON.stringify({ v: 1, o: p.organisationId, c: p.contactId, m: p.messageId, t: nowSeconds })));
  return `${body}.${b64(sign(secret, body))}`;
}

export function verifyUnsubscribeToken(
  secret: string,
  token: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): UnsubscribePayload | null {
  if (secret.length < 32 || token.length > 1000) return null;
  const [body, mac, extra] = token.split(".");
  if (!body || !mac || extra !== undefined) return null;
  const expected = sign(secret, body);
  let given: Buffer;
  try {
    given = Buffer.from(mac, "base64url");
  } catch {
    return null;
  }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let parsed: z.infer<typeof payloadSchema>;
  try {
    parsed = payloadSchema.parse(JSON.parse(Buffer.from(body, "base64url").toString("utf8")));
  } catch {
    return null;
  }
  if (parsed.t > nowSeconds + 300 || nowSeconds - parsed.t > UNSUBSCRIBE_TOKEN_MAX_AGE_SECONDS) return null;
  return { organisationId: parsed.o, contactId: parsed.c, messageId: parsed.m, issuedAt: parsed.t };
}
