/**
 * End-to-end simulation engine (specification §39). Runs the complete
 * lifecycle in an in-memory database built from the real migrations, through
 * the same RPCs staff use and the same job handlers the worker runs:
 *
 *   discovery → review analysis → qualification → consent and outreach →
 *   delivery and replies → negotiation and quotes → agreements → cases,
 *   evidence, submission → Google decisions and appeals → invoices →
 *   bank statements and reconciliation → reminders → analytics.
 *
 * The world outside the system is played by seeded actors: the mock data
 * provider (failures, outages, duplicates, missing reviews), the simulated
 * email provider (bounces, complaints, replies, duplicate webhooks),
 * prospects (accepting quotes), Google (removals, rejections, appeals) and the
 * client's bank (on-time, late and missing payments, duplicate exports).
 *
 * Nothing leaves the process: the database is PGlite, providers are mocks,
 * and every record is labelled synthetic. The accelerated clock moves due
 * dates and makes queued work due rather than waiting.
 */
import { handlerRegistry } from "@/lib/jobs/registry";
import { paymentBehaviour, scenarioSchema, type Scenario, type ScenarioInput } from "@/lib/simulation/scenario";
import { Random } from "@/lib/statistics/random";
import { createCampaign, drainJobs, setMockSettings, startRun } from "../db/discovery-helpers";
import {
  addMember,
  asService,
  asUser,
  createOrgWithOwner,
  createTestDatabase,
  createUser,
  resumeAllControls,
  type Db,
} from "../db/harness";

export interface Refusal {
  step: string;
  code: string | undefined;
  message: string;
}

export interface Invariant {
  name: string;
  ok: boolean;
  detail: string;
}

export interface SimulationReport {
  scenario: Scenario;
  orgId: string;
  timings_ms: Record<string, number>;
  total_ms: number;
  counts: Record<string, number>;
  exceptions_by_category: Record<string, number>;
  refusals: Refusal[];
  invariants: Invariant[];
}

/**
 * Runs the worker until nothing is claimable. A large scenario's backlog outlasts one bounded
 * drain, and a phase that moved on early would act on half-finished work. The cap stops a job
 * that defers itself forever from hanging the run.
 */
const drain = async (db: Db) => {
  let total = 0;
  for (let pass = 0; pass < 10; pass += 1) {
    const claimed = await drainJobs(db, { registry: handlerRegistry, maxRounds: 60 });
    total += claimed;
    if (claimed === 0) break;
  }
  return total;
};

