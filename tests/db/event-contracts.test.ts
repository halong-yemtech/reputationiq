/**
 * Contract test: drives every code path that emits events, then
 * validates each stored event's metadata against the TypeScript catalogue
 * (strict schemas: unknown keys fail). This is what keeps SQL-emitted
 * metadata and consumer expectations from drifting apart.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EVENT_CATALOG, EVENT_TYPES, isEventType, RETIRED_EVENT_TYPES } from "@/lib/events/catalog";
import { readFileSync } from "node:fs";
import { convertOverpass } from "@/lib/imports/osm";
import { DEFAULT_SCORING_CONFIG } from "@/lib/intelligence/scoring";
import { runWorker } from "@/lib/jobs/worker";
import {
  addMember,
  asAnon,
  asService,
  asUser,
  createOrgWithOwner,
  createTestDatabase,
  createUser,
  makeEverythingDue,
  resumeAllControls,
  type Db,
} from "./harness";
import { createCampaign, createHttpProvider, drainJobs, setMockSettings, startRun } from "./discovery-helpers";
import { analyseBulk, seedBusinesses } from "./intelligence-helpers";
import { createPgliteJobStore, createPgliteRpc } from "./pglite-job-store";
import { echoBehaviour, registerTestHandlers, testRegistry } from "./test-handlers";

let db: Db;

beforeAll(async () => {
  db = await createTestDatabase();
  await registerTestHandlers(db);
  const { userId, orgId } = await createOrgWithOwner(db);
  const work = () =>
    runWorker({
      store: createPgliteJobStore(db),
      rpc: createPgliteRpc(db),
      registry: testRegistry,
      workerId: "contract",
      trigger: "dev",
      budgetMs: 30_000,
    });
  const as = <T,>(sql: string, params: unknown[]) => asUser(db, userId, (tx) => tx.query<T>(sql, params));

  // membership.created / membership.updated
  await createUser(db, "ops@example.com");
  const m = await as<{ id: string }>("select public.add_member_by_email($1, 'ops@example.com', 'operations') as id", [
    orgId,
  ]);
  await as("select public.update_membership($1, 'analyst', 'active')", [m.rows[0]!.id]);

  // automation.control_changed
  await as("select public.set_automation_control($1, 'payment_reminders', false, 'Reminder templates approved')", [
    orgId,
  ]);

  // system.self_test_requested / completed
  await as("select public.request_pipeline_self_test($1, 0)", [orgId]);
  await work();

  // job.dead_lettered, exception.raised, job.replayed
  await as("select public.request_pipeline_self_test($1, 3)", [orgId]);
  for (let i = 0; i < 3; i += 1) {
    await makeEverythingDue(db);
    await work();
  }
  const dl = await db.query<{ id: string }>("select id from public.dead_letter_jobs limit 1");
  await as("select public.retry_dead_letter($1, 'contract test')", [dl.rows[0]!.id]);

  // exception.status_changed
  const exc = await db.query<{ id: string }>(
    "select private.raise_exception_record($1, 'test.issue', 'info', 'Contract issue', null, '{}', null, null, null, null) as id",
    [orgId],
  );
  await as("select public.update_exception_status($1, 'acknowledged', null)", [exc.rows[0]!.id]);

  // circuit.opened / circuit.closed
  await resumeAllControls(db, orgId);
  await db.query(
    "insert into public.circuit_breakers (organisation_id, dependency_key, failure_threshold) values ($1, 'email:sandbox', 1)",
    [orgId],
  );
  await asService(db, (tx) =>
    tx.query("select public.enqueue_job($1, 'test.business_echo', '{\"mode\":\"dependency\"}'::jsonb, 'c1')", [orgId]),
  );
  await work();
  await as("select public.reset_circuit_breaker($1, 'email:sandbox', 'Recovered in contract test')", [orgId]);
  echoBehaviour.override = null;

  // Phase 2. provider.allowed_host_changed, provider.config_changed
  const acme = await createHttpProvider(db, userId, orgId);
  // discovery.campaign_changed, run_started, run_paused (budget), run_resumed, run_finished,
  // business.discovered, business.match_suggested
  const campaign = await createCampaign(db, userId, orgId, { run_budget_micros: 50_000, fallback_provider_config_id: acme });
  const run = await startRun(db, userId, campaign);
  await drainJobs(db);
  await as("select public.control_discovery_run($1, 'resume', 'More budget', 500000)", [run]);
  await drainJobs(db);
  // discovery.provider_failover
  await db.query(
    `insert into public.circuit_breakers (organisation_id, dependency_key, failure_threshold) values ($1, 'provider:mock', 1)
     on conflict (organisation_id, dependency_key) do update set failure_threshold = 1`,
    [orgId],
  );
  await setMockSettings(db, orgId, { downtime: true });
  await startRun(db, userId, campaign, true);
  await drainJobs(db);
  // business.merged, business.match_resolved
  const candidates = await db.query<{ id: string }>(
    "select id from public.business_match_candidates where status = 'pending' order by created_at limit 2",
  );
  await as("select public.resolve_match_candidate($1, 'merge', 'Contract test merge')", [candidates.rows[0]!.id]);
  await as("select public.resolve_match_candidate($1, 'distinct', 'Contract test distinct')", [candidates.rows[1]!.id]);
  // business.refresh_requested, business.refreshed
  const business = await db.query<{ id: string }>(
    `select b.id from public.businesses b
     join public.business_identifiers i on i.business_id = b.id and i.kind = 'provider_id' and i.namespace = 'acme'
     where b.status = 'active' and b.organisation_id = $1 limit 1`,
    [orgId],
  );
  await as("select public.request_business_refresh($1, 'acme')", [business.rows[0]!.id]);
  await drainJobs(db);

  // Phase 3, in a second organisation with a healthy mock provider.
  // review.analysis_requested, retrieval_finished, assessment_completed; opportunity.identified, scored
  const p3 = await createOrgWithOwner(db, "owner3@example.com", "Phase Three");
  await resumeAllControls(db, p3.orgId);
  const as3 = <T,>(sql: string, params: unknown[]) => asUser(db, p3.userId, (tx) => tx.query<T>(sql, params));
  await seedBusinesses(db, p3.userId, p3.orgId);
  await analyseBulk(db, p3.userId, p3.orgId, 200);
  // review.assessment_verified, opportunity.status_changed, opportunity.lead_updated
  const flagged = await db.query<{ id: string; opportunity_id: string }>(
    `select a.id, o.id as opportunity_id from public.review_assessments a
     join public.review_cache c on c.current_assessment_id = a.id
     join public.opportunities o on o.business_id = a.business_id
     where a.organisation_id = $1 and a.eligibility = 'potentially_eligible' limit 1`,
    [p3.orgId],
  );
  await as3("select public.verify_review_assessment($1, 'confirm', null, null)", [flagged.rows[0]!.id]);
  await as3("select public.qualify_opportunity($1, null)", [flagged.rows[0]!.opportunity_id]);
  await as3("select public.update_lead($1, '{\"next_action\":\"Call the owner\"}'::jsonb)", [flagged.rows[0]!.opportunity_id]);
  // scoring.model_changed
  const model = await as3<{ id: string }>("select public.upsert_scoring_model($1, null, $2::jsonb) as id", [
    p3.orgId,
    JSON.stringify({ name: "Contract model", config: DEFAULT_SCORING_CONFIG }),
  ]);
  await as3("select public.activate_scoring_model($1, 'Contract test activation')", [model.rows[0]!.id]);
  await drainJobs(db);

  // Phase 4, in the same organisation (its first opportunity is a qualified lead).
  const lead = await db.query<{ business_id: string }>(
    "select business_id from public.opportunities where organisation_id = $1 and status = 'qualified' limit 1",
    [p3.orgId],
  );
  const leadBusiness = lead.rows[0]!.business_id;
  const one = async <T,>(sql: string, params: unknown[]) => (await as3<{ v: T }>(sql, params)).rows[0]!.v;
  // contact.created, contact.changed, contact.suppressed, compliance.policy_changed
  const contactId = await one<string>(
    "select public.add_business_contact($1, '{\"kind\":\"email\",\"value\":\"owner@lead.example\",\"source_detail\":\"Met at a trade show\"}'::jsonb) as v",
    [leadBusiness],
  );
  await as3("select public.record_marketing_consent($1, 'express', $2::jsonb)", [
    contactId,
    JSON.stringify({ kind: "form_submission", reference: "Form 1", captured_at: "2026-12-01T00:00:00Z" }),
  ]);
  const otherContact = await one<string>(
    "select public.add_business_contact($1, '{\"kind\":\"email\",\"value\":\"accounts@lead.example\",\"source_detail\":\"Business card\"}'::jsonb) as v",
    [leadBusiness],
  );
  const suppression = await one<string>(
    "select public.add_suppression_entry($1, 'address', 'someone@else.example', 'staff', null) as v",
    [p3.orgId],
  );
  await as3("select public.remove_suppression_entry($1, 'Entered by mistake today')", [suppression]);
  await as3("select public.set_outreach_policy($1, false, null, 'Policy confirmed off for now')", [p3.orgId]);
  // business.contacts_requested, business.contacts_fetched
  await as3("select public.request_contact_fetch($1)", [leadBusiness]);
  // compliance.website_lookups_changed; business.email_lookup_requested, business.email_lookup_finished
  // (a synthetic business is looked up in simulation even while lookups are off)
  await db.query("update public.businesses set website_domain = coalesce(website_domain, 'lead.example') where id = $1", [
    leadBusiness,
  ]);
  await as3("select public.set_website_lookup_policy($1, false, 'Website lookups confirmed off for now')", [p3.orgId]);
  await as3("select public.request_email_lookup($1)", [leadBusiness]);
  // compliance.test_inbox_changed; email.holidays_changed (added, removed)
  await as3("select public.set_test_inbox($1, 'owner3@example.com', false, 'Test inbox for the owner''s checks')", [p3.orgId]);
  const holiday = await one<string>("select public.add_public_holiday($1, '2027-09-15', 'VIC', 'Bendigo Show Day') as v", [p3.orgId]);
  await as3("select public.remove_public_holiday($1)", [holiday]);
  // order.page_changed; order.received (anonymous, as the website); order.item_decided; order.status_changed (declined)
  await as3("select public.set_order_page($1, true, 'https://www.example.com.au', 'Order page on for the contract scenario')", [p3.orgId]);
  const orderContact = {
    name: "Pat Owner",
    email: "pat@lead.example",
    phone: "0412 345 678",
    billing: { name: "Lead Co Pty Ltd", line1: "1 Example Street", locality: "Perth", state: "WA", postcode: "6000" },
    authority_confirmed: true,
    terms_accepted: true,
  };
  const orderReview = (
    await db.query<{ id: string }>(
      `select c.id from public.review_cache c
       where c.business_id = $1 and c.rating <= 3 and c.last_observation = 'returned' and c.retain_until > now()
       order by c.published_at desc limit 1`,
      [leadBusiness],
    )
  ).rows[0]!.id;
  await asAnon(db, (tx) =>
    tx.query("select public.submit_review_order($1, $2::uuid[], $3::jsonb, gen_random_uuid())", [
      leadBusiness,
      [orderReview],
      JSON.stringify(orderContact),
    ]),
  );
  const orderItem = (
    await db.query<{ id: string; order_id: string }>("select id, order_id from public.review_order_items where review_id = $1", [orderReview])
  ).rows[0]!;
  // Declining every review declines the order.
  await as3("select public.decide_order_item($1, 'decline', null, 'Not a policy breach')", [orderItem.id]);
  const declined = await db.query<{ status: string }>("select status from public.review_orders where id = $1", [orderItem.order_id]);
  expect(declined.rows[0]?.status).toBe("declined");
  // organisation.company_profile_changed; order.authorisation_created (made by staff from the order's snapshot)
  await as3("select public.set_company_profile($1, $2::jsonb)", [p3.orgId, JSON.stringify({ brand_name: "Contract Co", abn: "53004085616" })]);
  const letter = await as3<{ v: { snapshot: unknown } }>("select public.get_order_authorisation_snapshot($1) as v", [orderItem.order_id]);
  await as3("select public.create_order_authorisation($1, $2::jsonb)", [
    orderItem.order_id,
    JSON.stringify({ snapshot: letter.rows[0]!.v.snapshot, content_base64: Buffer.from(`%PDF-1.7\n${"0".repeat(400)}`).toString("base64") }),
  ]);
  // email.identity_changed, email.template_changed
  const identity = await one<string>(
    `select public.upsert_sending_identity($1, null, $2::jsonb) as v`,
    [
      p3.orgId,
      JSON.stringify({
        label: "Sim", from_name: "Alex", from_address: "outreach@riq.example", reply_domain: "reply.riq.example",
        provider_key: "simulated", company_name: "Contract Co", postal_address: "1 Example Street, Sydney NSW 2000",
      }),
    ],
  );
  await as3("select public.set_sending_identity_status($1, 'approved', null)", [identity]);
  // email.dns_check_requested, email.dns_checked (simulated identity: no lookup)
  await as3("select public.request_identity_dns_check($1)", [identity]);
  const template = await one<string>(
    "select public.upsert_email_template($1, null, '{\"category\":\"initial_outreach\",\"name\":\"Intro\"}'::jsonb) as v",
    [p3.orgId],
  );
  const version = await one<string>("select public.save_email_template_version($1, null, $2::jsonb) as v", [
    template,
    JSON.stringify({ subject: "About {{business_name}}", text_body: "Hello {{business_name}}.", variables: [] }),
  ]);
  await as3("select public.set_email_template_version_status($1, 'submit', null)", [version]);
  await as3("select public.set_email_template_version_status($1, 'approve', null)", [version]);
  // campaign.changed; then email.blocked (no unsubscribe configuration yet)
  const emailCampaign = await one<string>("select public.upsert_email_campaign($1, null, $2::jsonb) as v", [
    p3.orgId,
    JSON.stringify({
      name: "Contract campaign", sending_identity_id: identity, send_window_start: 0, send_window_end: 24,
      send_days: [1, 2, 3, 4, 5, 6, 7], steps: [{ template_version_id: version, delay_days: 0 }],
      test_mode: false, skip_public_holidays: false,
    }),
  ]);
  for (const action of ["submit", "approve", "activate"]) {
    await as3("select public.set_email_campaign_status($1, $2, null)", [emailCampaign, action]);
  }
  await db.query("update public.automation_controls set is_paused = false where organisation_id = $1", [p3.orgId]);
  // Deterministic simulated outcomes: every email delivered, no random bounce, complaint or reply.
  await db.query(
    `insert into public.system_settings (organisation_id, key, value) values ($1, 'email.simulation', $2::jsonb)
     on conflict (organisation_id, key) do update set value = excluded.value`,
    [p3.orgId, JSON.stringify({ hard_bounce_rate: 0, soft_bounce_rate: 0, complaint_rate: 0, reply_rate: 0 })],
  );
  await db.query("select private.schedule_email_work()");
  await drainJobs(db);
  // email.sent, email.simulate_events (email.delivered); then email.bounced, email.complained by webhook
  process.env.UNSUBSCRIBE_TOKEN_SECRET = "contract-test-unsubscribe-secret-0123456789";
  process.env.APP_BASE_URL = "https://crm.example";
  const blocked = await db.query<{ id: string }>("select id from public.email_messages where status = 'blocked' limit 1");
  await as3("select public.resolve_email_message($1, 'retry', 'Unsubscribe links configured')", [blocked.rows[0]!.id]);
  await db.query("select private.schedule_email_work()");
  await drainJobs(db);
  const sent = (await db.query<{ id: string; provider_message_id: string; message_id_header: string; status: string }>(
    "select id, provider_message_id, message_id_header, status from public.email_messages where sent_at is not null limit 1",
  )).rows[0]!;
  const ingest = (event: Record<string, unknown>) =>
    asService(db, (tx) => tx.query("select public.ingest_email_event('simulated', $1::jsonb, true)", [JSON.stringify(event)]));
  await ingest({ type: "delivery", event_id: "c-del", provider_message_id: sent.provider_message_id, status: "delivered" });
  await ingest({ type: "delivery", event_id: "c-soft", provider_message_id: sent.provider_message_id, status: "bounced", bounce_type: "soft" });
  // email.received -> email.process_inbound -> email.replied, campaign.enrolment_stopped
  await ingest({
    type: "inbound",
    event_id: "c-reply",
    message: {
      message_id: "<reply-1@lead.example>", in_reply_to: sent.message_id_header, references: [sent.message_id_header],
      from_address: "owner@lead.example", to: ["outreach@riq.example"], subject: "Re: hello",
      text: "How much would this cost?", auto_submitted: false, attachments: [],
    },
  });
  await drainJobs(db);

  // pricing.version_changed
  const pricing = await one<string>("select public.upsert_pricing_version($1, null, $2::jsonb) as v", [
    p3.orgId,
    JSON.stringify({
      name: "Contract pricing", standard_unit_price_cents: 25000, minimum_unit_price_cents: 18000, max_auto_discount_bps: 1000,
      min_contribution_margin_bps: 4000, minimum_order_cents: 25000, quote_validity_days: 14, payment_terms_days: 14,
      industry_overrides: {}, volume_tiers: [{ min_qty: 3, discount_bps: 500 }], packages: [], gst_registered: true, gst_rate_bps: 1000,
    }),
  ]);
  await as3("select public.activate_pricing_version($1, 'Contract test pricing')", [pricing]);

  // Phase 7. banking.details_changed: proposed by the owner and approved by a second admin, both in MFA sessions.
  await db.query(
    `insert into public.system_settings (organisation_id, key, value) values
       ($1, 'billing.bank_change_delay_hours', '0'),
       ($1, 'billing.reminder_schedule', '{"before_due_days": 30, "overdue_days": [1, 14], "escalate_after_days": 21}')`,
    [p3.orgId],
  );
  const admin = await createUser(db, "admin3@example.com", "Second Admin");
  await addMember(db, p3.orgId, admin, "admin");
  const withMfa = <T,>(user: string, sql: string, params: unknown[]) =>
    db.transaction(async (tx) => {
      await tx.query("set local role authenticated");
      await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: user, role: "authenticated", aal: "aal2" })]);
      return tx.query<T>(sql, params);
    });
  const bank = await withMfa<{ v: string }>(p3.userId, "select public.propose_banking_details($1, $2::jsonb, $3) as v", [
    p3.orgId,
    JSON.stringify({
      bank_name: "Example Bank", account_name: "Contract Co Pty Ltd", bsb: "062-000", account_number: "12345678",
      business_name: "Contract Co Pty Ltd", abn: "51824753556", default_payment_terms_days: 14,
    }),
    "Initial company bank account",
  ]);
  await withMfa(admin, "select public.decide_banking_details($1, 'approve', 'Checked against the bank letter')", [bank.rows[0]!.v]);
  // Approved templates for invoices and reminders (bank details only through variables).
  for (const [category, body] of [
    ["payment_request", "Invoice {{invoice_number}} for {{invoice_amount}} is due on {{payment_due_date}}. Pay to {{account_name}}, BSB {{bsb}}, account {{account_number}}, reference {{payment_reference}}."],
    ["payment_reminder", "A reminder that {{invoice_amount}} on invoice {{invoice_number}} is due on {{payment_due_date}}. Reference {{payment_reference}}."],
  ] as const) {
    const tpl = await one<string>("select public.upsert_email_template($1, null, $2::jsonb) as v", [
      p3.orgId,
      JSON.stringify({ category, name: `Contract ${category}`, is_commercial: false }),
    ]);
    const ver = await one<string>("select public.save_email_template_version($1, null, $2::jsonb) as v", [
      tpl,
      JSON.stringify({
        subject: "Invoice {{invoice_number}}",
        text_body: body,
        variables: ["invoice_number", "invoice_amount", "payment_due_date", "payment_reference"]
          .concat(category === "payment_request" ? ["account_name", "bsb", "account_number"] : [])
          .map((name) => ({ name, required: true })),
      }),
    ]);
    await as3("select public.set_email_template_version_status($1, 'submit', null)", [ver]);
    await as3("select public.set_email_template_version_status($1, 'approve', null)", [ver]);
  }
  // A second order, worked through to payment. The review a person confirmed above is ordered again
  // (declined reviews are free again): order.received; order.item_decided (approved) and
  // order.status_changed (accepted); order.reported (by hand, part 1); order.review_outcome (removed).
  const confirmed = await db.query<{ review_id: string; policy: string }>(
    `select c.id as review_id, coalesce(a.verified_classification, a.classification) as policy
     from public.review_cache c join public.review_assessments a on a.id = c.current_assessment_id
     where a.id = $1`,
    [flagged.rows[0]!.id],
  );
  await asAnon(db, (tx) =>
    tx.query("select public.submit_review_order($1, $2::uuid[], $3::jsonb, gen_random_uuid())", [
      leadBusiness,
      [confirmed.rows[0]!.review_id],
      JSON.stringify(orderContact),
    ]),
  );
  const item = (
    await db.query<{ id: string; order_id: string }>(
      "select id, order_id from public.review_order_items where review_id = $1 and status = 'pending'",
      [confirmed.rows[0]!.review_id],
    )
  ).rows[0]!;
  await as3("select public.decide_order_item($1, 'approve', $2, null)", [item.id, confirmed.rows[0]!.policy]);
  await as3("select public.record_google_report($1, $2::uuid[], 'business_profile', 'GBP-1001', null)", [item.order_id, [item.id]]);
  await as3("select public.record_review_outcome($1, 'removed', 'google_decision', 'Google emailed the business: the review was removed.')", [
    item.id,
  ]);
  // invoice.created, invoice.status_changed (issued at once: bank details are active), then invoice.sent once the email goes
  const created = await one<{ invoice_id: string; issued: boolean }>("select public.create_order_invoice($1) as v", [item.order_id]);
  expect(created.issued, "issued at once with active bank details").toBe(true);
  await drainJobs(db);
  const issued = await db.query<{ status: string; payment_reference: string; total_cents: string }>(
    "select status, payment_reference, total_cents from public.invoices where id = $1",
    [created.invoice_id],
  );
  expect(issued.rows[0]?.status, "the invoice email was sent").toBe("sent");
  // invoice.reminder_sent (the schedule above makes a before-due reminder due now)
  await db.query("select private.billing_hourly()");
  await drainJobs(db);
  // payment.statement_imported, payment.received, payment.reconciled; the invoice is paid and the order completes
  const today = new Date().toISOString().slice(0, 10);
  await as3("select public.import_bank_statement($1, 'statement.csv', null, $2::jsonb)", [
    p3.orgId,
    JSON.stringify([
      { date: today, amount_cents: Number(issued.rows[0]!.total_cents), description: "Transfer", reference: issued.rows[0]!.payment_reference },
      { date: today, amount_cents: 1234, description: "Unrelated deposit", payer_name: "Someone Else" },
    ]),
  ]);
  await drainJobs(db);
  const paid = await db.query<{ status: string }>("select status from public.invoices where id = $1", [created.invoice_id]);
  expect(paid.rows[0]?.status, "paid from a verified bank transaction").toBe("paid");
  const completed = await db.query<{ status: string }>("select status from public.review_orders where id = $1", [item.order_id]);
  expect(completed.rows[0]?.status, "the order completes once Google decided and the invoice is paid").toBe("completed");
  // lead.call_logged, business.note_added
  await as3("select public.log_lead_call($1, 'reached', 'Thanked them for the payment.', null)", [leadBusiness]);
  await as3("select public.add_business_note($1, 'Happy customer; ask about new reviews in March.')", [leadBusiness]);

  // Google report emails: google_email.settings_changed; google_email.forwarding_confirmation; google_email.received
  // (matched by business and reviewer, by reference, and unmatched); google_email.changed (reference_saved,
  // confirmed, assigned, dismissed).
  const googleAddress = "google-reports@inbound.riq.example";
  await as3("select public.set_google_inbound_address($1, $2)", [p3.orgId, googleAddress]);
  const googleBusiness = (
    await db.query<{ id: string }>(
      `insert into public.businesses (organisation_id, display_name, normalised_name, state, source)
       values ($1, 'Contract Plumbing', private.normalise_business_name('Contract Plumbing'), 'WA', 'manual') returning id`,
      [p3.orgId],
    )
  ).rows[0]!.id;
  const googleOrder = (
    await db.query<{ id: string }>(
      `insert into public.review_orders (organisation_id, order_number, business_id, contact_name, contact_email, authority_confirmed,
         pricing_version_id, unit_price_cents, gst_rate_bps, item_count, idempotency_key, order_label, status_token)
       values ($1, 100, $2, 'Pat Owner', 'pat@contract.example', true,
               (select id from public.pricing_versions where organisation_id = $1 and status = 'active' limit 1), 19900, 1000, 2,
               gen_random_uuid(), 'ORD2026-100', replace(gen_random_uuid()::text, '-', '')) returning id`,
      [p3.orgId, googleBusiness],
    )
  ).rows[0]!.id;
  const googleItems: string[] = [];
  for (const [i, author] of ["Jane D.", "Bob K."].entries()) {
    const item = await db.query<{ id: string }>(
      `insert into public.review_order_items (organisation_id, order_id, provider_review_id, rating, published_at, author_label, flagged)
       values ($1, $2, $3, 1, now() - interval '20 days', $4, true) returning id`,
      [p3.orgId, googleOrder, `contract-google-${i}`, author],
    );
    googleItems.push(item.rows[0]!.id);
    await as3("select public.decide_order_item($1, 'approve', 'potential_fake_engagement', null)", [item.rows[0]!.id]);
  }
  await as3("select public.record_google_report($1, $2::uuid[], 'business_profile', null, null)", [googleOrder, googleItems]);
  const googleMail = (id: string, from: string, subject: string, text: string) =>
    ingest({
      type: "inbound",
      event_id: id,
      message: {
        message_id: `<${id}@mail.gmail.com>`, in_reply_to: null, references: [], from_address: from, to: [googleAddress],
        subject, text, auto_submitted: false, attachments: [],
      },
    });
  await googleMail(
    "c-google-setup", "forwarding-noreply@google.com", "(#123456789) Gmail Forwarding Confirmation - Receive Mail from owner@gmail.com",
    "Confirmation code: 123456789\nhttps://mail-settings.google.com/mail/vf-%5BABC%5D-xyz",
  );
  await googleMail(
    "c-google-received", "businessprofile-noreply@google.com", "We received your request",
    "We've received your request.\nCase ID: 1-2223334445556\nBusiness: Contract Plumbing\nReview by: Jane D.",
  );
  await googleMail("c-google-unmatched", "businessprofile-noreply@google.com", "About a review", "We need more information about the review.");
  await drainJobs(db);
  const googleEmail = async (eventId: string) =>
    (await db.query<{ id: string }>(
      "select g.id from public.google_report_emails g join public.inbound_emails i on i.id = g.inbound_email_id where i.provider_event_id = $1",
      [eventId],
    )).rows[0]!.id;
  await as3("select public.save_google_reference_from_email($1, '1-2223334445556')", [await googleEmail("c-google-received")]);
  await googleMail("c-google-removed", "businessprofile-noreply@google.com", "Case ID 1-2223334445556", "We've removed the review.");
  await drainJobs(db);
  await as3("select public.confirm_google_report_email($1, $2::uuid[], 'removed', null)", [await googleEmail("c-google-removed"), [googleItems[0]]]);
  const unmatchedGoogle = await googleEmail("c-google-unmatched");
  const googleReport = (await db.query<{ id: string }>("select id from public.google_reports where order_id = $1", [googleOrder])).rows[0]!.id;
  await as3("select public.assign_google_report_email($1, $2)", [unmatchedGoogle, googleReport]);
  await as3("select public.dismiss_google_report_email($1, 'Answered Google by reply')", [unmatchedGoogle]);

  // Outreach programme: outreach.exclusion_rule_changed (added, deactivated); email_campaign.cycle_completed
  // (a programme whose audience has nobody to email completes its first cycle in one scheduler pass).
  const exclusion = await one<string>("select public.add_outreach_exclusion_rule($1, $2::jsonb) as v", [
    p3.orgId,
    JSON.stringify({ kind: "domain", value: "bigcorp.com.au", reason_key: "enterprise", label: "Big Corp" }),
  ]);
  await as3("select public.set_outreach_exclusion_rule_active($1, false, 'Contract scenario: rule turned off')", [exclusion]);
  const programme = await one<string>("select public.upsert_email_campaign($1, null, $2::jsonb) as v", [
    p3.orgId,
    JSON.stringify({
      kind: "programme", name: "Contract programme", sending_identity_id: identity, test_mode: true,
      audience: { states: ["NT"], industry_keys: ["removalists"] }, steps: [{ template_id: template }],
    }),
  ]);
  await as3("select public.set_email_campaign_status($1, 'submit', null)", [programme]);
  await asUser(db, admin, (tx) => tx.query("select public.set_email_campaign_status($1, 'approve', null)", [programme]));
  await as3("select public.set_email_campaign_status($1, 'activate', null)", [programme]);
  await db.query("select private.schedule_email_work()");
  const cycle = await db.query<{ cycle_completed_at: string | null }>("select cycle_completed_at from public.email_campaigns where id = $1", [programme]);
  expect(cycle.rows[0]?.cycle_completed_at, "an empty programme cycle completes").not.toBeNull();

  await ingest({ type: "delivery", event_id: "c-spam", provider_message_id: sent.provider_message_id, status: "complained" });
  // contact.unsubscribed, conversation.changed
  await asService(db, (tx) =>
    tx.query("select public.process_unsubscribe($1, $2, null, 'link')", [p3.orgId, otherContact]),
  );
  const conversation = await db.query<{ id: string }>("select id from public.conversations where organisation_id = $1 limit 1", [p3.orgId]);
  await as3("select public.update_conversation($1, 'take_over', null)", [conversation.rows[0]!.id]);
  await drainJobs(db);

  // The sales figures execute against real rows.
  await as3("select public.get_sales_stats($1, current_date - 30, current_date, 'day')", [p3.orgId]);
  await as3("select public.get_sales_stats($1, current_date - 365, current_date, 'month')", [p3.orgId]);

  // Perth data POC, in a fresh organisation with the mock provider:
  // business.import_started / business.import_finished
  const poc = await createOrgWithOwner(db, "poc-owner@example.com", "Perth POC");
  await resumeAllControls(db, poc.orgId);
  const asPoc = <T,>(sql: string, params: unknown[]) => asUser(db, poc.userId, (tx) => tx.query<T>(sql, params));
  const imp = await asPoc<{ r: { import_id: string } }>(
    "select public.start_business_import($1, 'osm', 'Perth', 'perth-sample.overpass.json', true) as r",
    [poc.orgId],
  );
  const importId = imp.rows[0]!.r.import_id;
  const osm = convertOverpass(JSON.parse(readFileSync("tests/fixtures/imports/perth-sample.overpass.json", "utf8")), {
    defaultState: "WA",
    within: { latitude: -31.9523, longitude: 115.8613, radiusKm: 50 },
  });
  await asPoc("select public.import_business_batch($1, 1, $2::jsonb)", [importId, JSON.stringify(osm.items)]);
  await asPoc("select public.finish_business_import($1, 'completed', null)", [importId]);

  // business.place_links_requested / business.place_link_finished / business.place_link_resolved
  await asPoc("select public.request_place_links($1, $2::jsonb, 50)", [poc.orgId, JSON.stringify({ synthetic: true })]);
  await drainJobs(db);
  const linked = await db.query<{ business_id: string }>(
    "select business_id from public.business_place_links where organisation_id = $1 and status = 'linked' limit 1",
    [poc.orgId],
  );
  await asPoc("select public.resolve_place_link($1, 'reject', 'Contract test: wrong listing')", [linked.rows[0]!.business_id]);
});

afterAll(async () => {
  await db.close();
});

describe("event contracts", () => {
  it("emits only catalogued event types, each with valid metadata and entity type", async () => {
    const r = await db.query<{ event_type: string; entity_type: string; event_version: number; metadata: unknown }>(
      "select event_type, entity_type, event_version, metadata from public.domain_events order by seq",
    );
    expect(r.rows.length).toBeGreaterThan(10);
    for (const row of r.rows) {
      expect(isEventType(row.event_type), row.event_type).toBe(true);
      if (!isEventType(row.event_type)) continue;
      const def = EVENT_CATALOG[row.event_type];
      expect(row.entity_type, row.event_type).toBe(def.entityType);
      expect(row.event_version, row.event_type).toBe(def.version);
      const parsed = def.metadata.safeParse(row.metadata);
      expect(parsed.success, `${row.event_type}: ${JSON.stringify(row.metadata)}`).toBe(true);
    }
  });

  it("exercises every catalogued event type that is still emitted", async () => {
    const r = await db.query<{ event_type: string }>("select distinct event_type from public.domain_events order by 1");
    expect(r.rows.map((x) => x.event_type)).toEqual(EVENT_TYPES.filter((t) => !RETIRED_EVENT_TYPES.includes(t)).sort());
  });
});
