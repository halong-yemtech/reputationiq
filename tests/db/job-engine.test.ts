import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runWorker } from "@/lib/jobs/worker";
import type { JobStore } from "@/lib/jobs/types";
import {
  addMember,
  asService,
  asUser,
  createOrgWithOwner,
  createTestDatabase,
  createUser,
  expectSqlState,
  expireLeases,
  makeEverythingDue,
  resumeAllControls,
  type Db,
} from "./harness";
import { createPgliteJobStore, createPgliteRpc } from "./pglite-job-store";
import { echoBehaviour, registerTestHandlers, testRegistry, type EchoMode } from "./test-handlers";

let db: Db;
let store: JobStore;
let owner: { userId: string; orgId: string };

function work(budgetMs = 30_000, now?: () => number) {
  return runWorker({
    store,
    rpc: createPgliteRpc(db),
    registry: testRegistry,
    workerId: "test-worker",
    trigger: "dev",
    budgetMs,
    now,
  });
}

async function requestSelfTest(failures = 0): Promise<string> {
  const r = await asUser(db, owner.userId, (tx) =>
    tx.query<{ id: string }>("select public.request_pipeline_self_test($1, $2) as id", [owner.orgId, failures]),
  );
  return r.rows[0]!.id;
}

async function enqueueEcho(mode: EchoMode, key = `echo-${Math.random()}`): Promise<string> {
  const r = await asService(db, (tx) =>
    tx.query<{ id: string }>("select public.enqueue_job($1, 'test.business_echo', $2::jsonb, $3) as id", [
      owner.orgId,
      JSON.stringify({ mode }),
      key,
    ]),
  );
  return r.rows[0]!.id;
}

async function job(id: string) {
  const r = await db.query<{
    status: string;
    attempts: number;
    waiting_reason: string | null;
    last_error_class: string | null;
    retry_in: number;
  }>(
    `select status, attempts, waiting_reason, last_error_class,
            extract(epoch from (run_after - now()))::float as retry_in
     from public.background_jobs where id = $1`,
    [id],
  );
  return r.rows[0]!;
}

async function execution(id: string) {
  const r = await db.query<{ status: string; retry_count: number; duration_ms: number | null; failure_reason: string | null }>(
    "select status, retry_count, duration_ms::int, failure_reason from public.workflow_executions where id = $1",
    [id],
  );
  return r.rows[0]!;
}

beforeEach(async () => {
  db = await createTestDatabase();
  store = createPgliteJobStore(db);
  owner = await createOrgWithOwner(db);
  await registerTestHandlers(db);
  echoBehaviour.override = null;
  echoBehaviour.calls = 0;
});
afterEach(async () => {
  await db.close();
});

