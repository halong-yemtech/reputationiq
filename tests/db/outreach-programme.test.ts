/**
 * Outreach programme (docs/OUTREACH_PROGRAMME.md; 20261217000100_outreach_programme.sql):
 * exclusions, the cycle queue, batches and windows, the ramp, the day's cap, cycles,
 * template follow-latest, the test inbox, the reputation fix, the budget per cycle, the
 * refusal of real programmes, RLS and the TypeScript mirrors. Nothing here contacts
 * anyone: email goes to the simulated provider or to an in-memory fake.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createEmailSendHandler } from "@/lib/jobs/handlers/email-send";
import type { JobHandler } from "@/lib/jobs/types";
import { SimulatedEmailProvider, type EmailProvider, type OutboundEmail } from "@/lib/email/provider";
import {
  RAMP_LEVELS,
  businessDaysToCeiling,
  hourlyBatch,
  programmeDomainHourlyLimit,
  programmeGapSeconds,
  projectCycleDays,
  rampDecision,
} from "@/lib/email/ramp";
import { addMember, asUser, createOrgWithOwner, createUser, expectSqlState, type Db } from "./harness";
import { drainJobs } from "./discovery-helpers";
import {
  TEST_INBOX,
  approveNewVersion,
  as,
  createApprovedTemplate,
  createProgramme,
  createWorld,
  insertBusinesses,
  insertSentMessages,
  one,
  plainBusinesses,
  queueRows,
  schedule,
  type World,
} from "./outreach-helpers";
import { testRegistry } from "./test-handlers";

// Commercial email needs signed unsubscribe links (the worker reads these at send time).
process.env.UNSUBSCRIBE_TOKEN_SECRET = "programme-test-unsubscribe-secret-0123456789";
process.env.APP_BASE_URL = "https://crm.example";

/** Sydney summer time (AEDT, UTC+11). 2 February 2027 is a Tuesday. */
const at = (day: string, time: string) => `2027-02-${day}T${time}:00+11:00`;
const MON_MAR_1 = "2027-03-01"; // WA Labour Day

let opened: Db[] = [];
async function world(options?: Parameters<typeof createWorld>[0]): Promise<World> {
  const w = await createWorld(options);
  opened.push(w.db);
  return w;
}
afterEach(async () => {
  vi.useRealTimers();
  for (const db of opened) await db.close();
  opened = [];
});

const MON_FRI_9_5 = { start: 9, end: 17, days: [1, 2, 3, 4, 5], skipHolidays: true };

async function campaignRow(db: Db, id: string) {
  const r = await db.query<{
    status: string; pause_reason: string | null; current_cycle: number; ramp_level: number; ramp_level_since: string | null;
    cycle_spent_micros: string; cycle_completed_at: string | null; next_cycle_on: string | null; approval_hash: string | null;
  }>(
    `select status, pause_reason, current_cycle, ramp_level, ramp_level_since::text, cycle_spent_micros::text,
            cycle_completed_at, next_cycle_on::text, approval_hash from public.email_campaigns where id = $1`,
    [id],
  );
  return r.rows[0]!;
}

async function realIdentity(w: World, address = "outreach@riq-real.com.au"): Promise<string> {
  const id = await one<string>(w.db, w.ownerId, "select public.upsert_sending_identity($1, null, $2::jsonb) as v", [
    w.orgId,
    JSON.stringify({
      label: "MailerSend", from_name: "Alex", from_address: address, reply_domain: "reply.riq-real.com.au",
      provider_key: "mailersend", company_name: "Programme Co", postal_address: "1 Example Street, Sydney NSW 2000",
    }),
  ]);
  // Fixture: DNS verification is not part of these tests.
  await w.db.query(
    `update public.sending_identities set status = 'approved', spf_verified = true, dkim_verified = true, dmarc_verified = true,
       min_gap_seconds = 0, per_minute_limit = 120, per_domain_hourly_limit = 1000, daily_limit = 5000 where id = $1`,
    [id],
  );
  return id;
}

