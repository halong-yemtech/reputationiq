import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { asService, createOrgWithOwner, createTestDatabase, expectSqlState, type Db } from "./harness";

async function publish(
  db: Db,
  orgId: string,
  overrides: Partial<{ type: string; entityType: string; entityId: string; key: string; causation: string | null }> = {},
): Promise<string> {
  const r = await asService(db, (tx) =>
    tx.query<{ id: string }>(
      `select public.publish_event($1, $2, $3, $4, $5::jsonb, $6, 'system', null, 'test', null, $7) as id`,
      [
        orgId,
        overrides.type ?? "system.self_test_requested",
        overrides.entityType ?? "workflow_execution",
        overrides.entityId ?? "00000000-0000-4000-8000-000000000001",
        JSON.stringify({ simulated_failures: 0 }),
        overrides.key ?? "key-1",
        overrides.causation ?? null,
      ],
    ),
  );
  return r.rows[0]!.id;
}

describe("event engine", () => {
  let db: Db;
  let orgId: string;

  beforeEach(async () => {
    db = await createTestDatabase();
    ({ orgId } = await createOrgWithOwner(db));
  });
  afterEach(async () => {
    await db.close();
  });

  it("publishes idempotently: duplicate keys return the original event and one outbox row", async () => {
    const first = await publish(db, orgId);
    const second = await publish(db, orgId);
    expect(second).toBe(first);
    const outbox = await db.query<{ n: number }>("select count(*)::int as n from public.outbox_events where event_id = $1", [
      first,
    ]);
    expect(outbox.rows[0]!.n).toBe(1);
  });

  it("rejects reuse of an idempotency key for a different event", async () => {
    await publish(db, orgId, { key: "shared" });
    await expectSqlState(
      publish(db, orgId, { key: "shared", entityId: "00000000-0000-4000-8000-000000000002" }),
      "RQ003",
    );
  });

  it("rejects unknown event types and mismatched entity types", async () => {
    await expectSqlState(publish(db, orgId, { type: "made.up" }), "22023");
    await expectSqlState(publish(db, orgId, { entityType: "organisation" }), "22023");
  });

  it("inherits the correlation id from the causing event", async () => {
    const cause = await publish(db, orgId, { key: "cause" });
    const effect = await publish(db, orgId, { key: "effect", causation: cause });
    const r = await db.query<{ id: string; correlation_id: string; causation_id: string | null }>(
      "select id, correlation_id, causation_id from public.domain_events where id = any($1::uuid[])",
      [[cause, effect]],
    );
    const byId = new Map(r.rows.map((row) => [row.id, row]));
    expect(byId.get(effect)!.correlation_id).toBe(byId.get(cause)!.correlation_id);
    expect(byId.get(effect)!.causation_id).toBe(cause);
  });

  it("keeps domain events append-only, even for privileged roles", async () => {
    const id = await publish(db, orgId);
    await expectSqlState(db.query("update public.domain_events set source = 'tampered' where id = $1", [id]), "42501");
    await expectSqlState(db.query("delete from public.domain_events where id = $1", [id]), "42501");
  });

  it("keeps the audit log append-only", async () => {
    await expectSqlState(db.query("update public.audit_logs set reason = 'x'"), "42501");
    await expectSqlState(db.query("delete from public.audit_logs"), "42501");
  });

  it("dispatches each event to each subscriber exactly once, even when dispatch repeats", async () => {
    const id = await publish(db, orgId);
    await db.query("select private.dispatch_outbox(100)");
    // Simulate a crashed dispatcher that re-delivers the same outbox row.
    await db.query("update public.outbox_events set status = 'pending' where event_id = $1", [id]);
    await db.query("select private.dispatch_outbox(100)");
    const jobs = await db.query<{ handler_key: string; idempotency_key: string }>(
      "select handler_key, idempotency_key from public.background_jobs where event_id = $1",
      [id],
    );
    expect(jobs.rows).toEqual([{ handler_key: "system.self_test", idempotency_key: `${id}:system.self_test` }]);
    const messages = await db.query<{ n: number }>("select count(*)::int as n from pgmq.q_jobs_critical");
    expect(messages.rows[0]!.n).toBe(1);
  });

  it("marks events without subscribers as dispatched with zero jobs", async () => {
    // organisation.created + membership.created were published during setup.
    const n = await db.query<{ n: number }>("select private.dispatch_outbox(100) as n");
    expect(n.rows[0]!.n).toBe(2);
    const r = await db.query<{ status: string; jobs_created: number }>(
      "select status, jobs_created from public.outbox_events",
    );
    expect(r.rows.every((row) => row.status === "dispatched" && row.jobs_created === 0)).toBe(true);
  });

  it("backs off and records the error when dispatch fails", async () => {
    await publish(db, orgId);
    await db.exec("alter table pgmq.q_jobs_critical rename to q_jobs_critical_broken");
    await db.query("select private.dispatch_outbox(100)");
    const r = await db.query<{ status: string; attempts: number; last_error: string; future: boolean }>(
      `select o.status, o.attempts, o.last_error, o.available_at > now() as future
       from public.outbox_events o join public.domain_events e on e.id = o.event_id
       where e.event_type = 'system.self_test_requested'`,
    );
    expect(r.rows[0]).toMatchObject({ status: "pending", attempts: 1, future: true });
    expect(r.rows[0]!.last_error).toMatch(/q_jobs_critical/);
    // The organisation's other events were unaffected by the failure.
    const others = await db.query<{ n: number }>(
      "select count(*)::int as n from public.outbox_events where status = 'dispatched'",
    );
    expect(others.rows[0]!.n).toBe(2);
  });

  it("escalates to a critical exception after repeated dispatch failures", async () => {
    await publish(db, orgId);
    await db.exec("alter table pgmq.q_jobs_critical rename to q_jobs_critical_broken");
    await db.query("update public.outbox_events set attempts = 9");
    await db.query("select private.dispatch_outbox(100)");
    const outbox = await db.query<{ status: string }>(
      `select o.status from public.outbox_events o join public.domain_events e on e.id = o.event_id
       where e.event_type = 'system.self_test_requested'`,
    );
    expect(outbox.rows[0]!.status).toBe("failed");
    const exc = await db.query<{ category: string; severity: string }>(
      "select category, severity from public.exception_records where organisation_id = $1",
      [orgId],
    );
    expect(exc.rows).toContainEqual({ category: "outbox.dispatch_failed", severity: "critical" });
  });

  it("merges repeated exceptions by dedupe key and escalates severity", async () => {
    const raise = (severity: string) =>
      db.query(
        "select private.raise_exception_record($1, 'test.issue', $2, 'Something broke', 'detail', '{}', null, null, 'dup', null)",
        [orgId, severity],
      );
    await raise("warning");
    await raise("critical");
    await raise("info");
    const r = await db.query<{ n: number; occurrence_count: number; severity: string }>(
      `select count(*) over ()::int as n, occurrence_count, severity
       from public.exception_records where dedupe_key = 'dup'`,
    );
    expect(r.rows).toEqual([{ n: 1, occurrence_count: 3, severity: "critical" }]);
    const raised = await db.query<{ n: number }>(
      "select count(*)::int as n from public.domain_events where event_type = 'exception.raised'",
    );
    expect(raised.rows[0]!.n).toBe(1);
  });

  it("broadcasts a metadata-free summary to the organisation's private topic", async () => {
    const id = await publish(db, orgId);
    const r = await db.query<{ topic: string; event: string; payload: Record<string, unknown>; private: boolean }>(
      "select topic, event, payload, private from realtime.messages where payload->>'id' = $1",
      [id],
    );
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ topic: `org:${orgId}:events`, event: "domain_event", private: true });
    expect(r.rows[0]!.payload).not.toHaveProperty("metadata");
  });
});
