import "server-only";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { publicEnv } from "@/lib/env/public";
import { supabaseServerFetch } from "./server-fetch";

/**
 * Supabase client for Server Components, Server Actions and Route Handlers,
 * acting as the signed-in user (RLS and RPC permission checks apply).
 * Create one per request.
 */
export async function createClient() {
  const cookieStore = await cookies();
  const env = publicEnv();
  return createServerClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, {
    global: { fetch: process.env.RIQ_DB_TRACE === "1" ? tracedFetch : supabaseServerFetch },
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) cookieStore.set(name, value, options);
        } catch {
          // Server Components cannot set cookies; the proxy refreshes sessions.
        }
      },
    },
  });
}

/**
 * With RIQ_DB_TRACE=1, logs each database call's path (no query string, so no
 * filter values) and duration to the server console, to find slow pages and
 * calls made one after another that could run together.
 */
const tracedFetch: typeof fetch = async (input, init) => {
  const started = performance.now();
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  try {
    return await supabaseServerFetch(input, init);
  } finally {
    const ms = Math.round(performance.now() - started);
    console.log(`[db] ${String(Math.round(started)).padStart(9)} +${String(ms).padStart(5)}ms ${init?.method ?? "GET"} ${url.pathname}`);
  }
};
