/**
 * Read-model contract for the Phase 3 pages (review intelligence,
 * opportunities, leads, scoring models, probability estimates): runs the
 * exact column lists and RPCs from src/lib/data/queries.ts as the signed-in
 * owner, after a real simulated analysis, and parses them with the UI's
 * schemas.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  businessReviewIntelligenceSchema,
  decodeOpportunityCursor,
  encodeOpportunityCursor,
  opportunityDetailSchema,
  opportunityListSchema,
  SCORING_MODEL_COLUMNS,
  scoringModelRowSchema,
} from "@/lib/data/queries";
import { scoringConfigSchema } from "@/lib/intelligence/scoring";
import { drainJobs } from "./discovery-helpers";
import { asUser, createOrgWithOwner, createTestDatabase, resumeAllControls, type Db } from "./harness";
import { analyseBulk, seedBusinesses } from "./intelligence-helpers";

let db: Db;
let owner: { userId: string; orgId: string };

const wire = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;

async function selectAsOwner(columns: string, table: string, where = "organisation_id = $1", params?: unknown[]) {
  return asUser(db, owner.userId, async (tx) => {
    const r = await tx.query<{ rows: unknown[] | null }>(
      `select jsonb_agg(to_jsonb(x)) as rows from (select ${columns} from public.${table} where ${where}) x`,
      params ?? [owner.orgId],
    );
    return (wire(r.rows[0]?.rows) as unknown[] | null) ?? [];
  });
}

async function rpcAsOwner(sql: string, params: unknown[]): Promise<unknown> {
  return asUser(db, owner.userId, async (tx) => wire((await tx.query<{ value: unknown }>(sql, params)).rows[0]?.value));
}

beforeAll(async () => {
  db = await createTestDatabase();
  owner = await createOrgWithOwner(db);
  await resumeAllControls(db, owner.orgId);
  await seedBusinesses(db, owner.userId, owner.orgId);
  await analyseBulk(db, owner.userId, owner.orgId, 200);
  // One verified case and a qualified lead with a note.
  await asUser(db, owner.userId, async (tx) => {
    const a = await tx.query<{ id: string; opportunity_id: string }>(
      `select a.id, o.id as opportunity_id from public.review_assessments a
       join public.opportunities o on o.business_id = a.business_id
       where a.eligibility = 'potentially_eligible' order by a.id limit 1`,
    );
    await tx.query("select public.verify_review_assessment($1, 'confirm', null, 'Checked.')", [a.rows[0]!.id]);
    await tx.query("select public.qualify_opportunity($1, 'Confirmed case')", [a.rows[0]!.opportunity_id]);
    await tx.query(
      "select public.update_lead($1, '{\"next_action\":\"Call the owner\",\"next_action_due_at\":\"2026-12-15T09:00:00Z\"}'::jsonb)",
      [a.rows[0]!.opportunity_id],
    );
    await tx.query("select public.add_opportunity_note($1, 'Left a voicemail.')", [a.rows[0]!.opportunity_id]);
  });
  await drainJobs(db);
}, 120_000);

afterAll(async () => {
  await db.close();
});

describe("Phase 3 read models parse real database output", () => {
  it("business review intelligence with indicators, retrievals and assessed reviews", async () => {
    const business = await db.query<{ business_id: string }>(
      "select business_id from public.business_review_indicators where flagged_count + confirmed_count > 0 limit 1",
    );
    const detail = businessReviewIntelligenceSchema.parse(
      await rpcAsOwner("select public.get_business_review_intelligence($1) as value", [business.rows[0]!.business_id]),
    );
    expect(detail.indicators?.dataset).toMatch(/complete|sample/);
    expect(detail.retrievals.length).toBeGreaterThan(0);
    expect(detail.reviews.length).toBeGreaterThan(0);
    expect(detail.reviews.every((r) => r.assessment !== null)).toBe(true);
  });

  it("opportunity and lead lists, cursors and detail", async () => {
    const list = opportunityListSchema.parse(
      await rpcAsOwner("select public.list_opportunities($1, '{}'::jsonb, 3) as value", [owner.orgId]),
    );
    expect(list.rows.length).toBeGreaterThan(0);
    if (list.next_cursor) {
      expect(decodeOpportunityCursor(encodeOpportunityCursor(list.next_cursor))).toEqual(list.next_cursor);
    }
    expect(decodeOpportunityCursor("12|not-a-uuid")).toBeUndefined();
    const leads = opportunityListSchema.parse(
      await rpcAsOwner("select public.list_opportunities($1, '{\"view\":\"leads\",\"sort\":\"due\"}'::jsonb, 50) as value", [
        owner.orgId,
      ]),
    );
    expect(leads.rows).toHaveLength(1);
    expect(leads.rows[0]).toMatchObject({ status: "qualified", next_action: "Call the owner" });
    const detail = opportunityDetailSchema.parse(
      await rpcAsOwner("select public.get_opportunity_detail($1) as value", [leads.rows[0]!.id]),
    );
    expect(detail.notes.map((n) => n.body)).toEqual(["Left a voicemail."]);
    expect(detail.scores.length).toBeGreaterThan(0);
    expect(detail.cases.some((c) => c.verification_status === "confirmed")).toBe(true);
    expect(detail.model?.status).toBe("active");
  });

  it("scoring models", async () => {
    const models = z.array(scoringModelRowSchema).parse(await selectAsOwner(SCORING_MODEL_COLUMNS, "scoring_model_versions"));
    expect(models).toHaveLength(1);
    expect(scoringConfigSchema.safeParse(models[0]!.config).success).toBe(true);
  });
});