describe("exclusions (OUTREACH_PROGRAMME.md §6)", () => {
  it("seeds the default rules for existing and new organisations", async () => {
    const w = await world();
    const rules = await w.db.query<{ kind: string; value: string; reason_key: string }>(
      "select kind, value, reason_key from public.outreach_exclusion_rules where organisation_id = $1 and active",
      [w.orgId],
    );
    const has = (kind: string, value: string, reason: string) =>
      rules.rows.some((r) => r.kind === kind && r.value === value && r.reason_key === reason);
    expect(rules.rows.length).toBeGreaterThan(100);
    expect(has("industry", "legal", "law_firm")).toBe(true);
    for (const kw of ["lawyer", "lawyers", "legal", "solicitor", "solicitors", "barrister", "barristers", "law firm", "attorney", "attorneys"]) {
      expect(has("name_keyword", kw, "law_firm"), kw).toBe(true);
    }
    expect(has("name_keyword", "microsoft", "enterprise")).toBe(true);
    expect(has("name_keyword", "jb hi fi", "enterprise")).toBe(true);
    expect(has("name_keyword", "mcdonalds", "enterprise")).toBe(true);
    expect(has("domain", "telstra.com.au", "enterprise")).toBe(true);
    expect(has("domain_suffix", "gov.au", "government")).toBe(true);
    expect(has("domain_suffix", "edu.au", "education")).toBe(true);
    expect(has("chain", "5", "chain")).toBe(true);
    // Consumer mailboxes of large companies are not excluded: small businesses use them.
    expect(rules.rows.some((r) => ["bigpond.com", "optusnet.com.au", "tpg.com.au", "gmail.com"].includes(r.value))).toBe(false);
    const enterprises = new Set(rules.rows.filter((r) => r.reason_key === "enterprise" && r.kind === "domain").map((r) => r.value));
    expect(enterprises.size).toBeGreaterThanOrEqual(60);

    const other = await createOrgWithOwner(w.db, "other@riq.example", "Second Co");
    const n = await w.db.query<{ n: number }>("select count(*)::int as n from public.outreach_exclusion_rules where organisation_id = $1", [other.orgId]);
    expect(n.rows[0]!.n).toBe(rules.rows.length);
  });

  it("skips every kind of exclusion, no address and suppressed addresses; the take re-check agrees with the fill", async () => {
    const w = await world();
    const ids = await insertBusinesses(w.db, w.orgId, [
      { name: "Smith Plumbing", industry: "plumbing", emails: ["info@smithplumbing.com.au"] }, // 0
      { name: "Brown Partners", industry: "legal", emails: ["info@brownpartners.com.au"] }, // 1 industry
      { name: "Green Solicitors", emails: ["info@greensol.com.au"] }, // 2 law-firm keyword
      { name: "Telstra Store Bondi", emails: ["bondi@store.example"] }, // 3 enterprise name
      { name: "Acme Phones", website: "shop.telstra.com.au", emails: ["hi@acmephones.com.au"] }, // 4 enterprise domain (website, parent)
      { name: "Corner Store", emails: ["manager@woolworths.com.au"] }, // 5 enterprise domain (contact email)
      { name: "Council Pool", website: "pool.sydney.nsw.gov.au", emails: ["pool@council.example"] }, // 6 .gov.au
      { name: "Uni Cafe", emails: ["cafe@unsw.edu.au"] }, // 7 .edu.au (email)
      ...Array.from({ length: 5 }, (_, i) => ({ name: `Franchise Outlet ${i + 1}`, website: "franchise.com.au", emails: [`o${i}@franchise.example`] })), // 8-12 chain
      ...Array.from({ length: 4 }, (_, i) => ({ name: `Four Shops ${i + 1}`, website: "four.com.au", emails: [`s${i}@four.example`] })), // 13-16 below 5
      { name: "No Mail Co", emails: [] }, // 17
      { name: "Harvested Co", emails: ["scraped@harvested.example"], harvested: true }, // 18
      { name: "Suppressed Co", emails: ["blocked@supp.example"] }, // 19
      { name: "Second Address Co", emails: ["blocked2@supp.example", "ok@second.example"] }, // 20
      { name: "Port Macquarie Plumbing", emails: ["pm@pmp.example"] }, // 21 (not Macquarie Bank)
      { name: "Applebee Cafe", emails: ["hi@applebee.example"] }, // 22 (not Apple)
      { name: "Archived Co", emails: ["a@archived.example"], status: "archived" }, // 23
    ]);
    for (const address of ["blocked@supp.example", "blocked2@supp.example"]) {
      await w.db.query(
        "insert into public.suppression_entries (organisation_id, kind, value, reason) values ($1, 'address', $2, 'unsubscribe')",
        [w.orgId, address],
      );
    }
    const campaign = await createProgramme(w);
    await w.db.query("select private.outreach_start_cycle($1, $2::timestamptz)", [campaign, at("02", "03:00")]);
    const q = await queueRows(w.db, campaign);
    const reason = (i: number) => q.get(ids[i]!)?.skip_reason ?? (q.get(ids[i]!) ? "pending" : "absent");
    expect(reason(0)).toBe("pending");
    expect(reason(1)).toBe("excluded:law_firm");
    expect(reason(2)).toBe("excluded:law_firm");
    expect(reason(3)).toBe("excluded:enterprise");
    expect(reason(4)).toBe("excluded:enterprise");
    expect(reason(5)).toBe("excluded:enterprise");
    expect(reason(6)).toBe("excluded:government");
    expect(reason(7)).toBe("excluded:education");
    for (let i = 8; i <= 12; i += 1) expect(reason(i)).toBe("excluded:chain");
    for (let i = 13; i <= 16; i += 1) expect(reason(i)).toBe("pending");
    expect(reason(17)).toBe("no_email");
    expect(reason(18)).toBe("no_email");
    expect(reason(19)).toBe("suppressed");
    expect(reason(20)).toBe("pending");
    expect(reason(21)).toBe("pending");
    expect(reason(22)).toBe("pending");
    expect(reason(23)).toBe("absent");

    // The full check at take time reaches the same decision for every business.
    for (const [businessId, row] of q) {
      const c = await w.db.query<{ r: { ok: boolean; reason: string | null } }>(
        "select private.outreach_check_business($1, $2) as r",
        [campaign, businessId],
      );
      expect(c.rows[0]!.r.ok ? "pending" : c.rows[0]!.r.reason, businessId).toBe(row.skip_reason ?? "pending");
    }
    // The second address is used when the first is suppressed.
    const second = await w.db.query<{ r: { contact_id: string } }>("select private.outreach_check_business($1, $2) as r", [campaign, ids[20]]);
    const contact = await w.db.query<{ value: string }>("select value from public.business_contacts where id = $1", [second.rows[0]!.r.contact_id]);
    expect(contact.rows[0]!.value).toBe("ok@second.example");
  });

  it("turns rules off and on, and adds rules, through audited RPCs", async () => {
    const w = await world();
    const [green, smith] = await insertBusinesses(w.db, w.orgId, [
      { name: "Green Solicitors", emails: ["info@greensol.com.au"] },
      { name: "Smith Plumbing", emails: ["info@smith.example"] },
    ]);
    const campaign = await createProgramme(w, { activate: false });
    const check = async (id: string) =>
      (await w.db.query<{ r: { ok: boolean; reason: string | null } }>("select private.outreach_check_business($1, $2) as r", [campaign, id]))
        .rows[0]!.r;
    expect((await check(green!)).reason).toBe("excluded:law_firm");
    const rule = (await w.db.query<{ id: string }>(
      "select id from public.outreach_exclusion_rules where organisation_id = $1 and kind = 'name_keyword' and value = 'solicitors'",
      [w.orgId],
    )).rows[0]!.id;
    // Turning a rule off needs a reason and campaigns.manage.
    await expectSqlState(as(w.db, w.ownerId)("select public.set_outreach_exclusion_rule_active($1, false, null)", [rule]), "22023");
    const analyst = await createUser(w.db, "analyst@riq.example");
    await addMember(w.db, w.orgId, analyst, "analyst");
    await expectSqlState(as(w.db, analyst)("select public.set_outreach_exclusion_rule_active($1, false, 'Analyst tries')", [rule]), "42501");
    await as(w.db, w.ownerId)("select public.set_outreach_exclusion_rule_active($1, false, 'This firm asked to hear from us')", [rule]);
    expect((await check(green!)).ok).toBe(true);
    await as(w.db, w.ownerId)("select public.set_outreach_exclusion_rule_active($1, true, null)", [rule]);
    expect((await check(green!)).reason).toBe("excluded:law_firm");

    // A new rule: a name phrase, normalised like business names.
    const added = await one<string>(w.db, w.ownerId, "select public.add_outreach_exclusion_rule($1, $2::jsonb) as v", [
      w.orgId,
      JSON.stringify({ kind: "name_keyword", value: "Smith Plumbing!", reason_key: "do_not_contact", label: "Asked not to be contacted" }),
    ]);
    expect((await check(smith!)).reason).toBe("excluded:do_not_contact");
    await expectSqlState(
      as(w.db, w.ownerId)("select public.add_outreach_exclusion_rule($1, $2::jsonb)", [
        w.orgId,
        JSON.stringify({ kind: "name_keyword", value: "smith plumbing", reason_key: "do_not_contact" }),
      ]),
      "23505",
    );
    for (const bad of [
      { kind: "domain", value: "not a domain", reason_key: "enterprise" },
      { kind: "domain_suffix", value: "au", reason_key: "government" },
      { kind: "industry", value: "astrology", reason_key: "other" },
      { kind: "chain", value: "1", reason_key: "chain" },
      { kind: "colour", value: "red", reason_key: "other" },
    ]) {
      await expectSqlState(as(w.db, w.ownerId)("select public.add_outreach_exclusion_rule($1, $2::jsonb)", [w.orgId, JSON.stringify(bad)]), "22023");
    }
    const domain = await one<string>(w.db, w.ownerId, "select public.add_outreach_exclusion_rule($1, $2::jsonb) as v", [
      w.orgId,
      JSON.stringify({ kind: "domain", value: "https://www.Example-Corp.com.au", reason_key: "enterprise", label: "Example Corp" }),
    ]);
    const stored = await w.db.query<{ value: string }>("select value from public.outreach_exclusion_rules where id = $1", [domain]);
    expect(stored.rows[0]!.value).toBe("example-corp.com.au");

    const audit = await w.db.query<{ action: string; reason: string | null }>(
      "select action, reason from public.audit_logs where entity_type = 'outreach_exclusion_rule' order by id",
    );
    expect(audit.rows.map((a) => a.action)).toEqual([
      "outreach.exclusion_rule_deactivated",
      "outreach.exclusion_rule_activated",
      "outreach.exclusion_rule_added",
      "outreach.exclusion_rule_added",
    ]);
    expect(audit.rows[0]!.reason).toBe("This firm asked to hear from us");
    const events = await w.db.query<{ entity_id: string; metadata: { change: string } }>(
      "select entity_id, metadata from public.domain_events where event_type = 'outreach.exclusion_rule_changed' order by seq",
    );
    expect(events.rows.map((e) => e.metadata.change)).toEqual(["deactivated", "activated", "added", "added"]);
    expect(events.rows[2]!.entity_id).toBe(added);
  });

  it("counts the businesses each rule matches", async () => {
    const w = await world();
    await insertBusinesses(w.db, w.orgId, [
      { name: "Green Solicitors", emails: ["a@a.example"] },
      { name: "Smith Lawyers Solicitors", emails: [] }, // counts towards both keywords
      { name: "Telstra Store Bondi", emails: [] },
      { name: "Acme Phones", website: "shop.telstra.com.au" },
      { name: "Corner Store", emails: ["manager@woolworths.com.au"] },
      { name: "Council Pool", website: "pool.nsw.gov.au" },
      { name: "Brown Partners", industry: "legal" },
      ...Array.from({ length: 6 }, (_, i) => ({ name: `Outlet ${i}`, website: "chain.com.au" })),
    ]);
    await createProgramme(w, { activate: false });
    await w.db.query("select private.outreach_refresh_rule_counts($1)", [w.orgId]);
    const list = await one<{ kind: string; value: string; match_count: number | null; counted_at: string | null }[]>(
      w.db, w.ownerId, "select public.list_outreach_exclusion_rules($1) as v", [w.orgId],
    );
    const count = (kind: string, value: string) => list.find((r) => r.kind === kind && r.value === value)?.match_count;
    expect(count("name_keyword", "solicitors")).toBe(2);
    expect(count("name_keyword", "lawyers")).toBe(1);
    expect(count("name_keyword", "telstra")).toBe(1);
    expect(count("domain", "telstra.com.au")).toBe(1);
    expect(count("domain", "woolworths.com.au")).toBe(1);
    expect(count("domain_suffix", "gov.au")).toBe(1);
    expect(count("industry", "legal")).toBe(1);
    expect(count("chain", "5")).toBe(6);
    expect(count("name_keyword", "microsoft")).toBe(0);
    expect(list.every((r) => r.counted_at !== null)).toBe(true);
  });
});

