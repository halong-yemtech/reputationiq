/**
 * Read-model contract: runs the exact selects and RPCs the UI uses (same
 * column lists, as the signed-in user, after JSON round-tripping like
 * PostgREST) and parses them with the UI's Zod schemas. Catches drift between
 * migrations and src/lib/data/queries.ts without a running Supabase stack.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { staffContextSchema } from "@/lib/auth/context";
import { controlCentreSnapshotSchema } from "@/lib/control-centre/snapshot";
import {
  ACTIVITY_COLUMNS,
  AUDIT_COLUMNS,
  auditRowSchema,
  DEAD_LETTER_COLUMNS,
  deadLetterRowSchema,
  EXCEPTION_COLUMNS,
  exceptionRowSchema,
  JOB_COLUMNS,
  jobRowSchema,
  memberRowSchema,
  rolePermissionMatrixSchema,
  systemHealthSchema,
} from "@/lib/data/queries";
import { activityEventSchema } from "@/lib/events/envelope";
import { runWorker } from "@/lib/jobs/worker";
import { asUser, createOrgWithOwner, createTestDatabase, createUser, makeEverythingDue, type Db } from "./harness";
import { createPgliteJobStore, createPgliteRpc } from "./pglite-job-store";
import { registerTestHandlers, testRegistry } from "./test-handlers";

let db: Db;
let owner: { userId: string; orgId: string };

/** PostgREST returns JSON; mimic that exactly. */
const wire = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;

async function selectAsOwner(columns: string, table: string): Promise<unknown[]> {
  return asUser(db, owner.userId, async (tx) => {
    const r = await tx.query<{ rows: unknown[] | null }>(
      `select jsonb_agg(to_jsonb(x)) as rows from (select ${columns} from public.${table} where organisation_id = $1) x`,
      [owner.orgId],
    );
    return (wire(r.rows[0]?.rows) as unknown[] | null) ?? [];
  });
}

async function rpcAsOwner(sql: string, params: unknown[]): Promise<unknown> {
  return asUser(db, owner.userId, async (tx) => {
    const r = await tx.query<{ value: unknown }>(sql, params);
    return wire(r.rows[0]?.value);
  });
}

beforeAll(async () => {
  db = await createTestDatabase();
  await registerTestHandlers(db);
  owner = await createOrgWithOwner(db);
  const colleague = await createUser(db, "colleague@example.com", "Colleague Name");
  await asUser(db, owner.userId, (tx) =>
    tx.query("select public.add_member_by_email($1, 'colleague@example.com', 'analyst')", [owner.orgId]),
  );
  expect(colleague).toBeTruthy();
  // Activity across every read model: a resume, a successful and a dead-lettered self-test, an exception.
  await asUser(db, owner.userId, async (tx) => {
    await tx.query("select public.set_automation_control($1, 'outbound_email', false, 'Sandbox mailbox verified')", [owner.orgId]);
    await tx.query("select public.request_pipeline_self_test($1, 0)", [owner.orgId]);
    await tx.query("select public.request_pipeline_self_test($1, 3)", [owner.orgId]);
  });
  const work = () =>
    runWorker({
      store: createPgliteJobStore(db),
      rpc: createPgliteRpc(db),
      registry: testRegistry,
      workerId: "read-models",
      trigger: "dev",
      budgetMs: 30_000,
    });
  for (let i = 0; i < 3; i += 1) {
    await makeEverythingDue(db);
    await work();
  }
});

afterAll(async () => {
  await db.close();
});

describe("UI read models parse real database output", () => {
  it("staff context", async () => {
    const ctx = staffContextSchema.parse(await rpcAsOwner("select public.get_my_context() as value", []));
    expect(ctx.memberships[0]).toMatchObject({ organisation_id: owner.orgId, role_key: "owner" });
    expect(ctx.memberships[0]!.permissions).toContain("automation.resume");
  });

  it("control centre snapshot", async () => {
    const snap = controlCentreSnapshotSchema.parse(
      await rpcAsOwner("select public.get_control_centre_snapshot($1) as value", [owner.orgId]),
    );
    expect(snap.controls.map((c) => c.key)).toContain("outbound_email");
    expect(snap.self_tests.length).toBe(2);
    expect(snap.dead_letters_open).toBe(1);
    expect(snap.last_24h.succeeded).toBeGreaterThanOrEqual(1);
  });

  it("system health", async () => {
    const health = systemHealthSchema.parse(await rpcAsOwner("select public.get_system_health($1) as value", [owner.orgId]));
    expect(health.worker_runs.length).toBeGreaterThan(0);
    expect(health.cron_jobs.map((j) => j.name)).toContain("riq-dispatch-outbox");
  });

  it("jobs, dead letters, activity, exceptions and audit rows", async () => {
    const jobs = z.array(jobRowSchema).parse(await selectAsOwner(JOB_COLUMNS, "background_jobs"));
    expect(jobs.map((j) => j.status).sort()).toEqual(["dead_lettered", "succeeded"]);
    expect(z.array(deadLetterRowSchema).parse(await selectAsOwner(DEAD_LETTER_COLUMNS, "dead_letter_jobs"))).toHaveLength(1);
    expect(z.array(activityEventSchema).parse(await selectAsOwner(ACTIVITY_COLUMNS, "domain_events")).length).toBeGreaterThan(5);
    expect(z.array(exceptionRowSchema).parse(await selectAsOwner(EXCEPTION_COLUMNS, "exception_records")).length).toBeGreaterThan(0);
    const audit = z.array(auditRowSchema).parse(await selectAsOwner(AUDIT_COLUMNS, "audit_logs"));
    expect(audit.map((a) => a.action)).toContain("automation_control.resumed");
  });

  it("members with embedded profiles and the role matrix", async () => {
    const members = await asUser(db, owner.userId, async (tx) => {
      const r = await tx.query<{ rows: unknown }>(
        `select jsonb_agg(jsonb_build_object(
           'id', m.id, 'role_key', m.role_key, 'status', m.status, 'created_at', m.created_at,
           'profile', jsonb_build_object('id', p.id, 'email', p.email, 'full_name', p.full_name)) order by m.created_at) as rows
         from public.memberships m join public.profiles p on p.id = m.profile_id
         where m.organisation_id = $1`,
        [owner.orgId],
      );
      return wire(r.rows[0]?.rows);
    });
    const parsed = z.array(memberRowSchema).parse(members);
    expect(parsed.map((m) => m.profile.full_name)).toContain("Colleague Name");

    const matrix = await asUser(db, owner.userId, async (tx) => {
      const roles = await tx.query("select key, name, description, rank from public.roles");
      const permissions = await tx.query("select key, category, description, is_sensitive from public.permissions");
      const grants = await tx.query("select role_key, permission_key from public.role_permissions");
      return wire({ roles: roles.rows, permissions: permissions.rows, grants: grants.rows });
    });
    expect(rolePermissionMatrixSchema.parse(matrix).grants.length).toBeGreaterThan(20);
  });
});
