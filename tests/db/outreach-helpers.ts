/**
 * Fixtures for the outreach programme tests (docs/OUTREACH_PROGRAMME.md).
 * Businesses, contacts, replies and orders are inserted directly (they are
 * inputs); everything the programme does goes through its real SQL functions,
 * RPCs and the worker.
 */
import { addMember, asUser, createOrgWithOwner, createTestDatabase, createUser, resumeAllControls, type Db } from "./harness";

export interface World {
  db: Db;
  orgId: string;
  ownerId: string;
  adminId: string;
  identityId: string;
  templateId: string;
  versionId: string;
}

export const TEST_INBOX = "owner-inbox@owner.example";

export function as<T = Record<string, unknown>>(db: Db, userId: string) {
  return (sql: string, params: unknown[] = []) => asUser(db, userId, (tx) => tx.query<T>(sql, params)).then((r) => r.rows);
}

export async function one<T>(db: Db, userId: string, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await as<{ v: T }>(db, userId)(sql, params);
  return rows[0]!.v;
}

/** An organisation with an owner, a second approver, an approved simulated identity, an approved template and a test inbox. */
export async function createWorld(options: { simulation?: Record<string, number> } = {}): Promise<World> {
  const db = await createTestDatabase();
  const { userId: ownerId, orgId } = await createOrgWithOwner(db, "owner@riq.example", "Programme Co");
  const adminId = await createUser(db, "approver@riq.example", "Second Approver");
  await addMember(db, orgId, adminId, "admin");
  await resumeAllControls(db, orgId);
  // Deterministic simulated outcomes unless a test asks for others.
  await db.query(
    `insert into public.system_settings (organisation_id, key, value) values ($1, 'email.simulation', $2::jsonb)
     on conflict (organisation_id, key) do update set value = excluded.value`,
    [
      orgId,
      JSON.stringify({ hard_bounce_rate: 0, soft_bounce_rate: 0, complaint_rate: 0, reply_rate: 0, open_rate: 0, click_rate: 0, ...options.simulation }),
    ],
  );
  const identityId = await one<string>(db, ownerId, "select public.upsert_sending_identity($1, null, $2::jsonb) as v", [
    orgId,
    JSON.stringify({
      label: "Simulated", from_name: "Alex", from_address: "outreach@riq.example", reply_domain: "reply.riq.example",
      provider_key: "simulated", company_name: "Programme Co", postal_address: "1 Example Street, Sydney NSW 2000",
    }),
  ]);
  await as(db, ownerId)("select public.set_sending_identity_status($1, 'approved', null)", [identityId]);
  // Generous limits so tests are not slowed by the identity's own per-minute limit.
  await db.query("update public.sending_identities set daily_limit = 5000, per_minute_limit = 120 where id = $1", [identityId]);
  const { templateId, versionId } = await createApprovedTemplate(db, ownerId, adminId, orgId, "Programme intro");
  await as(db, ownerId)("select public.set_test_inbox($1, $2, false, 'Test inbox for programme tests')", [orgId, TEST_INBOX]);
  return { db, orgId, ownerId, adminId, identityId, templateId, versionId };
}

export async function createApprovedTemplate(db: Db, ownerId: string, adminId: string, orgId: string, name: string) {
  const templateId = await one<string>(db, ownerId, "select public.upsert_email_template($1, null, $2::jsonb) as v", [
    orgId,
    JSON.stringify({ category: "initial_outreach", name }),
  ]);
  const versionId = await approveNewVersion(db, ownerId, adminId, templateId, "About {{business_name}}");
  return { templateId, versionId };
}

export async function approveNewVersion(db: Db, ownerId: string, adminId: string, templateId: string, subject: string) {
  const versionId = await one<string>(db, ownerId, "select public.save_email_template_version($1, null, $2::jsonb) as v", [
    templateId,
    JSON.stringify({ subject, text_body: "Hello {{business_name}}.", variables: [] }),
  ]);
  await as(db, ownerId)("select public.set_email_template_version_status($1, 'submit', null)", [versionId]);
  await as(db, adminId)("select public.set_email_template_version_status($1, 'approve', null)", [versionId]);
  return versionId;
}

export interface BusinessInput {
  name: string;
  state?: string | null;
  industry?: string | null;
  website?: string | null;
  /** Email contacts, earliest first. */
  emails?: string[];
  harvested?: boolean;
  status?: "active" | "archived";
}

/** Inserts businesses (and their email contacts) directly; returns ids in input order. */
export async function insertBusinesses(db: Db, orgId: string, rows: BusinessInput[]): Promise<string[]> {
  const ids: string[] = [];
  for (const [i, b] of rows.entries()) {
    const r = await db.query<{ id: string }>(
      `insert into public.businesses (organisation_id, display_name, normalised_name, state, industry_key, website_domain, source)
       values ($1, $2, private.normalise_business_name($2), $3, $4, $5, 'manual') returning id`,
      [orgId, b.name, b.state === undefined ? "NSW" : b.state, b.industry ?? null, b.website ?? null],
    );
    const id = r.rows[0]!.id;
    for (const [j, email] of (b.emails ?? []).entries()) {
      await db.query(
        `insert into public.business_contacts (organisation_id, business_id, kind, value, source, is_harvested, created_at)
         values ($1, $2, 'email', $3, 'staff_entry', $4, now() - make_interval(secs => $5))`,
        [orgId, id, email, b.harvested ?? false, 1000 - j - i / 1000],
      );
    }
    if (b.status === "archived") await db.query("update public.businesses set status = 'archived' where id = $1", [id]);
    ids.push(id);
  }
  return ids;
}

