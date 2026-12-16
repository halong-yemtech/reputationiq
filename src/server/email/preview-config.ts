import "server-only";
import { logoUrlFromEnv } from "@/lib/jobs/handlers/email-send";

/**
 * What the email preview needs from the deployment: the hosted logo's URL, the
 * app's public URL (for the placeholder unsubscribe link) and whether real
 * unsubscribe links can be made. Without them a send behaves differently
 * (no logo, or commercial email blocked), so the preview says so. The secret
 * itself never leaves the server; only whether it is set.
 */
export interface EmailPreviewConfig {
  logoUrl: string | null;
  appBaseUrl: string | null;
  unsubscribeConfigured: boolean;
}

export function emailPreviewConfig(env: Record<string, string | undefined> = process.env): EmailPreviewConfig {
  const base = env.APP_BASE_URL?.replace(/\/+$/, "");
  const baseOk = Boolean(base && /^https?:\/\//.test(base));
  const secret = env.UNSUBSCRIBE_TOKEN_SECRET;
  return {
    logoUrl: logoUrlFromEnv(env)(),
    appBaseUrl: baseOk ? base! : null,
    // Mirrors unsubscribeLinksFromEnv in the email.send handler.
    unsubscribeConfigured: Boolean(secret && secret.length >= 32 && baseOk),
  };
}
