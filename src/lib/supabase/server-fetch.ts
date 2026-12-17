import { Agent, fetch as undiciFetch } from "undici";

/*
 * Outbound HTTP for the server-side Supabase clients (user, service and proxy).
 *
 * The database is in Sydney. From a machine elsewhere every round trip costs
 * at least 0.2 s, and a new TCP and TLS handshake about 0.6 s more, so what
 * matters is never opening a connection a page has to wait for:
 *
 * - **One HTTP/2 connection.** A page's queries run in parallel; over HTTP/1
 *   each needed its own connection (six parallel calls: 1.2 s on new
 *   connections against 0.6 s multiplexed, measured 2026-12-17).
 * - **Kept open and warm.** Node's built-in fetch closes an idle connection
 *   after 4 seconds. This agent keeps it, and while someone is using the app
 *   (a call in the last five minutes) a tiny request every 20 seconds stops
 *   the other end from closing it. On serverless hosts the timer simply does
 *   not run between requests.
 * - **Bounded.** A call that gets no answer fails after 15 s instead of
 *   hanging the page.
 *
 * A read (GET or HEAD) that fails because the connection dropped is retried
 * once on a fresh connection; that was the "fetch failed" seen on pages.
 * Writes and RPCs (POST) are never retried: they may already have reached
 * the database.
 */

const KEEP_ALIVE_MS = 60_000;
const RESPONSE_TIMEOUT_MS = 15_000;
const WARM_EVERY_MS = 20_000;
const WARM_WHILE_ACTIVE_MS = 5 * 60_000;

// One agent per server process, kept across dev hot reloads.
const holder = globalThis as typeof globalThis & {
  __riqSupabaseAgentH2?: Agent;
  __riqSupabaseWarm?: { origin: string | null; lastUsed: number; timer: ReturnType<typeof setInterval> | null };
};
const agent = (holder.__riqSupabaseAgentH2 ??= new Agent({
  allowH2: true,
  keepAliveTimeout: KEEP_ALIVE_MS,
  keepAliveMaxTimeout: KEEP_ALIVE_MS,
  connect: { timeout: 10_000 },
  headersTimeout: RESPONSE_TIMEOUT_MS,
  bodyTimeout: RESPONSE_TIMEOUT_MS,
}));
const warm = (holder.__riqSupabaseWarm ??= { origin: null, lastUsed: 0, timer: null });

/** Notes that the app is in use and keeps the connection warm until it has been idle for a while. */
function keepWarm(input: string | URL): void {
  warm.lastUsed = Date.now();
  if (warm.timer) return;
  try {
    warm.origin = new URL(input).origin;
  } catch {
    return;
  }
  warm.timer = setInterval(() => {
    if (Date.now() - warm.lastUsed > WARM_WHILE_ACTIVE_MS || !warm.origin) {
      if (warm.timer) clearInterval(warm.timer);
      warm.timer = null;
      return;
    }
    // Any answer keeps the connection open; the status does not matter.
    undiciFetch(`${warm.origin}/auth/v1/health`, { method: "HEAD", dispatcher: agent }).then(
      (r) => r.body?.cancel(),
      () => undefined,
    );
  }, WARM_EVERY_MS);
  // Never keeps the process alive on its own.
  warm.timer.unref?.();
}

const RETRYABLE_METHODS = new Set(["GET", "HEAD"]);

type FetchInput = Parameters<typeof fetch>[0];
type FetchInit = Parameters<typeof fetch>[1];

function send(input: string | URL, init: FetchInit): Promise<Response> {
  keepWarm(input);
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
