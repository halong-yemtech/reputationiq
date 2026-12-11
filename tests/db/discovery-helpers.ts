import type { JobHandler } from "@/lib/jobs/types";
import { runWorker } from "@/lib/jobs/worker";
import { asUser, makeEverythingDue, type Db } from "./harness";
import { createPgliteJobStore, createPgliteRpc } from "./pglite-job-store";
import { testRegistry } from "./test-handlers";

/** Runs the worker until no job is claimed (making deferred and retried jobs due between rounds). */
export async function drainJobs(
  db: Db,
  options: { registry?: ReadonlyMap<string, JobHandler<unknown>>; maxRounds?: number } = {},
): Promise<number> {
  let claimed = 0;
  for (let round = 0; round < (options.maxRounds ?? 30); round += 1) {
    await makeEverythingDue(db);
    const summary = await runWorker({
      store: createPgliteJobStore(db),
      rpc: createPgliteRpc(db),
      registry: options.registry ?? testRegistry,
      workerId: "discovery-test",
      trigger: "dev",
      budgetMs: 45_000,
    });
    claimed += summary.stats.jobsClaimed;
    if (summary.stats.jobsClaimed === 0 && summary.stats.eventsDispatched === 0) break;
  }
  return claimed;
}

/** One worker pass, without making anything due afterwards. */
export async function workOnce(db: Db, registry: ReadonlyMap<string, JobHandler<unknown>> = testRegistry) {
  return runWorker({
    store: createPgliteJobStore(db),
    rpc: createPgliteRpc(db),
    registry,
    workerId: "discovery-test",
    trigger: "dev",
    budgetMs: 45_000,
  });
}

export function userQuery(db: Db, userId: string) {
  return <T,>(sql: string, params: unknown[] = []) => asUser(db, userId, (tx) => tx.query<T>(sql, params)).then((r) => r.rows);
}

export async function providerId(db: Db, orgId: string, key = "mock"): Promise<string> {
  const r = await db.query<{ id: string }>("select id from public.provider_configs where organisation_id = $1 and key = $2", [
    orgId,
    key,
  ]);
  return r.rows[0]!.id;
}

export interface CampaignOptions {
  name?: string;
  criteria?: Record<string, unknown>;
  provider_config_id?: string;
  fallback_provider_config_id?: string | null;
  run_budget_micros?: number;
  page_size?: number;
  max_pages_per_segment?: number;
  schedule_mode?: string;
  schedule_interval_minutes?: number;
  incremental?: boolean;
  activate?: boolean;
}

export async function createCampaign(db: Db, userId: string, orgId: string, o: CampaignOptions = {}): Promise<string> {
  const q = userQuery(db, userId);
  const rows = await q<{ id: string }>("select public.upsert_discovery_campaign($1, null, $2::jsonb) as id", [
    orgId,
    JSON.stringify({
      name: o.name ?? "NSW plumbers",
      provider_config_id: o.provider_config_id ?? (await providerId(db, orgId)),
      fallback_provider_config_id: o.fallback_provider_config_id ?? null,
      criteria: o.criteria ?? { states: ["NSW"], industry_keys: ["plumbing"] },
      run_budget_micros: o.run_budget_micros ?? 5_000_000,
      page_size: o.page_size ?? 20,
      max_pages_per_segment: o.max_pages_per_segment ?? 5,
      schedule_mode: o.schedule_mode ?? "on_demand",
      schedule_interval_minutes: o.schedule_interval_minutes,
      incremental: o.incremental ?? true,
    }),
  ]);
  const id = rows[0]!.id;
  if (o.activate !== false) await q("select public.set_discovery_campaign_status($1, 'active', null)", [id]);
  return id;
}

export async function startRun(db: Db, userId: string, campaignId: string, force = false): Promise<string> {
  const rows = await userQuery(db, userId)<{ id: string }>("select public.start_discovery_run($1, $2) as id", [
    campaignId,
    force,
  ]);
  return rows[0]!.id;
}

export interface RunRow {
  status: string;
  pages_fetched: number;
  businesses_seen: number;
  businesses_new: number;
  businesses_matched: number;
  businesses_filtered: number;
  candidates_created: number;
  cost_micros: number;
  failover_count: number;
  resume_count: number;
  failure_reason: string | null;
  pause_reason: string | null;
  waiting_reason: string | null;
  provider_config_id: string;
  trigger: string;
}

export async function getRun(db: Db, runId: string): Promise<RunRow> {
  const r = await db.query<RunRow>(
    `select status, pages_fetched, businesses_seen, businesses_new, businesses_matched, businesses_filtered,
            candidates_created, cost_micros::int as cost_micros, failover_count, resume_count, failure_reason,
            pause_reason, waiting_reason, provider_config_id, trigger
     from public.discovery_runs where id = $1`,
    [runId],
  );
  return r.rows[0]!;
}

/** An approved "http" provider (served by the mock stand-in in simulation). */
export async function createHttpProvider(db: Db, ownerId: string, orgId: string, key = "acme"): Promise<string> {
  const q = userQuery(db, ownerId);
  await q("select public.set_provider_allowed_host($1, 'api.acme-data.com.au', true, 'Test destination')", [orgId]);
  const rows = await q<{ id: string }>("select public.upsert_provider_config($1, null, $2::jsonb) as id", [
    orgId,
    JSON.stringify({
      key,
      kind: "http",
      name: "Acme business data",
      base_url: "https://api.acme-data.com.au/v1",
      auth_type: "none",
      daily_limit_micros: 10_000_000,
      monthly_limit_micros: 100_000_000,
      capabilities: [
        {
          capability: "search_businesses",
          is_enabled: true,
          endpoint_path: "/search",
          pagination: "cursor",
          cost_micros_per_request: 20_000,
          permitted_uses: ["discovery", "display"],
          may_store: true,
          retention_days: 30,
          freshness_seconds: 3600,
          response_mapping: { items: "$.results[*]", next_page: "$.next", provider_business_id: "$.id", name: "$.name" },
        },
        {
          capability: "get_business_details",
          is_enabled: true,
          endpoint_path: "/businesses/{id}",
          cost_micros_per_request: 10_000,
          permitted_uses: ["display"],
          may_store: true,
          retention_days: 30,
        },
      ],
    }),
  ]);
  const id = rows[0]!.id;
  await q("select public.set_provider_status($1, 'approved', null)", [id]);
  return id;
}

export async function setMockSettings(db: Db, orgId: string, settings: Record<string, unknown>): Promise<void> {
  await db.query(
    `update public.provider_configs
     set mock_settings = private.validate_mock_settings(mock_settings || $2::jsonb)
     where organisation_id = $1 and key = 'mock'`,
    [orgId, JSON.stringify(settings)],
  );
}