describe("pipeline self-test (end-to-end vertical slice)", () => {
  it("round-trips an event through outbox, queue, worker and back", async () => {
    const exec = await requestSelfTest();
    const summary = await work();

    expect(summary.stats).toMatchObject({ jobsClaimed: 1, jobsSucceeded: 1, jobsRetried: 0, jobsDeadLettered: 0 });
    expect(await execution(exec)).toMatchObject({ status: "succeeded", retry_count: 0 });
    const events = await db.query<{ event_type: string }>(
      "select event_type from public.domain_events where entity_id = $1 order by seq",
      [exec],
    );
    expect(events.rows.map((e) => e.event_type)).toEqual(["system.self_test_requested", "system.self_test_completed"]);
    const remaining = await db.query<{ n: number }>("select count(*)::int as n from pgmq.q_jobs_critical");
    expect(remaining.rows[0]!.n).toBe(0);
    const run = await db.query<{ status: string; jobs_succeeded: number }>(
      "select status, jobs_succeeded from public.worker_runs",
    );
    expect(run.rows).toEqual([{ status: "completed", jobs_succeeded: 1 }]);
  });

  it("retries with exponential backoff and then succeeds", async () => {
    const exec = await requestSelfTest(2);

    await work();
    const afterFirst = await db.query<{ id: string }>("select id from public.background_jobs");
    const jobId = afterFirst.rows[0]!.id;
    let state = await job(jobId);
    expect(state).toMatchObject({ status: "retry_scheduled", attempts: 1, last_error_class: "retryable" });
    // attempt 1, base 2s: delay uniformly in [1, 2] seconds
    expect(state.retry_in).toBeGreaterThan(0);
    expect(state.retry_in).toBeLessThanOrEqual(2.1);
    expect(await execution(exec)).toMatchObject({ status: "waiting", retry_count: 1 });

    // Nothing runs before the backoff expires.
    expect((await work()).stats.jobsClaimed).toBe(0);

    await makeEverythingDue(db);
    await work();
    state = await job(jobId);
    expect(state).toMatchObject({ status: "retry_scheduled", attempts: 2 });
    expect(state.retry_in).toBeLessThanOrEqual(4.1); // attempt 2: [2, 4] seconds

    await makeEverythingDue(db);
    await work();
    expect(await job(jobId)).toMatchObject({ status: "succeeded", attempts: 3 });
    expect(await execution(exec)).toMatchObject({ status: "succeeded", retry_count: 2 });
  });

  it("dead-letters after the retry budget, raises an exception and fails the workflow stage", async () => {
    const exec = await requestSelfTest(3); // max_attempts is 3
    for (let i = 0; i < 3; i += 1) {
      await makeEverythingDue(db);
      await work();
    }
    const jobs = await db.query<{ id: string; status: string; attempts: number }>(
      "select id, status, attempts from public.background_jobs",
    );
    expect(jobs.rows[0]).toMatchObject({ status: "dead_lettered", attempts: 3 });

    const dl = await db.query<{ status: string; error_class: string }>(
      "select status, error_class from public.dead_letter_jobs",
    );
    expect(dl.rows).toEqual([{ status: "open", error_class: "retryable" }]);

    const exc = await db.query<{ category: string; status: string }>(
      "select category, status from public.exception_records where organisation_id = $1",
      [owner.orgId],
    );
    expect(exc.rows).toContainEqual({ category: "job.dead_lettered", status: "open" });

    const ex = await execution(exec);
    expect(ex.status).toBe("failed");
    expect(ex.failure_reason).toMatch(/Simulated failure 3 of 3/);

    const archived = await db.query<{ n: number }>("select count(*)::int as n from pgmq.a_jobs_critical");
    expect(archived.rows[0]!.n).toBe(1);
    const dlEvents = await db.query<{ n: number }>(
      "select count(*)::int as n from public.domain_events where event_type = 'job.dead_lettered'",
    );
    expect(dlEvents.rows[0]!.n).toBe(1);
  });
});

describe("dead-letter replay", () => {
  it("lets an operator replay a dead-lettered job, resolving its exception", async () => {
    await resumeAllControls(db, owner.orgId);
    const jobId = await enqueueEcho("permanent");
    await work();
    expect(await job(jobId)).toMatchObject({ status: "dead_lettered", last_error_class: "permanent" });

    const dl = await db.query<{ id: string }>("select id from public.dead_letter_jobs where job_id = $1", [jobId]);
    const dlId = dl.rows[0]!.id;

    const viewer = await createUser(db, "viewer@example.com");
    await addMember(db, owner.orgId, viewer, "viewer");
    await expectSqlState(
      asUser(db, viewer, (tx) => tx.query("select public.retry_dead_letter($1, 'try again')", [dlId])),
      "42501",
    );

    echoBehaviour.override = "ok";
    await asUser(db, owner.userId, (tx) => tx.query("select public.retry_dead_letter($1, 'Recipient fixed')", [dlId]));
    expect(await job(jobId)).toMatchObject({ status: "queued", attempts: 0 });
    const exc = await db.query<{ status: string }>(
      "select status from public.exception_records where dedupe_key = $1",
      [`dead_letter:${jobId}`],
    );
    expect(exc.rows[0]!.status).toBe("resolved");

    await work();
    expect(await job(jobId)).toMatchObject({ status: "succeeded", attempts: 1 });

    await expectSqlState(
      asUser(db, owner.userId, (tx) => tx.query("select public.retry_dead_letter($1, null)", [dlId])),
      "22023",
    );
  });

  it("requires a note to discard a dead-lettered job", async () => {
    await resumeAllControls(db, owner.orgId);
    const jobId = await enqueueEcho("permanent");
    await work();
    const dl = await db.query<{ id: string }>("select id from public.dead_letter_jobs where job_id = $1", [jobId]);
    await expectSqlState(
      asUser(db, owner.userId, (tx) => tx.query("select public.discard_dead_letter($1, '')", [dl.rows[0]!.id])),
      "22023",
    );
    await asUser(db, owner.userId, (tx) =>
      tx.query("select public.discard_dead_letter($1, 'Duplicate of an earlier send')", [dl.rows[0]!.id]),
    );
    const r = await db.query<{ status: string }>("select status from public.dead_letter_jobs where id = $1", [
      dl.rows[0]!.id,
    ]);
    expect(r.rows[0]!.status).toBe("discarded");
  });
});

