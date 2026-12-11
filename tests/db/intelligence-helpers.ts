import { createCampaign, drainJobs, setMockSettings, startRun, userQuery } from "./discovery-helpers";
import { asService, type Db } from "./harness";

export interface SeededBusiness {
  id: string;
  review_count: number;
  rating: number | null;
}

/**
 * Discovers one page of synthetic NSW plumbers with the mock provider and
 * returns the active businesses with their listing's reported review count.
 * Reviews are never missing, so counts are exact.
 */
export async function seedBusinesses(db: Db, ownerId: string, orgId: string): Promise<SeededBusiness[]> {
  await setMockSettings(db, orgId, { missing_review_rate: 0 });
  const campaignId = await createCampaign(db, ownerId, orgId, { max_pages_per_segment: 1, page_size: 30 });
  await startRun(db, ownerId, campaignId);
  await drainJobs(db);
  const r = await db.query<{ id: string; review_count: number | null; rating: string | null }>(
    `select b.id, s.review_count, s.rating
     from public.businesses b
     join public.external_business_snapshots s on s.business_id = b.id
     where b.organisation_id = $1 and b.status = 'active'
       and exists (select 1 from public.business_identifiers i where i.business_id = b.id and i.kind = 'provider_id')
     order by b.created_at, b.id`,
    [orgId],
  );
  return r.rows.map((x) => ({ id: x.id, review_count: x.review_count ?? 0, rating: x.rating === null ? null : Number(x.rating) }));
}

export async function requestAnalysis(
  db: Db,
  userId: string,
  businessId: string,
  ignoreFreshness = false,
): Promise<{ outcome: string; retrieval_id?: string; message?: string }> {
  const rows = await userQuery(db, userId)<{ r: { outcome: string; retrieval_id?: string; message?: string } }>(
    "select public.request_review_analysis($1, null, $2) as r",
    [businessId, ignoreFreshness],
  );
  return rows[0]!.r;
}

export async function analyseBulk(db: Db, userId: string, orgId: string, limit = 50, filters: Record<string, unknown> = {}) {
  const rows = await userQuery(db, userId)<{ r: Record<string, number> }>(
    "select public.request_review_analysis_bulk($1, $2::jsonb, $3) as r",
    [orgId, JSON.stringify(filters), limit],
  );
  await drainJobs(db);
  return rows[0]!.r;
}

export const count = async (db: Db, sql: string, params: unknown[] = []) =>
  Number((await db.query<{ n: string | number }>(sql, params)).rows[0]!.n);

/** Queues a job for a handler and claims it, returning the lease a worker would hold. */
export async function leasedJob(
  db: Db,
  orgId: string,
  handlerKey: string,
  payload: Record<string, unknown> = {},
  queue = "jobs_default",
): Promise<{ jobId: string; lease: string }> {
  const jobId = (
    await db.query<{ id: string }>(
      "select private.create_job($1, $2, $3::jsonb, 'manual-test:' || gen_random_uuid()::text, gen_random_uuid()) as id",
      [orgId, handlerKey, JSON.stringify(payload)],
    )
  ).rows[0]!.id;
  const claimed = await asService(db, (tx) =>
    tx.query<{ job_id: string; lease_token: string }>("select job_id, lease_token from public.claim_jobs($1, 100, 'test')", [queue]),
  );
  const mine = claimed.rows.find((x) => x.job_id === jobId);
  if (!mine) throw new Error(`Job ${jobId} was not claimed.`);
  return { jobId, lease: mine.lease_token };
}
