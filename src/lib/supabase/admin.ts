import "server-only";
import { createClient } from "@supabase/supabase-js";
import { publicEnv } from "@/lib/env/public";
import { serverEnv } from "@/lib/env/server";
import { supabaseServerFetch } from "./server-fetch";

/**
 * Service client (secret key): bypasses RLS. Use only for the job worker and
 * operator scripts, never for work done on behalf of a signed-in user; user
 * actions go through createClient() from ./server so the database enforces
 * that user's permissions.
 */
export function createAdminClient() {
  return createClient(publicEnv().NEXT_PUBLIC_SUPABASE_URL, serverEnv().SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: supabaseServerFetch },
  });
}
