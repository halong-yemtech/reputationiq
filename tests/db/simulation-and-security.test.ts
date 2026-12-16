/**
 * Phase 9 (specification §38–40). One compact end-to-end simulation populates
 * a "victim" organisation with every kind of record, then:
 *
 * - the simulation's invariants must hold (labelling, no live side effects,
 *   deduplication, no assumed removals, money integrity);
 * - an outsider (a member of another organisation) calls every RPC that
 *   `authenticated` may execute, with the victim's real entity ids, and must
 *   be refused every time;
 * - the outsider and `anon` read every tenant table and see none of the
 *   victim's rows;
 * - the go-live readiness checks describe the configured organisation.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readinessSchema } from "@/lib/data/queries";
import { runSimulation, type SimulationReport } from "../simulation/engine";
import { asAnon, asUser, createOrgWithOwner, type Db } from "./harness";

let db: Db;
let report: SimulationReport;
let outsider: { userId: string; orgId: string };

/** Text arguments that name an action, and the verbs the RPCs accept between them. */
const VERB_ARGS = new Set(["p_action", "p_decision", "p_status"]);
const VERBS = [
  "approve", "reject", "activate", "pause", "resume", "cancel", "close", "archive", "start", "stop", "submit", "retire",
  "reopen", "send", "verify", "merge", "distinct", "ignore", "dismiss", "complete", "paused", "active", "archived",
  "approved", "rejected", "verified", "removed", "accept", "decline", "escalate", "write_off", "match", "unmatch",
];

/** RPCs scoped to the caller alone (no organisation or entity argument), so succeeding reveals nothing. */
const SELF_SCOPED = new Set(["create_organisation", "get_session_context", "get_my_memberships", "mark_notifications_read"]);

beforeAll(async () => {
  const result = await runSimulation({
    name: "Security sweep",
    // Only reviews rated 1 to 3 stars are cases, so a market this size qualifies
    // about 11 leads: enough for replies to reach a quote on every run.
    businesses_per_segment: 40,
    max_pages_per_segment: 2,
    max_qualified: 12,
    reply_rate: 0.9,
    acceptance_rate: 1,
    on_time_payment_rate: 0.5,
    late_payment_rate: 0.25,
  });
  db = result.db;
  report = result;
  outsider = await createOrgWithOwner(db, "outsider@elsewhere.example", "Outsider Pty Ltd");
}, 600_000);

afterAll(async () => {
  await db?.close();
});

describe("end-to-end simulation", () => {
  it("runs the whole lifecycle to paid invoices", () => {
    expect(report.counts.businesses_active).toBeGreaterThan(0);
    expect(report.counts.qualified).toBeGreaterThan(0);
    expect(report.counts.emails_delivered).toBeGreaterThan(0);
    expect(report.counts.replies).toBeGreaterThan(0);
    expect(report.counts.quotes_sent).toBeGreaterThan(0);
    expect(report.counts.agreements).toBeGreaterThan(0);
    expect(report.counts.cases_submitted).toBeGreaterThan(0);
    expect(report.counts.invoices_issued).toBeGreaterThan(0);
    expect(report.counts.invoices_paid).toBeGreaterThan(0);
  });

  it("keeps every invariant", () => {
    for (const i of report.invariants) expect(i.ok, `${i.name}: ${i.detail}`).toBe(true);
  });

  it("refuses no staff action the lifecycle needs", () => {
    expect(report.refusals, JSON.stringify(report.refusals.slice(0, 5))).toEqual([]);
  });
});

interface Rpc {
  name: string;
  args: { name: string; type: string }[];
}

async function userRpcs(): Promise<Rpc[]> {
  const r = await db.query<{ name: string; args: string }>(
    `select p.proname as name, pg_get_function_identity_arguments(p.oid) as args
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and has_function_privilege('authenticated', p.oid, 'execute')
       and p.prokind = 'f' and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
     order by 1`,
  );
  return r.rows.map((row) => ({
    name: row.name,
    args: row.args
      ? row.args.split(/,\s*(?![^()]*\))/).map((a) => {
          const [name, ...type] = a.trim().replace(/^(?:in|inout|variadic)\s+/i, "").split(/\s+/);
          return { name: name!, type: type.join(" ").replace(/\s+default.*$/i, "") };
        })
      : [],
  }));
}