describe("automation kill switches", () => {
  it("defers business jobs while controls are paused (fail closed by default)", async () => {
    const jobId = await enqueueEcho("ok");
    const summary = await work();
    expect(summary.stats.jobsClaimed).toBe(0);
    expect(echoBehaviour.calls).toBe(0);
    expect(await job(jobId)).toMatchObject({
      status: "deferred",
      attempts: 0,
      waiting_reason: "paused:all_automation,outbound_email",
    });
  });

  it("treats a missing control row as paused", async () => {
    await resumeAllControls(db, owner.orgId);
    await db.query("delete from public.automation_controls where organisation_id = $1 and control_key = 'outbound_email'", [
      owner.orgId,
    ]);
    const jobId = await enqueueEcho("ok");
    await work();
    expect(await job(jobId)).toMatchObject({ status: "deferred", waiting_reason: "paused:outbound_email" });
  });

  it("wakes deferred jobs immediately when the blocking switch is resumed", async () => {
    await db.query(
      "update public.automation_controls set is_paused = false where organisation_id = $1 and control_key = 'all_automation'",
      [owner.orgId],
    );
    const jobId = await enqueueEcho("ok");
    await work();
    expect(await job(jobId)).toMatchObject({ status: "deferred", waiting_reason: "paused:outbound_email" });

    await asUser(db, owner.userId, (tx) =>
      tx.query("select public.set_automation_control($1, 'outbound_email', false, 'Campaign approved by admin')", [
        owner.orgId,
      ]),
    );
    await work(); // no time travel needed: resume reset the visibility timeout
    expect(await job(jobId)).toMatchObject({ status: "succeeded", attempts: 1 });
  });

  it("lets operators pause but only administrators resume, with a reason", async () => {
    const sales = await createUser(db, "sales@example.com");
    await addMember(db, owner.orgId, sales, "sales");
    await resumeAllControls(db, owner.orgId);

    await asUser(db, sales, (tx) =>
      tx.query("select public.set_automation_control($1, 'outbound_email', true, null)", [owner.orgId]),
    );
    await expectSqlState(
      asUser(db, sales, (tx) =>
        tx.query("select public.set_automation_control($1, 'outbound_email', false, 'resume please')", [owner.orgId]),
      ),
      "42501",
    );
    await expectSqlState(
      asUser(db, owner.userId, (tx) =>
        tx.query("select public.set_automation_control($1, 'outbound_email', false, 'ok')", [owner.orgId]),
      ),
      "22023",
    );
    await asUser(db, owner.userId, (tx) =>
      tx.query("select public.set_automation_control($1, 'outbound_email', false, 'Reviewed and approved')", [
        owner.orgId,
      ]),
    );
    const audit = await db.query<{ action: string; reason: string | null }>(
      "select action, reason from public.audit_logs where entity_type = 'automation_control' order by id",
    );
    expect(audit.rows).toEqual([
      { action: "automation_control.paused", reason: null },
      { action: "automation_control.resumed", reason: "Reviewed and approved" },
    ]);
  });

  it("is idempotent: pausing an already-paused switch records nothing", async () => {
    await asUser(db, owner.userId, (tx) =>
      tx.query("select public.set_automation_control($1, 'provider_calls', true, null)", [owner.orgId]),
    );
    const n = await db.query<{ n: number }>(
      "select count(*)::int as n from public.domain_events where event_type = 'automation.control_changed'",
    );
    expect(n.rows[0]!.n).toBe(0);
  });

  it("defers jobs of an individually paused workflow execution", async () => {
    const exec = await requestSelfTest();
    await asUser(db, owner.userId, (tx) =>
      tx.query("select public.set_workflow_execution_paused($1, true, 'Investigating')", [exec]),
    );
    await work();
    const jobs = await db.query<{ id: string }>("select id from public.background_jobs");
    expect(await job(jobs.rows[0]!.id)).toMatchObject({ status: "deferred", waiting_reason: "workflow_paused" });

    await asUser(db, owner.userId, (tx) =>
      tx.query("select public.set_workflow_execution_paused($1, false, 'Investigation done')", [exec]),
    );
    await work();
    expect(await execution(exec)).toMatchObject({ status: "succeeded" });
  });
});