export async function runSimulation(input: ScenarioInput = {}, options: { db?: Db; log?: (line: string) => void } = {}): Promise<SimulationReport & { db: Db }> {
  const s = scenarioSchema.parse(input);
  const log = options.log ?? (() => {});
  const db = options.db ?? (await createTestDatabase());
  const rng = new Random(s.seed);
  const timings: Record<string, number> = {};
  const refusals: Refusal[] = [];
  let experimentId: string | undefined;
  let submissionDays = 1;
  const started = performance.now();

  const phase = async <T,>(name: string, fn: () => Promise<T>): Promise<T> => {
    const t0 = performance.now();
    log(`▸ ${name}`);
    try {
      return await fn();
    } finally {
      timings[name] = Math.round(performance.now() - t0);
    }
  };
  /** A staff or actor step the system may legitimately refuse; refusals are reported, not hidden. */
  const attempt = async <T,>(step: string, fn: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await fn();
    } catch (e) {
      const err = e as { code?: string; message?: string };
      refusals.push({ step, code: err.code, message: String(err.message ?? e).slice(0, 300) });
      return undefined;
    }
  };

  process.env.UNSUBSCRIBE_TOKEN_SECRET ??= "simulation-unsubscribe-secret-0123456789abcdef";
  process.env.APP_BASE_URL ??= "https://crm.simulation.example";

  // ---------------------------------------------------------------------------
  // Staff and configuration
  // ---------------------------------------------------------------------------
  const { owner, admin, checker, orgId } = await phase("setup", async () => {
    const { userId: owner, orgId } = await createOrgWithOwner(db, "owner@simulation.example", `Simulation: ${s.name}`);
    const admin = await createUser(db, "admin@simulation.example", "Second Admin");
    await addMember(db, orgId, admin, "admin");
    const checker = await createUser(db, "checker@simulation.example", "Case Checker");
    await addMember(db, orgId, checker, "operations");
    await resumeAllControls(db, orgId);
    await db.query(
      `insert into public.system_settings (organisation_id, key, value) values
         ($1, 'email.simulation', $2::jsonb),
         ($1, 'billing.bank_change_delay_hours', '0'),
         ($1, 'billing.reminder_schedule', '{"before_due_days": 3, "overdue_days": [1, 14], "escalate_after_days": 21}')
       on conflict (organisation_id, key) do update set value = excluded.value`,
      [
        orgId,
        JSON.stringify({
          hard_bounce_rate: s.hard_bounce_rate,
          soft_bounce_rate: s.soft_bounce_rate,
          complaint_rate: s.complaint_rate,
          reply_rate: s.reply_rate,
          // Message ids are random: without the seed, which prospects reply, and how, would change every run.
          seed: s.seed,
        }),
      ],
    );
    await setMockSettings(db, orgId, {
      seed: s.seed,
      businesses_per_segment: s.businesses_per_segment,
      failure_rate: s.api_failure_rate,
      duplicate_rate: s.duplicate_rate,
      missing_review_rate: s.missing_review_rate,
      downtime: false,
    });
    // Rate and spending limits are counted per real minute and day, which the accelerated clock
    // cannot reach: deferred fetches would only spin. The synthetic provider (whose costs are
    // synthetic too) gets its maximum rates and a spending limit large scenarios cannot exhaust.
    await db.query(
      `update public.provider_configs set rate_limit_per_minute = 6000, rate_limit_per_day = 1000000,
         daily_limit_micros = 10000000000, monthly_limit_micros = 100000000000
       where organisation_id = $1 and key = 'mock'`,
      [orgId],
    );
    return { owner, admin, checker, orgId };
  });

  const as = <T,>(user: string, sql: string, params: unknown[] = []) => asUser(db, user, (tx) => tx.query<T>(sql, params));
  const one = async <T,>(user: string, sql: string, params: unknown[] = []) => (await as<{ v: T }>(user, sql, params)).rows[0]!.v;
  const rows = async <T,>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
  const withMfa = <T,>(user: string, sql: string, params: unknown[]) =>
    db.transaction(async (tx) => {
      await tx.query("set local role authenticated");
      await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: user, role: "authenticated", aal: "aal2" })]);
      return tx.query<T>(sql, params);
    });

  const { outreachVersion, challengerVersion } = await phase("configure", async () => {
    const identity = await one<string>(owner, "select public.upsert_sending_identity($1, null, $2::jsonb) as v", [
      orgId,
      JSON.stringify({
        label: "Simulation", from_name: "Sam", from_address: "outreach@simulation.example", reply_domain: "reply.simulation.example",
        provider_key: "simulated", company_name: "Simulation Pty Ltd", postal_address: "1 Example Street, Sydney NSW 2000",
        // The accelerated clock does not stretch real minutes, so the simulated identity allows its maximum rate.
        daily_limit: 10000, per_minute_limit: 120,
      }),
    ]);
    await as(owner, "select public.set_sending_identity_status($1, 'approved', null)", [identity]);
    const approvedVersion = async (category: string, subject: string, body: string, variables: string[], name = `Simulation ${category}`) => {
      const tpl = await one<string>(owner, "select public.upsert_email_template($1, null, $2::jsonb) as v", [
        orgId,
        JSON.stringify({ category, name, is_commercial: category === "initial_outreach" }),
      ]);
      const ver = await one<string>(owner, "select public.save_email_template_version($1, null, $2::jsonb) as v", [
        tpl,
        JSON.stringify({ subject, text_body: body, variables: variables.map((name) => ({ name, required: true })) }),
      ]);
      await as(owner, "select public.set_email_template_version_status($1, 'submit', null)", [ver]);
      await as(admin, "select public.set_email_template_version_status($1, 'approve', null)", [ver]);
      return ver;
    };
    const outreach = await approvedVersion(
      "initial_outreach",
      "A question about {{business_name}}'s Google reviews",
      "Hello {{business_name}}. We help businesses dispute reviews that break Google's policies. Fees apply only to verified removals.",
      [],
    );
    // A challenger first email for the subject-line experiment.
    const challenger = await approvedVersion(
      "initial_outreach",
      "Quick question for {{business_name}}",
      "Hello {{business_name}}. Some Google reviews break Google's own policies, and those can be disputed. Fees apply only to verified removals.",
      [],
      "Simulation initial_outreach (question)",
    );
    await approvedVersion(
      "payment_request",
      "Invoice {{invoice_number}}",
      "Invoice {{invoice_number}} for {{invoice_amount}} is due on {{payment_due_date}}. Pay to {{account_name}}, BSB {{bsb}}, account {{account_number}}, reference {{payment_reference}}.",
      ["invoice_number", "invoice_amount", "payment_due_date", "payment_reference", "account_name", "bsb", "account_number"],
    );
    await approvedVersion(
      "payment_reminder",
      "Reminder: invoice {{invoice_number}}",
      "A reminder that {{invoice_amount}} on invoice {{invoice_number}} is due on {{payment_due_date}}. Reference {{payment_reference}}.",
      ["invoice_number", "invoice_amount", "payment_due_date", "payment_reference"],
    );
    const pricing = await one<string>(owner, "select public.upsert_pricing_version($1, null, $2::jsonb) as v", [
      orgId,
      JSON.stringify({
        name: "Simulation pricing", standard_unit_price_cents: 25000, minimum_unit_price_cents: 18000, max_auto_discount_bps: 1000,
        min_contribution_margin_bps: 4000, minimum_order_cents: 25000, quote_validity_days: 14, payment_terms_days: 14,
        industry_overrides: {}, volume_tiers: [{ min_qty: 3, discount_bps: 500 }], packages: [], gst_registered: true, gst_rate_bps: 1000,
      }),
    ]);
    await as(owner, "select public.activate_pricing_version($1, 'Simulation pricing')", [pricing]);
    const terms = await one<string>(owner, "select public.save_terms_version($1, null, 'Service terms', $2) as v", [
      orgId,
      "Simulation terms: fees apply only to verified removals; no removal is guaranteed.",
    ]);
    await as(owner, "select public.set_terms_version_status($1, 'approve', 'Simulation legal review')", [terms]);
    await as(owner, "select public.set_ai_settings($1, $2::jsonb)", [
      orgId,
      JSON.stringify({ autonomy_mode: "supervised", unattended_intents: ["answer_question"], reason: "Simulation: supervised replies" }),
    ]);
    const bank = await withMfa<{ v: string }>(owner, "select public.propose_banking_details($1, $2::jsonb, $3) as v", [
      orgId,
      JSON.stringify({
        bank_name: "Example Bank", account_name: "Simulation Pty Ltd", bsb: "062-000", account_number: "12345678",
        business_name: "Simulation Pty Ltd", abn: "51824753556", default_payment_terms_days: 14,
      }),
      "Simulation company bank account",
    ]);
    await withMfa(admin, "select public.decide_banking_details($1, 'approve', 'Simulation: checked against the bank letter')", [bank.rows[0]!.v]);
    await db.query("select private.billing_hourly()");
    // Inferred consent from published addresses stays off until a legal review approves it (recorded explicitly).
    await as(owner, "select public.set_outreach_policy($1, false, null, $2)", [orgId, "Simulation: express consent only until legal review"]);
    // A fact the AI may quote when answering questions.
    await as(owner, "select public.save_service_fact($1, 'fees', 'Fees', $2)", [
      orgId,
      "A fee applies only when Google removes a disputed review; nothing is charged otherwise.",
    ]);
    return { outreachVersion: outreach, challengerVersion: challenger };
  });

  // ---------------------------------------------------------------------------
  // Discovery: API failures, duplicates, and a run during a provider outage
  // ---------------------------------------------------------------------------
  await phase("discovery", async () => {
    const campaign = await createCampaign(db, owner, orgId, {
      name: "Simulation discovery",
      criteria: { states: s.states, industry_keys: s.industry_keys },
      page_size: s.page_size,
      max_pages_per_segment: s.max_pages_per_segment,
      run_budget_micros: 500_000_000,
    });
    await startRun(db, owner, campaign);
    await drain(db);
    if (s.provider_downtime) {
      await setMockSettings(db, orgId, { downtime: true });
      await attempt("discovery during outage", () => startRun(db, owner, campaign, true));
      await drain(db);
      await setMockSettings(db, orgId, { downtime: false });
      // The provider is back: staff close the breaker rather than wait for its cool-down.
      await attempt("reset circuit breaker", () =>
        as(owner, "select public.reset_circuit_breaker($1, 'provider:mock', 'Simulation: provider recovered')", [orgId]),
      );
    }
    // Staff resolve suggested duplicates. The mock lists a true duplicate under its original's
    // provider id plus ":d" (ground truth a person would establish by checking); otherwise the
    // same phone number decides.
    const candidates = await rows<{ id: string; same: boolean }>(
      `select c.id,
              coalesce(a.phone_e164 = b.phone_e164, false) or exists (
                select 1 from public.business_identifiers ia join public.business_identifiers ib
                  on ib.kind = 'provider_id' and (ib.value = ia.value || ':d' or ia.value = ib.value || ':d')
                where ia.kind = 'provider_id' and ia.business_id = a.id and ib.business_id = b.id) as same
       from public.business_match_candidates c
       join public.businesses a on a.id = c.business_id join public.businesses b on b.id = c.candidate_business_id
       where c.organisation_id = $1 and c.status = 'pending' order by a.display_name, b.display_name`,
      [orgId],
    );
    for (const c of candidates) {
      await attempt("resolve duplicate", () =>
        as(owner, "select public.resolve_match_candidate($1, $2, $3)", [
          c.id,
          c.same ? "merge" : "distinct",
          c.same ? "Simulation: same phone number" : "Simulation: different businesses",
        ]),
      );
    }
  });

  // ---------------------------------------------------------------------------
  // Review analysis, human verification and qualification
  // ---------------------------------------------------------------------------
  await phase("review analysis", async () => {
    // Bulk analysis takes at most 200 businesses a request and skips analysed ones, so ask until none is queued.
    for (let round = 0; round < 1000; round += 1) {
      const queued = await one<{ queued: number }>(owner, "select public.request_review_analysis_bulk($1, '{}'::jsonb, 200) as v", [orgId]);
      await drain(db);
      if (Number(queued.queued) === 0) break;
    }
    const flagged = await rows<{ id: string; opportunity_id: string | null }>(
      `select a.id, o.id as opportunity_id from public.review_assessments a
       join public.review_cache c on c.current_assessment_id = a.id
       join public.businesses b on b.id = a.business_id
       left join public.opportunities o on o.business_id = a.business_id
       where a.organisation_id = $1 and a.eligibility = 'potentially_eligible' and a.verification_status = 'unverified'
       order by b.display_name, a.id`,
      [orgId],
    );
    for (const f of flagged) await attempt("verify assessment", () => as(checker, "select public.verify_review_assessment($1, 'confirm', null, null)", [f.id]));
    await drain(db);
    const opportunities = await rows<{ id: string }>(
      `select o.id from public.opportunities o join public.businesses b on b.id = o.business_id
       where o.organisation_id = $1 and o.status in ('identified', 'assessed') and o.compliance_status = 'eligible'
       order by b.display_name limit $2`,
      [orgId, s.max_qualified],
    );
    let noted = 0;
    for (const o of opportunities) {
      const ok = await attempt("qualify opportunity", () => as(owner, "select public.qualify_opportunity($1, null)", [o.id]));
      if (ok === undefined) continue;
      noted += 1;
      await attempt("lead note", () =>
        as(owner, "select public.add_opportunity_note($1, $2)", [
          o.id,
          noted % 3 === 0
            ? "Simulation: verified reviews breach Google's policies; owner details found on the enquiry form."
            : "Simulation: qualified after checker verification; first email to follow the consent record.",
        ]),
      );
    }
  });

  // ---------------------------------------------------------------------------
  // Consent, outreach, delivery and replies (with duplicate webhooks)
  // ---------------------------------------------------------------------------
  await phase("outreach", async () => {
    const leads = await rows<{ business_id: string; slug: string }>(
      `select o.business_id, regexp_replace(lower(b.display_name), '[^a-z0-9]+', '-', 'g') as slug
       from public.opportunities o join public.businesses b on b.id = o.business_id
       where o.organisation_id = $1 and o.status = 'qualified' order by b.display_name`,
      [orgId],
    );
    let n = 0;
    for (const lead of leads) {
      n += 1;
      const contact = await attempt("add contact", () =>
        one<string>(owner, "select public.add_business_contact($1, $2::jsonb) as v", [
          lead.business_id,
          JSON.stringify({ kind: "email", value: `owner${n}@${lead.slug.slice(0, 40) || "lead"}.example`, source_detail: "Simulated enquiry form" }),
        ]),
      );
      if (!contact) continue;
      await attempt("record consent", () =>
        as(owner, "select public.record_marketing_consent($1, 'express', $2::jsonb)", [
          contact,
          JSON.stringify({ kind: "form_submission", reference: `SIM-FORM-${n}`, captured_at: new Date().toISOString() }),
        ]),
      );
    }
    const campaign = await one<string>(owner, "select public.upsert_email_campaign($1, null, $2::jsonb) as v", [
      orgId,
      JSON.stringify({
        name: "Simulation outreach", sending_identity_id: (await rows<{ id: string }>("select id from public.sending_identities where organisation_id = $1", [orgId]))[0]!.id,
        send_window_start: 0, send_window_end: 24, send_days: [1, 2, 3, 4, 5, 6, 7],
        daily_send_limit: 5000, max_recipients: 100000, budget_micros: 1_000_000_000,
        // The simulated prospects stand in for real ones: not a test campaign, and
        // sending on any day so the run never waits for a public holiday to pass.
        test_mode: false, skip_public_holidays: false,
        steps: [{ template_version_id: outreachVersion, delay_days: 0 }],
      }),
    ]);
    await as(owner, "select public.set_email_campaign_status($1, 'submit', null)", [campaign]);
    await as(admin, "select public.set_email_campaign_status($1, 'approve', null)", [campaign]);
    await as(owner, "select public.set_email_campaign_status($1, 'activate', null)", [campaign]);
    // A subject-line experiment splits the first email between the current version and a challenger.
    experimentId = await attempt("create experiment", () =>
      one<string>(owner, "select public.create_experiment($1, $2::jsonb) as v", [
        orgId,
        JSON.stringify({
          name: "Simulation subject line", campaign_id: campaign, hypothesis: "A question in the subject raises replies",
          primary_metric: "reply", secondary_metrics: ["positive_reply"], baseline_rate: 0.05, minimum_detectable_effect: 0.03,
          alpha: 0.05, power: 0.8, min_duration_days: 7,
          arms: [
            { key: "A", label: "Current", weight: 1, template_version_id: outreachVersion },
            { key: "B", label: "Question", weight: 1, template_version_id: challengerVersion },
          ],
        }),
      ]),
    );
    if (experimentId) await attempt("start experiment", () => as(owner, "select public.update_experiment_status($1, 'start', null)", [experimentId]));
    for (let i = 0; i < 1 + Math.ceil(leads.length / 50); i += 1) {
      await db.query("select private.schedule_email_work()");
      await drain(db);
    }
    // The provider sends some delivery webhooks again: the system must ignore the repeats.
    const sent = await rows<{ id: string; provider_message_id: string }>(
      "select id, provider_message_id from public.email_messages where organisation_id = $1 and provider_message_id is not null order by to_address",
      [orgId],
    );
    for (const m of sent) {
      if (rng.uniform() >= s.duplicate_webhook_rate) continue;
      await asService(db, (tx) =>
        tx.query("select public.ingest_email_event('simulated', $1::jsonb, true)", [
          JSON.stringify({ type: "delivery", event_id: `sim:${m.id}:delivery`, provider_message_id: m.provider_message_id, status: "delivered" }),
        ]),
      );
    }
    await drain(db);
  });

  // ---------------------------------------------------------------------------
  // Negotiation: staff approve the drafted replies; prospects accept or not
  // ---------------------------------------------------------------------------
  await phase("negotiation", async () => {
    const approveDrafts = async () => {
      for (let round = 0; round < 3; round += 1) {
        const drafts = await rows<{ id: string }>(
          "select id from public.ai_decisions where organisation_id = $1 and kind = 'reply' and status in ('draft', 'pending_approval') order by created_at, id",
          [orgId],
        );
        if (drafts.length === 0) return;
        for (const d of drafts) await attempt("approve drafted reply", () => as(owner, "select public.approve_ai_decision($1, null)", [d.id]));
        await drain(db);
      }
    };
    /** The prospect answers the latest email in the negotiation's thread. */
    const prospectSays = async (negotiationId: string, key: string, text: string) => {
      const thread = (
        await rows<{ contact_address: string; message_id_header: string; subject: string | null }>(
          `select c.contact_address, m.message_id_header, m.subject from public.negotiations n
           join public.conversations c on c.id = n.conversation_id
           join lateral (select x.message_id_header, x.subject from public.email_messages x
                         where x.conversation_id = c.id and x.message_id_header is not null and x.sent_at is not null
                         order by x.sent_at desc, x.created_at desc limit 1) m on true
           where n.id = $1`,
          [negotiationId],
        )
      )[0];
      if (!thread) return;
      await attempt(`prospect: ${key}`, () =>
        asService(db, (tx) =>
          tx.query("select public.ingest_email_event('simulated', $1::jsonb, true)", [
            JSON.stringify({
              type: "inbound",
              event_id: `sim-prospect:${negotiationId}:${key}`,
              message: {
                message_id: `<sim-${key}-${negotiationId}@prospect.example>`,
                in_reply_to: thread.message_id_header,
                references: [thread.message_id_header],
                from_address: thread.contact_address,
                from_name: null,
                to: ["outreach@simulation.example"],
                subject: `Re: ${thread.subject ?? "your email"}`.slice(0, 998),
                text: `[Synthetic reply] ${text}`,
                html: null,
                auto_submitted: false,
                attachments: [],
              },
            }),
          ]),
        ),
      );
    };
    await approveDrafts();
    // Interested prospects ask for a price.
    const unquoted = await rows<{ id: string }>(
      `select n.id from public.negotiations n join public.businesses b on b.id = n.business_id
       where n.organisation_id = $1 and n.status not in ('accepted', 'declined')
         and not exists (select 1 from public.quotations q where q.negotiation_id = n.id)
       order by b.display_name, n.id`,
      [orgId],
    );
    for (const n of unquoted) await prospectSays(n.id, "price", "How much would this cost for the reviews you mentioned?");
    await drain(db);
    await approveDrafts();
    // Some push back on the price; the system may only offer an approved discount, with staff approval.
    const quoted = await rows<{ id: string }>(
      `select n.id from public.negotiations n join public.businesses b on b.id = n.business_id
       where n.organisation_id = $1 and n.status not in ('accepted', 'declined')
         and exists (select 1 from public.quotations q where q.negotiation_id = n.id and q.status = 'sent')
       order by b.display_name, n.id`,
      [orgId],
    );
    for (const n of quoted) {
      if (rng.uniform() < s.counteroffer_rate) await prospectSays(n.id, "counteroffer", "That is too expensive for us. Can you do it cheaper?");
    }
    await drain(db);
    await approveDrafts();
    // Prospects accept the latest quote, or let it lapse.
    const quotes = await rows<{ id: string; contact_id: string | null }>(
      `select q.id, (select c.id from public.business_contacts c where c.business_id = q.business_id and c.status = 'active'
                     order by c.created_at limit 1) as contact_id
       from (select distinct on (q.negotiation_id) q.* from public.quotations q
             where q.organisation_id = $1 and q.status = 'sent' order by q.negotiation_id, q.created_at desc) q
       join public.businesses b on b.id = q.business_id
       order by b.display_name, q.id`,
      [orgId],
    );
    for (const q of quotes) {
      if (rng.uniform() >= s.acceptance_rate || !q.contact_id) continue;
      const agreement = await attempt("create agreement", () => one<string>(owner, "select public.create_agreement($1, $2, '{}'::jsonb) as v", [q.id, q.contact_id]));
      if (!agreement) continue;
      const token = await attempt("send agreement", () => one<string>(owner, "select public.send_agreement($1, 'https://crm.simulation.example') as v", [agreement]));
      if (!token) continue;
      await attempt("prospect accepts", () =>
        asService(db, (tx) => tx.query("select public.accept_agreement($1, 'Simulated Owner', true, true, '203.0.113.5', 'simulation')", [token])),
      );
      const authority = await rows<{ authority_status: string }>("select authority_status from public.agreements where id = $1", [agreement]);
      if (authority[0]?.authority_status === "pending") {
        await attempt("verify authority", () =>
          as(checker, "select public.verify_agreement_authority($1, 'verified', 'Simulation: phoned the listed business number')", [agreement]),
        );
      }
    }
    await drain(db);
  });

  // ---------------------------------------------------------------------------
  // Cases: evidence, maker-checker approval, submission, Google's decisions
  // ---------------------------------------------------------------------------
  await phase("cases", async () => {
    // Google submissions are capped per rolling 24 hours (no bulk reporting). When the day's quota
    // is used, the accelerated clock moves earlier submissions back a day, so the cap stays enforced
    // and the report shows how many days the reporting took.
    const ensureSubmissionCapacity = async () => {
      const r = await db.query<{ cap: number; used: number }>(
        `select private.setting_int($1, 'cases.max_submissions_per_day', 1, 200, 20) as cap,
                (select count(*)::int from public.case_submissions s
                 where s.organisation_id = $1 and s.confirmed_at > now() - interval '24 hours') as used`,
        [orgId],
      );
      if (r.rows[0]!.used < r.rows[0]!.cap) return;
      await db.transaction(async (tx) => {
        await tx.query("set local session_replication_role = replica");
        await tx.query("update public.case_submissions set confirmed_at = confirmed_at - interval '1 day' where organisation_id = $1", [orgId]);
      });
      submissionDays += 1;
    };
    const cases = await rows<{ id: string }>(
      `select c.id from public.review_cases c join public.businesses b on b.id = c.business_id
       where c.organisation_id = $1 and c.status = 'awaiting_evidence' order by b.display_name, c.case_number`,
      [orgId],
    );
    for (const c of cases) {
      const evidence = await attempt("add evidence", () =>
        one<string>(owner, "select public.add_case_evidence($1, 'policy_reference', $2, 'https://support.google.com/contributionpolicy') as v", [
          c.id,
          "Simulation: Google's prohibited and restricted content policy applies to this review.",
        ]),
      );
      if (!evidence) continue;
      await attempt("verify evidence", () => as(checker, "select public.review_case_evidence($1, 'verified', null)", [evidence]));
      await attempt("justify", () =>
        as(owner, "select public.save_case_justification($1, $2)", [
          c.id,
          "Simulation: the review appears to breach a specific Google policy, documented in the verified evidence.",
        ]),
      );
      await attempt("submit for verification", () => as(owner, "select public.advance_review_case($1, 'submit_for_verification', null)", [c.id]));
      await attempt("approve case", () => as(checker, "select public.advance_review_case($1, 'approve', null)", [c.id]));
      await ensureSubmissionCapacity();
      await attempt("confirm submission", () =>
        as(owner, "select public.confirm_case_submission($1, 'report', 'google_business_profile', $2, true)", [c.id, `SIM-GBP-${c.id.slice(0, 8)}`]),
      );
    }
    // Monitoring while Google decides (a review missing from one fetch is not a removal).
    for (const c of cases) await attempt("status check", () => as(checker, "select public.advance_review_case($1, 'request_check', null)", [c.id]));
    await drain(db);
    for (const c of cases) {
      if (rng.uniform() < s.removal_rate) {
        await attempt("Google removes", () =>
          as(checker, "select public.record_case_decision($1, 'removed', 'Simulation: Google emailed that the review was removed.', null)", [c.id]),
        );
        continue;
      }
      await attempt("Google declines", () =>
        as(checker, "select public.record_case_decision($1, 'rejected', 'Simulation: Google declined the report.', null)", [c.id]),
      );
      if (rng.uniform() < s.appeal_rate) {
        await attempt("appeal", () => as(owner, "select public.advance_review_case($1, 'appeal_eligible', 'Simulation: new evidence for an appeal')", [c.id]));
        await ensureSubmissionCapacity();
        await attempt("confirm appeal", () => as(owner, "select public.confirm_case_submission($1, 'appeal', 'google_support_form', null, true)", [c.id]));
        const won = rng.uniform() < s.appeal_success_rate;
        await attempt("appeal decision", () =>
          as(checker, "select public.record_case_decision($1, $2, $3, null)", [
            c.id,
            won ? "removed" : "rejected",
            won ? "Simulation: removed on appeal." : "Simulation: the appeal was declined.",
          ]),
        );
      }
    }
    await drain(db);
  });

  // ---------------------------------------------------------------------------
  // Invoices, bank statements, reconciliation and reminders
  // ---------------------------------------------------------------------------
  await phase("billing", async () => {
    const drafts = await rows<{ id: string }>("select id from public.invoices where organisation_id = $1 and status = 'draft' order by created_at, id", [orgId]);
    for (const d of drafts) await attempt("issue invoice", () => as(owner, "select public.update_invoice($1, 'issue', null)", [d.id]));
    await drain(db);
    const issued = await rows<{ id: string; total_cents: string; payment_reference: string; invoice_number: string }>(
      `select id, total_cents, payment_reference, invoice_number from public.invoices
       where organisation_id = $1 and status in ('issued', 'sent') order by invoice_number`,
      [orgId],
    );
    // Stratified rather than drawn per invoice, so the scenario's proportions hold even with a handful of invoices.
    const plan = issued.map((inv, i) => ({ inv, behaviour: paymentBehaviour((i + 0.5) / issued.length, s) }));
    const today = new Date().toISOString().slice(0, 10);
    const importStatement = async (label: string, lines: { amount_cents: number; reference: string; description: string }[]) => {
      if (lines.length === 0) return;
      const payload = JSON.stringify(lines.map((l) => ({ date: today, ...l })));
      await attempt(`import ${label}`, () => as(owner, "select public.import_bank_statement($1, $2, null, $3::jsonb)", [orgId, `${label}.csv`, payload]));
      if (rng.uniform() < s.duplicate_statement_rate) {
        await attempt(`re-import ${label}`, () => as(owner, "select public.import_bank_statement($1, $2, null, $3::jsonb)", [orgId, `${label}-again.csv`, payload]));
      }
      await drain(db);
    };
    // The accelerated clock moves an issued invoice's due date back. Issued invoices are immutable,
    // so the simulator (a superuser test harness, never the app) skips row triggers for this one update.
    const ageInvoices = async (ids: string[], days: number) => {
      await db.transaction(async (tx) => {
        await tx.query("set local session_replication_role = replica");
        await tx.query("update public.invoices set due_date = current_date - $2::int where id = any ($1::uuid[])", [ids, days]);
      });
    };
    // On-time payers pay now; an unrelated deposit lands in the same statement.
    await importStatement("statement-1", [
      ...plan
        .filter((p) => p.behaviour === "on_time")
        .map((p) => ({ amount_cents: Number(p.inv.total_cents), reference: p.inv.payment_reference, description: "Transfer" })),
      { amount_cents: 4321, reference: "", description: "Unrelated deposit" },
    ]);
    // The accelerated clock: the others' invoices fall overdue and reminders go out.
    const waiting = plan.filter((p) => p.behaviour !== "on_time").map((p) => p.inv.id);
    if (waiting.length > 0) {
      await ageInvoices(waiting, 2);
      await db.query("select private.billing_hourly()");
      await drain(db);
    }
    await importStatement(
      "statement-2",
      plan
        .filter((p) => p.behaviour === "late")
        .map((p) => ({ amount_cents: Number(p.inv.total_cents), reference: p.inv.payment_reference, description: "Late transfer" })),
    );
    // Unpaid invoices keep ageing until escalation.
    const unpaid = plan.filter((p) => p.behaviour === "unpaid").map((p) => p.inv.id);
    if (unpaid.length > 0) {
      await ageInvoices(unpaid, 22);
      await db.query("select private.billing_hourly()");
      await drain(db);
    }
    // Close the remaining cases of settled agreements and complete them.
    const agreements = await rows<{ id: string }>("select id from public.agreements where organisation_id = $1 order by created_at", [orgId]);
    for (const a of agreements) {
      const open = await rows<{ id: string; status: string }>(
        `select id, status from public.review_cases where agreement_id = $1
         and status not in ('closed_successful', 'closed_unsuccessful', 'not_eligible', 'removal_verified')`,
        [a.id],
      );
      for (const c of open) await attempt("close unsuccessful case", () => as(owner, "select public.advance_review_case($1, 'close', 'Simulation: not pursued further')", [c.id]));
      await db.query("select private.close_agreement_if_complete($1)", [a.id]);
    }
    await drain(db);
  });

  // ---------------------------------------------------------------------------
  // Analytics on the simulated history
  // ---------------------------------------------------------------------------
  await phase("analytics", async () => {
    await as(owner, "select public.request_statistics_refresh($1)", [orgId]);
    await db.query("select private.analytics_hourly()");
    await drain(db);
    if (experimentId) {
      await attempt("experiment results", () => as(owner, "select public.get_experiment_results($1)", [experimentId]));
      await attempt("stop experiment", () => as(owner, "select public.update_experiment_status($1, 'stop', 'Simulation finished')", [experimentId]));
    }
    // The pipeline self-test exercises the job engine end to end as an operator would before go-live.
    await attempt("pipeline self-test", () => as(owner, "select public.request_pipeline_self_test($1, 1)", [orgId]));
    await drain(db);
    await attempt("forecast", () => as(owner, "select public.request_forecast($1, 'Simulation forecast', 1000, 'baseline', 2000, $2, null)", [orgId, s.seed]));
    await drain(db);
  });

  const report = await collectReport(db, orgId, s);
  report.counts.submission_days = submissionDays;
  return { ...report, timings_ms: timings, total_ms: Math.round(performance.now() - started), refusals, db };
}

