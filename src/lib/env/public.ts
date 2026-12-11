import { z } from "zod";

/**
 * Browser-safe configuration. Only NEXT_PUBLIC_* values may appear here; they
 * are inlined into client bundles. The publishable key is designed to be
 * public: every table is protected by row-level security.
 *
 * Variables are referenced literally so Next.js can inline them.
 */
const publicEnvSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.url(),
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: z.string().min(20),
});

export type PublicEnv = z.infer<typeof publicEnvSchema>;

let cached: PublicEnv | null = null;

export class ConfigurationError extends Error {
  constructor(readonly missing: string[]) {
    // Names only: values are never echoed into logs or responses.
    super(`Missing or invalid configuration: ${missing.join(", ")}. See .env.example.`);
    this.name = "ConfigurationError";
  }
}

export function invalidKeys(error: z.ZodError): string[] {
  return [...new Set(error.issues.map((issue) => String(issue.path[0] ?? "unknown")))];
}

export function publicEnv(): PublicEnv {
  if (cached) return cached;
  const parsed = publicEnvSchema.safeParse({
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  });
  if (!parsed.success) throw new ConfigurationError(invalidKeys(parsed.error));
  cached = parsed.data;
  return cached;
}
