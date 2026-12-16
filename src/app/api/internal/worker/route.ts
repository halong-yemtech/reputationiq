import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ConfigurationError } from "@/lib/env/public";
import { serverEnv } from "@/lib/env/server";
import { handlerRegistry } from "@/lib/jobs/registry";
import { runWorker } from "@/lib/jobs/worker";
import { verifyBearer } from "@/lib/security/bearer";
import { createAdminClient } from "@/lib/supabase/admin";
import { consoleLogger } from "@/server/jobs/logger";
// Registers the reviewed live adapters (unused unless a provider is live).
import "@/server/email";
import "@/server/providers";
// Registers the website page fetcher (used only for owner-approved website email lookups).
import "@/server/website";
// Registers the DNS lookup for sending-identity checks (own domains only).
import "@/server/dns";
import { createSupabaseJobStore, createSupabaseRpc } from "@/server/jobs/supabase-job-store";

/**
 * Job worker endpoint. Supabase Cron (via pg_net) POSTs here every few
 * seconds when ready jobs exist (see private.trigger_worker). Each call is one
 * bounded run: it never processes unbounded work inside a single request.
 */
export const maxDuration = 60;

const bodySchema = z.object({ trigger: z.enum(["cron", "manual", "dev"]).default("cron") });

const NO_STORE = { "cache-control": "no-store" };

export async function POST(request: Request): Promise<Response> {
  let env;
  try {
    env = serverEnv();
  } catch (error) {
    if (error instanceof ConfigurationError) {
      console.error(error.message);
      return Response.json({ ok: false, error: "Worker is not configured." }, { status: 503, headers: NO_STORE });
    }
    throw error;
  }

  if (!verifyBearer(request.headers.get("authorization"), env.WORKER_SECRET)) {
    return Response.json(
      { ok: false, error: "Unauthorized" },
      { status: 401, headers: { ...NO_STORE, "www-authenticate": "Bearer" } },
    );
  }

  const parsed = bodySchema.safeParse(await request.json().catch(() => ({})));
  const trigger = parsed.success ? parsed.data.trigger : "cron";
  const admin = createAdminClient();

  try {
    const summary = await runWorker({
      store: createSupabaseJobStore(admin),
      rpc: createSupabaseRpc(admin),
      registry: handlerRegistry,
      workerId: `web-${randomUUID().slice(0, 8)}`,
      trigger,
      budgetMs: env.WORKER_BUDGET_MS,
      log: consoleLogger,
    });
    return Response.json({ ok: true, ...summary }, { headers: NO_STORE });
  } catch (error) {
    consoleLogger.warn("worker run aborted", { error: error instanceof Error ? error.message : String(error) });
    return Response.json({ ok: false, error: "Worker run failed." }, { status: 500, headers: NO_STORE });
  }
}