describe("the cycle queue, batches and windows (§3, §5.2)", () => {
  it("takes only businesses whose state's window is open, in hourly batches of ceil(cap / 8), within the day's cap", async () => {
    const w = await world();
    await insertBusinesses(w.db, w.orgId, [...plainBusinesses(40, "Sydney", "NSW"), ...plainBusinesses(40, "Perth", "WA")]);
    const campaign = await createProgramme(w, { window: MON_FRI_9_5 });
    const enrolled = async () => {
      const r = await w.db.query<{ state: string; n: number }>(
        `select b.state, count(*)::int as n from public.campaign_enrolments e join public.businesses b on b.id = e.business_id
         where e.campaign_id = $1 group by b.state`,
        [campaign],
      );
      return Object.fromEntries(r.rows.map((x) => [x.state, x.n])) as Record<string, number>;
    };
    // 08:30 Sydney: the cycle starts and the ramp is evaluated, but no window is open.
    await schedule(w.db, at("02", "08:30"));
    expect(await enrolled()).toEqual({});
    expect((await campaignRow(w.db, campaign)).current_cycle).toBe(1);
    const plan = await w.db.query<{ p: { cap: number; hourly_batch: number; limited_by: string } }>(
      "select private.outreach_plan($1, $2::timestamptz) as p",
      [campaign, at("02", "08:30")],
    );
    expect(plan.rows[0]!.p).toMatchObject({ cap: 50, hourly_batch: 7, limited_by: "ramp" });
    // 10:59 Sydney (07:59 in Perth): the whole hourly batch, all from NSW.
    await schedule(w.db, at("02", "10:59"));
    expect(await enrolled()).toEqual({ NSW: 7 });
    await schedule(w.db, "2027-02-02T10:59:40+11:00");
    expect(await enrolled()).toEqual({ NSW: 7 });
    // 11:00: a new hour, spread over its 60 minutes (one now).
    await schedule(w.db, at("02", "11:00"));
    expect(await enrolled()).toEqual({ NSW: 8 });
    // The rest of the day; Perth's window opens at 12:00 Sydney time and closes at 20:00.
    for (const hour of ["12", "13", "14", "15", "16", "17", "18", "19", "20", "21"]) await schedule(w.db, at("02", `${hour}:59`));
    const total = await enrolled();
    expect((total.NSW ?? 0) + (total.WA ?? 0)).toBe(50);
    expect(total.WA).toBeGreaterThan(0);
    const hours = await w.db.query<{ h: string; n: number }>(
      `select to_char(enrolled_at at time zone 'Australia/Sydney', 'HH24') as h, count(*)::int as n
       from public.campaign_enrolments where campaign_id = $1 group by 1 order by 1`,
      [campaign],
    );
    expect(hours.rows.every((r) => r.n <= 7)).toBe(true);
    const late = await w.db.query<{ n: number }>(
      `select count(*)::int as n from public.campaign_enrolments e join public.businesses b on b.id = e.business_id
       where e.campaign_id = $1 and b.state = 'NSW' and (e.enrolled_at at time zone 'Australia/Sydney')::time >= '17:00'`,
      [campaign],
    );
    expect(late.rows[0]!.n, "no NSW business is taken after its window closes").toBe(0);
    // One email per business per cycle, each with the template's approved version.
    const dup = await w.db.query<{ n: number; distinct_n: number; messages: number }>(
      `select count(*)::int as n, count(distinct business_id)::int as distinct_n,
              (select count(*)::int from public.email_messages m where m.campaign_id = $1 and m.template_version_id = $2) as messages
       from public.campaign_enrolments where campaign_id = $1 and cycle = 1`,
      [campaign, w.versionId],
    );
    expect(dup.rows[0]).toEqual({ n: 50, distinct_n: 50, messages: 50 });
    // A weekend day takes nothing.
    await schedule(w.db, at("06", "10:59"));
    expect(Object.values(await enrolled()).reduce((a, b) => a + b, 0)).toBe(50);
  });

  it("skips public holidays in the business's own state", async () => {
    const w = await world();
    const [wa] = await insertBusinesses(w.db, w.orgId, [
      { name: "Perth Plumbing", state: "WA", emails: ["p@perth.example"] },
      { name: "Sydney Plumbing", state: "NSW", emails: ["s@sydney.example"] },
    ]);
    const campaign = await createProgramme(w, { window: MON_FRI_9_5 });
    await w.db.query("update public.email_campaigns set ramp_level = 15 where id = $1", [campaign]);
    // 1 March 2027 is WA Labour Day: at 13:59 Sydney (10:59 Perth) only the NSW business is taken.
    await schedule(w.db, `${MON_MAR_1}T13:59:00+11:00`);
    const r = await w.db.query<{ business_id: string }>("select business_id from public.campaign_enrolments where campaign_id = $1", [campaign]);
    expect(r.rows.length).toBe(1);
    expect(r.rows[0]!.business_id).not.toBe(wa);
  });

  it("appends businesses added during a cycle once a day and re-opens those that gained an address", async () => {
    const w = await world();
    const [noMail] = await insertBusinesses(w.db, w.orgId, [{ name: "No Mail Yet", emails: [] }, ...plainBusinesses(2, "First")]);
    const campaign = await createProgramme(w, { window: MON_FRI_9_5 });
    await schedule(w.db, at("02", "08:00"));
    expect((await queueRows(w.db, campaign)).get(noMail!)?.skip_reason).toBe("no_email");
    const [late] = await insertBusinesses(w.db, w.orgId, plainBusinesses(1, "Late"));
    await w.db.query(
      "insert into public.business_contacts (organisation_id, business_id, kind, value, source) values ($1, $2, 'email', 'found@nomail.example', 'staff_entry')",
      [w.orgId, noMail],
    );
    await schedule(w.db, at("02", "08:10"));
    expect((await queueRows(w.db, campaign)).has(late!), "not before the next day").toBe(false);
    await schedule(w.db, at("03", "08:00"));
    const q = await queueRows(w.db, campaign);
    expect(q.get(late!)?.status).toBe("pending");
    expect(q.get(noMail!)?.status).toBe("pending");
    expect(q.size).toBe(4);
  });
});