describe("worker failure handling", () => {
  beforeEach(async () => {
    await resumeAllControls(db, owner.orgId);
  });

  it("defers without consuming an attempt when a handler asks to", async () => {
    const jobId = await enqueueEcho("defer");
    await work();
    const state = await job(jobId);
    expect(state).toMatchObject({ status: "deferred", attempts: 0, waiting_reason: "rate_limited" });
    expect(state.retry_in).toBeGreaterThan(40);
  });

  it("classifies attempts that exceed their time limit as timeouts", async () => {
    const jobId = await enqueueEcho("hang");
    await work();
    expect(await job(jobId)).toMatchObject({ status: "retry_scheduled", last_error_class: "timeout", attempts: 1 });
  });

  it("defers jobs it cannot finish within the remaining run budget", async () => {
    const jobId = await enqueueEcho("ok");
    // Frozen clock: 2.2 s budget < 300 ms handler timeout + 2 s safety margin.
    const summary = await work(2_200, () => 0);
    expect(summary.stats).toMatchObject({ jobsClaimed: 1, jobsDeferred: 1, jobsSucceeded: 0 });
    expect(echoBehaviour.calls).toBe(0);
    expect(await job(jobId)).toMatchObject({
      status: "deferred",
      attempts: 0,
      waiting_reason: "worker_budget_exhausted",
    });
  });

  it("dead-letters jobs with no registered handler", async () => {
    const r = await asService(db, (tx) =>
      tx.query<{ id: string }>("select public.enqueue_job($1, 'test.unregistered', '{}'::jsonb, 'u1') as id", [
        owner.orgId,
      ]),
    );
    await work();
    expect(await job(r.rows[0]!.id)).toMatchObject({ status: "dead_lettered", last_error_class: "permanent" });
  });

  it("dead-letters jobs whose payload fails validation", async () => {
    const r = await asService(db, (tx) =>
      tx.query<{ id: string }>(
        `select public.enqueue_job($1, 'test.business_echo', '{"mode":"explode"}'::jsonb, 'bad') as id`,
        [owner.orgId],
      ),
    );
    await work();
    expect(await job(r.rows[0]!.id)).toMatchObject({ status: "dead_lettered", last_error_class: "permanent" });
    expect(echoBehaviour.calls).toBe(0);
  });

  it("defers jobs of a globally disabled handler", async () => {
    await db.query("update public.job_handlers set is_enabled = false where key = 'test.business_echo'");
    const jobId = await enqueueEcho("ok");
    await work();
    expect(await job(jobId)).toMatchObject({ status: "deferred", waiting_reason: "handler_disabled" });
  });

  it("enqueues idempotently by key", async () => {
    const a = await enqueueEcho("ok", "same-key");
    const b = await enqueueEcho("ok", "same-key");
    expect(b).toBe(a);
    const n = await db.query<{ n: number }>("select count(*)::int as n from pgmq.q_jobs_default");
    expect(n.rows[0]!.n).toBe(1);
  });
});

