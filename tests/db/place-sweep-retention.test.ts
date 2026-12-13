/**
 * Retention of Places Aggregate results (migration 20261212001000): a
 * low-rated flag is kept for the find_rated_places licence's full retention
 * period, as the owner's legal review allows, while a market count is still
 * kept at most 30 days whatever the licence says.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drainJobs } from "./discovery-helpers";
import { asUser, createOrgWithOwner, createTestDatabase, resumeAllControls, type Db } from "./harness";

const DAY_MS = 86_400_000;

let db: Db;
let orgId: string;
let userId: string;
let mockId: string;

const daysAhead = (iso: string) => (new Date(iso).getTime() - Date.now()) / DAY_MS;

beforeAll(async () => {
  db = await createTestDatabase();
  ({ orgId, userId } = await createOrgWithOwner(db, "retention-owner@example.com", "Retention"));
  await resumeAllControls(db, orgId);
  const mock = await db.query<{ id: string }>(
    "select id from public.provider_configs where organisation_id = $1 and key = 'mock'",
    [orgId],
  );
  mockId = mock.rows[0]!.id;
  // A licence far longer than Google's 30 days for counts.
  await db.query(
    `update public.provider_capabilities set retention_days = 3650
     where provider_config_id = $1 and capability in ('find_rated_places', 'count_places')`,
    [mockId],
  );
}, 120_000);

afterAll(async () => {
  await db.close();
});

describe("Places Aggregate retention", () => {
  it("keeps low-rated flags for the licence's full retention period", async () => {
    await asUser(db, userId, (tx) =>
      tx.query("select public.start_place_sweep($1, $2, 'rated', 'perth', array['dental'], 3.9, 1000000)", [orgId, mockId]),
    );
    await drainJobs(db, { maxRounds: 60 });

    const run = await db.query<{ status: string; places_flagged: number }>(
      "select status, places_flagged from public.place_sweep_runs where organisation_id = $1",
      [orgId],
    );
    expect(run.rows[0]?.status).toBe("completed");
    expect(run.rows[0]!.places_flagged).toBeGreaterThan(0);

    const flags = await db.query<{ retain_until: string }>(
      "select retain_until::text from public.place_rating_flags where organisation_id = $1",
      [orgId],
    );
    expect(flags.rows.length).toBeGreaterThan(0);
    for (const f of flags.rows) {
      expect(daysAhead(f.retain_until)).toBeGreaterThan(3649);
      expect(daysAhead(f.retain_until)).toBeLessThanOrEqual(3650.01);
    }
  }, 120_000);

  it("still keeps market counts at most 30 days", async () => {
    await asUser(db, userId, (tx) =>
      tx.query("select public.start_market_map_run($1, $2, array['perth'], array['dental'], 1000000, false)", [orgId, mockId]),
    );
    await drainJobs(db);

    const counts = await db.query<{ retain_until: string }>(
      "select retain_until::text from public.market_counts where organisation_id = $1",
      [orgId],
    );
    expect(counts.rows.length).toBeGreaterThan(0);
    for (const c of counts.rows) {
      expect(daysAhead(c.retain_until)).toBeLessThanOrEqual(30.01);
    }
  }, 120_000);
});
