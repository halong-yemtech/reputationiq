/**
 * Performance measurements (specification §38).
 *
 * Builds an in-process PGlite database (no network, no Docker), runs a compact
 * end-to-end simulation so every lifecycle table has realistic rows, bulk-seeds
 * synthetic businesses and opportunities to the chosen scale, then measures:
 *
 * - the read paths staff use most (lists, detail, dashboards, analytics), as a
 *   signed-in owner so row-level security is included;
 * - whether the hot list queries use their indexes (EXPLAIN);
 * - job-engine throughput (enqueue, claim, run, complete);
 * - the Monte Carlo forecast engine.
 *
 *   pnpm perf
 *   pnpm perf --businesses 50000 --jobs 2000 --json perf.json
 *
 * PGlite is single-process WebAssembly Postgres. Use the numbers to compare
 * changes and to spot non-linear growth, not as production latency.
 */
import { writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { runWorker } from "@/lib/jobs/worker";
import { forecastInputsSchema, runForecast } from "@/lib/statistics/montecarlo";
import { asService, asUser, createOrgWithOwner, resumeAllControls, type Db } from "../tests/db/harness";
import { createPgliteJobStore, createPgliteRpc } from "../tests/db/pglite-job-store";
import { registerTestHandlers, testRegistry } from "../tests/db/test-handlers";
import { runSimulation } from "../tests/simulation/engine";

interface Options {
  businesses: number;
  jobs: number;
  runs: number;
  json?: string;
}

function parseArgs(argv: string[]): Options {
  const o: Options = { businesses: 20_000, jobs: 1_000, runs: 7 };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "--businesses") o.businesses = Number(next());
    else if (a === "--jobs") o.jobs = Number(next());
    else if (a === "--runs") o.runs = Number(next());
    else if (a === "--json") o.json = next();
    else if (a === "--help" || a === "-h") {
      console.log("pnpm perf [--businesses N] [--jobs N] [--runs N] [--json path]");
      process.exit(0);
    } else throw new Error(`Unknown option ${a}`);
  }
  for (const [k, v] of Object.entries({ businesses: o.businesses, jobs: o.jobs, runs: o.runs })) {
    if (!Number.isInteger(v) || v < 1 || v > 500_000) throw new Error(`--${k} must be a whole number from 1 to 500,000`);
  }
  return o;
}

interface Timing {
  name: string;
  median_ms: number;
  p95_ms: number;
  max_ms: number;
  runs: number;
}

const ms = (t0: number) => performance.now() - t0;
const round = (n: number) => Math.round(n * 10) / 10;

