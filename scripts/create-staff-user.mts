/**
 * Creates a staff account (public sign-up is disabled).
 *
 *   pnpm staff:create --email ops@example.com --name "Ops Person"
 *
 * Prints a generated temporary password once; it is not stored anywhere else.
 * Requires NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY (e.g. in .env.local).
 * After creating the account, add the person to an organisation from
 * Administration → Staff, or let them create one at /onboarding.
 */
import { randomBytes } from "node:crypto";
import { parseArgs } from "node:util";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";

const { values } = parseArgs({
  options: { email: { type: "string" }, name: { type: "string" } },
});

const args = z.object({ email: z.email(), name: z.string().min(1).max(200).optional() }).safeParse(values);
if (!args.success) {
  console.error('Usage: pnpm staff:create --email person@example.com [--name "Full Name"]');
  process.exit(1);
}

const env = z
  .object({ NEXT_PUBLIC_SUPABASE_URL: z.url(), SUPABASE_SECRET_KEY: z.string().min(20) })
  .safeParse(process.env);
if (!env.success) {
  console.error("Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY (see .env.example).");
  process.exit(1);
}

const admin = createClient(env.data.NEXT_PUBLIC_SUPABASE_URL, env.data.SUPABASE_SECRET_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

// 24 random bytes, base64url, plus a fixed suffix guaranteeing upper, lower and digit classes.
const password = `${randomBytes(24).toString("base64url")}Aa1`;
const { data, error } = await admin.auth.admin.createUser({
  email: args.data.email,
  password,
  email_confirm: true,
  user_metadata: args.data.name ? { full_name: args.data.name } : {},
});
if (error) {
  console.error(`Could not create the user: ${error.message}`);
  process.exit(1);
}
console.log(`Created ${data.user.email} (${data.user.id}).`);
console.log(`Temporary password (shown once): ${password}`);
console.log("Ask the person to change it after first sign-in.");
