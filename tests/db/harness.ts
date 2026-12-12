/**
 * PGlite test harness.
 *
 * Applies tests/db/shims/*.sql (Supabase platform emulation) and then every
 * real migration in supabase/migrations, except the extension bootstrap file
 * which the shims replace. A migrated template is built once per test file and
 * cloned for each test, so tests are isolated and fast.
 *
 * Callers switch roles exactly as PostgREST does: `set local role` plus the
 * request.jwt.claims setting, so RLS and grants are exercised for real.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { PGlite, type PGliteInterface, type Transaction } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";

const ROOT = path.resolve(import.meta.dirname, "../..");
const MIGRATIONS_DIR = path.join(ROOT, "supabase/migrations");
const SHIMS_DIR = path.join(import.meta.dirname, "shims");

/** Migrations that only create platform extensions; replaced by the shims. */
const EXTENSION_MIGRATION = /_extensions\.sql$/;

export type Db = PGliteInterface;
export type Tx = Transaction;

let template: Promise<PGlite> | null = null;

export function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();
}

async function buildTemplate(): Promise<PGlite> {
  const db = await PGlite.create({ extensions: { pg_trgm } });
  for (const shim of readdirSync(SHIMS_DIR).filter((f) => f.endsWith(".sql")).sort()) {
    await db.exec(readFileSync(path.join(SHIMS_DIR, shim), "utf8"));
  }
  for (const file of migrationFiles()) {
    if (EXTENSION_MIGRATION.test(file)) continue;
    try {
      await db.exec(readFileSync(path.join(MIGRATIONS_DIR, file), "utf8"));
    } catch (error) {
      throw new Error(`Migration ${file} failed: ${(error as Error).message}`, { cause: error });
    }
  }
  return db;
}

/** A fresh, fully migrated database for one test. */
export async function createTestDatabase(): Promise<Db> {
  template ??= buildTemplate();
  const base = await template;
  return base.clone();
}

export async function createUser(db: Db, email: string, fullName?: string): Promise<string> {
  const result = await db.query<{ id: string }>(
    `insert into auth.users (email, email_confirmed_at, raw_user_meta_data)
     values ($1, now(), $2::jsonb) returning id`,
    [email, JSON.stringify(fullName ? { full_name: fullName } : {})],
  );
  return result.rows[0]!.id;
}

/** Run `fn` inside a transaction as an authenticated user (RLS applies). */
export async function asUser<T>(db: Db, userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.query("set local role authenticated");
    await tx.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ sub: userId, role: "authenticated" }),
    ]);
    return fn(tx);
  });
}

/** Run `fn` as the anon role (no user). */
export async function asAnon<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.query("set local role anon");
    await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "anon" })]);
    return fn(tx);
  });
}

/** Run `fn` as the service role (the server-side worker identity). */
export async function asService<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.query("set local role service_role");
    await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "service_role" })]);
    return fn(tx);
  });
}

/** Creates a user and an organisation owned by that user. */
export async function createOrgWithOwner(
  db: Db,
  email = "owner@example.com",
  orgName = "Acme Reputation",
): Promise<{ userId: string; orgId: string }> {
  const userId = await createUser(db, email);
  const orgId = await asUser(db, userId, async (tx) => {
    const r = await tx.query<{ id: string }>("select public.create_organisation($1) as id", [orgName]);
    return r.rows[0]!.id;
  });
  return { userId, orgId };
}

/** Adds an existing user to an organisation with a role, bypassing RPC checks. */
export async function addMember(db: Db, orgId: string, userId: string, role: string): Promise<void> {
  await db.query(
    "insert into public.memberships (organisation_id, profile_id, role_key) values ($1, $2, $3)",
    [orgId, userId, role],
  );
}

/** Resumes every automation control for an organisation (test setup). */
export async function resumeAllControls(db: Db, orgId: string): Promise<void> {
  await db.query("update public.automation_controls set is_paused = false where organisation_id = $1", [orgId]);
}

/** Time travel: make every delayed queue message and job eligible now. */
export async function makeEverythingDue(db: Db): Promise<void> {
  for (const q of ["jobs_critical", "jobs_default", "jobs_bulk"]) {
    await db.exec(`update pgmq.q_${q} set vt = clock_timestamp() - interval '1 second'`);
  }
  await db.exec(
    "update public.background_jobs set run_after = now() - interval '1 second' where status in ('queued','retry_scheduled','deferred')",
  );
}

/** Expires running leases as if the worker had crashed. */
export async function expireLeases(db: Db): Promise<void> {
  await db.exec(
    "update public.background_jobs set lease_expires_at = now() - interval '5 minutes' where status = 'running'",
  );
  await makeEverythingDue(db);
}

export interface SqlError extends Error {
  code?: string;
}

/** Asserts that a promise rejects with the given SQLSTATE; returns the error. */
export async function expectSqlState(promise: Promise<unknown>, sqlState: string): Promise<SqlError> {
  try {
    await promise;
  } catch (error) {
    const e = error as SqlError;
    if (e.code !== sqlState) {
      throw new Error(`Expected SQLSTATE ${sqlState} but got ${e.code ?? "none"}: ${e.message}`, { cause: e });
    }
    return e;
  }
  throw new Error(`Expected SQLSTATE ${sqlState} but the statement succeeded`);
}
