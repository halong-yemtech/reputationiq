import { Agent, fetch as undiciFetch } from "undici";

/*
 * Outbound HTTP for the server-side Supabase clients (user, service and proxy).
 *
 * Node's built-in fetch closes an idle connection after 4 seconds, so a page
 * opened after a short pause paid for a new TCP and TLS handshake before its
 * first query: about 1.4 s, sometimes 3 s, from a machine outside Australia
 * (the database is in Sydney), against about 0.5 s on a warm connection.
 * Supabase keeps idle connections open for at least 45 s, so this agent keeps
 * them for 30 s.
 *
 * A read (GET or HEAD) that fails because the connection dropped is retried
 * once on a fresh connection; that was the "fetch failed" seen on pages.
 * Writes and RPCs (POST) are never retried: they may already have reached
 * the database.
 */

const KEEP_ALIVE_MS = 30_000;

// One agent per server process, kept across dev hot reloads.
const holder = globalThis as typeof globalThis & { __riqSupabaseAgent?: Agent };
const agent = (holder.__riqSupabaseAgent ??= new Agent({
  keepAliveTimeout: KEEP_ALIVE_MS,
  keepAliveMaxTimeout: KEEP_ALIVE_MS,
}));

const RETRYABLE_METHODS = new Set(["GET", "HEAD"]);

type FetchInput = Parameters<typeof fetch>[0];
type FetchInit = Parameters<typeof fetch>[1];

function send(input: string | URL, init: FetchInit): Promise<Response> {
  // undici's fetch and the global fetch share the WHATWG shapes Supabase uses.
  return undiciFetch(input, { ...(init as object), dispatcher: agent }) as unknown as Promise<Response>;
}

/** A dropped or refused connection, not an HTTP error status or a cancelled request. */
function isConnectionFailure(error: unknown, init: FetchInit): boolean {
  if (init?.signal?.aborted) return false;
  return error instanceof TypeError;
}

export const supabaseServerFetch: typeof fetch = async (input: FetchInput, init?: FetchInit) => {
  // Supabase passes a URL string; anything else goes through the global fetch unchanged.
  if (typeof input !== "string" && !(input instanceof URL)) return fetch(input, init);
  try {
    return await send(input, init);
  } catch (error) {
    const method = (init?.method ?? "GET").toUpperCase();
    if (RETRYABLE_METHODS.has(method) && isConnectionFailure(error, init)) return send(input, init);
    throw error;
  }
};
