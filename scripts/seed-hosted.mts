/**
 * Synthetic test data for the linked Supabase development project.
 *
 *   pnpm seed:hosted                    # add the synthetic organisation (large: ~2,000 businesses, ~60,000 reviews)
 *   pnpm seed:hosted --scale small      # a quick, small dataset
 *   pnpm seed:hosted --remove           # delete the organisation, all its rows and its synthetic staff accounts
 *   pnpm seed:hosted --dump file.json   # build the data locally and save it, without touching the project
 *   pnpm seed:hosted --from file.json   # load a saved dump
 *
 * How it works: the end-to-end simulation (tests/simulation/engine.ts) runs in-process
 * on PGlite with the project's own migrations, so every row is produced by the real
 * RPCs, triggers and job handlers. The organisation's rows are then copied table by
 * table through the Supabase Management API. Synthetic staff accounts are created
 * through the Auth Admin API and the simulated ids are mapped to them; identity
 * columns are renumbered into blocks reserved from the project's sequences.
 *
 * Safety: the organisation is in simulation mode, every business row is labelled
 * synthetic, all its automation controls are paused, and nothing is sent anywhere.
 * Existing owners of the project's other organisations are added as owners so they
 * can open it in the app. Removal refuses any organisation that is live or holds
 * non-synthetic businesses.
 *
 * Needs SUPABASE_ACCESS_TOKEN (Management API), NEXT_PUBLIC_SUPABASE_URL and
 * SUPABASE_SECRET_KEY (Auth Admin API), read from .env.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { createClient } from "@supabase/supabase-js";
import { PRESET_SCENARIOS } from "@/lib/simulation/scenario";
import { runSimulation } from "../tests/simulation/engine";

const SEED_SLUG = "synthetic-seed";
const SEED_NAME = "Synthetic seed data";
const STAFF_DOMAIN = "@simulation.example";
const BATCH_BYTES = 1_500_000;

const { values } = parseArgs({
  options: {
    scale: { type: "string", default: "large" },
    remove: { type: "boolean", default: false },
    dump: { type: "string" },
    from: { type: "string" },
    help: { type: "boolean", short: "h", default: false },
  },
});
if (values.help) {
  console.log("pnpm seed:hosted [--scale large|small] [--remove] [--dump file] [--from file]");
  process.exit(0);
}

// -----------------------------------------------------------------------------
// Configuration and the two APIs
// -----------------------------------------------------------------------------

function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set (expected in .env).`);
  return v;
}

function projectRef(): string {
  const url = new URL(env("NEXT_PUBLIC_SUPABASE_URL"));
  const ref = url.hostname.split(".")[0]!;
  const linked = existsSync("supabase/.temp/project-ref") ? readFileSync("supabase/.temp/project-ref", "utf8").trim() : null;
  if (linked && linked !== ref) {
    throw new Error(`NEXT_PUBLIC_SUPABASE_URL points at ${ref} but the linked project is ${linked}. Refusing to guess.`);
  }
  return ref;
}

async function sql<T = Record<string, unknown>>(query: string, readOnly = false): Promise<T[]> {
  for (let attempt = 1; ; attempt += 1) {
    const res = await fetch(`https://api.supabase.com/v1/projects/${projectRef()}/database/query`, {
      method: "POST",
      headers: { Authorization: `Bearer ${env("SUPABASE_ACCESS_TOKEN")}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query, read_only: readOnly }),
    });
    if (res.ok) return ((await res.json()) ?? []) as T[];
    const text = (await res.text()).slice(0, 1000);
    if ((res.status === 429 || res.status >= 500) && attempt < 6) {
      await new Promise((r) => setTimeout(r, 2000 * attempt));
      continue;
    }
    throw new Error(`Management API ${res.status}: ${text}`);
  }
}

const literal = (s: string) => `'${s.replace(/'/g, "''")}'`;
const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;

function dollarQuote(body: string): string {
  let tag = "";
  do tag = `$seed_${randomBytes(6).toString("hex")}$`;
  while (body.includes(tag));
  return `${tag}${body}${tag}`;
}

function authAdmin() {
  return createClient(env("NEXT_PUBLIC_SUPABASE_URL"), env("SUPABASE_SECRET_KEY"), {
    auth: { autoRefreshToken: false, persistSession: false },
  }).auth.admin;
}

// -----------------------------------------------------------------------------
// Building the data locally
// -----------------------------------------------------------------------------

interface DumpTable {
  columns: string[];
  identity: string[];
  rows: Record<string, unknown>[];
}
interface Dump {
  scenario: string;
  orgId: string;
  staff: { id: string; email: string; full_name: string | null; role: string }[];
  tables: Record<string, DumpTable>;
  report: { counts: Record<string, number>; invariants: { name: string; ok: boolean; detail: string }[]; refusals: number };
}

async function buildDump(scale: string): Promise<Dump> {
  const scenario =
    scale === "small"
      ? { ...PRESET_SCENARIOS.full, name: "Seed data (small)", max_qualified: 40, reply_rate: 0.6, acceptance_rate: 0.7 }
      : PRESET_SCENARIOS.seed;
  if (!scenario) throw new Error(`Unknown scale ${scale}`);
  console.log(`▸ simulating "${scenario.name}" locally (PGlite)`);
  const sim = await runSimulation(scenario, { log: (l) => console.log(`  ${l}`) });
  const db = sim.db;
  const failed = sim.invariants.filter((i) => !i.ok);
  if (failed.length > 0) throw new Error(`Invariants failed: ${failed.map((i) => i.name).join(", ")}`);

  const tableNames = (
    await db.query<{ t: string }>(
      `select c.table_name as t from information_schema.columns c
       join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
       where c.table_schema = 'public' and c.column_name = 'organisation_id' order by 1`,
    )
  ).rows.map((r) => r.t);
  tableNames.push("organisations");

  const tables: Record<string, DumpTable> = {};
  for (const t of tableNames) {
    const cols = (
      await db.query<{ c: string; ident: string; gen: string }>(
        `select column_name as c, is_identity as ident, is_generated as gen from information_schema.columns
         where table_schema = 'public' and table_name = $1 order by ordinal_position`,
        [t],
      )
    ).rows;
    const where = t === "organisations" ? "id = $1" : "organisation_id = $1";
    const rows = (await db.query<{ rows: Record<string, unknown>[] }>(`select coalesce(json_agg(x), '[]'::json) as rows from public.${ident(t)} x where ${where}`, [sim.orgId]))
      .rows[0]!.rows;
    if (rows.length === 0) continue;
    tables[t] = {
      columns: cols.filter((c) => c.gen === "NEVER").map((c) => c.c),
      identity: cols.filter((c) => c.ident === "YES").map((c) => c.c),
      rows,
    };
  }
  const staff = (
    await db.query<{ id: string; email: string; full_name: string | null; role: string }>(
      `select p.id, p.email, p.full_name, m.role_key as role from public.memberships m join public.profiles p on p.id = m.profile_id
       where m.organisation_id = $1 order by m.created_at`,
      [sim.orgId],
    )
  ).rows;
  await db.close();
  return {
    scenario: scenario.name ?? scale,
    orgId: sim.orgId,
    staff,
    tables,
    report: { counts: sim.counts, invariants: sim.invariants, refusals: sim.refusals.length },
  };
}

// -----------------------------------------------------------------------------
// Loading into the project
// -----------------------------------------------------------------------------

async function ensureStaff(staff: Dump["staff"]): Promise<Map<string, string>> {
  const admin = authAdmin();
  const existing = new Map<string, string>();
  for (let page = 1; page < 50; page += 1) {
    const { data, error } = await admin.listUsers({ page, perPage: 1000 });
    if (error) throw new Error(`Listing users failed: ${error.message}`);
    for (const u of data.users) if (u.email) existing.set(u.email.toLowerCase(), u.id);
    if (data.users.length < 1000) break;
  }
  const map = new Map<string, string>();
  for (const s of staff) {
    if (!s.email.endsWith(STAFF_DOMAIN)) throw new Error(`Unexpected staff email ${s.email}`);
    let id = existing.get(s.email.toLowerCase());
    if (!id) {
      // No password: these accounts exist so records have real authors, and cannot sign in.
      const { data, error } = await admin.createUser({
        email: s.email,
        email_confirm: true,
        user_metadata: { full_name: s.full_name ?? s.email, synthetic: true },
      });
      if (error || !data.user) throw new Error(`Creating ${s.email} failed: ${error?.message}`);
      id = data.user.id;
    }
    map.set(s.id, id);
  }
  return map;
}

async function reserveIds(table: string, column: string, n: number): Promise<number> {
  // Take one value, then move the sequence past a block of n. Anything another session
  // takes in between lands below the 1,000-value gap, never inside the block.
  const r = await sql<{ x: string }>(
    `select x::text from (select nextval(pg_get_serial_sequence(${literal(`public.${table}`)}, ${literal(column)})) as x) s,
       lateral (select setval(pg_get_serial_sequence(${literal(`public.${table}`)}, ${literal(column)}), s.x + ${n} + 1000)) v`,
  );
  return Number(r[0]!.x) + 1001;
}

async function load(dump: Dump): Promise<string> {
  const existing = await sql<{ id: string }>(`select id from public.organisations where slug = ${literal(SEED_SLUG)}`, true);
  if (existing.length > 0) throw new Error(`The project already has the synthetic organisation. Run \`pnpm seed:hosted --remove\` first.`);

  // The project's schema must match the dump, column for column.
  const remoteCols = await sql<{ t: string; c: string }>(
    `select table_name as t, column_name as c from information_schema.columns where table_schema = 'public'`,
    true,
  );
  const remote = new Map<string, Set<string>>();
  for (const { t, c } of remoteCols) (remote.get(t) ?? remote.set(t, new Set()).get(t)!).add(c);
  const missing = Object.entries(dump.tables).flatMap(([t, d]) => d.columns.filter((c) => !remote.get(t)?.has(c)).map((c) => `${t}.${c}`));
  if (missing.length > 0) throw new Error(`The project is missing columns (apply the migrations first): ${missing.slice(0, 20).join(", ")}`);

  console.log("▸ creating synthetic staff accounts");
  const userMap = await ensureStaff(dump.staff);

  console.log("▸ reserving identity values");
  const idMaps = new Map<string, Map<number, number>>();
  for (const [t, d] of Object.entries(dump.tables)) {
    for (const col of d.identity) {
      const olds = d.rows.map((r) => Number(r[col])).sort((a, b) => a - b);
      const start = await reserveIds(t, col, olds.length);
      const m = new Map<number, number>();
      olds.forEach((v, i) => m.set(v, start + i));
      idMaps.set(`${t}.${col}`, m);
      for (const r of d.rows) r[col] = m.get(Number(r[col]));
    }
  }
  const providerRequests = idMaps.get("provider_requests.id");
  for (const r of dump.tables.discovery_pages?.rows ?? []) {
    if (r.provider_request_id != null) r.provider_request_id = providerRequests?.get(Number(r.provider_request_id)) ?? null;
  }
  for (const r of dump.tables.background_jobs?.rows ?? []) r.queue_msg_id = null; // queue messages are not copied
  const org = dump.tables.organisations!.rows[0]!;
  org.name = SEED_NAME;
  org.slug = SEED_SLUG;
  for (const r of dump.tables.automation_controls?.rows ?? []) {
    r.is_paused = true;
    r.reason = "Synthetic seed data: paused so no automation runs on it.";
  }

  const replaceIds = (text: string) => {
    let out = text;
    for (const [from, to] of userMap) out = out.split(from).join(to);
    return out;
  };

  console.log("▸ copying rows");
  const order = ["organisations", ...Object.keys(dump.tables).filter((t) => t !== "organisations").sort()];
  for (const t of order) {
    const d = dump.tables[t]!;
    const cols = d.columns.map(ident).join(", ");
    const overriding = d.identity.length > 0 ? " overriding system value" : "";
    let batch: string[] = [];
    let bytes = 0;
    let sent = 0;
    const flush = async () => {
      if (batch.length === 0) return;
      const json = replaceIds(`[${batch.join(",")}]`);
      await sql(
        `begin; set local session_replication_role = replica;
         insert into public.${ident(t)} (${cols})${overriding}
         select ${cols} from json_populate_recordset(null::public.${ident(t)}, ${dollarQuote(json)});
         commit;`,
      );
      sent += batch.length;
      batch = [];
      bytes = 0;
    };
    for (const r of d.rows) {
      const s = JSON.stringify(r);
      if (bytes + s.length > BATCH_BYTES) await flush();
      batch.push(s);
      bytes += s.length + 1;
    }
    await flush();
    console.log(`  ${t.padEnd(32)} ${sent.toLocaleString("en-AU").padStart(8)}`);
  }

  const orgId = String(org.id);
  // Owners of the project's other organisations can open the synthetic one in the app.
  await sql(
    `insert into public.memberships (organisation_id, profile_id, role_key)
     select distinct ${literal(orgId)}::uuid, m.profile_id, 'owner' from public.memberships m
     where m.role_key = 'owner' and m.status = 'active' and m.organisation_id <> ${literal(orgId)}::uuid
     on conflict do nothing`,
  );

  console.log("▸ verifying");
  const counts = await sql<{ t: string; n: number }>(
    Object.keys(dump.tables)
      .map((t) => `select ${literal(t)} as t, count(*)::int as n from public.${ident(t)} where ${t === "organisations" ? "id" : "organisation_id"} = ${literal(orgId)}::uuid`)
      .join(" union all "),
    true,
  );
  // At least every copied row; the membership added above also writes audit and event rows.
  const mismatched = counts.filter((c) => c.n < dump.tables[c.t]!.rows.length);
  if (mismatched.length > 0) throw new Error(`Row counts differ: ${mismatched.map((m) => `${m.t} ${m.n}`).join(", ")}`);
  return orgId;
}

// -----------------------------------------------------------------------------
// Removing it
// -----------------------------------------------------------------------------

async function remove(): Promise<void> {
  const orgs = await sql<{ id: string; mode: string; real: number }>(
    `select o.id, o.execution_mode as mode,
            (select count(*)::int from public.businesses b where b.organisation_id = o.id and not b.is_synthetic) as real
     from public.organisations o where o.slug = ${literal(SEED_SLUG)}`,
    true,
  );
  if (orgs.length === 0) {
    console.log("No synthetic organisation found; nothing to remove.");
  } else {
    const org = orgs[0]!;
    if (org.mode !== "simulation" || org.real > 0) {
      throw new Error("The organisation is live or holds real businesses. Refusing to delete it.");
    }
    const id = literal(org.id);
    const tables = (
      await sql<{ t: string }>(
        `select c.table_name as t from information_schema.columns c
         join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
         where c.table_schema = 'public' and c.column_name = 'organisation_id' order by 1`,
        true,
      )
    ).map((r) => r.t);
    console.log(`▸ removing organisation ${org.id}`);
    // Queue messages of its jobs first, so no worker picks up a job that no longer exists.
    await sql(
      `delete from pgmq.q_jobs_critical where (message ->> 'job_id')::uuid in (select id from public.background_jobs where organisation_id = ${id}::uuid);
       delete from pgmq.q_jobs_default where (message ->> 'job_id')::uuid in (select id from public.background_jobs where organisation_id = ${id}::uuid);
       delete from pgmq.q_jobs_bulk where (message ->> 'job_id')::uuid in (select id from public.background_jobs where organisation_id = ${id}::uuid);`,
    );
    // Append-only and state-machine triggers refuse deletes, so they are skipped; every
    // table is emptied for this organisation, so no reference is left dangling.
    for (const t of tables) {
      await sql(`begin; set local session_replication_role = replica; delete from public.${ident(t)} where organisation_id = ${id}::uuid; commit;`);
    }
    await sql(`begin; set local session_replication_role = replica; delete from public.organisations where id = ${id}::uuid; commit;`);
  }

  console.log("▸ removing synthetic staff accounts");
  const admin = authAdmin();
  const staff = await sql<{ id: string; email: string }>(
    `select p.id, p.email from public.profiles p
     where p.email like ${literal(`%${STAFF_DOMAIN}`)}
       and not exists (select 1 from public.memberships m where m.profile_id = p.id)`,
    true,
  );
  for (const s of staff) {
    const { error } = await admin.deleteUser(s.id);
    if (error) throw new Error(`Deleting ${s.email} failed: ${error.message}`);
    console.log(`  deleted ${s.email}`);
  }
  console.log("Done.");
}

// -----------------------------------------------------------------------------

async function main() {
  if (values.remove) return remove();
  const dump: Dump = values.from ? (JSON.parse(readFileSync(values.from, "utf8")) as Dump) : await buildDump(values.scale!);
  if (values.dump) {
    writeFileSync(values.dump, JSON.stringify(dump));
    console.log(`Saved ${Object.values(dump.tables).reduce((n, t) => n + t.rows.length, 0).toLocaleString("en-AU")} rows to ${values.dump}`);
    return;
  }
  const orgId = await load(dump);
  const c = dump.report.counts;
  console.log(`\nLoaded "${SEED_NAME}" (${orgId}) from scenario "${dump.scenario}".`);
  console.log(
    `${c.businesses_active} businesses, ${c.reviews_assessed} reviews assessed, ${c.qualified} qualified leads, ${c.emails_sent} emails, ` +
      `${c.agreements} agreements, ${c.cases} cases, ${c.invoices_issued} invoices. Automation paused; simulation mode.`,
  );
  console.log("Remove everything with: pnpm seed:hosted --remove");
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