describe("business-day mornings only (owner rule 2026-12-17)", () => {
  /** Upserts a programme through the RPC with the given window fields. */
  const save = (w: World, extra: Record<string, unknown>) =>
    as(w.db, w.ownerId)("select public.upsert_email_campaign($1, null, $2::jsonb)", [
      w.orgId,
      JSON.stringify({ kind: "programme", name: "Mornings", sending_identity_id: w.identityId, audience: {}, test_mode: true,
                       steps: [{ template_id: w.templateId }], ...extra }),
    ]);

  it("creates programmes for weekday mornings and refuses any other window", async () => {
    const w = await world();
    const id = await one<string>(w.db, w.ownerId, "select public.upsert_email_campaign($1, null, $2::jsonb) as v", [
      w.orgId,
      JSON.stringify({ kind: "programme", name: "Defaults", sending_identity_id: w.identityId, audience: {}, test_mode: true,
                       steps: [{ template_id: w.templateId }] }),
    ]);
    const row = await w.db.query<{ s: number; e: number; d: number[]; h: boolean }>(
      "select send_window_start as s, send_window_end as e, send_days as d, skip_public_holidays as h from public.email_campaigns where id = $1",
      [id],
    );
    expect(row.rows[0]).toEqual({ s: 9, e: 12, d: [1, 2, 3, 4, 5], h: true });
    // An afternoon end, a weekend day or holidays switched off are refused with a reason.
    expect((await expectSqlState(save(w, { send_window_start: 9, send_window_end: 17 }), "22023")).message).toMatch(/morning/);
    expect((await expectSqlState(save(w, { send_window_start: 12, send_window_end: 12 }), "22023")).message).toMatch(/morning/);
    expect((await expectSqlState(save(w, { send_days: [1, 2, 3, 4, 5, 6] }), "22023")).message).toMatch(/Monday to Friday/);
    expect((await expectSqlState(save(w, { skip_public_holidays: false }), "22023")).message).toMatch(/public holiday/);
    await save(w, { send_window_start: 8, send_window_end: 11 });
    // The table refuses it too, whoever writes.
    await expectSqlState(w.db.query("update public.email_campaigns set send_window_end = 13 where id = $1", [id]), "23514");
    await expectSqlState(w.db.query("update public.email_campaigns set send_days = '{1,2,3,4,5,6}' where id = $1", [id]), "23514");
    await expectSqlState(w.db.query("update public.email_campaigns set skip_public_holidays = false where id = $1", [id]), "23514");
  });

  it("takes each business only between 9:00 and 12:00 on a weekday in its own time zone", async () => {
    const w = await world();
    await insertBusinesses(w.db, w.orgId, [...plainBusinesses(20, "Sydney", "NSW"), ...plainBusinesses(20, "Perth", "WA")]);
    const campaign = await createProgramme(w, { window: "morning" });
    const byState = async () => {
      const r = await w.db.query<{ state: string; n: number }>(
        `select b.state, count(*)::int as n from public.campaign_enrolments e join public.businesses b on b.id = e.business_id
         where e.campaign_id = $1 group by b.state`,
        [campaign],
      );
      return Object.fromEntries(r.rows.map((x) => [x.state, x.n])) as Record<string, number>;
    };
    // Tuesday 2 February 2027. Sydney is UTC+11, Perth UTC+8 (three hours behind).
    await schedule(w.db, at("02", "08:59"));
    expect(await byState()).toEqual({});
    for (const t of ["09:00", "09:30", "10:15", "11:40", "11:59"]) await schedule(w.db, at("02", t));
    const morning = await byState();
    expect(morning.NSW).toBeGreaterThan(0);
    expect(morning.WA ?? 0, "06:00-08:59 in Perth: closed").toBe(0);
    // 12:00 to 15:00 Sydney is 9:00 to 12:00 in Perth: only Perth businesses are taken.
    for (const t of ["12:00", "12:30", "13:45", "14:59"]) await schedule(w.db, at("02", t));
    const afternoon = await byState();
    expect(afternoon.NSW).toBe(morning.NSW);
    expect(afternoon.WA).toBeGreaterThan(0);
    // After 12:00 in Perth nothing more; nor on Saturday or Sunday morning.
    for (const t of ["15:00", "16:30", "19:00"]) await schedule(w.db, at("02", t));
    for (const day of ["06", "07"]) for (const t of ["09:30", "10:30", "13:30"]) await schedule(w.db, at(day, t));
    expect(await byState()).toEqual(afternoon);
    // Every enrolment happened on a weekday between 9:00 and 12:00 in the business's own time zone.
    const outside = await w.db.query<{ n: number }>(
      `select count(*)::int as n from public.campaign_enrolments e join public.businesses b on b.id = e.business_id
       where e.campaign_id = $1
         and (extract(isodow from e.enrolled_at at time zone private.state_timezone(b.state, 'Australia/Sydney')) > 5
              or (e.enrolled_at at time zone private.state_timezone(b.state, 'Australia/Sydney'))::time < '09:00'
              or (e.enrolled_at at time zone private.state_timezone(b.state, 'Australia/Sydney'))::time >= '12:00')`,
      [campaign],
    );
    expect(outside.rows[0]!.n).toBe(0);
    // The hourly batch follows the 3-hour window: ceil(50 / 3).
    const plan = await w.db.query<{ p: { cap: number; window_hours: number; hourly_batch: number } }>(
      "select private.outreach_plan($1, $2::timestamptz) as p",
      [campaign, at("02", "09:30")],
    );
    expect(plan.rows[0]!.p).toMatchObject({ cap: 50, window_hours: 3, hourly_batch: 17 });
  });

  it("never takes a business on a public holiday in its own state", async () => {
    const w = await world();
    await insertBusinesses(w.db, w.orgId, [
      ...plainBusinesses(10, "Melbourne", "VIC"),
      ...plainBusinesses(10, "Brisbane", "QLD"),
      ...plainBusinesses(10, "Sydney", "NSW"),
    ]);
    const campaign = await createProgramme(w, { window: "morning" });
    const taken = async (fromUtc: string, toUtc: string) => {
      const r = await w.db.query<{ state: string; n: number }>(
        `select b.state, count(*)::int as n from public.campaign_enrolments e join public.businesses b on b.id = e.business_id
         where e.campaign_id = $1 and e.enrolled_at >= $2::timestamptz and e.enrolled_at < $3::timestamptz group by b.state`,
        [campaign, fromUtc, toUtc],
      );
      return Object.fromEntries(r.rows.map((x) => [x.state, x.n])) as Record<string, number>;
    };
    const morning = async (date: string, offset: string) => {
      for (const t of ["09:05", "09:40", "10:20", "11:10", "11:50"]) await schedule(w.db, `${date}T${t}:00${offset}`);
    };
    // Australia Day, Tuesday 26 January 2027: national, nobody.
    await morning("2027-01-26", "+11:00");
    expect(await taken("2027-01-25T13:00:00Z", "2027-01-26T13:00:00Z")).toEqual({});
    // Royal Queensland Show (Brisbane), Wednesday 11 August 2027: Queensland skipped, the others emailed.
    await morning("2027-08-11", "+10:00");
    const ekka = await taken("2027-08-10T14:00:00Z", "2027-08-11T14:00:00Z");
    expect(ekka.QLD ?? 0).toBe(0);
    expect((ekka.NSW ?? 0) + (ekka.VIC ?? 0)).toBeGreaterThan(0);
    // Melbourne Cup, Tuesday 2 November 2027: Victoria skipped.
    await morning("2027-11-02", "+11:00");
    const cup = await taken("2027-11-01T13:00:00Z", "2027-11-02T13:00:00Z");
    expect(cup.VIC ?? 0).toBe(0);
    expect((cup.NSW ?? 0) + (cup.QLD ?? 0)).toBeGreaterThan(0);
  });

  it("knows every state's public holidays by rule, 2026 to 2030, on weekdays only", async () => {
    const w = await world();
    const has = async (date: string, state: string | null) =>
      (await w.db.query<{ n: number }>(
        "select count(*)::int as n from public.public_holidays where organisation_id is null and holiday_date = $1::date and state is not distinct from $2",
        [date, state],
      )).rows[0]!.n > 0;
    const expected: [string, string | null][] = [
      ["2026-11-03", "VIC"], // Melbourne Cup
      ["2027-01-26", null], // Australia Day
      ["2027-02-08", "TAS"], // Royal Hobart Regatta
      ["2027-03-01", "WA"], // Labour Day
      ["2027-03-08", "VIC"], // Labour Day
      ["2027-03-08", "SA"], // Adelaide Cup
      ["2027-03-08", "ACT"], // Canberra Day
      ["2027-03-08", "TAS"], // Eight Hours Day
      ["2027-03-26", null], // Good Friday
      ["2027-03-29", null], // Easter Monday
      ["2027-04-26", null], // Anzac Day (Sunday 25th) observed
      ["2027-05-03", "QLD"], // Labour Day
      ["2027-05-03", "NT"], // May Day
      ["2027-05-31", "ACT"], // Reconciliation Day (Monday on or after 27 May)
      ["2027-06-07", "WA"], // Western Australia Day
      ["2027-06-14", "NSW"], // King's Birthday
      ["2027-06-14", "VIC"],
      ["2027-08-02", "NT"], // Picnic Day
      ["2027-08-11", "QLD"], // Royal Queensland Show
      ["2027-09-24", "VIC"], // Friday before the AFL Grand Final
      ["2027-09-27", "WA"], // King's Birthday
      ["2027-10-04", "NSW"], // Labour Day
      ["2027-10-04", "QLD"], // King's Birthday
      ["2027-11-01", "TAS"], // Recreation Day
      ["2027-11-02", "VIC"], // Melbourne Cup
      ["2027-12-27", null], // Christmas Day (Saturday) observed
      ["2027-12-28", null], // Boxing Day (Sunday) observed
      ["2028-01-03", null], // New Year's Day (Saturday) observed
      ["2028-04-14", null], // Good Friday 2028
      ["2028-04-17", null], // Easter Monday 2028
      ["2030-12-25", null], // Christmas 2030 (Wednesday)
    ];
    for (const [date, state] of expected) expect(await has(date, state), `${date} ${state ?? "national"}`).toBe(true);
    const easter = await w.db.query<{ y: number; d: string }>(
      "select y, to_char(private.easter_sunday(y), 'YYYY-MM-DD') as d from generate_series(2025, 2030) y order by y",
    );
    expect(easter.rows.map((r) => r.d)).toEqual(["2025-04-20", "2026-04-05", "2027-03-28", "2028-04-16", "2029-04-01", "2030-04-21"]);
    const weekend = await w.db.query<{ n: number }>(
      "select count(*)::int as n from public.public_holidays where organisation_id is null and extract(isodow from holiday_date) > 5",
    );
    expect(weekend.rows[0]!.n).toBe(0);
    // The yearly job is idempotent.
    const before = (await w.db.query<{ n: number }>("select count(*)::int as n from public.public_holidays")).rows[0]!.n;
    await w.db.query("select private.public_holidays_yearly()");
    await w.db.query("select private.seed_public_holidays(2027)");
    const after = (await w.db.query<{ n: number }>("select count(*)::int as n from public.public_holidays")).rows[0]!.n;
    expect(after).toBe(before);
  });
});

describe("the ramp (§5.1)", () => {
  it("starts at 50, goes up after 3 healthy business days, holds, and goes down on bounces, with a log row per day", async () => {
    const w = await world();
    const campaign = await createProgramme(w, { window: MON_FRI_9_5 });
    const evaluate = async (moment: string) =>
      (await w.db.query<{ r: { decision: string; level: number; reason: string } | null }>(
        "select private.outreach_evaluate_ramp($1, $2::timestamptz) as r",
        [campaign, moment],
      )).rows[0]!.r;
    expect(await evaluate(at("02", "07:00"))).toMatchObject({ decision: "start", level: 1, reason: "started" });
    expect(await evaluate(at("02", "09:00")), "once per business day").toBeNull();
    await insertSentMessages(w.db, w, campaign, { sentAt: at("02", "12:00"), count: 60 });
    expect(await evaluate(at("03", "07:00"))).toMatchObject({ decision: "hold", level: 1, reason: "too_soon" });
    expect(await evaluate(at("04", "07:00"))).toMatchObject({ decision: "hold", level: 1, reason: "too_soon" });
    expect(await evaluate(at("05", "07:00"))).toMatchObject({ decision: "up", level: 2, reason: "healthy" });
    expect(await evaluate(at("06", "07:00")), "not on a Saturday").toBeNull();
    expect(await evaluate(at("08", "07:00"))).toMatchObject({ decision: "hold", level: 2, reason: "too_soon" });
    // Hard bounces of 3 % or more: down one level, and a person is told.
    await insertSentMessages(w.db, w, campaign, { sentAt: at("08", "12:00"), count: 40 });
    await insertSentMessages(w.db, w, campaign, { sentAt: at("08", "12:00"), count: 10, status: "bounced" });
    expect(await evaluate(at("09", "07:00"))).toMatchObject({ decision: "down", level: 1, reason: "unhealthy" });
    expect(await evaluate(at("10", "07:00"))).toMatchObject({ decision: "hold", level: 1, reason: "unhealthy_at_first_level" });
    const c = await campaignRow(w.db, campaign);
    expect(c.ramp_level).toBe(1);
    expect(c.ramp_level_since).toBe("2027-02-09");
    const log = await w.db.query<{ day: string; decision: string; previous_level: number; level: number; level_cap: number; sent: number; hard_bounced: number; bounce_bp: number }>(
      "select day::text, decision, previous_level, level, level_cap, sent, hard_bounced, bounce_bp from public.outreach_ramp_log where campaign_id = $1 order by day",
      [campaign],
    );
    expect(log.rows.map((r) => [r.day, r.decision, r.level])).toEqual([
      ["2027-02-02", "start", 1],
      ["2027-02-03", "hold", 1],
      ["2027-02-04", "hold", 1],
      ["2027-02-05", "up", 2],
      ["2027-02-08", "hold", 2],
      ["2027-02-09", "down", 1],
      ["2027-02-10", "hold", 1],
    ]);
    expect(log.rows[3]).toMatchObject({ previous_level: 1, level_cap: 75, sent: 60 });
    expect(log.rows[5]).toMatchObject({ sent: 110, hard_bounced: 10, bounce_bp: 909 });
    const exception = await w.db.query<{ n: number }>(
      "select count(*)::int as n from public.exception_records where organisation_id = $1 and category = 'outreach.ramp'",
      [w.orgId],
    );
    expect(exception.rows[0]!.n).toBe(1);
  });

  it("holds on fewer than 50 emails and goes down on complaints", async () => {
    const w = await world();
    const small = await createProgramme(w, { name: "Small sample", window: MON_FRI_9_5 });
    const noisy = await createProgramme(w, { name: "Complaints", window: MON_FRI_9_5 });
    const evaluate = async (id: string, moment: string) =>
      (await w.db.query<{ r: { decision: string; level: number; reason: string } }>("select private.outreach_evaluate_ramp($1, $2::timestamptz) as r", [id, moment]))
        .rows[0]!.r;
    await evaluate(small, at("02", "07:00"));
    await evaluate(noisy, at("02", "07:00"));
    await w.db.query("update public.email_campaigns set ramp_level = 3 where id = $1", [noisy]);
    await insertSentMessages(w.db, w, small, { sentAt: at("02", "12:00"), count: 49 });
    await insertSentMessages(w.db, w, noisy, { sentAt: at("02", "12:00"), count: 99 });
    await insertSentMessages(w.db, w, noisy, { sentAt: at("02", "12:00"), count: 1, status: "complained" });
    for (const day of ["03", "04", "05"]) {
      expect(await evaluate(small, at(day, "07:00"))).toMatchObject({ decision: "hold", reason: "fewer_than_50_sent", level: 1 });
    }
    // One complaint in 100 is 1 % (≥ 0.2 %): down from 3 to 2.
    expect(await evaluate(noisy, at("03", "07:00"))).toMatchObject({ decision: "down", level: 2, reason: "unhealthy" });
  });

  it("stops climbing at the ceiling", async () => {
    const w = await world();
    const campaign = await createProgramme(w, { ceiling: 100, window: MON_FRI_9_5 });
    await w.db.query("update public.email_campaigns set ramp_level = 3, ramp_level_since = '2027-01-25' where id = $1", [campaign]);
    await w.db.query("select private.outreach_evaluate_ramp($1, $2::timestamptz)", [campaign, at("01", "07:00")]);
    await insertSentMessages(w.db, w, campaign, { sentAt: at("01", "12:00"), count: 300 });
    for (const day of ["02", "03", "04", "05"]) {
      const r = await w.db.query<{ r: { decision: string; reason: string } }>("select private.outreach_evaluate_ramp($1, $2::timestamptz) as r", [campaign, at(day, "07:00")]);
      expect(r.rows[0]!.r).toMatchObject({ decision: "hold", reason: "at_ceiling" });
    }
  });
});

