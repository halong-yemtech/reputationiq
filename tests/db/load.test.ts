/**
 * Synthetic load test (bounded). Pushes N self-test workflows through the real
 * outbox → queue → worker → completion path and checks nothing is lost or
 * duplicated. Prints measured timings. PGlite is single-process WASM Postgres,
 * so the numbers describe this harness, not production Supabase capacity.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handlerRegistry } from "@/lib/jobs/registry";
import { runWorker } from "@/lib/jobs/worker";
import { asUser, createOrgWithOwner, createTestDatabase, type Db } from "./harness";
import { createPgliteJobStore, createPgliteRpc } from "./pglite-job-store";

const N = 200;
let db: Db;

beforeAll(async () => {
  db = await createTestDatabase();
});
afterAll(async () => {
  await db.close();
});

describe("synthetic load", () => {
  it(`processes ${N} self-tests exactly once`, async () => {
    const { userId, orgId } = await createOrgWithOwner(db);

    const t0 = performance.now();
    await asUser(db, userId, async (tx) => {
      for (let i = 0; i < N; i += 1) await tx.query("select public.request_pipeline_self_test($1, 0)", [orgId]);
    });
    const t1 = performance.now();

    let runs = 0;
    let claimed = 0;
    while (runs < 20) {
      const summary = await runWorker({
        store: createPgliteJobStore(db),
        rpc: createPgliteRpc(db),
        registry: handlerRegistry,
        workerId: `load-${runs}`,
        trigger: "dev",
        budgetMs: 45_000,
        batchSize: 25,
      });
      runs += 1;
      claimed += summary.stats.jobsClaimed;
      if (summary.stats.jobsClaimed === 0 && summary.stats.eventsDispatched === 0) break;
    }
    const t2 = performance.now();

    const result = await db.query<{ status: string; n: number }>(
      "select status, count(*)::int as n from public.workflow_executions group by status",
    );
    expect(result.rows).toEqual([{ status: "succeeded", n: N }]);
    const jobs = await db.query<{ n: number; attempts: number }>(
      "select count(*)::int as n, sum(attempts)::int as attempts from public.background_jobs",
    );
    expect(jobs.rows[0]).toEqual({ n: N, attempts: N });
    const completed = await db.query<{ n: number }>(
      "select count(*)::int as n from public.domain_events where event_type = 'system.self_test_completed'",
    );
    expect(completed.rows[0]!.n).toBe(N);
    expect(claimed).toBe(N);

    const enqueueMs = t1 - t0;
    const processMs = t2 - t1;
    console.info(
      JSON.stringify({
        load_test: "self_test_pipeline",
        workflows: N,
        enqueue_ms: Math.round(enqueueMs),
        process_ms: Math.round(processMs),
        worker_runs: runs,
        jobs_per_second: Math.round((N / processMs) * 1000),
        environment: "PGlite (in-process WASM Postgres); not representative of production",
      }),
    );
  });
});
