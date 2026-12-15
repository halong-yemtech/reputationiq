/**
 * Contacts, marketing consent, eligibility and suppression (Phase 4) on
 * PGlite: the fail-closed eligibility decision every commercial send uses,
 * consent evidence and second-person verification, the owner-only consent
 * policy, suppression and its removal, provider contacts under licence, and
 * merges.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { drainJobs, userQuery } from "./discovery-helpers";
import {
  addMember,
  createOrgWithOwner,
  createTestDatabase,
  createUser,
  expectSqlState,
  resumeAllControls,
  type Db,
} from "./harness";
import { count, seedBusinesses, type SeededBusiness } from "./intelligence-helpers";

let db: Db;
let ownerId: string;
let orgId: string;
let adminId: string;
let salesId: string;
let businesses: SeededBusiness[];
let q: ReturnType<typeof userQuery>;

const EVIDENCE = { kind: "form_submission", reference: "Enquiry form #4411", captured_at: "2026-12-01T00:00:00Z" };

beforeEach(async () => {
  db = await createTestDatabase();
  ({ userId: ownerId, orgId } = await createOrgWithOwner(db));
  await resumeAllControls(db, orgId);
  adminId = await createUser(db, "admin@example.com");
  await addMember(db, orgId, adminId, "admin");
  salesId = await createUser(db, "sales@example.com");
  await addMember(db, orgId, salesId, "sales");
  q = userQuery(db, ownerId);
  businesses = await seedBusinesses(db, ownerId, orgId);
});

afterEach(async () => {
  await db.close();
});

async function addContact(value: string, as = ownerId, businessId = businesses[0]!.id): Promise<string> {
  const r = await userQuery(db, as)<{ id: string }>("select public.add_business_contact($1, $2::jsonb) as id", [
    businessId,
    JSON.stringify({ kind: "email", value, display_name: "Pat Owner", source_detail: "Business card at the trade show" }),
  ]);
  return r[0]!.id;
}

async function eligibility(contactId: string) {
  const r = await db.query<{ e: { status: string; basis: string | null; reasons: string[] } }>(
    "select private.marketing_eligibility($1) as e",
    [contactId],
  );
  return r.rows[0]!.e;
}

const consent = (contactId: string, basis: string, evidence: Record<string, unknown>, as = ownerId) =>
  userQuery(db, as)<{ id: string }>("select public.record_marketing_consent($1, $2, $3::jsonb) as id", [
    contactId,
    basis,
    JSON.stringify(evidence),
  ]).then((r) => r[0]!.id);

describe("eligibility", () => {
  it("is ineligible without consent, eligible with express consent and evidence, and ineligible again once withdrawn", async () => {
    const c = await addContact("  Pat@Example.COM ");
    expect((await db.query("select value, source from public.business_contacts where id = $1", [c])).rows[0]).toEqual({
      value: "pat@example.com",
      source: "staff_entry",
    });
    expect(await eligibility(c)).toMatchObject({ status: "ineligible", reasons: [expect.stringMatching(/not consent/)] });

    const id = await consent(c, "express", EVIDENCE);
    expect(await eligibility(c)).toMatchObject({ status: "eligible", basis: "express" });

    await expectSqlState(q("select public.withdraw_marketing_consent($1, 'no')", [id]), "22023");
    await q("select public.withdraw_marketing_consent($1, 'Asked us to stop')", [id]);
    expect((await eligibility(c)).status).toBe("ineligible");
    await expectSqlState(q("select public.withdraw_marketing_consent($1, 'Again please')", [id]), "23514");

    // An explicit "no consent" record is ineligible even with later evidence fields absent.
    await consent(c, "express", EVIDENCE);
    await consent(c, "none", {});
    expect((await eligibility(c)).status).toBe("ineligible");
    expect(await count(db, "select count(*) as n from public.domain_events where event_type = 'contact.changed'")).toBe(4);
  });

  it("validates contacts and consent evidence, with permissions", async () => {
    const analyst = await createUser(db, "analyst@example.com");
    await addMember(db, orgId, analyst, "analyst");
    const viewer = await createUser(db, "viewer@example.com");
    await addMember(db, orgId, viewer, "viewer");

    await expectSqlState(addContact("not-an-address"), "22023");
    const c = await addContact("pat@example.com", salesId);
    await expectSqlState(addContact("PAT@example.com"), "23505");
    await expectSqlState(addContact("other@example.com", analyst), "42501");
    await expectSqlState(userQuery(db, viewer)("select public.list_business_contacts($1)", [businesses[0]!.id]), "42501");
    expect(await userQuery(db, viewer)("select id from public.business_contacts")).toEqual([]);
    await expectSqlState(
      q("select public.add_business_contact($1, $2::jsonb)", [
        businesses[0]!.id,
        JSON.stringify({ kind: "email", value: "x@example.com", source: "provider", source_detail: "Pretend provider" }),
      ]),
      "22023",
    );

    await expectSqlState(consent(c, "express", { kind: "form_submission", captured_at: "2026-12-01T00:00:00Z" }), "22023");
    await expectSqlState(consent(c, "express", { ...EVIDENCE, captured_at: "2099-01-01T00:00:00Z" }), "22023");
    await expectSqlState(consent(c, "express", { ...EVIDENCE, kind: "website_listing" }), "22023");
    await expectSqlState(consent(c, "express", { ...EVIDENCE, extra: 1 }), "22023");
    await expectSqlState(consent(c, "assumed", EVIDENCE), "22023");

    const listed = await q<{ r: { value: string; eligibility: { status: string } }[] }>(
      "select public.list_business_contacts($1) as r",
      [businesses[0]!.id],
    );
    expect(listed[0]!.r.map((x) => [x.value, x.eligibility.status])).toEqual([["pat@example.com", "ineligible"]]);
  });

  it("needs a second person to verify inferred consent from an existing relationship", async () => {
    const c = await addContact("pat@example.com");
    const id = await consent(c, "inferred_existing_relationship", {
      kind: "existing_relationship",
      reference: "Customer since 2024, invoice INV-0042",
      captured_at: "2026-11-01T00:00:00Z",
    });
    expect((await eligibility(c)).status).toBe("needs_review");
    await expectSqlState(q("select public.verify_marketing_consent($1, 'Checked the invoice record.')", [id]), "23514");
    await expectSqlState(userQuery(db, salesId)("select public.verify_marketing_consent($1, 'Checked the invoice record.')", [id]), "42501");
    await expectSqlState(userQuery(db, adminId)("select public.verify_marketing_consent($1, 'ok')", [id]), "22023");
    await userQuery(db, adminId)("select public.verify_marketing_consent($1, 'Checked the invoice record.')", [id]);
    expect((await eligibility(c)).status).toBe("eligible");
    await expectSqlState(userQuery(db, adminId)("select public.verify_marketing_consent($1, 'Checked it again.')", [id]), "23514");
    // Records keep what was recorded.
    await expectSqlState(db.query("update public.marketing_consents set basis = 'express' where id = $1", [id]), "42501");
  });

  it("keeps inferred consent from conspicuous publication off until the owner approves a policy", async () => {
    const c = await addContact("pat@example.com");
    const publication = {
      kind: "publication",
      reference: "Contact page",
      url: "https://pat.example/contact",
      captured_at: "2026-12-01T00:00:00Z",
      no_opt_out_statement: true,
      relevant_to_role: true,
    };
    await expectSqlState(consent(c, "inferred_conspicuous_publication", { ...publication, relevant_to_role: false }), "22023");
    const id = await consent(c, "inferred_conspicuous_publication", publication);
    expect(await eligibility(c)).toMatchObject({ status: "ineligible", reasons: [expect.stringMatching(/legal review/)] });

    await expectSqlState(
      userQuery(db, adminId)("select public.set_outreach_policy($1, true, 'Advice ref L-77', 'Approved by our lawyers')", [orgId]),
      "42501",
    );
    await expectSqlState(q("select public.set_outreach_policy($1, true, null, 'Approved by our lawyers')", [orgId]), "22023");
    await q("select public.set_outreach_policy($1, true, 'Advice ref L-77', 'Approved by our lawyers')", [orgId]);
    expect((await eligibility(c)).status).toBe("needs_review");
    await userQuery(db, adminId)("select public.verify_marketing_consent($1, 'Viewed the page, no opt-out statement.')", [id]);
    expect((await eligibility(c)).status).toBe("eligible");

    await q("select public.set_outreach_policy($1, false, null, 'Policy withdrawn for review')", [orgId]);
    expect((await eligibility(c)).status).toBe("ineligible");
    expect(await count(db, "select count(*) as n from public.audit_logs where action = 'compliance.policy_changed'")).toBe(2);
  });
});

describe("suppression", () => {
  it("suppresses addresses and domains, and lifts a recipient's request only with new express consent", async () => {
    const c = await addContact("pat@example.com");
    const c2 = await addContact("sam@example.com");
    await consent(c, "express", EVIDENCE);
    await consent(c2, "express", EVIDENCE);

    const staff = (await userQuery(db, salesId)<{ id: string }>(
      "select public.add_suppression_entry($1, 'domain', 'Example.com', 'staff', 'Whole company asked us not to call') as id",
      [orgId],
    ))[0]!.id;
    expect((await eligibility(c)).status).toBe("suppressed");
    expect((await eligibility(c2)).status).toBe("suppressed");
    // Adding the same suppression again returns the active entry.
    expect(
      (await q<{ id: string }>("select public.add_suppression_entry($1, 'domain', 'example.com', 'staff', null) as id", [orgId]))[0]!.id,
    ).toBe(staff);
    await expectSqlState(
      userQuery(db, salesId)("select public.remove_suppression_entry($1, 'Spoke to them again today')", [staff]),
      "42501",
    );
    await userQuery(db, adminId)("select public.remove_suppression_entry($1, 'Entered on the wrong company')", [staff]);
    expect((await eligibility(c)).status).toBe("eligible");

    // A recipient's own request needs new express consent recorded afterwards.
    const unsub = (await db.query<{ id: string }>(
      "select private.add_suppression($1, 'address', 'pat@example.com', 'unsubscribe', $2, null, null, null, false) as id",
      [orgId, c],
    )).rows[0]!.id;
    expect((await eligibility(c)).status).toBe("suppressed");
    expect((await eligibility(c2)).status).toBe("eligible");
    await expectSqlState(q("select public.remove_suppression_entry($1, 'They phoned to opt back in')", [unsub]), "23514");
    const fresh = await consent(c, "express", { ...EVIDENCE, kind: "recorded_call", reference: "Call 2026-12-11 10:02" });
    await q("select public.remove_suppression_entry($1, 'They phoned to opt back in', $2)", [unsub, fresh]);
    expect((await eligibility(c)).status).toBe("eligible");

    await expectSqlState(db.query("update public.suppression_entries set reason = 'staff' where id = $1", [unsub]), "42501");
    const listed = await q<{ r: unknown[] }>("select public.list_suppression_entries($1, '{\"status\":\"all\"}'::jsonb, 50) as r", [orgId]);
    expect(listed[0]!.r).toHaveLength(2);
    expect(
      await count(db, "select count(*) as n from public.domain_events where event_type = 'contact.suppressed'"),
    ).toBe(4);
  });

  it("never lets a harvested address through, and only compliance can clear the flag", async () => {
    const c = await addContact("pat@example.com");
    await consent(c, "express", EVIDENCE);
    await userQuery(db, salesId)("select public.update_business_contact($1, '{\"is_harvested\": true}'::jsonb)", [c]);
    expect((await eligibility(c)).status).toBe("ineligible");
    await expectSqlState(
      userQuery(db, salesId)("select public.update_business_contact($1, '{\"is_harvested\": false}'::jsonb)", [c]),
      "42501",
    );
    await expectSqlState(q("select public.update_business_contact($1, '{\"status\": \"invalid\"}'::jsonb)", [c]), "22023");
    await userQuery(db, adminId)("select public.update_business_contact($1, '{\"is_harvested\": false}'::jsonb)", [c]);
    expect((await eligibility(c)).status).toBe("eligible");
  });
});

describe("provider contacts", () => {
  it("fetches published contacts under the licence, never as consent, and skips fresh data", async () => {
    // Discovery inserts the seeded businesses in one transaction, so their order
    // is random; the mock publishes an email only for a listing with a website.
    const b = (await db.query<{ id: string }>(
      "select id from public.businesses where id = any($1::uuid[]) and website_domain is not null order by id limit 1",
      [businesses.map((x) => x.id)],
    )).rows[0]!;
    await q("select public.request_contact_fetch($1)", [b.id]);
    await drainJobs(db);
    const rows = await db.query<{ id: string; kind: string; value: string; source: string; permitted_uses: string[]; is_synthetic: boolean }>(
      "select id, kind, value, source, permitted_uses, is_synthetic from public.business_contacts where business_id = $1 order by kind",
      [b.id],
    );
    expect(rows.rows.length).toBeGreaterThan(0);
    const email = rows.rows.find((r) => r.kind === "email");
    expect(email).toMatchObject({ source: "provider", is_synthetic: true });
    expect(email!.value).toMatch(/@.+\.example$/);
    expect(email!.permitted_uses).not.toContain("outreach");
    expect(await count(db, "select count(*) as n from public.marketing_consents")).toBe(0);

    // Even with express consent, the licence must permit outreach.
    await consent(email!.id, "express", EVIDENCE);
    expect(await eligibility(email!.id)).toMatchObject({ status: "ineligible", reasons: [expect.stringMatching(/licence/)] });

    // Fresh data is not fetched (or paid for) again.
    await q("select public.request_contact_fetch($1, 'mock')", [b.id]);
    await drainJobs(db);
    const outcomes = await db.query<{ m: { outcome: string } }>(
      "select metadata as m from public.domain_events where event_type = 'business.contacts_fetched' order by seq",
    );
    expect(outcomes.rows.map((r) => r.m.outcome)).toEqual(["fetched"]);
    expect(
      await count(db, "select count(*) as n from public.provider_requests where capability = 'get_business_contacts'"),
    ).toBe(1);
  });

  it("stores nothing when the licence does not allow storage", async () => {
    await db.query(
      `update public.provider_capabilities set may_store = false, retention_days = null
       where capability = 'get_business_contacts'
         and provider_config_id = (select id from public.provider_configs where organisation_id = $1 and key = 'mock')`,
      [orgId],
    );
    await q("select public.request_contact_fetch($1)", [businesses[1]!.id]);
    await drainJobs(db);
    expect(await count(db, "select count(*) as n from public.business_contacts")).toBe(0);
    const outcome = await db.query<{ m: { outcome: string } }>(
      "select metadata as m from public.domain_events where event_type = 'business.contacts_fetched'",
    );
    expect(outcome.rows[0]!.m.outcome).toBe("not_stored");
  });

  it("moves contacts and consent to the kept record on merge", async () => {
    const [keep, merge] = businesses;
    await addContact("shared@example.com", ownerId, keep!.id);
    const dup = await addContact("shared@example.com", ownerId, merge!.id);
    const own = await addContact("own@example.com", ownerId, merge!.id);
    await consent(dup, "express", EVIDENCE);
    await consent(own, "express", EVIDENCE);
    await q("select public.merge_businesses($1, $2, 'Same business listed twice')", [keep!.id, merge!.id]);
    const kept = await db.query<{ value: string; consents: number }>(
      `select c.value, (select count(*)::int from public.marketing_consents m where m.contact_id = c.id) as consents
       from public.business_contacts c where c.business_id = $1 order by c.value`,
      [keep!.id],
    );
    expect(kept.rows).toEqual([
      { value: "own@example.com", consents: 1 },
      { value: "shared@example.com", consents: 1 },
    ]);
  });
});