async function measure(name: string, runs: number, fn: () => Promise<unknown>): Promise<Timing> {
  await fn(); // warm-up call, not counted: the first call also plans the query
  const samples: number[] = [];
  for (let i = 0; i < runs; i += 1) {
    const t0 = performance.now();
    await fn();
    samples.push(ms(t0));
  }
  samples.sort((a, b) => a - b);
  const at = (q: number) => samples[Math.min(samples.length - 1, Math.floor(q * samples.length))]!;
  return { name, median_ms: round(at(0.5)), p95_ms: round(at(0.95)), max_ms: round(samples[samples.length - 1]!), runs };
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const log = (s: string) => process.stdout.write(`${s}\n`);
  const started = performance.now();

  // 1. A realistic base: one compact simulated lifecycle.
  log("▸ simulating a compact lifecycle");
  const sim = await runSimulation({
    name: "Performance base",
    businesses_per_segment: 20,
    max_pages_per_segment: 1,
    max_qualified: 12,
    reply_rate: 0.9,
    acceptance_rate: 1,
  });
  const db: Db = sim.db;
  const orgId = sim.orgId;
  const owner = (
    await db.query<{ id: string }>("select profile_id as id from public.memberships where organisation_id = $1 and role_key = 'owner'", [orgId])
  ).rows[0]!.id;

  // 2. Scale: bulk synthetic businesses with an opportunity each.
  log(`▸ seeding ${o.businesses.toLocaleString("en-AU")} businesses`);
  const industries = (await db.query<{ key: string }>("select key from public.industries order by key")).rows.map((r) => r.key);
  const t0 = performance.now();
  await db.query(
    `insert into public.businesses (organisation_id, display_name, normalised_name, industry_key, state, suburb, postcode,
                                    phone_e164, website_domain, source, is_synthetic)
     select $1, 'Perf Business ' || g, 'perf business ' || g, ($2::text[])[1 + g % cardinality($2::text[])],
            (array['NSW','VIC','QLD','WA','SA','TAS','ACT','NT'])[1 + g % 8], 'Suburb ' || (g % 400),
            lpad((2000 + g % 7000)::text, 4, '0'), '+612' || lpad(g::text, 8, '0'), 'perf' || g || '.example', 'import', true
     from generate_series(1, $3::int) g`,
    [orgId, industries, o.businesses],
  );
  const seedBusinessesMs = ms(t0);
  const t1 = performance.now();
  await db.query(
    `insert into public.opportunities (organisation_id, business_id, is_synthetic)
     select b.organisation_id, b.id, true from public.businesses b
     where b.organisation_id = $1 and b.source = 'import'`,
    [orgId],
  );
  const seedOpportunitiesMs = ms(t1);
  await db.exec("analyze");

  // 3. Read paths, as the owner (row-level security included).
  log("▸ timing read paths");
  const asOwner = (sql: string, params: unknown[] = []) => asUser(db, owner, (tx) => tx.query(sql, params));
  const middle = (
    await db.query<{ created_at: string; id: string }>(
      `select created_at::text, id::text from public.businesses where organisation_id = $1 and status = 'active'
       order by created_at desc, id desc offset $2 limit 1`,
      [orgId, Math.floor(o.businesses / 2)],
    )
  ).rows[0]!;
  const someBusiness = (await db.query<{ id: string }>("select id from public.businesses where organisation_id = $1 and source = 'discovery' limit 1", [orgId])).rows[0]!.id;
  const reads: [string, string, unknown[]][] = [
    ["businesses: first page", "select public.list_businesses($1, '{}'::jsonb, 50)", [orgId]],
    ["businesses: page in the middle (keyset cursor)", "select public.list_businesses($1, $2::jsonb, 50)", [orgId, JSON.stringify({ cursor: middle })]],
    ["businesses: name search", "select public.list_businesses($1, $2::jsonb, 50)", [orgId, JSON.stringify({ q: "Business 1234" })]],
    ["businesses: state and industry", "select public.list_businesses($1, $2::jsonb, 50)", [orgId, JSON.stringify({ state: "VIC", industry_key: industries[0] })]],
    ["business detail", "select public.get_business_detail($1)", [someBusiness]],
    ["opportunities: first page", "select public.list_opportunities($1, '{}'::jsonb, 50)", [orgId]],
    ["control centre", "select public.get_control_centre_snapshot($1)", [orgId]],
    ["sales pipeline", "select public.get_sales_pipeline($1)", [orgId]],
    ["discovery coverage", "select public.get_discovery_coverage($1)", [orgId]],
    ["receivables", "select public.get_receivables($1)", [orgId]],
    ["executive summary", "select public.get_executive_summary($1)", [orgId]],
    ["funnel (90 days)", "select public.get_funnel($1, null, null, null)", [orgId]],
    ["cohorts (12 months)", "select public.get_cohorts($1, 'reply', 12)", [orgId]],
    ["durations: email to reply", "select public.get_durations($1, 'email_to_reply')", [orgId]],
    ["profitability (12 months)", "select public.get_profitability($1, 12)", [orgId]],
    ["unit economics (90 days)", "select public.get_unit_economics($1, 90)", [orgId]],
    ["forecast inputs", "select public.get_forecast_inputs($1, 1000)", [orgId]],
  ];
  const timings: Timing[] = [];
  for (const [name, sql, params] of reads) timings.push(await measure(name, o.runs, () => asOwner(sql, params)));

  // 4. Index use on the hot list queries.
  log("▸ checking plans");
  const plans: { query: string; plan: string }[] = [];
  const explain = async (query: string, sql: string, params: unknown[]) => {
    const r = await db.query<{ "QUERY PLAN": string }>(`explain ${sql}`, params);
    plans.push({ query, plan: r.rows.map((x) => x["QUERY PLAN"]).join("\n") });
  };
  await explain(
    "business list page",
    "select id from public.businesses where organisation_id = $1 and status = 'active' order by created_at desc, id desc limit 51",
    [orgId],
  );
  await explain(
    "business list by segment",
    "select id from public.businesses where organisation_id = $1 and status = 'active' and state = 'VIC' and industry_key = $2 limit 51",
    [orgId, industries[0]],
  );
  await explain(
    "duplicate check by phone",
    "select id from public.businesses where organisation_id = $1 and phone_e164 = '+61200001234'",
    [orgId],
  );
  await explain("activity feed", "select id from public.domain_events where organisation_id = $1 order by seq desc limit 50", [orgId]);

  // 5. Job engine throughput, in a separate organisation with only test handlers.
  log(`▸ running ${o.jobs.toLocaleString("en-AU")} jobs`);
  await registerTestHandlers(db);
  const jobsOrg = await createOrgWithOwner(db, "perf-jobs@simulation.example", "Performance jobs");
  await resumeAllControls(db, jobsOrg.orgId);
  const t2 = performance.now();
  for (let i = 0; i < o.jobs; i += 1) {
    await asService(db, (tx) =>
      tx.query("select public.enqueue_job($1, 'test.business_echo', '{\"mode\":\"ok\"}'::jsonb, $2)", [jobsOrg.orgId, `perf-${i}`]),
    );
  }
  const enqueueMs = ms(t2);
  const t3 = performance.now();
  let completed = 0;
  for (let round = 0; round < 1000; round += 1) {
    const summary = await runWorker({
      store: createPgliteJobStore(db),
      rpc: createPgliteRpc(db),
      registry: testRegistry,
      workerId: "perf",
      trigger: "dev",
      budgetMs: 45_000,
    });
    completed += summary.stats.jobsClaimed;
    if (summary.stats.jobsClaimed === 0 && summary.stats.eventsDispatched === 0) break;
  }
  const workMs = ms(t3);
  const succeeded = Number(
    (await db.query<{ n: string }>("select count(*) as n from public.background_jobs where organisation_id = $1 and status = 'succeeded'", [jobsOrg.orgId]))
      .rows[0]!.n,
  );

  // 6. Monte Carlo on the simulated organisation's measured inputs.
  log("▸ running Monte Carlo forecasts");
  const raw = (await asOwner("select public.get_forecast_inputs($1, 1000) as v", [orgId])).rows[0] as { v: unknown };
  const inputs = forecastInputsSchema.parse(raw.v);
  const monteCarlo: { iterations: number; ms: number }[] = [];
  for (const iterations of [1_000, 10_000, 50_000]) {
    const t = performance.now();
    runForecast(inputs, iterations, 20261211n);
    monteCarlo.push({ iterations, ms: round(ms(t)) });
  }

  const result = {
    measured_at: new Date().toISOString(),
    environment: { database: "PGlite (in-process WebAssembly Postgres)", node: process.version, cpus: cpus().length, cpu: cpus()[0]?.model ?? "unknown" },
    scale: {
      businesses: o.businesses + (sim.counts.businesses_active ?? 0),
      opportunities: o.businesses + (sim.counts.qualified ?? 0),
      events: sim.counts.events,
    },
    seeding: {
      businesses_per_second: Math.round(o.businesses / (seedBusinessesMs / 1000)),
      opportunities_per_second: Math.round(o.businesses / (seedOpportunitiesMs / 1000)),
    },
    reads: timings,
    plans,
    jobs: {
      enqueued: o.jobs,
      succeeded,
      claimed: completed,
      enqueue_per_second: Math.round(o.jobs / (enqueueMs / 1000)),
      processed_per_second: Math.round(succeeded / (workMs / 1000)),
    },
    monte_carlo: monteCarlo,
    total_seconds: round(ms(started) / 1000),
  };
  await db.close();

  log(`\nPerformance on ${result.environment.database}, ${result.environment.cpus} × ${result.environment.cpu}, Node ${process.version}`);
  log(`Scale: ${result.scale.businesses.toLocaleString("en-AU")} businesses, ${result.scale.opportunities.toLocaleString("en-AU")} opportunities\n`);
  log("Read paths (ms)                                   median     p95     max");
  for (const t of timings) log(`  ${t.name.padEnd(46)} ${String(t.median_ms).padStart(7)} ${String(t.p95_ms).padStart(7)} ${String(t.max_ms).padStart(7)}`);
  log("\nPlans");
  for (const p of plans) {
    const index = p.plan.match(/Index (?:Only )?Scan(?: Backward)? using (\S+)/)?.[1] ?? p.plan.match(/Bitmap Index Scan on (\S+)/)?.[1];
    log(`  ${p.query.padEnd(30)} ${index ? `index ${index}` : `NO INDEX: ${p.plan.split("\n")[0]}`}`);
  }
  log(`\nJobs: ${succeeded}/${o.jobs} succeeded; enqueue ${result.jobs.enqueue_per_second}/s, processed ${result.jobs.processed_per_second}/s`);
  log(`Monte Carlo: ${monteCarlo.map((m) => `${m.iterations.toLocaleString("en-AU")} iterations ${m.ms} ms`).join(", ")}`);
  log(`Seeding: ${result.seeding.businesses_per_second.toLocaleString("en-AU")} businesses/s, ${result.seeding.opportunities_per_second.toLocaleString("en-AU")} opportunities/s`);
  log(`Total ${result.total_seconds} s`);
  if (o.json) writeFileSync(o.json, `${JSON.stringify(result, null, 2)}\n`);
  if (succeeded !== o.jobs) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
