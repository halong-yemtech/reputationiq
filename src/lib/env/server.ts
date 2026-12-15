import "server-only";
import { z } from "zod";
import { ConfigurationError, invalidKeys } from "./public";
import { deploymentLiveFlag } from "@/lib/safety/live-mode";

/**
 * Server-only secrets. `server-only` makes any import from a Client Component
 * a build error, so these values can never reach the browser.
 */
const booleanFlag = z
  .enum(["true", "false"])
  .default("false")
  .transform((value) => value === "true");

const serverEnvSchema = z.object({
  /** Supabase secret key (sb_secret_...): bypasses RLS. Worker and admin scripts only. */
  SUPABASE_SECRET_KEY: z.string().min(20),
  /** Shared secret Supabase Cron presents to /api/internal/worker. */
  WORKER_SECRET: z.string().min(32, "WORKER_SECRET must be at least 32 characters"),
  /**
   * Deployment-level master switch for real-world side effects (emails, provider
   * calls). Both this flag and the organisation's execution_mode must say
   * "live" before any live adapter may run. Defaults to false.
   */
  LIVE_SIDE_EFFECTS_ENABLED: booleanFlag,
  /** Worker wall-clock budget; kept well inside the route's maxDuration (60 s). */
  WORKER_BUDGET_MS: z.coerce.number().int().min(5_000).max(50_000).default(45_000),
  /** Signing secret for email provider webhooks (the simulated provider's own; a real one comes from the provider). */
  EMAIL_WEBHOOK_SECRET: z.string().min(32).optional(),
  /** MailerSend API token; read by the adapter (src/server/email) only when an organisation is live. */
  MAILERSEND_API_TOKEN: z.string().min(20).optional(),
  /** Signing secrets for MailerSend activity webhooks and inbound routes. */
  MAILERSEND_WEBHOOK_SECRET: z.string().min(16).optional(),
  MAILERSEND_INBOUND_SECRET: z.string().min(16).optional(),
  /** HMAC secret for unsubscribe links. Without it (and APP_BASE_URL) commercial email is blocked. */
  UNSUBSCRIBE_TOKEN_SECRET: z.string().min(32).optional(),
  /** Public base URL of the app, for unsubscribe links (e.g. https://crm.example.com.au). */
  APP_BASE_URL: z.url().optional(),
  /**
   * Language model for classification and negotiation drafts. "simulated"
   * (default) is deterministic and offline; "anthropic" calls Claude and
   * needs ANTHROPIC_API_KEY. Outputs are validated and routed by autonomy mode either way.
   */
  AI_PROVIDER: z.enum(["simulated", "anthropic"]).default("simulated"),
  ANTHROPIC_API_KEY: z.string().min(20).optional(),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

let cached: ServerEnv | null = null;

export function serverEnv(): ServerEnv {
  if (cached) return cached;
  const parsed = serverEnvSchema.safeParse({
    SUPABASE_SECRET_KEY: process.env.SUPABASE_SECRET_KEY,
    WORKER_SECRET: process.env.WORKER_SECRET,
    LIVE_SIDE_EFFECTS_ENABLED: process.env.LIVE_SIDE_EFFECTS_ENABLED || undefined,
    WORKER_BUDGET_MS: process.env.WORKER_BUDGET_MS || undefined,
    EMAIL_WEBHOOK_SECRET: process.env.EMAIL_WEBHOOK_SECRET || undefined,
    MAILERSEND_API_TOKEN: process.env.MAILERSEND_API_TOKEN || undefined,
    MAILERSEND_WEBHOOK_SECRET: process.env.MAILERSEND_WEBHOOK_SECRET || undefined,
    MAILERSEND_INBOUND_SECRET: process.env.MAILERSEND_INBOUND_SECRET || undefined,
    UNSUBSCRIBE_TOKEN_SECRET: process.env.UNSUBSCRIBE_TOKEN_SECRET || undefined,
    APP_BASE_URL: process.env.APP_BASE_URL || undefined,
    AI_PROVIDER: process.env.AI_PROVIDER || undefined,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY || undefined,
  });
  if (!parsed.success) throw new ConfigurationError(invalidKeys(parsed.error));
  cached = parsed.data;
  return cached;
}

/** Names of required variables that are missing or invalid (for health checks). */
export function missingServerConfiguration(): string[] {
  const missing: string[] = [];
  try {
    serverEnv();
  } catch (error) {
    if (error instanceof ConfigurationError) missing.push(...error.missing);
    else throw error;
  }
  return missing;
}

/**
 * Deployment live-side-effects flag on its own (strict: only the exact string
 * "true" enables it), for display and gating without requiring other secrets.
 */
export function liveSideEffectsFlag(): boolean {
  return deploymentLiveFlag(process.env);
}
