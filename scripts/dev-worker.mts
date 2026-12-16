/**
 * Local substitute for Supabase Cron → pg_net → /api/internal/worker.
 * Calls the worker endpoint of a running `pnpm dev` server, waiting the
 * interval after each run finishes, so runs never overlap (a run against a
 * hosted database can take longer than the interval).
 *
 *   pnpm worker:dev            (5 s between runs)
 *   pnpm worker:dev --once
 *
 * Settings come from .env, then .env.local, which wins.
 */
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: { once: { type: "boolean", default: false }, interval: { type: "string", default: "5" }, url: { type: "string" } },
});

const secret = process.env.WORKER_SECRET;
if (!secret || secret.length < 32) {
  console.error("WORKER_SECRET (32+ characters) must be set, matching the dev server's value.");
  process.exit(1);
}
const url = values.url ?? `${process.env.APP_URL ?? "http://localhost:3000"}/api/internal/worker`;
const intervalMs = Math.max(1, Number(values.interval)) * 1000;

async function tick(): Promise<void> {
  const started = Date.now();
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
      body: JSON.stringify({ trigger: "dev" }),
    });
    const body = (await response.json().catch(() => ({}))) as { stats?: Record<string, number>; error?: string };
    const stats = body.stats ? Object.entries(body.stats).filter(([, v]) => v > 0).map(([k, v]) => `${k}=${v}`).join(" ") : "";
    console.log(`[${new Date().toISOString()}] ${response.status} in ${Date.now() - started} ms ${stats || body.error || "idle"}`);
  } catch (error) {
    console.error(`[${new Date().toISOString()}] worker call failed: ${(error as Error).message}`);
  }
}

await tick();
while (!values.once) {
  await new Promise((resolve) => setTimeout(resolve, intervalMs));
  await tick();
}
