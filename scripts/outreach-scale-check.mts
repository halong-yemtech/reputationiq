/**
 * Outreach programme scale check (not part of CI): loads synthetic businesses into PGlite with
 * every migration applied, then times the programme's set-based paths at that size.
 *
 *   pnpm tsx scripts/outreach-scale-check.mts            # 440,000 businesses
 *   pnpm tsx scripts/outreach-scale-check.mts 100000
 *
 * PGlite runs Postgres in WebAssembly on one thread, so hosted Postgres is usually several
 * times faster; the point is the shape (one INSERT ... SELECT, index-driven taking), not the
 * absolute numbers. Nothing here sends email or touches a network.
 */
import { performance } from "node:perf_hooks";
import { asUser } from "../tests/db/harness";
import { createProgramme, createWorld } from "../tests/db/outreach-helpers";

const COUNT = Number(process.argv[2] ?? 440_000);
const timings: { step: string; ms: number; detail: string }[] = [];

async function time<T>(step: string, fn: () => Promise<T>, detail: (r: T) => string = () => ""): Promise<T> {
  const t0 = performance.now();
  const r = await fn();
  const ms = performance.now() - t0;
  timings.push({ step, ms, detail: detail(r) });
  console.log(`${step.padEnd(52)} ${(ms / 1000).toFixed(2).padStart(8)} s  ${detail(r)}`);
  return r;
}

const w = await time("build database (all migrations) and organisation", () => createWorld());
const { db, orgId } = w;

const STATES = ["NSW", "VIC", "QLD", "WA", "SA", "TAS", "ACT", "NT"];
const INDUSTRIES = ["plumbing", "electrical", "cafes", "restaurants", "dental", "beauty", "automotive", "building", "legal", "retail"];

await time(
  `insert ${COUNT.toLocaleString("en-AU")} businesses`,
  async () => {
    const batch = 50_000;
    for (let start = 1; start <= COUNT; start += batch) {
      const end = Math.min(COUNT, start + batch - 1);
      await db.query(
        `insert into public.businesses (organisation_id, display_name, normalised_name, state, industry_key, website_domain, source)
         select $1,
                case when g % 997 = 0 then 'Telstra Store ' || g when g % 499 = 0 then 'Smith Solicitors ' || g else 'Scale Business ' || g end,
                case when g % 997 = 0 then 'telstra store ' || g when g % 499 = 0 then 'smith solicitors ' || g else 'scale business ' || g end,
                ($3::text[])[1 + g % 8], ($4::text[])[1 + (g / 8) % 10],
                case when g % 211 = 0 then 'franchise' || (g % 7) || '.com.au' when g % 3 = 0 then 'b' || g || '.com.au' end,
                'import'
         from generate_series($2::int, $5::int) g`,
        [orgId, start, STATES, INDUSTRIES, end],
      );
    }
  },
  () => "",
);
await time(
  "insert email contacts for 60 % of them",
  () =>
    db.query(
      `insert into public.business_contacts (organisation_id, business_id, kind, value, source)
       select $1, b.id, 'email', 'info' || row_number() over () || '@scale' || (row_number() over () % 50) || '.example', 'staff_entry'
       from public.businesses b where b.organisation_id = $1 and abs(hashtext(b.id::text)) % 10 < 6`,
      [orgId],
    ),
  (r) => `${r.affectedRows ?? 0} contacts`,
);
await db.query(
  `insert into public.suppression_entries (organisation_id, kind, value, reason)
   select $1, 'address', c.value, 'unsubscribe' from public.business_contacts c where c.organisation_id = $1 limit 2000`,
  [orgId],
);
await db.query("analyze");

const programme = await createProgramme(w, { window: { start: 0, end: 24, days: [1, 2, 3, 4, 5, 6, 7], skipHolidays: false } });
await db.query("update public.email_campaigns set ramp_level = 15 where id = $1", [programme]);
const startAt = "2027-02-02T10:00:00+11:00";

await time(
  "preview (planner) over the whole list",
  () => asUser(db, w.ownerId, (tx) => tx.query<{ v: { audience: number; eligible: number } }>(
    "select public.preview_outreach_programme($1, '{}'::jsonb, 2000, $2) as v", [orgId, w.identityId])),
  (r) => `audience ${r.rows[0]!.v.audience}, eligible ${r.rows[0]!.v.eligible}`,
);
await time(
  "fill the cycle queue (outreach_start_cycle)",
  () => db.query<{ r: { queued: number } }>("select private.outreach_start_cycle($1, $2::timestamptz) as r", [programme, startAt]),
  (r) => `${r.rows[0]!.r.queued} rows`,
);
await db.query("analyze public.outreach_queue");
const runs: number[] = [];
for (let minute = 0; minute < 10; minute += 1) {
  const at = `2027-02-02T10:${String(minute).padStart(2, "0")}:00+11:00`;
  const t0 = performance.now();
  await db.query("select private.schedule_email_work($1::timestamptz)", [at]);
  runs.push(performance.now() - t0);
}
timings.push({ step: "scheduler run (take a batch), mean of 10", ms: runs.reduce((a, b) => a + b, 0) / runs.length, detail: `max ${Math.max(...runs).toFixed(0)} ms` });
console.log(`${"scheduler run (take a batch), mean of 10".padEnd(52)} ${(runs.reduce((a, b) => a + b, 0) / runs.length / 1000).toFixed(2).padStart(8)} s  max ${(Math.max(...runs) / 1000).toFixed(2)} s`);
await time(
  "one more scheduler run at minute 59 (whole hourly batch)",
  () => db.query<{ r: { enrolled: number } }>("select private.schedule_email_work($1::timestamptz) as r", ["2027-02-02T10:59:00+11:00"]),
  (r) => `${r.rows[0]!.r.enrolled} enrolled`,
);
await time(
  "daily append (outreach_append) over the whole list",
  () => db.query<{ r: { added: number } }>("select private.outreach_append($1, $2::timestamptz) as r", [programme, "2027-02-03T08:00:00+11:00"]),
  (r) => JSON.stringify(r.rows[0]!.r),
);
await time(
  "exclusion match counts (outreach_refresh_rule_counts)",
  () => db.query("select private.outreach_refresh_rule_counts($1)", [orgId]),
);
await time(
  "programme page (get_outreach_programme)",
  () => asUser(db, w.ownerId, (tx) => tx.query("select public.get_outreach_programme($1) as v", [programme])),
);
const sample = await db.query<{ business_id: string }>(
  "select business_id from public.outreach_queue where campaign_id = $1 and status = 'pending' limit 50",
  [programme],
);
await time(
  "full re-check of 50 businesses (take/gate path)",
  async () => {
    for (const r of sample.rows) await db.query("select private.outreach_check_business($1, $2)", [programme, r.business_id]);
  },
  () => "per business: see total / 50",
);
const counts = await db.query<{ status: string; skip_reason: string | null; n: number }>(
  "select status, skip_reason, count(*)::int as n from public.outreach_queue where campaign_id = $1 group by 1, 2 order by 3 desc",
  [programme],
);
console.log("\nqueue:", counts.rows.map((r) => `${r.skip_reason ?? r.status} ${r.n}`).join(", "));
console.log("\nsummary (ms):");
console.table(timings.map((t) => ({ step: t.step, ms: Math.round(t.ms), detail: t.detail })));
await db.close();
