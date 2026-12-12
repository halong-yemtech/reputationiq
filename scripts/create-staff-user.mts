/**
 * Creates a staff account (public sign-up is disabled).
 *
 *   pnpm staff:create --email ops@example.com --name "Ops Person"
 *   pnpm staff:create --email owner@example.com --name "Owner" --company "Company Pty Ltd"
 *
 * Prints a generated temporary password once; it is not stored anywhere else.
 * Requires NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY (e.g. in .env.local).
 *
 * The app serves one company. On a new installation, pass --company once to
 * create it with this person as its owner (also needs
 * NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY). Afterwards, add people under
 * Administration → Staff; --company is refused once the company exists.
 */
import { randomBytes } from "node:crypto";
import { parseArgs } from "node:util";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";

const { values } = parseArgs({
  options: { email: { type: "string" }, name: { type: "string" }, company: { type: "string" } },
});

const args = z
  .object({
    email: z.email(),
    name: z.string().min(1).max(200).optional(),
    company: z.string().trim().min(2).max(200).optional(),
  })
  .safeParse(values);
if (!args.success) {
  console.error('Usage: pnpm staff:create --email person@example.com [--name "Full Name"] [--company "Company name"]');
  process.exit(1);
}

const env = z
  .object({
    NEXT_PUBLIC_SUPABASE_URL: z.url(),
    SUPABASE_SECRET_KEY: z.string().min(20),
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: z.string().min(20).optional(),
  })
  .safeParse(process.env);
if (!env.success) {
  console.error("Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY (see .env.example).");
  process.exit(1);
}
if (args.data.company && !env.data.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) {
  console.error("--company also needs NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (see .env.example).");
  process.exit(1);
}

const admin = createClient(env.data.NEXT_PUBLIC_SUPABASE_URL, env.data.SUPABASE_SECRET_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

if (args.data.company) {
  const { count, error: countError } = await admin.from("organisations").select("id", { count: "exact", head: true });
  if (countError) {
    console.error(`Could not check for an existing company: ${countError.message}`);
    process.exit(1);
  }
  if ((count ?? 0) > 0) {
    console.error("This installation already has its company. Create the account without --company and add the person under Administration → Staff.");
    process.exit(1);
  }
}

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

if (args.data.company) {
  // create_organisation makes its caller the owner, so call it as the new person.
  const asOwner = createClient(env.data.NEXT_PUBLIC_SUPABASE_URL, env.data.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error: signInError } = await asOwner.auth.signInWithPassword({ email: args.data.email, password });
  const created = signInError ? { error: signInError } : await asOwner.rpc("create_organisation", { p_name: args.data.company });
  if (created.error) {
    console.error(`The account was created, but the company was not: ${created.error.message}`);
    process.exit(1);
  }
  console.log(`Created the company "${args.data.company}" with ${args.data.email} as its owner (simulation mode, automation paused).`);
}

console.log(`Temporary password (shown once): ${password}`);
console.log("Ask the person to change it after first sign-in.");