async function collectReport(db: Db, orgId: string, s: Scenario): Promise<Omit<SimulationReport, "timings_ms" | "total_ms" | "refusals">> {
  const n = async (sql: string) => Number((await db.query<{ n: string | number }>(sql, [orgId])).rows[0]!.n);
  const counts: Record<string, number> = {
    businesses_active: await n("select count(*) as n from public.businesses where organisation_id = $1 and status = 'active'"),
    businesses_merged: await n("select count(*) as n from public.businesses where organisation_id = $1 and status = 'merged'"),
    provider_requests: await n("select count(*) as n from public.provider_requests where organisation_id = $1"),
    provider_requests_failed: await n("select count(*) as n from public.provider_requests where organisation_id = $1 and status not in ('ok', 'not_found')"),
    reviews_assessed: await n("select count(*) as n from public.review_assessments where organisation_id = $1"),
    potentially_eligible: await n("select count(*) as n from public.review_assessments where organisation_id = $1 and eligibility = 'potentially_eligible'"),
    qualified: await n("select count(*) as n from public.opportunities where organisation_id = $1 and qualified_at is not null"),
    emails_sent: await n("select count(*) as n from public.email_messages where organisation_id = $1 and sent_at is not null"),
    emails_delivered: await n("select count(*) as n from public.email_messages where organisation_id = $1 and delivered_at is not null"),
    emails_bounced: await n("select count(*) as n from public.email_messages where organisation_id = $1 and bounced_at is not null"),
    emails_complained: await n("select count(*) as n from public.email_messages where organisation_id = $1 and status = 'complained'"),
    delivery_events: await n("select count(*) as n from public.email_delivery_events where organisation_id = $1"),
    replies: await n("select count(*) as n from public.inbound_emails where organisation_id = $1"),
    negotiations: await n("select count(*) as n from public.negotiations where organisation_id = $1"),
    quotes_sent: await n("select count(*) as n from public.quotations where organisation_id = $1 and status <> 'draft'"),
    agreements: await n("select count(*) as n from public.agreements where organisation_id = $1 and accepted_at is not null"),
    cases: await n("select count(*) as n from public.review_cases where organisation_id = $1"),
    cases_submitted: await n("select count(*) as n from public.review_cases where organisation_id = $1 and submitted_at is not null"),
    cases_removed: await n("select count(*) as n from public.case_outcomes where organisation_id = $1"),
    invoices_issued: await n("select count(*) as n from public.invoices where organisation_id = $1 and invoice_number is not null"),
    invoices_paid: await n("select count(*) as n from public.invoices where organisation_id = $1 and status = 'paid'"),
    invoices_overdue: await n("select count(*) as n from public.invoices where organisation_id = $1 and status = 'overdue'"),
    reminders_sent: await n("select count(*) as n from public.invoice_reminders where organisation_id = $1"),
    bank_transactions: await n("select count(*) as n from public.bank_transactions where organisation_id = $1"),
    agreements_completed: await n("select count(*) as n from public.agreements where organisation_id = $1 and status = 'completed'"),
    costs_micros: await n("select coalesce(sum(amount_micros), 0) as n from public.cost_events where organisation_id = $1"),
    events: await n("select count(*) as n from public.domain_events where organisation_id = $1"),
    jobs_succeeded: await n("select count(*) as n from public.background_jobs where organisation_id = $1 and status = 'succeeded'"),
    jobs_dead_lettered: await n("select count(*) as n from public.background_jobs where organisation_id = $1 and status = 'dead_lettered'"),
  };
  const exceptions = await db.query<{ category: string; n: string }>(
    "select category, count(*) as n from public.exception_records where organisation_id = $1 group by 1 order by 1",
    [orgId],
  );
  return {
    scenario: s,
    orgId,
    counts,
    exceptions_by_category: Object.fromEntries(exceptions.rows.map((r) => [r.category, Number(r.n)])),
    invariants: await checkInvariants(db, orgId),
  };
}