describe("the day's cap (§5.1)", () => {
  it("is the lowest of the ramp level, the ceiling and the identity's cap, and the gate holds to it", async () => {
    const w = await world();
    const cap = async (id: string) =>
      (await w.db.query<{ r: { cap: number; limited_by: string; identity_cap: number | null; hourly_batch: number } }>(
        "select private.outreach_day_cap($1, $2::timestamptz) as r",
        [id, at("02", "10:00")],
      )).rows[0]!.r;
    const ramp = await createProgramme(w, { name: "Ramp", activate: false });
    expect(await cap(ramp)).toMatchObject({ cap: 50, limited_by: "ramp", hourly_batch: hourlyBatch(50, 24) }); // the 24-hour test window
    const ceiling = await createProgramme(w, { name: "Ceiling", ceiling: 60, activate: false });
    await w.db.query("update public.email_campaigns set ramp_level = 15 where id = $1", [ceiling]);
    expect(await cap(ceiling)).toMatchObject({ cap: 60, limited_by: "ceiling", hourly_batch: hourlyBatch(60, 24) });
    const narrow = await one<string>(w.db, w.ownerId, "select public.upsert_sending_identity($1, null, $2::jsonb) as v", [
      w.orgId,
      JSON.stringify({
        label: "Narrow", from_name: "Alex", from_address: "narrow@riq.example", reply_domain: "reply.riq.example",
        provider_key: "simulated", company_name: "Programme Co", postal_address: "1 Example Street, Sydney NSW 2000", daily_limit: 40,
      }),
    ]);
    await as(w.db, w.ownerId)("select public.set_sending_identity_status($1, 'approved', null)", [narrow]);
    const identity = await createProgramme(w, { name: "Identity", identityId: narrow, activate: false });
    await w.db.query("update public.email_campaigns set ramp_level = 15 where id = $1", [identity]);
    expect(await cap(identity)).toMatchObject({ cap: 40, limited_by: "identity_daily_limit", identity_cap: 40 });
    // A real identity's warm-up applies to real email to prospects; a test programme's email is not that.
    const real = await realIdentity(w);
    const test = await createProgramme(w, { name: "Real identity", identityId: real, activate: false });
    expect(await cap(test)).toMatchObject({ cap: 50, limited_by: "ramp", identity_cap: null });

    // The gate: once today's cap is sent, the rest waits for tomorrow.
    await insertBusinesses(w.db, w.orgId, plainBusinesses(6, "Gate"));
    const gate = await createProgramme(w, { name: "Gate" });
    await w.db.query("update public.email_campaigns set ramp_level = 15 where id = $1", [gate]);
    await schedule(w.db, at("02", "10:59"));
    await w.db.query("update public.email_campaigns set daily_send_limit = 4 where id = $1", [gate]);
    await drainJobs(w.db);
    const sent = await w.db.query<{ sent: number; queued: number }>(
      `select count(*) filter (where sent_at is not null)::int as sent, count(*) filter (where status = 'queued')::int as queued
       from public.email_messages where campaign_id = $1`,
      [gate],
    );
    expect(sent.rows[0]).toEqual({ sent: 4, queued: 2 });
    const waiting = await w.db.query<{ waiting_reason: string | null }>(
      `select j.waiting_reason from public.email_messages m join public.background_jobs j on j.id = m.current_job_id
       where m.campaign_id = $1 and m.status = 'queued' limit 1`,
      [gate],
    );
    expect(waiting.rows[0]!.waiting_reason).toContain("campaign_daily_limit");
  });
});

describe("cycles (§3, §4)", () => {
  it("completes a cycle and starts the next on the next business day without businesses that replied or ordered", async () => {
    const w = await world();
    const [a, b, c, d] = await insertBusinesses(w.db, w.orgId, [
      { name: "Replies Co", emails: ["a@replies.example"] },
      { name: "Orders Co", emails: ["b@orders.example"] },
      { name: "Silent Co", emails: ["c@silent.example"] },
      { name: "Away Co", emails: ["d@away.example"] },
    ]);
    const campaign = await createProgramme(w, { window: { start: 0, end: 24, days: [1, 2, 3, 4, 5], skipHolidays: false } });
    await w.db.query("update public.email_campaigns set ramp_level = 15 where id = $1", [campaign]);
    // Sending checks the window against the database's own clock (now()), so the test runs on that
    // Friday morning whatever day it really is. PGlite reads the clock through Date; timers stay real.
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    vi.setSystemTime(new Date(at("05", "10:59")));
    await schedule(w.db, at("05", "10:59")); // Friday
    await drainJobs(w.db);
    const messages = await w.db.query<{ business_id: string; to_address: string; test_inbox_address: string | null; is_test: boolean; status: string; send_mode: string; provider_key: string }>(
      "select business_id, to_address, test_inbox_address, is_test, status, send_mode, provider_key from public.email_messages where campaign_id = $1",
      [campaign],
    );
    expect(messages.rows.length).toBe(4);
    for (const m of messages.rows) {
      // Test mode: the business's address is only the intended recipient; the email went to the test inbox.
      expect(m).toMatchObject({ is_test: true, test_inbox_address: TEST_INBOX, status: "delivered", send_mode: "simulation", provider_key: "simulated" });
      expect(m.to_address).not.toBe(TEST_INBOX);
    }

    // A real reply from Replies Co (an earlier real conversation), an order from Orders Co, and only an
    // out-of-office from Away Co.
    const conv = await w.db.query<{ id: string }>(
      "insert into public.conversations (organisation_id, business_id, contact_address) values ($1, $2, 'boss@replies.example') returning id",
      [w.orgId, a],
    );
    const inbound = (conversation: string | null, business: string, category: string, auto: boolean, isTest = false) =>
      w.db.query(
        `insert into public.inbound_emails (organisation_id, conversation_id, business_id, provider_key, provider_event_id, from_address,
           body_sha256, match_method, match_status, category, auto_submitted, is_test)
         values ($1, $2, $3, 'simulated', gen_random_uuid()::text, 'x@reply.example', repeat('a', 64), 'alias', 'matched', $4, $5, $6)`,
        [w.orgId, conversation, business, category, auto, isTest],
      );
    await inbound(conv.rows[0]!.id, a!, "interested", false);
    const awayConv = await w.db.query<{ conversation_id: string }>("select conversation_id from public.email_messages where business_id = $1", [d]);
    await inbound(awayConv.rows[0]!.conversation_id, d!, "automatic_reply", true);
    await w.db.query(
      `insert into public.review_orders (organisation_id, order_number, business_id, contact_name, contact_email, authority_confirmed,
         pricing_version_id, unit_price_cents, gst_rate_bps, item_count, idempotency_key, order_label, status_token, is_test)
       values ($1, 1, $2, 'Pat Owner', 'pat@orders.example', true,
               (select id from public.pricing_versions where organisation_id = $1 and status = 'active'), 1900, 0, 1,
               gen_random_uuid(), 'ORD2027-001', repeat('x', 32), false)`,
      [w.orgId, b],
    );

    // The cycle ends when nothing is pending and no enrolment is active.
    await schedule(w.db, at("05", "11:01"));
    const c1 = await campaignRow(w.db, campaign);
    expect(c1.cycle_completed_at).not.toBeNull();
    expect(c1.next_cycle_on).toBe("2027-02-08"); // the next business day is Monday
    const event = await w.db.query<{ metadata: Record<string, unknown> }>(
      "select metadata from public.domain_events where event_type = 'email_campaign.cycle_completed' and entity_id = $1",
      [campaign],
    );
    expect(event.rows.map((e) => e.metadata)).toEqual([
      { cycle: 1, queued: 4, enrolled: 4, skipped: 0, sent: 4, next_cycle_on: "2027-02-08" },
    ]);
    await schedule(w.db, at("06", "10:59")); // Saturday: nothing starts
    expect((await campaignRow(w.db, campaign)).current_cycle).toBe(1);

    await schedule(w.db, at("08", "10:59"));
    expect((await campaignRow(w.db, campaign)).current_cycle).toBe(2);
    const q2 = await queueRows(w.db, campaign, 2);
    expect(q2.get(a!)?.skip_reason).toBe("replied");
    expect(q2.get(b!)?.skip_reason).toBe("ordered");
    expect(q2.get(c!)?.status).toBe("enrolled");
    expect(q2.get(d!)?.status, "an automatic reply is not a reply").toBe("enrolled");
    const enrolments = await w.db.query<{ business_id: string; cycle: number; n: number }>(
      "select business_id, cycle, count(*)::int as n from public.campaign_enrolments where campaign_id = $1 group by 1, 2 order by 2",
      [campaign],
    );
    expect(enrolments.rows.every((r) => r.n === 1)).toBe(true);
    expect(enrolments.rows.filter((r) => r.cycle === 2).map((r) => r.business_id).sort()).toEqual([c, d].sort());
    const keys = await w.db.query<{ idempotency_key: string }>(
      "select m.idempotency_key from public.email_messages m join public.campaign_enrolments e on e.id = m.enrolment_id where e.cycle = 2 and m.campaign_id = $1",
      [campaign],
    );
    expect(keys.rows.every((k) => k.idempotency_key.endsWith(":cycle2"))).toBe(true);
    const cycles = await w.db.query<{ cycle: number; completed_at: string | null; queued: number | null }>(
      "select cycle, completed_at, queued from public.outreach_cycles where campaign_id = $1 order by cycle",
      [campaign],
    );
    expect(cycles.rows.map((r) => [r.cycle, r.queued])).toEqual([[1, 4], [2, null]]);
  });
});

