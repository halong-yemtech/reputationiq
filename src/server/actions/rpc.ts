import "server-only";
import { fail, ok, type ActionResult } from "@/lib/errors/action-result";
import { toUserMessage } from "@/lib/errors/database-errors";
import { createClient } from "@/lib/supabase/server";
import { getSession } from "@/server/auth/session";

/**
 * Calls a user-facing RPC as the signed-in user. The database checks the
 * user's permissions, validates input and writes the audit trail; this helper
 * only translates the outcome into an ActionResult.
 */
export async function callAsUser<T = unknown>(fn: string, args: Record<string, unknown>): Promise<ActionResult<T>> {
  const session = await getSession();
  if (!session) return fail("Your session has expired. Please sign in again.");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc(fn, args);
  if (error) {
    const known = ["42501", "22023", "P0002", "23505", "23514", "RQ001", "RQ003"].includes(error.code ?? "");
    if (!known) console.error(JSON.stringify({ level: "error", message: "rpc failed", fn, code: error.code, error: error.message }));
    return fail(toUserMessage(error));
  }
  return ok(data as T);
}