describe("leases", () => {
  it("re-claims a job whose worker died and ignores the stale worker's result", async () => {
    await resumeAllControls(db, owner.orgId);
    const jobId = await enqueueEcho("ok");
    const [first] = await store.claimJobs("jobs_default", 10, "worker-that-dies");
    expect(first?.jobId).toBe(jobId);

    await expireLeases(db);
    const reaped = await db.query<{ n: number }>("select private.reap_expired_job_leases() as n");
    expect(reaped.rows[0]!.n).toBe(1);
    expect(await job(jobId)).toMatchObject({ status: "retry_scheduled", waiting_reason: "lease_expired" });

    const [second] = await store.claimJobs("jobs_default", 10, "healthy-worker");
    expect(second?.jobId).toBe(jobId);
    expect(second?.attempt).toBe(2);

    expect(await store.completeJob(jobId, first!.leaseToken, null)).toBe(false);
    expect(await store.failJob(jobId, first!.leaseToken, "late", "retryable")).toBe("lease_lost");
    expect(await store.completeJob(jobId, second!.leaseToken, { ok: true })).toBe(true);
    expect(await job(jobId)).toMatchObject({ status: "succeeded" });
  });

  it("dead-letters a job whose workers keep dying once its retry budget is spent", async () => {
    await resumeAllControls(db, owner.orgId);
    const jobId = await enqueueEcho("ok");
    for (let i = 0; i < 3; i += 1) {
      await store.claimJobs("jobs_default", 10, `doomed-${i}`);
      await expireLeases(db);
    }
    expect(await store.claimJobs("jobs_default", 10, "next")).toEqual([]);
    expect(await job(jobId)).toMatchObject({ status: "dead_lettered", last_error_class: "exhausted" });
  });
});

describe("circuit breakers", () => {
  beforeEach(async () => {
    await resumeAllControls(db, owner.orgId);
    await db.query(
      "insert into public.circuit_breakers (organisation_id, dependency_key, failure_threshold, cooldown_seconds) values ($1, 'email:sandbox', 2, 60)",
      [owner.orgId],
    );
  });

  async function breaker() {
    const r = await db.query<{ status: string; consecutive_failures: number }>(
      "select status, consecutive_failures from public.circuit_breakers where dependency_key = 'email:sandbox'",
    );
    return r.rows[0]!;
  }

  it("opens after repeated dependency failures, defers work, then recovers via a probe", async () => {
    await enqueueEcho("dependency", "a");
    await enqueueEcho("dependency", "b");
    await work();
    expect(await breaker()).toMatchObject({ status: "open", consecutive_failures: 2 });

    const exc = await db.query<{ category: string }>("select category from public.exception_records");
    expect(exc.rows.map((e) => e.category)).toContain("dependency.circuit_open");

    const blocked = await enqueueEcho("ok", "c");
    await work();
    const state = await job(blocked);
    expect(state.status).toBe("deferred");
    expect(state.waiting_reason).toBe("circuit_open:email:sandbox");
    expect(echoBehaviour.calls).toBe(2);

    // Cooldown elapses: one probe is allowed; its success closes the breaker.
    await db.query("update public.circuit_breakers set opened_at = now() - interval '2 minutes'");
    await makeEverythingDue(db);
    echoBehaviour.override = "ok";
    await work();
    expect(await breaker()).toMatchObject({ status: "closed", consecutive_failures: 0 });
    expect(await job(blocked)).toMatchObject({ status: "succeeded" });

    const events = await db.query<{ event_type: string }>(
      "select event_type from public.domain_events where event_type like 'circuit.%' order by seq",
    );
    expect(events.rows.map((e) => e.event_type)).toEqual(["circuit.opened", "circuit.closed"]);
  });

  it("re-opens immediately when the half-open probe fails", async () => {
    await db.query("update public.circuit_breakers set status = 'open', opened_at = now() - interval '2 minutes'");
    await enqueueEcho("dependency", "probe");
    await work();
    expect((await breaker()).status).toBe("open");
  });

  it("can be reset manually with a note", async () => {
    await db.query("update public.circuit_breakers set status = 'open', opened_at = now()");
    await expectSqlState(
      asUser(db, owner.userId, (tx) =>
        tx.query("select public.reset_circuit_breaker($1, 'email:sandbox', '')", [owner.orgId]),
      ),
      "22023",
    );
    await asUser(db, owner.userId, (tx) =>
      tx.query("select public.reset_circuit_breaker($1, 'email:sandbox', 'Provider confirmed recovery')", [
        owner.orgId,
      ]),
    );
    expect((await breaker()).status).toBe("closed");
  });
});

