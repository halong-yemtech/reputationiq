import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { asUser, createOrgWithOwner, createTestDatabase, expectSqlState, type Db } from "./harness";

describe("state-machine enforcement in the database", () => {
  let db: Db;
  let org: { userId: string; orgId: string };
  let exceptionId: string;

  beforeEach(async () => {
    db = await createTestDatabase();
    org = await createOrgWithOwner(db);
    const r = await db.query<{ id: string }>(
      "select private.raise_exception_record($1, 'test.issue', 'warning', 'Broken thing', null, '{}', null, null, null, null) as id",
      [org.orgId],
    );
    exceptionId = r.rows[0]!.id;
  });
  afterEach(async () => {
    await db.close();
  });

  it("rejects invalid transitions even for privileged roles", async () => {
    await db.query("update public.exception_records set status = 'resolved' where id = $1", [exceptionId]);
    await expectSqlState(
      db.query("update public.exception_records set status = 'open' where id = $1", [exceptionId]),
      "RQ001",
    );
  });

  it("rejects an invalid initial state", async () => {
    await expectSqlState(
      db.query(
        "insert into public.exception_records (organisation_id, category, severity, status, title) values ($1, 'a.b', 'info', 'resolved', 'Bad start')",
        [org.orgId],
      ),
      "RQ001",
    );
  });

  it("stamps state_entered_at on every transition", async () => {
    await db.query("update public.exception_records set state_entered_at = now() - interval '1 day' where id = $1", [
      exceptionId,
    ]);
    await asUser(db, org.userId, (tx) =>
      tx.query("select public.update_exception_status($1, 'acknowledged', null)", [exceptionId]),
    );
    const r = await db.query<{ fresh: boolean; acknowledged_by: string }>(
      "select state_entered_at > now() - interval '1 minute' as fresh, acknowledged_by from public.exception_records where id = $1",
      [exceptionId],
    );
    expect(r.rows[0]).toEqual({ fresh: true, acknowledged_by: org.userId });
  });

  it("requires a note to resolve or dismiss an exception", async () => {
    await expectSqlState(
      asUser(db, org.userId, (tx) => tx.query("select public.update_exception_status($1, 'resolved', '')", [exceptionId])),
      "22023",
    );
    await asUser(db, org.userId, (tx) =>
      tx.query("select public.update_exception_status($1, 'resolved', 'Fixed upstream')", [exceptionId]),
    );
    // resolved is terminal
    await expectSqlState(
      asUser(db, org.userId, (tx) => tx.query("select public.update_exception_status($1, 'open', null)", [exceptionId])),
      "RQ001",
    );
  });

  it("rejects job status jumps that skip the lifecycle", async () => {
    const r = await asUser(db, org.userId, (tx) =>
      tx.query<{ id: string }>("select public.request_pipeline_self_test($1, 0) as id", [org.orgId]),
    );
    await db.query("select private.dispatch_outbox(10)");
    await expectSqlState(
      db.query("update public.background_jobs set status = 'succeeded' where workflow_execution_id = $1", [
        r.rows[0]!.id,
      ]),
      "RQ001",
    );
  });
});
