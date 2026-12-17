/**
 * Read-model contract for the outreach programme (docs/OUTREACH_PROGRAMME.md): the RPCs and
 * selects the programme pages use, run as the signed-in owner after a JSON round trip (as
 * PostgREST returns them), parsed with the UI's Zod schemas from src/lib/data/queries.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  EMAIL_CAMPAIGN_COLUMNS,
  emailCampaignRowSchema,
  exclusionRuleRowSchema,
  LEGACY_EMAIL_CAMPAIGN_COLUMNS,
  outreachProgrammeSchema,
  programmePreviewSchema,
} from "@/lib/data/queries";
import { asUser } from "./harness";
import { drainJobs } from "./discovery-helpers";
import { createProgramme, createWorld, insertBusinesses, insertSentMessages, plainBusinesses, schedule, type World } from "./outreach-helpers";

process.env.UNSUBSCRIBE_TOKEN_SECRET = "read-model-unsubscribe-secret-0123456789abcdef";
process.env.APP_BASE_URL = "https://crm.example";

let w: World;
let programme: string;
const wire = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;
const rpc = (sql: string, params: unknown[]) =>
  asUser(w.db, w.ownerId, async (tx) => wire((await tx.query<{ v: unknown }>(sql, params)).rows[0]?.v));

beforeAll(async () => {
  w = await createWorld({ simulation: { open_rate: 0.5, click_rate: 0.2 } });
  await insertBusinesses(w.db, w.orgId, [
    ...plainBusinesses(6, "Read"),
    { name: "Read Solicitors", emails: ["law@read.example"] },
    { name: "Read No Mail", emails: [] },
  ]);
  programme = await createProgramme(w);
  await w.db.query("update public.email_campaigns set ramp_level = 15 where id = $1", [programme]);
  await schedule(w.db, new Date().toISOString());
  await drainJobs(w.db);
  await insertSentMessages(w.db, w, programme, { sentAt: new Date(Date.now() - 86_400_000).toISOString(), count: 3, status: "bounced" });
  await w.db.query("select private.outreach_refresh_rule_counts($1)", [w.orgId]);
});

afterAll(async () => {
  await w.db.close();
});

describe("outreach programme read models parse real database output", () => {
  it("get_outreach_programme", async () => {
    const p = outreachProgrammeSchema.parse(await rpc("select public.get_outreach_programme($1) as v", [programme]));
    expect(p.cycle.current).toBe(1);
    expect(p.queue.total).toBe(8);
    expect(p.queue.by_reason.map((r) => r.reason).sort()).toEqual(["excluded:law_firm", "no_email"]);
    expect(p.ramp.log.length).toBe(1);
    expect(p.ramp.levels.length).toBe(15);
    expect(p.funnel.by_cycle[0]?.sent).toBeGreaterThan(0);
    expect(p.health.hard_bounced).toBe(3);
  });

  it("list_outreach_exclusion_rules", async () => {
    const rules = z.array(exclusionRuleRowSchema).parse(await rpc("select public.list_outreach_exclusion_rules($1) as v", [w.orgId]));
    expect(rules.find((r) => r.kind === "name_keyword" && r.value === "solicitors")?.match_count).toBe(1);
  });

  it("preview_outreach_programme", async () => {
    const preview = programmePreviewSchema.parse(
      await rpc("select public.preview_outreach_programme($1, $2::jsonb, 2000, $3) as v", [w.orgId, JSON.stringify({ states: ["NSW"] }), w.identityId]),
    );
    expect(preview.audience).toBe(8);
  });

  it("campaign rows with and without the programme columns", async () => {
    for (const columns of [EMAIL_CAMPAIGN_COLUMNS, LEGACY_EMAIL_CAMPAIGN_COLUMNS]) {
      const rows = await asUser(w.db, w.ownerId, async (tx) =>
        wire((await tx.query<{ rows: unknown }>(`select jsonb_agg(to_jsonb(x)) as rows from (select ${columns} from public.email_campaigns) x`)).rows[0]?.rows),
      );
      const parsed = z.array(emailCampaignRowSchema).parse(rows);
      // Without the new columns (a database before the migration) every campaign reads as a sequence.
      expect(parsed[0]?.kind).toBe(columns === EMAIL_CAMPAIGN_COLUMNS ? "programme" : "sequence");
    }
  });
});