describe("job locks", () => {
  it("grants a lock to one holder until it is released or expires", async () => {
    const acquire = (holder: string, ttl = 60) =>
      asService(db, (tx) =>
        tx.query<{ ok: boolean }>("select public.acquire_job_lock($1, 'campaign:1', $2, $3) as ok", [
          owner.orgId,
          holder,
          ttl,
        ]),
      ).then((r) => r.rows[0]!.ok);

    expect(await acquire("a")).toBe(true);
    expect(await acquire("b")).toBe(false);
    expect(await acquire("a")).toBe(true); // re-entrant for the same holder
    await asService(db, (tx) => tx.query("select public.release_job_lock($1, 'campaign:1', 'a')", [owner.orgId]));
    expect(await acquire("b")).toBe(true);
    await db.query("update public.job_locks set expires_at = now() - interval '1 second'");
    expect(await acquire("c")).toBe(true);
  });
});

describe("cost ledger", () => {
  it("records costs idempotently and accumulates them once on the job", async () => {
    await resumeAllControls(db, owner.orgId);
    const jobId = await enqueueEcho("ok");
    const record = (key: string, amount: number, currency = "AUD", fx = 1) =>
      asService(db, (tx) =>
        tx.query(
          `select public.record_cost_event($1, 'outbound_email', $2, $3, $4, $5, 1, 'message', 'sandbox', $6)`,
          [owner.orgId, amount, currency, fx, key, jobId],
        ),
      );
    await record("send-1", 1_250); // A$0.00125
    await record("send-1", 1_250); // duplicate delivery
    await record("ai-1", 1_000_000, "USD", 1.5234567891); // US$1.00 at a rate with excess precision

    const rows = await db.query<{ amount_micros: string; fx: string }>(
      "select amount_micros::text, fx_rate_to_aud::text as fx from public.cost_events order by id",
    );
    expect(rows.rows).toEqual([
      { amount_micros: "1250", fx: "1.00000000" },
      { amount_micros: "1523457", fx: "1.52345679" },
    ]);
    const total = await db.query<{ cost: string }>("select cost_micros::text as cost from public.background_jobs where id = $1", [
      jobId,
    ]);
    expect(total.rows[0]!.cost).toBe("1524707");
  });

  it("requires a positive FX rate for foreign-currency costs", async () => {
    await expectSqlState(
      asService(db, (tx) =>
        tx.query(`select public.record_cost_event($1, 'ai_input_tokens', 100, 'USD', 0, 'bad-fx')`, [owner.orgId]),
      ),
      "22023",
    );
  });
});

describe("backoff", () => {
  it("stays within [cap/2, cap] and never exceeds the maximum", async () => {
    const r = await db.query<{ attempt: number; delay: number }>(`
      select a as attempt, private.backoff_seconds(a, 10, 3600) as delay
      from generate_series(1, 12) a, generate_series(1, 25)`);
    for (const { attempt, delay } of r.rows) {
      const cap = Math.min(3600, 10 * 2 ** (attempt - 1));
      expect(delay).toBeGreaterThanOrEqual(Math.floor(cap / 2));
      expect(delay).toBeLessThanOrEqual(cap);
    }
  });
});

describe("worker trigger and maintenance", () => {
  it("calls the worker endpoint only when configured and work is ready", async () => {
    await requestSelfTest();
    await db.query("select private.dispatch_outbox(100)");
    expect((await db.query<{ id: number | null }>("select private.trigger_worker() as id")).rows[0]!.id).toBeNull();

    await db.query("select vault.create_secret('https://app.example/api/internal/worker', 'riq_worker_url')");
    await db.query("select vault.create_secret('s3cret-value-for-tests-only-000000', 'riq_worker_secret')");
    expect((await db.query<{ id: number | null }>("select private.trigger_worker() as id")).rows[0]!.id).not.toBeNull();
    const req = await db.query<{ url: string; headers: Record<string, string> }>(
      "select url, headers from net.http_request_queue",
    );
    expect(req.rows[0]!.url).toBe("https://app.example/api/internal/worker");
    expect(req.rows[0]!.headers.Authorization).toBe("Bearer s3cret-value-for-tests-only-000000");
  });

  it("purges old dispatched outbox rows but keeps events", async () => {
    await db.query("select private.dispatch_outbox(100)");
    await db.query("update public.outbox_events set dispatched_at = now() - interval '8 days'");
    const r = await db.query<{ result: { outbox_deleted: number } }>("select private.run_maintenance() as result");
    expect(r.rows[0]!.result.outbox_deleted).toBe(2);
    const events = await db.query<{ n: number }>("select count(*)::int as n from public.domain_events");
    expect(events.rows[0]!.n).toBe(2);
  });
});
