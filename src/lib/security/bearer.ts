import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Constant-time check of an "Authorization: Bearer <token>" header against a
 * secret. Both sides are hashed first so length differences leak nothing.
 */
export function verifyBearer(header: string | null | undefined, secret: string): boolean {
  if (!header || !secret) return false;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match?.[1]) return false;
  const given = createHash("sha256").update(match[1]).digest();
  const expected = createHash("sha256").update(secret).digest();
  return timingSafeEqual(given, expected);
}