describe("templates follow the latest approved version (§7)", () => {
  it("uses the newest approved version for new email, re-resolves a retired one, and stops when none is approved", async () => {
    const w = await world();
    await insertBusinesses(w.db, w.orgId, plainBusinesses(6, "Template"));
    const campaign = await createProgramme(w);
    await w.db.query("update public.email_campaigns set ramp_level = 15 where id = $1", [campaign]);
    const hashBefore = (await campaignRow(w.db, campaign)).approval_hash;
    // 2,000 a day over the 24-hour test window: 84 an hour, spread over the minutes left (2 now).
    await schedule(w.db, at("02", "10:00"));
    const v2 = await approveNewVersion(w.db, w.ownerId, w.adminId, w.templateId, "Version 2 for {{business_name}}");
    await schedule(w.db, at("02", "10:01"));
    await schedule(w.db, at("02", "10:02"));
    const versions = await w.db.query<{ template_version_id: string; n: number }>(
      "select template_version_id, count(*)::int as n from public.email_messages where campaign_id = $1 group by 1",
      [campaign],
    );
    expect(Object.fromEntries(versions.rows.map((r) => [r.template_version_id, r.n]))).toEqual({ [w.versionId]: 2, [v2]: 4 });
    // A new version of the same template needs no new approval.
    const c = await campaignRow(w.db, campaign);
    expect(c.status).toBe("active");
    expect(c.approval_hash).toBe(hashBefore);
    // v1 retired before its emails went: they are sent with v2, and record it.
    await as(w.db, w.adminId)("select public.set_email_template_version_status($1, 'retire', 'Replaced by version 2')", [w.versionId]);
    await drainJobs(w.db);
    const sent = await w.db.query<{ template_version_id: string; sent_at: string | null; subject: string }>(
      "select template_version_id, sent_at, subject from public.email_messages where campaign_id = $1",
      [campaign],
    );
    expect(sent.rows.length).toBe(6);
    expect(sent.rows.every((m) => m.template_version_id === v2 && m.sent_at !== null)).toBe(true);
    expect(sent.rows[0]!.subject).toContain("Version 2");

    // A programme whose template has no approved version left: nothing is taken, a person is told,
    // and an email already queued is stopped.
    const lonely = await createApprovedTemplate(w.db, w.ownerId, w.adminId, w.orgId, "Lonely template");
    await insertBusinesses(w.db, w.orgId, plainBusinesses(2, "Lonely"));
    const second = await createProgramme(w, { name: "Lonely", templateId: lonely.templateId });
    await w.db.query("update public.email_campaigns set ramp_level = 15 where id = $1", [second]);
    await schedule(w.db, at("02", "11:00"));
    await as(w.db, w.adminId)("select public.set_email_template_version_status($1, 'retire', 'Withdrawn for review')", [lonely.versionId]);
    await drainJobs(w.db);
    // As for sequences, the gate stops the enrolment (template unavailable) and the email is cancelled unsent.
    const stopped = await w.db.query<{ status: string; sent_at: string | null; stop_reason: string | null }>(
      `select m.status, m.sent_at, e.stop_reason from public.email_messages m join public.campaign_enrolments e on e.id = m.enrolment_id
       where m.campaign_id = $1`,
      [second],
    );
    expect(stopped.rows.length).toBeGreaterThan(0);
    expect(stopped.rows.every((m) => m.status === "cancelled" && m.sent_at === null && m.stop_reason === "template_unavailable")).toBe(true);
    const before = await w.db.query<{ n: number }>("select count(*)::int as n from public.campaign_enrolments where campaign_id = $1", [second]);
    await schedule(w.db, at("02", "11:59"));
    const after = await w.db.query<{ n: number }>("select count(*)::int as n from public.campaign_enrolments where campaign_id = $1", [second]);
    expect(after.rows[0]!.n).toBe(before.rows[0]!.n);
    const exception = await w.db.query<{ n: number }>(
      "select count(*)::int as n from public.exception_records where category = 'outreach.template' and entity_id = $1",
      [second],
    );
    expect(exception.rows[0]!.n).toBe(1);
  });
});