/** A real victim row for an argument such as p_case_id, by naming convention. */
async function victimIdFor(fn: string, arg: string, orgId: string, tables: Set<string>): Promise<string> {
  // Arguments whose table depends on the function.
  const contextual: Record<string, string> = {
    p_campaign_id: fn.includes("discovery") ? "discovery_campaigns" : "email_campaigns",
    p_version_id: fn.includes("pricing") ? "pricing_versions" : "email_template_versions",
    ...(fn === "decide_banking_details" ? { p_id: "banking_details" } : {}),
  };
  const overrides: Record<string, string> = {
    ...contextual,
    p_terms_id: "terms_versions",
    p_template_id: "email_templates",
    p_keep_business_id: "businesses",
    p_merge_business_id: "businesses",
    p_consent_id: "marketing_consents",
    p_suppression_id: "suppression_entries",
    p_fact_id: "service_facts",
    p_execution_id: "workflow_executions",
    p_organisation_id: "organisations",
    p_case_id: "review_cases",
    p_quote_id: "quotations",
    p_quotation_id: "quotations",
    p_template_version_id: "email_template_versions",
    p_identity_id: "sending_identities",
    p_run_id: "discovery_runs",
    p_model_id: "scoring_model_versions",
    p_candidate_id: "business_match_candidates",
    p_decision_id: "ai_decisions",
    p_evidence_id: "case_evidence",
    p_transaction_id: "bank_transactions",
    p_import_id: "bank_imports",
    p_contact_id: "business_contacts",
    p_message_id: "email_messages",
    p_membership_id: "memberships",
    p_exception_id: "exception_records",
    p_dead_letter_id: "dead_letter_jobs",
    p_job_id: "background_jobs",
    p_config_id: "provider_configs",
    p_provider_config_id: "provider_configs",
    p_assessment_id: "review_assessments",
    p_pricing_version_id: "pricing_versions",
    p_terms_version_id: "terms_versions",
  };
  const base = arg.replace(/^p_/, "").replace(/_id$/, "");
  const candidates = [overrides[arg], `${base}s`, `${base}es`, base.replace(/y$/, "ies"), `email_${base}s`, `review_${base}s`, `${base}_versions`, `discovery_${base}s`]
    .filter((t): t is string => Boolean(t) && tables.has(t!));
  for (const t of candidates) {
    const column = t === "organisations" ? "id" : "organisation_id";
    const extra = t === "ai_decisions" ? " and kind = 'reply'" : "";
    const row = await db.query<{ id: string }>(`select id::text as id from public.${t} where ${column} = $1${extra} limit 1`, [orgId]);
    if (row.rows[0]) return row.rows[0].id;
  }
  unresolved.add(`${fn}.${arg}`);
  return orgId;
}

/** Arguments for which the victim had no row, so the probe used the organisation id instead. */
const unresolved = new Set<string>();

function placeholder(type: string, uuid: string): { value: unknown; cast: string } {
  const t = type.toLowerCase();
  if (t === "uuid") return { value: uuid, cast: "uuid" };
  if (t === "uuid[]") return { value: `{${uuid}}`, cast: "uuid[]" };
  if (t === "text[]") return { value: "{}", cast: "text[]" };
  if (t === "jsonb" || t === "json") return { value: "{}", cast: t };
  if (t === "boolean") return { value: false, cast: "boolean" };
  if (["integer", "int", "bigint", "smallint", "numeric", "double precision", "real"].includes(t)) return { value: 1, cast: t };
  if (t === "date") return { value: new Date().toISOString().slice(0, 10), cast: "date" };
  if (t.startsWith("timestamp")) return { value: new Date().toISOString(), cast: t };
  return { value: "simulated probe", cast: t };
}

