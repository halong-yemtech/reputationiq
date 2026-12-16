/**
 * Contract test: drives every code path that emits events, then
 * validates each stored event's metadata against the TypeScript catalogue
 * (strict schemas: unknown keys fail). This is what keeps SQL-emitted
 * metadata and consumer expectations from drifting apart.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EVENT_CATALOG, EVENT_TYPES, isEventType } from "@/lib/events/catalog";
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
  // statistics.refresh_requested, estimates_refreshed; scoring.model_changed
  await as3("select public.request_statistics_refresh($1)", [p3.orgId]);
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
  const holiday = await one<string>("select public.add_public_holiday($1, '2027-03-08', 'VIC', 'Labour Day') as v", [p3.orgId]);
  await as3("select public.remove_public_holiday($1)", [holiday]);
  // order.page_changed; order.received (anonymous, as the website); order.item_decided; order.status_changed
  await as3("select public.set_order_page($1, true, 'https://www.example.com.au', 'Order page on for the contract scenario')", [p3.orgId]);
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
      JSON.stringify({ name: "Pat Owner", email: "pat@lead.example", authority_confirmed: true }),
    ]),
  );
  const orderItem = (
    await db.query<{ id: string; order_id: string }>("select id, order_id from public.review_order_items where review_id = $1", [orderReview])
  ).rows[0]!;
  await as3("select public.decide_order_item($1, 'declined', 'Not a policy breach')", [orderItem.id]);
  await as3("select public.close_review_order($1, 'decline', 'Only genuine complaints were selected')", [orderItem.order_id]);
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

  // Phase 5. The reply above ("How much would this cost?") was classified by the simulated model:
  // ai.decision_recorded, negotiation.started, negotiation.reply_requested, then a draft quote reply.
  const draft = await db.query<{ id: string; negotiation_id: string }>(
    "select id, negotiation_id from public.ai_decisions where organisation_id = $1 and kind = 'reply' and status = 'draft' limit 1",
    [p3.orgId],
  );
  expect(draft.rows[0], "the simulated model drafted a reply").toBeDefined();
  // quote.generated, negotiation.changed
  await as3("select public.approve_ai_decision($1, null)", [draft.rows[0]!.id]);
  // pricing.version_changed, terms.version_changed, ai.settings_changed
  const pricing = await one<string>("select public.upsert_pricing_version($1, null, $2::jsonb) as v", [
    p3.orgId,
    JSON.stringify({
      name: "Contract pricing", standard_unit_price_cents: 25000, minimum_unit_price_cents: 18000, max_auto_discount_bps: 1000,
      min_contribution_margin_bps: 4000, minimum_order_cents: 25000, quote_validity_days: 14, payment_terms_days: 14,
      industry_overrides: {}, volume_tiers: [{ min_qty: 3, discount_bps: 500 }], packages: [], gst_registered: true, gst_rate_bps: 1000,
    }),
  ]);
  await as3("select public.activate_pricing_version($1, 'Contract test pricing')", [pricing]);
  const terms = await one<string>("select public.save_terms_version($1, null, 'Service terms', $2) as v", [
    p3.orgId,
    "Contract test terms: fees apply only to verified removals; no removal is guaranteed.",
  ]);
  await as3("select public.set_terms_version_status($1, 'approve', 'Legal review LR-001')", [terms]);
  await as3("select public.set_ai_settings($1, $2::jsonb)", [
    p3.orgId,
    JSON.stringify({ autonomy_mode: "supervised", unattended_intents: ["answer_question"], reason: "Contract test autonomy change" }),
  ]);
  // agreement.sent, agreement.confirmed, authorisation.verified, client.created
  const quote = await db.query<{ id: string }>(
    "select id from public.quotations where negotiation_id = $1 and status = 'sent' limit 1",
    [draft.rows[0]!.negotiation_id],
  );
  const agreement = await one<string>("select public.create_agreement($1, $2, '{}'::jsonb) as v", [quote.rows[0]!.id, contactId]);
  const agreementToken = await one<string>("select public.send_agreement($1, 'https://crm.example') as v", [agreement]);
  await asService(db, (tx) =>
    tx.query("select public.accept_agreement($1, 'Pat Owner', true, true, '203.0.113.5', 'contract-test')", [agreementToken]),
  );
  const authority = await db.query<{ authority_status: string }>("select authority_status from public.agreements where id = $1", [agreement]);
  if (authority.rows[0]!.authority_status === "pending") {
    await as3("select public.verify_agreement_authority($1, 'verified', 'Phoned the listed business number')", [agreement]);
  }
  await drainJobs(db);

  // Phase 6. case.created, case.status_changed: one case per agreed review, ready for evidence once authority is verified.
  const opened = await db.query<{ id: string; status: string }>(
    "select id, status from public.review_cases where agreement_id = $1 order by case_number limit 1",
    [agreement],
  );
  expect(opened.rows[0]?.status, "a case opened and moved to evidence").toBe("awaiting_evidence");
  const caseId = opened.rows[0]!.id;
  // Maker-checker: a second person verifies evidence and approves the case.
  const checker = await createUser(db, "checker3@example.com", "Case Checker");
  await addMember(db, p3.orgId, checker, "operations");
  const asChecker = <T,>(sql: string, params: unknown[]) => asUser(db, checker, (tx) => tx.query<T>(sql, params));
  // case.evidence_changed (added, verified)
  const evidence = await one<string>(
    "select public.add_case_evidence($1, 'policy_reference', 'Google policy on conflicts of interest: reviews by former employees.', 'https://support.google.com/contributionpolicy') as v",
    [caseId],
  );
  await asChecker("select public.review_case_evidence($1, 'verified', null)", [evidence]);
  await as3("select public.save_case_justification($1, $2)", [
    caseId,
    "The reviewer is a former employee writing about their own dismissal, which Google's conflict of interest policy prohibits.",
  ]);
  await as3("select public.advance_review_case($1, 'submit_for_verification', null)", [caseId]);
  // case.approved
  await asChecker("select public.advance_review_case($1, 'approve', null)", [caseId]);
  // case.submitted (report)
  await as3("select public.confirm_case_submission($1, 'report', 'google_business_profile', 'GBP-1001', true)", [caseId]);
  // review.status_checked: the review is still returned
  await asChecker("select public.advance_review_case($1, 'request_check', null)", [caseId]);
  await drainJobs(db);
  const visible = await db.query<{ status: string }>("select status from public.review_cases where id = $1", [caseId]);
  expect(visible.rows[0]?.status, "a returned review is still visible").toBe("still_visible");
  // case.rejected, then an appeal
  await asChecker("select public.record_case_decision($1, 'rejected', 'Google emailed the business: the report was declined.', 'Email of 11 Dec')", [caseId]);
  await as3("select public.advance_review_case($1, 'appeal_eligible', 'Employment records show the reviewer was dismissed')", [caseId]);
  await as3("select public.confirm_case_submission($1, 'appeal', 'google_support_form', null, true)", [caseId]);
  // case.removal_verified (official decision): one chargeable outcome, client notified
  await asChecker("select public.record_case_decision($1, 'removed', 'Google emailed the business: the review was removed on appeal.', null)", [caseId]);
  // invoice.created: drafted at once, waiting for bank details
  await drainJobs(db);
  const draftInvoice = await db.query<{ id: string; status: string; total_cents: string }>(
    "select id, status, total_cents from public.invoices where agreement_id = $1",
    [agreement],
  );
  expect(draftInvoice.rows[0]?.status, "a draft invoice waits for bank details").toBe("draft");
  // case.reappeared: the provider still returns the review
  await db.query("update public.review_cases set last_check_at = now() - interval '2 hours' where id = $1", [caseId]);
  await asChecker("select public.advance_review_case($1, 'request_check', null)", [caseId]);
  await drainJobs(db);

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
  // invoice.status_changed (issued), then invoice.sent once the email goes
  await as3("select public.update_invoice($1, 'issue', null)", [draftInvoice.rows[0]!.id]);
  await drainJobs(db);
  const issued = await db.query<{ status: string; payment_reference: string; total_cents: string }>(
    "select status, payment_reference, total_cents from public.invoices where id = $1",
    [draftInvoice.rows[0]!.id],
  );
  expect(issued.rows[0]?.status, "the invoice email was sent").toBe("sent");
  // invoice.reminder_sent (the schedule above makes a before-due reminder due now)
  await db.query("select private.billing_hourly()");
  await drainJobs(db);
  // payment.statement_imported, payment.received, payment.reconciled; the invoice is paid and its case closes
  const today = new Date().toISOString().slice(0, 10);
  await as3("select public.import_bank_statement($1, 'statement.csv', null, $2::jsonb)", [
    p3.orgId,
    JSON.stringify([
      { date: today, amount_cents: Number(issued.rows[0]!.total_cents), description: "Transfer", reference: issued.rows[0]!.payment_reference },
      { date: today, amount_cents: 1234, description: "Unrelated deposit", payer_name: "Someone Else" },
    ]),
  ]);
  await drainJobs(db);
  const paid = await db.query<{ status: string }>("select status from public.invoices where id = $1", [draftInvoice.rows[0]!.id]);
  expect(paid.rows[0]?.status, "paid from a verified bank transaction").toBe("paid");
  // transaction.closed: every case of the agreement is final and the invoice is paid
  await as3(
    `select public.advance_review_case(c.id, 'close', 'Not pursued in the contract test')
     from public.review_cases c where c.agreement_id = $1 and c.status not in ('closed_successful', 'closed_unsuccessful', 'not_eligible')`,
    [agreement],
  );
  await db.query("select private.close_agreement_if_complete($1)", [agreement]);

  await ingest({ type: "delivery", event_id: "c-spam", provider_message_id: sent.provider_message_id, status: "complained" });
  // contact.unsubscribed, conversation.changed
  await asService(db, (tx) =>
    tx.query("select public.process_unsubscribe($1, $2, null, 'link')", [p3.orgId, otherContact]),
  );
  const conversation = await db.query<{ id: string }>("select id from public.conversations where organisation_id = $1 limit 1", [p3.orgId]);
  await as3("select public.update_conversation($1, 'take_over', null)", [conversation.rows[0]!.id]);
  await drainJobs(db);

  // Phase 8. experiment.status_changed: a first-email experiment on the contract campaign, started then stopped.
  const challengerTemplate = await one<string>(
    "select public.upsert_email_template($1, null, '{\"category\":\"initial_outreach\",\"name\":\"Intro B\"}'::jsonb) as v",
    [p3.orgId],
  );
  const challenger = await one<string>("select public.save_email_template_version($1, null, $2::jsonb) as v", [
    challengerTemplate,
    JSON.stringify({ subject: "A question for {{business_name}}", text_body: "Hi {{business_name}}.", variables: [] }),
  ]);
  await as3("select public.set_email_template_version_status($1, 'submit', null)", [challenger]);
  await as3("select public.set_email_template_version_status($1, 'approve', null)", [challenger]);
  const experiment = await one<string>("select public.create_experiment($1, $2::jsonb) as v", [
    p3.orgId,
    JSON.stringify({
      name: "Subject line test", campaign_id: emailCampaign, hypothesis: "A question in the subject raises replies",
      primary_metric: "reply", secondary_metrics: ["positive_reply"], baseline_rate: 0.05, minimum_detectable_effect: 0.03,
      alpha: 0.05, power: 0.8, min_duration_days: 7,
      arms: [
        { key: "A", label: "Current", weight: 1, template_version_id: version },
        { key: "B", label: "Question", weight: 1, template_version_id: challenger },
      ],
    }),
  ]);
  await as3("select public.update_experiment_status($1, 'start', null)", [experiment]);
  await db.query("select private.analytics_hourly()");
  await drainJobs(db);
  await as3("select public.get_experiment_results($1)", [experiment]);
  await as3("select public.update_experiment_status($1, 'stop', 'Contract test finished')", [experiment]);
  // forecast.requested, forecast.completed
  await as3("select public.request_forecast($1, 'Contract forecast', 500, 'baseline', 200, 42, 100000)", [p3.orgId]);
  await drainJobs(db);
  const forecast = await db.query<{ status: string; error: string | null }>(
    "select status, error from public.forecast_runs where organisation_id = $1",
    [p3.orgId],
  );
  expect(forecast.rows[0], "the forecast ran").toMatchObject({ status: "completed", error: null });
  // The read models execute against real rows.
  await as3("select public.get_funnel($1, null, null, 'none')", [p3.orgId]);
  await as3("select public.get_funnel($1, current_date - 90, current_date, 'industry')", [p3.orgId]);
  for (const metric of ["qualification", "delivery", "reply", "positive_reply", "agreement", "case_submission", "dispute_success", "payment", "end_to_end"]) {
    await as3("select public.get_cohorts($1, $2, 6)", [p3.orgId, metric]);
  }
  for (const kind of ["email_to_reply", "reply_to_agreement", "agreement_to_submission", "submission_to_decision", "verified_to_invoice", "invoice_to_payment"]) {
    await as3("select public.get_durations($1, $2)", [p3.orgId, kind]);
  }
  await as3("select public.get_executive_summary($1)", [p3.orgId]);
  await as3("select public.get_profitability($1, 12)", [p3.orgId]);
  await as3("select public.get_unit_economics($1, 90)", [p3.orgId]);
  await as3("select public.get_forecast_inputs($1, 1000)", [p3.orgId]);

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

  // market_map.run_started / market_map.run_finished
  const mock = await db.query<{ id: string }>("select id from public.provider_configs where organisation_id = $1 and key = 'mock'", [
    poc.orgId,
  ]);
  await asPoc("select public.start_market_map_run($1, $2, array['perth'], array['dental'], 1000000, false)", [
    poc.orgId,
    mock.rows[0]!.id,
  ]);
  await drainJobs(db);

  // place_sweep.run_started / place_sweep.run_finished
  const sweep = await asPoc<{ r: { run_id: string } }>(
    "select public.start_place_sweep($1, $2, 'rated', 'perth', array['dental'], 3.5, 1000000) as r",
    [poc.orgId, mock.rows[0]!.id],
  );
  await asPoc("select public.cancel_place_sweep($1, 'Contract test: stop early')", [sweep.rows[0]!.r.run_id]);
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

  it("exercises every catalogued event type", async () => {
    const r = await db.query<{ event_type: string }>("select distinct event_type from public.domain_events order by 1");
    expect(r.rows.map((x) => x.event_type)).toEqual([...EVENT_TYPES].sort());
  });
});
