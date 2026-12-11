import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  addMember,
  asUser,
  createOrgWithOwner,
  createTestDatabase,
  createUser,
  expectSqlState,
  type Db,
} from "./harness";

describe("tenant isolation", () => {
  let db: Db;
  let a: { userId: string; orgId: string };
  let b: { userId: string; orgId: string };

  beforeEach(async () => {
    db = await createTestDatabase();
    a = await createOrgWithOwner(db, "alice@a.example", "Org A");
    b = await createOrgWithOwner(db, "bob@b.example", "Org B");
    // Give org B some operational data in every tenant table we expose.
    await asUser(db, b.userId, (tx) => tx.query("select public.request_pipeline_self_test($1, 0)", [b.orgId]));
    await db.query("select private.dispatch_outbox(100)");
    await db.query(
      "select private.raise_exception_record($1, 'test.issue', 'warning', 'Org B issue', null, '{}', null, null, 'b-issue', null)",
      [b.orgId],
    );
  });
  afterEach(async () => {
    await db.close();
  });

  const tenantTables = [
    "organisations",
    "memberships",
    "automation_controls",
    "domain_events",
    "background_jobs",
    "workflow_executions",
    "exception_records",
    "audit_logs",
  ];

  it.each(tenantTables)("org A's owner cannot see org B rows in %s", async (table) => {
    const column = table === "organisations" ? "id" : "organisation_id";
    const rows = await asUser(db, a.userId, (tx) =>
      tx.query<{ n: number }>(`select count(*)::int as n from public.${table} where ${column} = $1`, [b.orgId]),
    );
    expect(rows.rows[0]!.n).toBe(0);
    // ...while B's owner can.
    const own = await asUser(db, b.userId, (tx) =>
      tx.query<{ n: number }>(`select count(*)::int as n from public.${table} where ${column} = $1`, [b.orgId]),
    );
    expect(own.rows[0]!.n).toBeGreaterThan(0);
  });

  it("rejects RPCs against another organisation", async () => {
    await expectSqlState(
      asUser(db, a.userId, (tx) => tx.query("select public.get_control_centre_snapshot($1)", [b.orgId])),
      "42501",
    );
    await expectSqlState(
      asUser(db, a.userId, (tx) =>
        tx.query("select public.set_automation_control($1, 'all_automation', true, 'nope')", [b.orgId]),
      ),
      "42501",
    );
    await expectSqlState(
      asUser(db, a.userId, (tx) => tx.query("select public.request_pipeline_self_test($1, 0)", [b.orgId])),
      "42501",
    );
  });

  it("does not show colleagues from other organisations", async () => {
    const r = await asUser(db, a.userId, (tx) =>
      tx.query<{ email: string }>("select email from public.profiles order by email"),
    );
    expect(r.rows.map((x) => x.email)).toEqual(["alice@a.example"]);
  });

  it("rejects direct writes to tenant tables", async () => {
    await expectSqlState(
      asUser(db, a.userId, (tx) =>
        tx.query("update public.automation_controls set is_paused = false where organisation_id = $1", [a.orgId]),
      ),
      "42501",
    );
    await expectSqlState(
      asUser(db, a.userId, (tx) =>
        tx.query(
          `insert into public.domain_events (organisation_id, event_type, event_version, entity_type, entity_id,
             correlation_id, actor_type, source, idempotency_key)
           values ($1, 'organisation.created', 1, 'organisation', $1, $1, 'user', 'x', 'forged')`,
          [a.orgId],
        ),
      ),
      "42501",
    );
  });

  it("returns only the caller's memberships in the session context", async () => {
    const r = await asUser(db, a.userId, (tx) =>
      tx.query<{ ctx: { memberships: { organisation_id: string; role_key: string }[] } }>(
        "select public.get_my_context() as ctx",
      ),
    );
    expect(r.rows[0]!.ctx.memberships).toHaveLength(1);
    expect(r.rows[0]!.ctx.memberships[0]).toMatchObject({ organisation_id: a.orgId, role_key: "owner" });
  });
});

