import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { publicEnv } from "@/lib/env/public";
import { supabaseServerFetch } from "./server-fetch";

/**
 * Refreshes the Supabase session cookie for a request and reports whether a
 * valid session exists. Used by src/proxy.ts for optimistic redirects only;
 * authorisation is enforced by the data access layer and the database.
 */
export async function updateSession(
  request: NextRequest,
  options: { dropRequestHeaders?: readonly string[] } = {},
): Promise<{ response: NextResponse; userId: string | null }> {
  // Forwarded request headers, minus any the caller asks to drop (read after cookies change).
  const forward = () => {
    if (!options.dropRequestHeaders?.length) return { request };
    const headers = new Headers(request.headers);
    for (const name of options.dropRequestHeaders) headers.delete(name);
    return { request: { headers } };
  };
  let response = NextResponse.next(forward());
  const env = publicEnv();
  const supabase = createServerClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, {
    global: { fetch: supabaseServerFetch },
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
        response = NextResponse.next(forward());
        for (const { name, value, options } of cookiesToSet) response.cookies.set(name, value, options);
        for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
      },
    },
  });
  // Must run before anything else touches the response (it may refresh tokens).
  const { data } = await supabase.auth.getClaims();
  const sub = data?.claims?.sub;
  return { response, userId: typeof sub === "string" ? sub : null };
}