/** Many plain businesses with one email each, in a state. */
export function plainBusinesses(count: number, prefix: string, state = "NSW"): BusinessInput[] {
  return Array.from({ length: count }, (_, i) => ({
    name: `${prefix} Plumbing ${i + 1}`,
    state,
    industry: "plumbing",
    emails: [`info@${prefix.toLowerCase()}${i + 1}.example`],
  }));
}

export interface ProgrammeOptions {
  name?: string;
  audience?: { states?: string[]; industry_keys?: string[] };
  ceiling?: number;
  budgetMicros?: number;
  /**
   * The sending window. Programmes may only send on business-day mornings (Mon–Fri, holidays
   * skipped, ending by 12:00: a table constraint), so "morning" uses the real rule. Any other
   * window (default: always open, 0–24 every day, no holidays) is for tests about something
   * else that run through the send gate, which checks the window against the real clock: it is
   * set directly in this throwaway database, with the morning constraint lifted.
   */
  window?: "morning" | { start: number; end: number; days: number[]; skipHolidays: boolean };
  identityId?: string;
  templateId?: string;
  activate?: boolean;
}

/** Creates a programme through the RPC, submits it, has the second approver approve it and activates it. */
export async function createProgramme(w: World, o: ProgrammeOptions = {}): Promise<string> {
  const window = o.window ?? { start: 0, end: 24, days: [1, 2, 3, 4, 5, 6, 7], skipHolidays: false };
  // Through the RPC with the programme's own (morning) defaults.
  const id = await one<string>(w.db, w.ownerId, "select public.upsert_email_campaign($1, null, $2::jsonb) as v", [
    w.orgId,
    JSON.stringify({
      kind: "programme",
      name: o.name ?? "Every business",
      sending_identity_id: o.identityId ?? w.identityId,
      audience: o.audience ?? {},
      daily_send_limit: o.ceiling ?? 2000,
      budget_micros: o.budgetMicros ?? 1_000_000_000,
      test_mode: true,
      steps: [{ template_id: o.templateId ?? w.templateId }],
    }),
  ]);
  if (window !== "morning") {
    // Test-only: lift the morning rule in this throwaway database, before approval.
    await w.db.exec("alter table public.email_campaigns drop constraint if exists email_campaigns_programme_morning");
    await w.db.query(
      "update public.email_campaigns set send_window_start = $2, send_window_end = $3, send_days = $4::int[], skip_public_holidays = $5 where id = $1",
      [id, window.start, window.end, window.days, window.skipHolidays],
    );
  }
  if (o.activate !== false) {
    await as(w.db, w.ownerId)("select public.set_email_campaign_status($1, 'submit', null)", [id]);
    await as(w.db, w.adminId)("select public.set_email_campaign_status($1, 'approve', null)", [id]);
    await as(w.db, w.ownerId)("select public.set_email_campaign_status($1, 'activate', null)", [id]);
  }
  return id;
}

/** One scheduler pass at a given moment. */
export async function schedule(db: Db, at: string) {
  const r = await db.query<{ r: { enrolled: number; queued: number } }>("select private.schedule_email_work($1::timestamptz) as r", [at]);
  return r.rows[0]!.r;
}

/** Inserts sent programme messages as fixtures for ramp decisions (state machine bypassed for the fixture only). */
export async function insertSentMessages(
  db: Db,
  w: World,
  campaignId: string,
  rows: { sentAt: string; count: number; status?: "delivered" | "bounced" | "complained"; bounceType?: "hard" | "soft" },
) {
  await db.exec("set session_replication_role = replica");
  try {
    await db.query(
      `insert into public.email_messages (organisation_id, kind, campaign_id, step_number, sending_identity_id, template_version_id,
         to_address, idempotency_key, status, sent_at, delivered_at, bounce_type, bounced_at, complained_at, provider_key, is_test)
       select $1, 'campaign', $2, 1, $3, $4, 'fixture' || g || '@fixture.example', 'fixture:' || gen_random_uuid(), $5,
              $6::timestamptz, case when $5 in ('delivered', 'complained') then $6::timestamptz end,
              case when $5 = 'bounced' then $7 end, case when $5 = 'bounced' then $6::timestamptz end,
              case when $5 = 'complained' then $6::timestamptz end, 'simulated', true
       from generate_series(1, $8) g`,
      [w.orgId, campaignId, w.identityId, w.versionId, rows.status ?? "delivered", rows.sentAt, rows.bounceType ?? "hard", rows.count],
    );
  } finally {
    await db.exec("set session_replication_role = origin");
  }
}

export async function queueRows(db: Db, campaignId: string, cycle = 1) {
  const r = await db.query<{ business_id: string; status: string; skip_reason: string | null; state: string }>(
    "select business_id, status, skip_reason, state from public.outreach_queue where campaign_id = $1 and cycle = $2",
    [campaignId, cycle],
  );
  return new Map(r.rows.map((x) => [x.business_id, x]));
}