describe("role-based access control", () => {
  let db: Db;
  let org: { userId: string; orgId: string };

  beforeEach(async () => {
    db = await createTestDatabase();
    org = await createOrgWithOwner(db);
  });
  afterEach(async () => {
    await db.close();
  });

  it("limits sensitive tables by permission, not just membership", async () => {
    const viewer = await createUser(db, "viewer@example.com");
    await addMember(db, org.orgId, viewer, "viewer");
    const audit = await asUser(db, viewer, (tx) =>
      tx.query<{ n: number }>("select count(*)::int as n from public.audit_logs"),
    );
    expect(audit.rows[0]!.n).toBe(0);
    const owner = await asUser(db, org.userId, (tx) =>
      tx.query<{ n: number }>("select count(*)::int as n from public.audit_logs"),
    );
    expect(owner.rows[0]!.n).toBeGreaterThan(0);
    // Viewers can still read the event stream (events.read).
    const events = await asUser(db, viewer, (tx) =>
      tx.query<{ n: number }>("select count(*)::int as n from public.domain_events"),
    );
    expect(events.rows[0]!.n).toBeGreaterThan(0);
  });

  it("adds members by email and enforces role rank", async () => {
    const admin = await createUser(db, "admin@example.com");
    await addMember(db, org.orgId, admin, "admin");
    await createUser(db, "newbie@example.com");

    await expectSqlState(
      asUser(db, admin, (tx) =>
        tx.query("select public.add_member_by_email($1, 'newbie@example.com', 'owner')", [org.orgId]),
      ),
      "42501",
    );
    const r = await asUser(db, admin, (tx) =>
      tx.query<{ id: string }>("select public.add_member_by_email($1, 'NEWBIE@example.com', 'sales') as id", [
        org.orgId,
      ]),
    );
    expect(r.rows[0]!.id).toBeTruthy();
    await expectSqlState(
      asUser(db, admin, (tx) =>
        tx.query("select public.add_member_by_email($1, 'newbie@example.com', 'sales')", [org.orgId]),
      ),
      "23505",
    );
    await expectSqlState(
      asUser(db, admin, (tx) =>
        tx.query("select public.add_member_by_email($1, 'ghost@example.com', 'sales')", [org.orgId]),
      ),
      "P0002",
    );
  });

  it("prevents an admin from modifying an owner", async () => {
    const admin = await createUser(db, "admin@example.com");
    await addMember(db, org.orgId, admin, "admin");
    const ownerMembership = await db.query<{ id: string }>(
      "select id from public.memberships where profile_id = $1",
      [org.userId],
    );
    await expectSqlState(
      asUser(db, admin, (tx) =>
        tx.query("select public.update_membership($1, 'viewer', 'active')", [ownerMembership.rows[0]!.id]),
      ),
      "42501",
    );
  });

  it("always keeps at least one active owner", async () => {
    const membership = await db.query<{ id: string }>("select id from public.memberships where profile_id = $1", [
      org.userId,
    ]);
    await expectSqlState(
      asUser(db, org.userId, (tx) =>
        tx.query("select public.update_membership($1, 'admin', 'active')", [membership.rows[0]!.id]),
      ),
      "23514",
    );
    // With a second owner, the first may step down.
    const second = await createUser(db, "second@example.com");
    await addMember(db, org.orgId, second, "owner");
    await asUser(db, org.userId, (tx) =>
      tx.query("select public.update_membership($1, 'admin', 'active')", [membership.rows[0]!.id]),
    );
    const roles = await db.query<{ role_key: string }>("select role_key from public.memberships where id = $1", [
      membership.rows[0]!.id,
    ]);
    expect(roles.rows[0]!.role_key).toBe("admin");
  });

  it("removes access immediately when a membership is suspended", async () => {
    const analyst = await createUser(db, "analyst@example.com");
    await addMember(db, org.orgId, analyst, "analyst");
    const m = await db.query<{ id: string }>("select id from public.memberships where profile_id = $1", [analyst]);
    await asUser(db, org.userId, (tx) =>
      tx.query("select public.update_membership($1, 'analyst', 'suspended')", [m.rows[0]!.id]),
    );
    const r = await asUser(db, analyst, (tx) => tx.query<{ n: number }>("select count(*)::int as n from public.organisations"));
    expect(r.rows[0]!.n).toBe(0);
    await expectSqlState(
      asUser(db, analyst, (tx) => tx.query("select public.get_control_centre_snapshot($1)", [org.orgId])),
      "42501",
    );
  });

  it("records an audit entry and event for membership changes", async () => {
    await createUser(db, "ops@example.com");
    await asUser(db, org.userId, (tx) =>
      tx.query("select public.add_member_by_email($1, 'ops@example.com', 'operations')", [org.orgId]),
    );
    const audit = await db.query<{ action: string }>(
      "select action from public.audit_logs where organisation_id = $1 order by id",
      [org.orgId],
    );
    expect(audit.rows.map((r) => r.action)).toContain("membership.created");
    const events = await db.query<{ n: number }>(
      "select count(*)::int as n from public.domain_events where event_type = 'membership.created' and organisation_id = $1",
      [org.orgId],
    );
    expect(events.rows[0]!.n).toBe(2); // owner on creation + new member
  });
});
