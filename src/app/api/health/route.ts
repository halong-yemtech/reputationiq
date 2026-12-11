import { ConfigurationError, publicEnv } from "@/lib/env/public";
import { missingServerConfiguration } from "@/lib/env/server";

/**
 * Liveness probe. Public, so it reports only whether configuration is
 * complete, never which values are set. Detailed health (queues, cron,
 * worker runs) is on the authenticated System Health page.
 */
export const dynamic = "force-dynamic";

export function GET(): Response {
  let configured = true;
  try {
    publicEnv();
  } catch (error) {
    if (!(error instanceof ConfigurationError)) throw error;
    configured = false;
  }
  if (missingServerConfiguration().length > 0) configured = false;
  return Response.json(
    { status: "ok", configured, time: new Date().toISOString() },
    { headers: { "cache-control": "no-store" } },
  );
}