describe("security sweep from another organisation", () => {
  it("refuses every user RPC called with the victim's records", async () => {
    const tables = new Set(
      (await db.query<{ t: string }>("select table_name as t from information_schema.tables where table_schema = 'public'")).rows.map((r) => r.t),
    );
    const rpcs = await userRpcs();
    expect(rpcs.length).toBeGreaterThan(100);
    const succeeded: string[] = [];
    const codes = new Map<string, number>();
    const other: string[] = [];
    for (const rpc of rpcs) {
      const params: unknown[] = [];
      const casts: string[] = [];
      let verbAt = -1;
      for (const a of rpc.args) {
        const id = a.type.startsWith("uuid") ? await victimIdFor(rpc.name, a.name, report.orgId, tables) : report.orgId;
        const p = placeholder(a.type, id);
        if (a.type === "text" && VERB_ARGS.has(a.name) && verbAt < 0) verbAt = params.length;
        params.push(p.value);
        casts.push(`$${params.length}::${p.cast}`);
      }
      // An action argument is tried with each common verb until one passes input validation,
      // so the probe reaches the permission check rather than stopping at "unknown action".
      let code = "?";
      for (const verb of verbAt < 0 ? [null] : VERBS) {
        if (verb !== null) params[verbAt] = verb;
        try {
          await asUser(db, outsider.userId, (tx) => tx.query(`select public.${rpc.name}(${casts.join(", ")})`, params));
          code = "ok";
          if (!SELF_SCOPED.has(rpc.name) && rpc.args.length > 0) succeeded.push(rpc.name);
          break;
        } catch (e) {
          code = (e as { code?: string }).code ?? "?";
          if (code !== "22023") break;
        }
      }
      if (code === "ok") continue;
      codes.set(code, (codes.get(code) ?? 0) + 1);
      if (code !== "42501") other.push(`${rpc.name}:${code}`);
    }
    console.log(`security sweep: ${rpcs.length} RPCs; refusals by SQLSTATE`, Object.fromEntries(codes), other.join(" "), "unresolved:", [...unresolved].join(" "));
    expect(succeeded, `RPCs that accepted another organisation's records: ${succeeded.join(", ")}`).toEqual([]);
  }, 120_000);

  it("shows the outsider and anon none of the victim's rows in any tenant table", async () => {
    const tables = (
      await db.query<{ t: string }>(
        `select c.table_name as t from information_schema.columns c join information_schema.tables t
           on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
         where c.table_schema = 'public' and c.column_name = 'organisation_id' order by 1`,
      )
    ).rows.map((r) => r.t);
    expect(tables.length).toBeGreaterThan(80);
    const leaks: string[] = [];
    for (const t of tables) {
      const victimRows = Number((await db.query<{ n: string }>(`select count(*) as n from public.${t} where organisation_id = $1`, [report.orgId])).rows[0]!.n);
      if (victimRows === 0) continue;
      for (const [who, run] of [
        ["outsider", <T,>(fn: (tx: Parameters<Parameters<typeof asUser>[2]>[0]) => Promise<T>) => asUser(db, outsider.userId, fn)],
        ["anon", <T,>(fn: (tx: Parameters<Parameters<typeof asAnon>[1]>[0]) => Promise<T>) => asAnon(db, fn)],
      ] as const) {
        try {
          const seen = await run((tx) => tx.query<{ n: string }>(`select count(*) as n from public.${t} where organisation_id = $1`, [report.orgId]));
          if (Number(seen.rows[0]!.n) > 0) leaks.push(`${who} sees ${seen.rows[0]!.n} of ${victimRows} rows in ${t}`);
        } catch (e) {
          // Permission denied (42501) is as good as no rows.
          if ((e as { code?: string }).code !== "42501") throw e;
        }
      }
    }
    expect(leaks).toEqual([]);
  }, 120_000);
});

describe("go-live readiness", () => {
  it("reports the simulated organisation's configuration and fails closed on what it cannot verify", async () => {
    const ownerId = (
      await db.query<{ id: string }>("select profile_id as id from public.memberships where organisation_id = $1 and role_key = 'owner'", [report.orgId])
    ).rows[0]!.id;
    const raw = await asUser(db, ownerId, (tx) => tx.query<{ r: unknown }>("select public.get_readiness_checks($1) as r", [report.orgId]));
    const readiness = readinessSchema.parse(raw.rows[0]!.r);
    const status = Object.fromEntries(readiness.checks.map((c) => [c.key, c.status]));
    expect(readiness.execution_mode).toBe("simulation");
    expect(status).toMatchObject({
      execution_mode: "pass",
      automation_controls: "pass",
      two_administrators: "pass",
      banking_details: "pass",
      pricing: "pass",
      terms: "pass",
      templates: "pass",
      sending_identity: "pass",
      // The test database schedules its jobs with a Cron stand-in.
      schedules: "pass",
      // The simulation never verifies DNS, uses only simulated providers, and has no Vault or Auth MFA tables.
      email_authentication: "fail",
      email_provider: "warn",
      discovery_provider: "warn",
      worker_trigger: "fail",
      mfa: "fail",
    });
    // The simulation's provider outage leaves a dead-lettered job for staff to review.
    expect(status.dead_letters).toBe("warn");
  });

  it("fails every configuration check for a new organisation", async () => {
    const raw = await asUser(db, outsider.userId, (tx) => tx.query<{ r: unknown }>("select public.get_readiness_checks($1) as r", [outsider.orgId]));
    const readiness = readinessSchema.parse(raw.rows[0]!.r);
    const failing = readiness.checks.filter((c) => c.status === "fail").map((c) => c.key);
    expect(failing).toEqual(expect.arrayContaining(["two_administrators", "banking_details", "terms", "templates", "sending_identity"]));
  });
});