describe("testing without contacting anyone (§8.2)", () => {
  it("really sends at most 20 programme emails a day to the test inbox; the rest are simulated", async () => {
    const w = await world();
    const real = await realIdentity(w);
    await as(w.db, w.ownerId)("select public.set_test_inbox($1, $2, true, 'Owner checks real delivery to the inbox')", [w.orgId, TEST_INBOX]);
    await insertBusinesses(w.db, w.orgId, plainBusinesses(25, "Inbox"));
    const campaign = await createProgramme(w, { identityId: real });
    await w.db.query("update public.email_campaigns set ramp_level = 15 where id = $1", [campaign]);
    await schedule(w.db, at("02", "10:59"));

    // The deployment allows live side effects here, and a fake provider stands in for MailerSend.
    const delivered: OutboundEmail[] = [];
    const fake: EmailProvider = {
      key: "mailersend",
      isSimulated: false,
      async send(message) {
        delivered.push(message);
        return { providerMessageId: `fake_${message.messageId}` };
      },
    };
    const handler = createEmailSendHandler({
      resolveProvider: (key, mode) => (key === "mailersend" && mode === "live" ? fake : new SimulatedEmailProvider()),
      deploymentLive: () => true,
      unsubscribeLinks: () => ({ url: "https://crm.example/u/token", oneClickUrl: "https://crm.example/api/unsubscribe?token=t" }),
      logoUrl: () => null,
    });
    const registry = new Map(testRegistry);
    registry.set(handler.key, handler as JobHandler<unknown>);
    await drainJobs(w.db, { registry });

    const r = await w.db.query<{ send_mode: string; provider_key: string; n: number }>(
      "select send_mode, provider_key, count(*)::int as n from public.email_messages where campaign_id = $1 and sent_at is not null group by 1, 2 order by 1",
      [campaign],
    );
    expect(r.rows).toEqual([
      { send_mode: "live", provider_key: "mailersend", n: 20 },
      { send_mode: "simulation", provider_key: "simulated", n: 5 },
    ]);
    expect(delivered.length).toBe(20);
    expect(delivered.every((m) => m.to.address === TEST_INBOX && m.isTest === true)).toBe(true);
    const leaked = await w.db.query<{ n: number }>(
      "select count(*)::int as n from public.email_messages where campaign_id = $1 and (test_inbox_address is distinct from $2 or not is_test)",
      [campaign, TEST_INBOX],
    );
    expect(leaked.rows[0]!.n, "every email's actual recipient is the test inbox").toBe(0);
    // Test email starts no warm-up and does not count toward the identity's reputation.
    const si = await w.db.query<{ status: string; warmup_started_on: string | null; rep: { sent: number } }>(
      "select status, warmup_started_on, private.identity_reputation(id, 7) as rep from public.sending_identities where id = $1",
      [real],
    );
    expect(si.rows[0]).toMatchObject({ status: "approved", warmup_started_on: null, rep: { sent: 0 } });
    const page = await one<{ test_inbox: { live: boolean; live_today: number; live_cap: number } }>(
      w.db, w.ownerId, "select public.get_outreach_programme($1) as v", [campaign],
    );
    expect(page.test_inbox).toEqual({ live: true, live_today: 20, live_cap: 20 });
  });

  it("never counts simulated email toward a real identity's reputation, warm-up or daily cap", async () => {
    const w = await world({ simulation: { hard_bounce_rate: 1 } });
    const real = await realIdentity(w);
    // Defaults a real identity would have: 90 s between emails, 10 a minute, a 20-a-day warm-up start.
    await w.db.query("update public.sending_identities set min_gap_seconds = 90, per_minute_limit = 10 where id = $1", [real]);
    await insertBusinesses(w.db, w.orgId, plainBusinesses(60, "Bounce"));
    const campaign = await createProgramme(w, { identityId: real });
    await w.db.query("update public.email_campaigns set ramp_level = 15 where id = $1", [campaign]);
    await schedule(w.db, at("02", "10:59"));
    await drainJobs(w.db);
    const sent = await w.db.query<{ n: number; bounced: number }>(
      "select count(*)::int as n, count(*) filter (where status = 'bounced')::int as bounced from public.email_messages where campaign_id = $1 and sent_at is not null",
      [campaign],
    );
    expect(sent.rows[0], "all 60 went out in simulation, past the 20-a-day warm-up, without pacing").toEqual({ n: 60, bounced: 60 });
    await w.db.query("select private.check_identity_reputation($1)", [real]);
    const si = await w.db.query<{ status: string; warmup_started_on: string | null; rep: { sent: number } }>(
      "select status, warmup_started_on, private.identity_reputation(id, 7) as rep from public.sending_identities where id = $1",
      [real],
    );
    expect(si.rows[0]).toMatchObject({ status: "approved", warmup_started_on: null, rep: { sent: 0 } });
    // The programme's own ramp health does count them.
    const page = await one<{ health: { sent: number; hard_bounced: number; bounce_bp: number } }>(
      w.db, w.ownerId, "select public.get_outreach_programme($1) as v", [campaign],
    );
    expect(page.health).toMatchObject({ sent: 60, hard_bounced: 60, bounce_bp: 10000 });
  });

  it("simulates opens and clicks and reports the funnel per cycle and per template version", async () => {
    const w = await world({ simulation: { open_rate: 1, click_rate: 1 } });
    const [a, b] = await insertBusinesses(w.db, w.orgId, plainBusinesses(3, "Funnel"));
    const campaign = await createProgramme(w);
    await w.db.query("update public.email_campaigns set ramp_level = 15 where id = $1", [campaign]);
    await schedule(w.db, at("02", "10:59"));
    await drainJobs(w.db);
    // A visit from the email link and an order by one business; a reply (from the test inbox) to another.
    await w.db.query(
      `insert into public.order_page_visits (id, organisation_id, business_id, source, stage, is_test, first_seen_at)
       values (gen_random_uuid(), $1, $2, 'email', 'viewed', true, now() + interval '1 minute')`,
      [w.orgId, a],
    );
    await w.db.query(
      `insert into public.review_orders (organisation_id, order_number, business_id, contact_name, contact_email, authority_confirmed,
         pricing_version_id, unit_price_cents, gst_rate_bps, item_count, idempotency_key, order_label, status_token, is_test, created_at)
       values ($1, 1, $2, 'Pat Owner', 'pat@funnel.example', true,
               (select id from public.pricing_versions where organisation_id = $1 and status = 'active'), 1900, 0, 1,
               gen_random_uuid(), 'ORD2027-001', repeat('y', 32), true, now() + interval '2 minutes')`,
      [w.orgId, a],
    );
    const conv = await w.db.query<{ conversation_id: string }>("select conversation_id from public.email_messages where business_id = $1", [b]);
    await w.db.query(
      `insert into public.inbound_emails (organisation_id, conversation_id, business_id, provider_key, provider_event_id, from_address,
         body_sha256, match_method, match_status, category, is_test, received_at)
       values ($1, $2, $3, 'simulated', 'funnel-reply', $4, repeat('b', 64), 'alias', 'matched', 'interested', true, now() + interval '3 minutes')`,
      [w.orgId, conv.rows[0]!.conversation_id, b, TEST_INBOX],
    );
    const page = await one<{
      funnel: { by_cycle: Record<string, number>[]; by_version: Record<string, unknown>[] };
      queue: { total: number; pending: number; enrolled: number; skipped: number };
    }>(w.db, w.ownerId, "select public.get_outreach_programme($1) as v", [campaign]);
    expect(page.queue).toMatchObject({ total: 3, pending: 0, enrolled: 3, skipped: 0 });
    expect(page.funnel.by_cycle).toEqual([
      { cycle: 1, queued: 3, skipped: 0, enrolled: 3, sent: 3, delivered: 3, bounced: 0, complained: 0, opened: 3, clicked: 3, visited: 1, replied: 1, ordered: 1 },
    ]);
    expect(page.funnel.by_version).toEqual([
      expect.objectContaining({ template_version_id: w.versionId, version: 1, sent: 3, opened: 3, clicked: 3, visited: 1, replied: 1, ordered: 1 }),
    ]);
    const clicks = await w.db.query<{ n: number }>(
      "select count(*)::int as n from public.email_delivery_events where event_type = 'clicked' and url = 'https://order.example/simulated'",
    );
    expect(clicks.rows[0]!.n).toBe(3);
  });
});

describe("budget per cycle (§5.4)", () => {
  it("counts only the current cycle's email and pauses the programme when a cycle's budget is spent", async () => {
    const w = await world();
    await insertBusinesses(w.db, w.orgId, plainBusinesses(3, "Budget"));
    // 1,000 micro-dollars an email (the identity's cost): 3,000 covers one cycle of three emails.
    const campaign = await createProgramme(w, { budgetMicros: 3000, window: { start: 0, end: 24, days: [1, 2, 3, 4, 5, 6, 7], skipHolidays: false } });
    await w.db.query("update public.email_campaigns set ramp_level = 15 where id = $1", [campaign]);
    await schedule(w.db, at("02", "10:59"));
    await drainJobs(w.db);
    await schedule(w.db, at("02", "11:30"));
    expect(await campaignRow(w.db, campaign)).toMatchObject({ status: "active", cycle_spent_micros: "3000", next_cycle_on: "2027-02-03" });
    await schedule(w.db, at("03", "10:59"));
    expect((await campaignRow(w.db, campaign)).cycle_spent_micros).toBe("0");
    await drainJobs(w.db);
    const c = await campaignRow(w.db, campaign);
    expect(c).toMatchObject({ status: "active", current_cycle: 2, cycle_spent_micros: "3000" });
    const total = await w.db.query<{ total: string }>("select sum(cost_micros)::text as total from public.email_messages where campaign_id = $1", [campaign]);
    expect(total.rows[0]!.total, "6,000 in all, but 3,000 per cycle").toBe("6000");

    const tight = await createProgramme(w, { name: "Tight", budgetMicros: 2000 });
    await w.db.query("update public.email_campaigns set ramp_level = 15 where id = $1", [tight]);
    await schedule(w.db, at("04", "10:59"));
    await drainJobs(w.db);
    expect(await campaignRow(w.db, tight)).toMatchObject({ status: "paused", pause_reason: "budget_exhausted", cycle_spent_micros: "2000" });
  });
});