/** Properties that must hold whatever the scenario (fail closed, no fabrication, money integrity). */
export async function checkInvariants(db: Db, orgId: string): Promise<Invariant[]> {
  const n = async (sql: string) => Number((await db.query<{ n: string | number }>(sql, [orgId])).rows[0]!.n);
  const out: Invariant[] = [];
  const check = (name: string, bad: number, what: string) => out.push({ name, ok: bad === 0, detail: bad === 0 ? "ok" : `${bad} ${what}` });

  // Every record the simulation produced is labelled synthetic.
  const tables = (
    await db.query<{ table_name: string }>(
      `select c.table_name from information_schema.columns c
       join information_schema.columns o on o.table_schema = c.table_schema and o.table_name = c.table_name and o.column_name = 'organisation_id'
       where c.table_schema = 'public' and c.column_name = 'is_synthetic'
         -- Configuration and operations (staff settings, bank details, jobs, the event log) are not simulated data.
         and c.table_name not in ('banking_details', 'background_jobs', 'domain_events')
       order by 1`,
    )
  ).rows.map((r) => r.table_name);
  let unlabelled = 0;
  const offenders: string[] = [];
  for (const t of tables) {
    const bad = await n(`select count(*) as n from public.${t} where organisation_id = $1 and not is_synthetic`);
    if (bad > 0) offenders.push(`${t}: ${bad}`);
    unlabelled += bad;
  }
  out.push({ name: "every business record is labelled synthetic", ok: unlabelled === 0, detail: unlabelled === 0 ? `${tables.length} tables` : offenders.join(", ") });

  check(
    "no email used a real provider",
    await n("select count(*) as n from public.email_messages where organisation_id = $1 and provider_key is not null and provider_key <> 'simulated'"),
    "messages sent through a non-simulated provider",
  );
  check(
    "no live provider calls",
    await n("select count(*) as n from public.provider_requests r where r.organisation_id = $1 and not r.is_synthetic"),
    "provider requests not marked synthetic",
  );
  check(
    "a duplicate webhook is applied once",
    await n("select count(*) as n from (select provider_key, provider_event_id from public.email_delivery_events where organisation_id = $1 group by 1, 2 having count(*) > 1) d"),
    "provider events stored more than once",
  );
  check(
    "a removal is never assumed from a missing review",
    await n(
      `select count(*) as n from public.case_outcomes o join public.review_cases c on c.id = o.case_id
       where o.organisation_id = $1 and not (
         (o.method = 'official_decision' and c.official_decision = 'removed') or o.method = 'agreed_verification')`,
    ),
    "outcomes without an official decision or agreed verification",
  );
  check(
    "an outcome is billed at most once",
    await n(
      `select count(*) as n from (select l.case_outcome_id from public.invoice_lines l join public.invoices i on i.id = l.invoice_id
       where i.organisation_id = $1 and not l.released and l.case_outcome_id is not null group by 1 having count(*) > 1) d`,
    ),
    "outcomes on more than one live invoice line",
  );
  check(
    "invoice totals add up",
    await n(
      `select count(*) as n from public.invoices i where i.organisation_id = $1 and (i.total_cents <> i.subtotal_cents + i.gst_cents
         or i.subtotal_cents <> (select coalesce(sum(l.line_amount_cents), 0) from public.invoice_lines l where l.invoice_id = i.id and not l.released))`,
    ),
    "invoices whose lines, GST and total disagree",
  );
  check(
    "a paid invoice is backed by bank transactions",
    await n(
      `select count(*) as n from public.invoices i where i.organisation_id = $1 and i.status = 'paid'
         and i.total_cents > (select coalesce(sum(a.amount_cents), 0) from public.payment_allocations a
                              join public.bank_transactions t on t.id = a.transaction_id where a.invoice_id = i.id)`,
    ),
    "paid invoices without matching bank money",
  );
  check(
    "a bank line is imported once",
    await n(
      `select count(*) as n from (select dedupe_key from public.bank_transactions where organisation_id = $1 group by 1 having count(*) > 1) d`,
    ),
    "statement lines stored twice",
  );
  check(
    "inbound replies are labelled synthetic",
    await n("select count(*) as n from public.inbound_emails where organisation_id = $1 and not is_synthetic"),
    "unlabelled inbound emails",
  );
  return out;
}