describe("safety", () => {
  it("refuses real (non-test) programmes and other invalid programmes", async () => {
    const w = await world();
    const base = {
      kind: "programme", name: "Real programme", sending_identity_id: w.identityId, steps: [{ template_id: w.templateId }],
    };
    const e = await expectSqlState(
      as(w.db, w.ownerId)("select public.upsert_email_campaign($1, null, $2::jsonb)", [w.orgId, JSON.stringify({ ...base, test_mode: false })]),
      "23514",
    );
    expect(e.message).toContain("go-live gates");
    await expectSqlState(
      as(w.db, w.ownerId)("select public.upsert_email_campaign($1, null, $2::jsonb)", [w.orgId, JSON.stringify({ ...base, audience: { min_score: 50 } })]),
      "22023",
    );
    await expectSqlState(
      as(w.db, w.ownerId)("select public.upsert_email_campaign($1, null, $2::jsonb)", [
        w.orgId, JSON.stringify({ ...base, steps: [{ template_id: w.templateId }, { template_id: w.templateId }] }),
      ]),
      "22023",
    );
    const id = await createProgramme(w, { activate: false });
    await expectSqlState(
      as(w.db, w.ownerId)("select public.upsert_email_campaign($1, $2, $3::jsonb)", [w.orgId, id, JSON.stringify({ ...base, test_mode: false })]),
      "23514",
    );
    await expectSqlState(
      as(w.db, w.ownerId)("select public.upsert_email_campaign($1, $2, $3::jsonb)", [w.orgId, id, JSON.stringify({ ...base, kind: "sequence" })]),
      "23514",
    );
    // Even a direct write cannot make a programme real.
    await expectSqlState(w.db.query("update public.email_campaigns set test_mode = false where id = $1", [id]), "23514");
    const row = await w.db.query<{ kind: string; test_mode: boolean; daily_send_limit: number; max_recipients: number }>(
      "select kind, test_mode, daily_send_limit, max_recipients from public.email_campaigns where id = $1",
      [id],
    );
    expect(row.rows[0]).toEqual({ kind: "programme", test_mode: true, daily_send_limit: 2000, max_recipients: 100000 });
  });

  it("shows nothing to a member without campaigns.read", async () => {
    const w = await world();
    await insertBusinesses(w.db, w.orgId, plainBusinesses(2, "Rls"));
    const campaign = await createProgramme(w);
    await schedule(w.db, at("02", "10:59"));
    const viewer = await createUser(w.db, "viewer@riq.example");
    await addMember(w.db, w.orgId, viewer, "viewer");
    for (const table of ["outreach_queue", "outreach_ramp_log", "outreach_cycles", "outreach_exclusion_rules"]) {
      const owner = await as<{ n: number }>(w.db, w.ownerId)(`select count(*)::int as n from public.${table}`);
      const seen = await as<{ n: number }>(w.db, viewer)(`select count(*)::int as n from public.${table}`);
      expect(owner[0]!.n, table).toBeGreaterThan(0);
      expect(seen[0]!.n, table).toBe(0);
    }
    await expectSqlState(as(w.db, viewer)("select public.get_outreach_programme($1)", [campaign]), "42501");
    await expectSqlState(as(w.db, viewer)("select public.list_outreach_exclusion_rules($1)", [w.orgId]), "42501");
    await expectSqlState(as(w.db, viewer)("select public.preview_outreach_programme($1, '{}'::jsonb, 2000)", [w.orgId]), "42501");
    // Another organisation's owner cannot read this organisation's programme either.
    const other = await createOrgWithOwner(w.db, "other@riq.example", "Other Co");
    await expectSqlState(as(w.db, other.userId)("select public.get_outreach_programme($1)", [campaign]), "42501");
    const rows = await asUser(w.db, other.userId, (tx) =>
      tx.query<{ n: number }>("select count(*)::int as n from public.outreach_queue where campaign_id = $1", [campaign]),
    );
    expect(rows.rows[0]!.n).toBe(0);
  });

  it("no longer stalls sequence enrolment on candidates without a usable contact", async () => {
    const w = await world();
    const noContact = await insertBusinesses(w.db, w.orgId, Array.from({ length: 205 }, (_, i) => ({ name: `Lead ${i}`, emails: [] })));
    const [withContact] = await insertBusinesses(w.db, w.orgId, [{ name: "Reachable Lead", emails: ["owner@reachable.example"] }]);
    await w.db.exec("set session_replication_role = replica");
    await w.db.query(
      `insert into public.opportunities (organisation_id, business_id, status, compliance_status, score)
       select $1, b, 'qualified', 'eligible', 90 from unnest($2::uuid[]) b`,
      [w.orgId, noContact],
    );
    await w.db.query(
      "insert into public.opportunities (organisation_id, business_id, status, compliance_status, score) values ($1, $2, 'qualified', 'eligible', 10)",
      [w.orgId, withContact],
    );
    await w.db.exec("set session_replication_role = origin");
    const sequence = await one<string>(w.db, w.ownerId, "select public.upsert_email_campaign($1, null, $2::jsonb) as v", [
      w.orgId,
      JSON.stringify({ name: "Qualified leads", sending_identity_id: w.identityId, max_recipients: 1000, steps: [{ template_version_id: w.versionId }] }),
    ]);
    await as(w.db, w.ownerId)("select public.set_email_campaign_status($1, 'submit', null)", [sequence]);
    await as(w.db, w.adminId)("select public.set_email_campaign_status($1, 'approve', null)", [sequence]);
    await as(w.db, w.ownerId)("select public.set_email_campaign_status($1, 'activate', null)", [sequence]);
    await schedule(w.db, new Date().toISOString());
    const enrolled = await w.db.query<{ business_id: string; cycle: number }>(
      "select business_id, cycle from public.campaign_enrolments where campaign_id = $1",
      [sequence],
    );
    expect(enrolled.rows).toEqual([{ business_id: withContact, cycle: 1 }]);
    // A sequence's material hash is unchanged by this migration's programme fields.
    const kind = await w.db.query<{ kind: string; follow_latest: boolean }>(
      "select c.kind, s.follow_latest from public.email_campaigns c join public.email_sequence_steps s on s.campaign_id = c.id where c.id = $1",
      [sequence],
    );
    expect(kind.rows[0]).toEqual({ kind: "sequence", follow_latest: false });
  });
});

describe("the planner (§8.2)", () => {
  it("previews the audience, the skipped businesses by reason and the cycle length at the ramp", async () => {
    const w = await world();
    await insertBusinesses(w.db, w.orgId, [
      ...plainBusinesses(10, "Plan", "NSW"),
      { name: "Plan Solicitors", state: "NSW", emails: ["law@plan.example"] },
      { name: "Plan No Mail", state: "NSW", emails: [] },
      ...plainBusinesses(3, "Elsewhere", "VIC"),
    ]);
    const preview = await one<{ audience: number; eligible: number; skipped: { reason: string; count: number }[]; projected_business_days: number; first_day_cap: number }>(
      w.db, w.ownerId, "select public.preview_outreach_programme($1, $2::jsonb, 2000, $3) as v", [w.orgId, JSON.stringify({ states: ["NSW"] }), w.identityId],
    );
    expect(preview).toMatchObject({ audience: 12, eligible: 10, first_day_cap: 50, projected_business_days: 1 });
    expect(preview.skipped).toEqual([
      { reason: "excluded:law_firm", count: 1 },
      { reason: "no_email", count: 1 },
    ]);
    await expectSqlState(as(w.db, w.ownerId)("select public.preview_outreach_programme($1, $2::jsonb, 2000)", [w.orgId, JSON.stringify({ states: ["XX"] })]), "22023");
    await expectSqlState(as(w.db, w.ownerId)("select public.preview_outreach_programme($1, '{}'::jsonb, 0)", [w.orgId]), "22023");
  });
});

describe("TypeScript mirrors", () => {
  it("ramp levels match the database", async () => {
    const w = await world();
    const r = await w.db.query<{ levels: number[]; cap: number }>("select private.outreach_ramp_levels() as levels, private.outreach_test_inbox_live_cap() as cap");
    expect(r.rows[0]!.levels).toEqual([...RAMP_LEVELS]);
    expect(r.rows[0]!.cap).toBe(20);
  });

  it("ramp decisions and cycle projections match the database", async () => {
    const w = await world();
    const cases: Parameters<typeof rampDecision>[0][] = [];
    for (const level of [1, 2, 7, 14, 15]) {
      for (const daysAtLevel of [0, 2, 3, 9]) {
        for (const [sent, hardBounced, complained] of [
          [0, 0, 0], [49, 0, 0], [50, 0, 0], [50, 1, 0], [100, 2, 0], [100, 3, 0], [100, 0, 1], [1000, 0, 1], [1000, 0, 2], [1000, 19, 0], [1000, 25, 1],
        ] as const) {
          for (const atCeiling of [false, true]) cases.push({ level, daysAtLevel, sent, hardBounced, complained, atCeiling });
        }
      }
    }
    const r = await w.db.query<{ r: { decision: string; level: number; reason: string } }>(
      `select private.outreach_ramp_decision((c ->> 'level')::int, (c ->> 'daysAtLevel')::int, (c ->> 'sent')::int,
                (c ->> 'hardBounced')::int, (c ->> 'complained')::int, (c ->> 'atCeiling')::boolean) as r
       from jsonb_array_elements($1::jsonb) with ordinality t(c, o) order by o`,
      [JSON.stringify(cases)],
    );
    expect(r.rows.map((x) => x.r)).toEqual(cases.map((c) => rampDecision(c)));

    const projections = [
      [440_000, 1, 0, 2000, null], [440_000, 1, 0, 1000, null], [10, 1, 0, 2000, null], [0, 1, 0, 2000, null],
      [5000, 5, 2, 2000, 120], [123_456, 15, 0, 2000, null], [26_175, 1, 0, 2000, null],
    ] as const;
    for (const [remaining, level, daysAt, ceiling, identityCap] of projections) {
      const p = await w.db.query<{ d: number }>("select private.outreach_project_days($1, $2, $3, $4, $5) as d", [remaining, level, daysAt, ceiling, identityCap]);
      expect(p.rows[0]!.d, `${remaining}`).toBe(projectCycleDays(remaining, level, daysAt, ceiling, identityCap));
    }
    // Reaching 2,000 a day takes 42 business days when every step is healthy.
    expect(businessDaysToCeiling(2000)).toBe(42);
    expect(projectCycleDays(26_175, 1, 0, 2000, null)).toBe(42);
    // The default programme window is 9:00 to 12:00: three hourly batches.
    expect(hourlyBatch(2000)).toBe(667);
    expect(programmeGapSeconds(90, 2000)).toBe(5);
    expect(programmeDomainHourlyLimit(20, 2000)).toBe(167);
    expect(hourlyBatch(2000, 8)).toBe(250);
  });
});
