# Database schema

Source of truth: `supabase/migrations/`. This document summarises it. When they disagree, the migrations win. Fix this document in the same change.

## Migrations

| File | Contents |
| --- | --- |
| `20261211000000_extensions.sql` | `pg_cron`, `pg_net`, `pgmq`, `supabase_vault` |
| `20261211000100_foundation.sql` | Default-privilege lockdown, `private` schema, utilities (`slugify`, `is_valid_abn`), tenancy, RBAC, RLS helpers |
| `20261211000200_platform_core.sql` | Audit log, settings, feature flags, kill switches, state-machine engine, exceptions, cost categories |
| `20261211000300_event_engine.sql` | Event catalogue, domain events, outbox, handlers, subscriptions, workflows, jobs, dead letters, locks, circuit breakers, worker runs, cost ledger, pgmq queues, worker RPCs |
| `20261211000400_control_centre_api.sql` | User-facing RPCs (context, organisations, members, controls, self-test, dead letters, circuits, exceptions, settings, snapshots) |
| `20261211000500_realtime_and_schedules.sql` | Realtime broadcast trigger and policy, worker trigger via pg_net + Vault, maintenance, cron schedules |
| `20261211000600_providers.sql` | Phase 2 permissions; Australian states and industry reference data; provider configuration, capabilities and licence scope, approved destinations, request log, daily usage; the provider call gate (`provider_call_begin`/`provider_call_finish`); Vault-backed credentials; the seeded mock provider |
| `20261211000700_business_identity.sql` | Normalisation and matching functions; legal entities, businesses, locations, identifiers, match candidates, merge history, licensed provider snapshots; ingest, merge and refresh RPCs; the `business.refresh` handler |
| `20261211000800_discovery.sql` | Discovery campaigns, runs, segments, pages and coverage; run budget, checkpoint and failover logic; the `discovery.fetch_page` handler; scheduler and maintenance additions |
| `20261211000900_review_intelligence.sql` | Phase 3 review permissions and settings; review retrievals, the licensed review cache, observations, immutable versioned assessments with human verification, per-business indicators; the `review.fetch_page` and `review.assess` handlers; review scheduler; retention added to maintenance |
| `20261211001100_contacts_consent.sql` | Phase 4 contacts (staff or licensed provider fetch), append-only consent evidence, suppression, the owner-only outreach policy, `private.marketing_eligibility`; `contacts.fetch` handler |
| `20261216000200_email_deliverability.sql` | Deliverability guardrails: warm-up, pacing and receiving-domain limits on `sending_identities` (real identities only, enforced in a new `email_send_begin`); the reputation guard that suspends a real identity over its 7-day bounce or complaint limit; DNS expectations and results; `email.check_dns`; settings `email.bounce_suspend_bp`, `email.complaint_suspend_bp`, `email.reputation_min_sample` |
| `20261211001200_email_outbound.sql` | Sending identities, versioned templates, conversations, campaigns, sequence steps, enrolments, the outbound message queue and delivery events; pre-send gate RPCs; `email.send` and `email.simulate_events`; `riq-email-scheduler` |
| `20261211001300_inbound_inbox.sql` | Inbound email, webhook ingestion, deterministic inbound processing, unsubscribe, the inbox RPCs; `email.process_inbound` |
| `20261216000100_mailersend_provider.sql` | MailerSend as a sending-identity provider; delivery event type `unsubscribed`; `ingest_provider_unsubscribe` (service role) for unsubscribes recorded by the provider |
| `20261211001000_opportunities.sql` | Phase 3 opportunity permissions; versioned scoring models (seeded per organisation), probability estimates, opportunities with compliance kept apart from scoring, append-only score history and notes; the `opportunity.score`, `opportunity.rescore_sweep` and `statistics.refresh_estimates` handlers; hourly intelligence sweep |
| `20261216000600_forecast_price_fallback.sql` | `private.forecast_inputs`: with no accepted agreements, the forecast's unit price is the active pricing version's standard unit price (it was a fixed A$250); A$0, stated as an assumption, when no version is active |
| `20261215000300_website_email_lookup.sql` | Website email lookups (owner decision): the owner-only switch on `outreach_policies`, contact source `website` and `no_marketing_notice`, `website_email_lookups`, `website.find_emails`; eligibility refuses inferred consent from publication where the site says no unsolicited email |
| `20261216000300_deal_journey.sql` | Read-only deal journey: `private.deal_journey_rows` and the RPCs `get_deal_journeys`, `get_deal_journey` (first email to paid invoice, per business) |
| `20261216000500_email_preview.sql` | Email preview: `private.template_variables_for` (now also behind `email_render_variables`), the read-only RPCs `get_email_preview_context` and `get_email_message_preview` |
| `20261216000700_outreach_test_inbox.sql` | Outreach phase 1 (owner decisions): test campaigns that deliver only to the owner's test inbox (`outreach_policies.test_inbox_*`, `email_campaigns.test_mode`, `is_test` on enrolments, conversations, messages and inbound email); the phase-1 lock; `public_holidays` (seeded national and WA days to 2027) and business-day follow-up delays; per-identity open and click tracking and the `opened`/`clicked` delivery events; `upsert_sending_identity` accepts `mailersend`; RPCs `set_test_inbox`, `set_identity_tracking`, `add_public_holiday`, `remove_public_holiday`; test mail excluded from stage, journey, funnel, durations and forecast |
| `20261216000800_positive_reviews_not_cases.sql` | Positive reviews are never cases (owner decision): only reviews rated 1 to 3 stars count in `business_review_indicators` (flagged, confirmed, needs review), `opportunity_compliance`, `confirmed_cases` and the verification queue (`list_review_assessments`, `get_list_statistics`); `refresh_opportunity_compliance` disqualifies an open opportunity flagged only on 4 or 5 star reviews as `no_legitimate_cases` with no person, and reopens it when a review rated 1 to 3 stars becomes a potential case; backfills every business and opportunity |
| `20261216000900_review_orders.sql` | Website orders (owner decision): permissions `orders.read`/`orders.manage`; `order_page_settings` (owner-only switch and the website address); `review_orders` (state machine `review_order`; contact, authority tick, price snapshot, test flag, sender address) and `review_order_items` (one per review, with the assessment snapshot and a per-review decision); `{{order_url}}`; the public-role RPCs `get_order_page` and `submit_review_order` (validation, rate limits, idempotency, test orders, customer-supplied contact, sequences stopped); staff RPCs `set_order_page`, `decide_order_item`, `close_review_order`; events `order.received`, `order.item_decided`, `order.status_changed`, `order.page_changed` |
| `20261216001000_order_page_rating.sql` | `get_order_page` also returns the business's overall `rating` and `review_count`, from the newest retained listing snapshot whose licence allows `display` (null otherwise); grants unchanged |
| `20261216000400_template_else_validation.sql` | `private.validate_template_content` accepts the bare `{{else}}` of a conditional (it was refused as an unknown variable); `{{#if else}}` and unknown names are still refused |
| `20261217000100_outreach_programme.sql` | Outreach programme (owner decisions of 2026-12-17; `OUTREACH_PROGRAMME.md`): `email_campaigns.kind` (`sequence` | `programme`, test-only by constraint), cycle, ramp and per-cycle spend columns; programme steps name a template and follow its newest approved version (`email_sequence_steps.template_id`, `follow_latest`); `campaign_enrolments.cycle` with `unique (campaign_id, business_id, cycle)`; `email_messages.send_mode`; tables `outreach_queue`, `outreach_cycles`, `outreach_ramp_log` and `outreach_exclusion_rules` (seeded per organisation); the set-based queue fill (`private.outreach_classify`), the take, the ramp and cycles run by `private.schedule_email_work(p_now)`; gate changes (no opportunity check, ramp cap, programme pacing, per-cycle budget, at most 20 real test-inbox emails a day, exclusions re-checked; in-flight sends counted for the daily cap and the budget); simulated and test email no longer count toward a real identity's reputation, warm-up or daily cap; sequence enrolment no longer stalls on candidates without a usable contact; RPCs `get_outreach_programme`, `preview_outreach_programme`, `list_outreach_exclusion_rules`, `add_outreach_exclusion_rule`, `set_outreach_exclusion_rule_active`; events `email_campaign.cycle_completed`, `outreach.exclusion_rule_changed` |

## Conventions

- **UUID** primary keys (`gen_random_uuid()`), except append-only logs, which use `bigint identity` for cheap cursor pagination (`audit_logs.id`, `domain_events.seq`).
- Every tenant table has `organisation_id uuid not null references organisations on delete cascade` and an index leading with it.
- `created_at`/`updated_at` (trigger `private.set_updated_at`). State-machine tables also have `state_entered_at`, stamped by the enforcement trigger.
- Money: customer amounts in `bigint` cents (from Phase 5); operational costs in `bigint` AUD micro-dollars (`cost_micros`). Provider prices are stored in the provider's currency (micro-units) with an 8-dp FX rate, and converted to AUD micros once, when the cost is recorded.
- `is_synthetic boolean` on events, jobs, workflows, costs, provider requests, businesses, snapshots, campaigns, runs, reviews, assessments, opportunities, scores and estimates. Synthetic rows are excluded from business metrics and labelled in the UI.
- Text limits and enum-like values are enforced with `check` constraints; JSON columns check `jsonb_typeof` and size.
- Schema `private` holds helpers and internals. It is not exposed through the API (`authenticated` has `usage` only so RLS policies can call its helpers).

## Tables (78)

The outreach programme (2026-12-17, `OUTREACH_PROGRAMME.md`) adds 4: `outreach_queue` (one row per business per cycle: random position, state, status `pending`/`enrolled`/`skipped`, skip reason), `outreach_cycles` (each cycle's start, end and counts), `outreach_ramp_log` (one ramp decision per programme per business day) and `outreach_exclusion_rules` (industry, name keyword, domain, domain suffix and chain rules, with match counts). Members read them with `campaigns.read`; only definer functions write.

Phase 4 adds 14 (`EMAIL_ENGINE.md` §11): `business_contacts`, `marketing_consents`, `suppression_entries`, `outreach_policies`, `sending_identities`, `email_templates`, `email_template_versions`, `conversations`, `email_campaigns`, `email_sequence_steps`, `campaign_enrolments`, `email_messages`, `email_delivery_events`, `inbound_emails`. Consent records, suppression entries and approved template versions keep what was recorded; only verification, withdrawal or removal fields change, once. Spec §35's `marketing_consents`, `suppression_entries`, `email_templates`, `email_template_versions`, `email_campaigns`, `email_sequences` (steps), `email_queue` and `outbound_messages` (one table, `email_messages`), `inbound_messages` (`inbound_emails`), `email_threads` and `conversations` (one table), `email_events` (`email_delivery_events`) are covered; `conversation_messages` is the union of outbound and inbound mail in `get_conversation`.

### Tenancy and access
| Table | Purpose | RLS read |
| --- | --- | --- |
| `organisations` | Tenant; `execution_mode` simulation/live (default simulation); optional ABN (ATO-checked) | members |
| `profiles` | One per `auth.users` row, synced by trigger; `full_name` editable by self | self + colleagues |
| `permissions` | 18 permission keys (5 added in Phase 2: `businesses.read`, `businesses.manage`, `discovery.read`, `discovery.manage`, `providers.manage`); `is_sensitive` flag | all authenticated |
| `roles` | 7 roles with unique `rank` | all authenticated |
| `role_permissions` | Grants | all authenticated |
| `memberships` | (organisation, profile) unique; role; `active`/`suspended`; last-owner trigger | members of the org |

### Platform
| Table | Purpose | RLS read |
| --- | --- | --- |
| `audit_logs` | Append-only (trigger blocks update, delete and truncate) | `audit.read` |
| `setting_definitions` / `system_settings` | Typed, defaulted settings per organisation (monitoring thresholds in Phase 1) | all / members |
| `feature_flags` | Per-organisation flags | members |
| `automation_control_types` / `automation_controls` | Kill-switch catalogue and per-organisation state | all / members |
| `state_machines`, `state_machine_states`, `state_machine_transitions` | Data-driven state machines | all authenticated |
| `exception_records` | De-duplicated exceptions (open/acknowledged unique per `dedupe_key`) | `exceptions.read` |
| `cost_categories` | 14 cost categories (specification §32) | all authenticated |

### Event and job engine
| Table | Purpose | RLS read |
| --- | --- | --- |
| `event_types` | Event catalogue (type, version, entity type, broadcast flag) | all authenticated |
| `domain_events` | Immutable events; `seq` cursor; unique `(organisation_id, idempotency_key)`; metadata ≤ 16 KB | `events.read` |
| `outbox_events` | Transactional outbox; pending/dispatched/failed with backoff | none (service only) |
| `job_handlers` | Handler config (queue, attempts, backoff, lease, controls, dependency) | all authenticated |
| `event_subscriptions` | event type → handler | all authenticated |
| `workflow_definitions` / `workflow_stages` | Workflow catalogue, stage SLAs | all authenticated |
| `workflow_executions` | Per-instance status, timings, SLA, waiting/failure reason, retries, cost, pause | `automation.read` |
| `background_jobs` | Unique `(organisation, handler, idempotency_key)`; lease token and expiry; attempts | `automation.read` |
| `dead_letter_jobs` | Failed jobs awaiting replay or discard | `automation.read` |
| `job_locks` | Named mutual-exclusion locks with TTL | none (service only) |
| `circuit_breakers` | Per (organisation, dependency) breaker state | `automation.read` |
| `worker_runs` | Shared worker run log (no tenant column) | none directly; timing via `get_system_health` |
| `cost_events` | Cost ledger: AUD micros, original currency and minor units, FX rate (8 dp), estimate flag; unique idempotency key | `costs.read` |

pgmq queues: `jobs_critical`, `jobs_default`, `jobs_bulk` (tables `pgmq.q_*`, archives `pgmq.a_*`).

### Reference data (Phase 2)
| Table | Purpose | RLS read |
| --- | --- | --- |
| `au_states` | The 8 states and territories | all authenticated |
| `industries` | 20 industry keys used by discovery criteria and coverage | all authenticated |

### Providers (Phase 2)
| Table | Purpose | RLS read |
| --- | --- | --- |
| `provider_configs` | One per provider and organisation: kind (`mock`/`http`), status (state machine `provider_config`), base URL, auth type, Vault secret id, timeout (1–25 s), rate and concurrency limits, currency and FX rate, daily and monthly spend limits, `store_place_ids`, mock settings | `discovery.read` or `providers.manage`; **column grant excludes `credential_secret_id`** |
| `provider_capabilities` | Per (provider, capability): enabled, endpoint, method, request params, response mapping, pagination, price per request, permitted uses, `may_store`, `retention_days`, `freshness_seconds` | `discovery.read` or `providers.manage` |
| `provider_allowed_hosts` | Approved destination hosts for HTTP providers (owners only change them) | `providers.manage` |
| `provider_requests` | One row per call: capability, intended use, outcome, HTTP status, latency, unit price, currency, FX, estimated and actual cost, items, completeness, job/run/business links; unique idempotency key | `discovery.read` |
| `provider_usage_daily` | Per (provider, day): request count, error count, cost | `discovery.read` |

### Businesses (Phase 2)
| Table | Purpose | RLS read |
| --- | --- | --- |
| `legal_entities` | ABN (ATO-checked) and ACN with legal name, unique per organisation | `businesses.read` |
| `businesses` | Canonical business: display and normalised name, legal entity, parent (franchise/branch), structure, industry, categories, domain, E.164 phone, address, coordinates, status (state machine `business`: active, merged, closed), `merged_into_id`, first/last seen | `businesses.read` |
| `business_locations` | Addresses per provider listing; one primary | `businesses.read` |
| `business_identifiers` | ABN, ACN, provider ID (namespaced by provider), place ID, domain, phone; source and match rule; unique per business, and a provider listing maps to one business | `businesses.read` |
| `business_match_candidates` | Possible duplicates for review: score, signals, status (state machine `business_match_candidate`), decision and note; unique per unordered pair | `businesses.read` |
| `business_merge_history` | Append-only (trigger): kept and merged IDs, method, score, reason, snapshot of the merged record, what moved | `businesses.read` |
| `external_business_snapshots` | Licensed provider fields (rating, review count, categories, completeness) with `permitted_uses` and `retain_until`; written only when the capability allows storage | `businesses.read` |

### Discovery (Phase 2)
| Table | Purpose | RLS read |
| --- | --- | --- |
| `discovery_campaigns` | Criteria, states and industries, primary and fallback provider, schedule mode and interval, `next_run_at`, page size, max pages per segment, run budget, status (state machine `discovery_campaign`) | `discovery.read` |
| `discovery_runs` | Snapshot of the campaign at start, status (state machine `discovery_run`), budget and cost, counters, failover and resume counts, waiting, pause and failure reasons | `discovery.read` |
| `discovery_run_segments` | One per (state, industry): status, provider, page-token checkpoint, pages, empty-page streak, counts, stop reason | `discovery.read` |
| `discovery_pages` | One per recorded page; primary key (run, page_seq) makes recording idempotent | `discovery.read` |
| `discovery_coverage` | Per (state, industry): sweeps, last sweep, last run and stop reason, new businesses found | `discovery.read` |

### Review intelligence (Phase 3)
| Table | Purpose | RLS read |
| --- | --- | --- |
| `review_retrievals` | One retrieval per request: trigger, provider, page limit, pages, returned/new/changed counts, listed count, `complete` or `sample`, cost, status (state machine `review_retrieval`); one active per business | `reviews.read` |
| `review_cache` | Licensed review content (rating, text, author label, published date) kept apart from CRM records, with `permitted_uses`, `retain_until`, a `content_sha256` of `rating:text`, the latest observation and the current assessment | `reviews.read` |
| `review_observations` | Append-only: per retrieval, each stored review `returned` or (complete retrievals only) `not_returned`; never "removed" | `reviews.read` |
| `review_assessments` | Assessor output (classification, secondary classes, sentiment, category, eligibility, evidence spans, confidence, required verification, reasons, assessor key and version, input hash), immutable except the human verification columns (state machine `review_verification`); eligibility checked against `private.classification_eligibility` | `reviews.read` |
| `business_review_indicators` | Aggregates per business, no content: dataset (complete/sample/none), stars, negative share, recent negatives, flagged/confirmed/needs-review counts | `reviews.read` |

### Opportunities and statistics (Phase 3)
| Table | Purpose | RLS read |
| --- | --- | --- |
| `scoring_model_versions` | Versioned scoring configuration (weights, industry suitability, references, planning economics in cents and micros, priors, shrinkage strength), state machine `scoring_model`, one active per organisation; only drafts change. Spec §35's "statistical models and versions" for Phase 3 | `opportunities.read` or `analytics.read` |
| `probability_estimates` | Per model version, stage and segment (organisation, industry, state): prior and its source, successes/failures/pending, posterior, 95% interval, low-evidence flag, `observed` or `no_data_source`; conjugacy checked on write | `analytics.read` |
| `opportunities` | One per business: status (state machine `opportunity`), compliance status and reasons (separate from scoring), latest score and expected value, flags, model version, lead owner, next action and due date, qualification and disqualification records. `qualified` requires `eligible` (check constraint) | `opportunities.read` |
| `opportunity_scores` | Append-only score history: components, probabilities used, inputs, expected cases, revenue, costs and contribution (micros), flags, compliance at the time, model and scorer versions; one per job | `opportunities.read` |
| `opportunity_notes` | Append-only staff notes | `opportunities.read` |

### Perth data POC
| Table | Purpose | RLS read |
| --- | --- | --- |
| `business_imports` | One per open-data import: dataset (`osm`, `abr`), status (state machine `business_import`), file name, region, licence and attribution, counters (received, created, matched, enriched, candidates, unmatched, ambiguous, invalid), failure reason, `is_synthetic` | `businesses.read` |
| `business_import_batches` | Primary key (import, seq): the result of each uploaded batch (counts only), so a repeated batch is not applied twice | `businesses.read` |
| `business_place_links` | One per business: provider, status (state machine `place_link`), linked place ID, up to five candidate place IDs, candidates checked, our address-check verdicts (`match_checks`, no provider content), note, current job, run count, who resolved it; linked or uncertain requires a place ID | `businesses.read` |
| `market_areas` | Reference: key, name, state, centre, radius and population estimate (seeded with `perth`: 50 km around the CBD) | signed in |
| `market_map_runs` | One per run: provider, areas, industries, recount, cells total/done/fresh/failed, budget and cost (micros), status (state machine `market_map_run`), failure reason; one active run per organisation | `discovery.read` |
| `market_map_cells` | The run's cells (area × industry × band) in order, with status; deleted 30 days after the run finishes | `discovery.read` |
| `market_counts` | Primary key (organisation, provider, area, industry, band): the latest count, when it was observed, `retain_until`, `is_synthetic`. No listing content | `discovery.read` |
| `place_sweep_runs` | One per sweep: provider, kind (`ids` or `rated`), area, industries, rating bounds (rated only), depth limit, boxes total/done/split/capped/failed, places found and flagged, budget and cost (micros), status (state machine `place_sweep_run`), failure reason; one active sweep per organisation | `discovery.read` |
| `place_sweep_cells` | The sweep's boxes: industry, search text (ID sweeps), depth, south/west/north/east, status (`pending`, `running`, `done`, `split`, `capped`, `failed`), step, pages, result count, attempts; deleted 30 days after the sweep finishes | `discovery.read` |
| `known_places` | Primary key (organisation, provider, place ID): industries it was found under, the linked CRM business (kept in step by a trigger on `business_identifiers`), first and last seen, last sweep, `is_synthetic`. Place IDs only | `discovery.read` |
| `place_rating_flags` | Primary key and foreign key (organisation, provider, place ID) → `known_places`: industry, rating bounds matched, sweep, `observed_at`, `retain_until`, `is_synthetic`. No rating or listing content | `discovery.read` |
| `website_email_lookups` | Primary key and foreign key business: the latest website email lookup (status, domain, pages checked, addresses found and added, `no_marketing_notice`, detail, simulated, requested and checked times, last job) | `contacts.read` |

`provider_requests` gains `market_map_run_id` and `place_sweep_run_id`. Constraint `provider_configs_key_not_dataset` reserves the `dataset_` prefix for import namespaces, and `business_identifiers.source` allows `import`.

### Planned tables (specification §35)
Added by the phase that needs them: contacts and provenance (P4 with consent); consents, suppression, templates and versions, campaigns, sequences, email queue, outbound and inbound messages, threads, email events, conversations and messages (P4); AI decisions, negotiations, offers, pricing rules and versions, quotations, agreements and items, authorisations, clients (P5); review cases, evidence, approvals, report submissions, status checks, outcomes, appeals (P6); invoices and items, bank accounts, bank transactions, payments, payment matches, reminders, expenses (P7); experiments, variants, assignments, results, further statistical models (survival, forecasting), cohorts, forecasts, simulation runs (P8).

## Functions

### User RPCs (`authenticated`; every one checks permission inside)
| RPC | Permission | Effect |
| --- | --- | --- |
| `get_my_context()` | signed in | Profile and active memberships with permissions |
| `create_organisation(name, slug?)` | signed in | New org, caller becomes owner, switches seeded paused |
| `add_member_by_email(org, email, role)` | `members.manage` + rank | Adds an existing staff account |
| `update_membership(id, role, status)` | `members.manage` + rank | Role or status change; last-owner protected |
| `set_automation_control(org, key, paused, reason?)` | `automation.pause` / `automation.resume` | Kill switch; resume needs a reason; wakes deferred jobs |
| `set_workflow_execution_paused(id, paused, reason?)` | `automation.pause` / `automation.resume` | Per-workflow pause |
| `request_pipeline_self_test(org, failures 0–5)` | `jobs.manage` | Synthetic workflow + event |
| `get_deal_journeys(org)` | `negotiations.read` | Every business in the funnel with its date per stage (emailed to paid), status of its latest conversation, negotiation, agreement and invoice; at most 2,000, latest activity first |
| `get_deal_journey(business)` | `negotiations.read` | The same for one business, or null |
| `retry_dead_letter(id, note?)` | `jobs.manage` | Replay |
| `discard_dead_letter(id, note)` | `jobs.manage` | Discard (note ≥ 5) |
| `reset_circuit_breaker(org, key, note)` | `jobs.manage` | Close circuit, wake jobs |
| `update_exception_status(id, status, note?)` | `exceptions.manage` | Transition; note required to resolve or dismiss |
| `update_system_setting(org, key, value)` | `settings.manage` | Typed setting update |
| `get_control_centre_snapshot(org)` | `automation.read` | Aggregated Control Centre state |
| `get_system_health(org)` | `automation.read` | Cron status, worker run timings, trigger configured |
| `upsert_provider_config(org, id?, config)` | `providers.manage` | Create or change a provider; a material change returns an approved provider to draft |
| `set_provider_status(id, status, reason?)` | `providers.manage` | Approve (needs credential, approved host, an enabled capability with uses), suspend, retire, back to draft; reason required to suspend or retire |
| `set_provider_credential(id, secret)` | `providers.manage` | Write-only: stores the secret in Vault |
| `set_provider_allowed_host(org, host, allowed, note?)` | owner (rank ≥ 100) + `providers.manage` | Approve or remove a destination; refuses local, internal and reserved names |
| `get_provider_overview(org)` | `discovery.read` | Per-provider status, circuit, usage against limits, failures, latency |
| `list_businesses(org, filters, limit)` | `businesses.read` | Filtered, keyset-paged list |
| `get_business_detail(id)` | `businesses.read` | Record, identifiers, candidates (with `keeps_other`), snapshots, locations, merges, children |
| `list_match_candidates(org, status, limit)` | `businesses.read` | Duplicate review queue |
| `merge_businesses(kept, merged, reason)` | `businesses.manage` | Manual merge (reason ≥ 5 characters) |
| `resolve_match_candidate(id, decision, note?)` | `businesses.manage` | Merge, or mark distinct (reason ≥ 5 characters) |
| `request_business_refresh(id, provider_key)` | `businesses.manage` | Publishes `business.refresh_requested` |
| `upsert_discovery_campaign(org, id?, campaign)` | `discovery.manage` | Create or change a campaign |
| `set_discovery_campaign_status(id, status, reason?)` | `discovery.manage` | Activate (needs an approved provider), pause, archive |
| `start_discovery_run(id, ignore_freshness?)` | `discovery.manage` | Queue a run now; refused while one is active or the last sweep is fresh |
| `control_discovery_run(id, action, reason?, added_budget?)` | `discovery.manage` | Pause, resume (optionally adding budget), cancel (reason required) |
| `get_discovery_coverage(org)` | `discovery.read` | Industry × state coverage grid |
| `request_review_analysis(business, provider_key?, ignore_freshness?)` | `reviews.analyse` | Queue a retrieval and assessment; refused (`23514`) when no provider's licence permits analysis and storage |
| `request_review_analysis_bulk(org, filters, limit ≤ 200)` | `reviews.analyse` | Queue many; returns queued, fresh, already running, unavailable |
| `verify_review_assessment(id, decision, classification?, note?)` | `reviews.verify` | Confirm, or correct with a classification and a note ≥ 10 characters |
| `get_business_review_intelligence(business)` | `reviews.read` | Indicators, last 5 retrievals, up to 100 stored reviews with their current assessment |
| `list_review_assessments(org, filters, limit)` | `reviews.read` | Keyset-paged current assessments; `queue: verification` lists flags awaiting a person |
| `upsert_scoring_model(org, id?, model)` | `scoring.manage` | Create a draft version or change a draft |
| `activate_scoring_model(id, reason)` | `scoring.manage` | Activate a draft (reason ≥ 10), retire the previous version, publish `scoring.model_changed` |
| `qualify_opportunity(id, note?)` | `opportunities.manage` | Re-check compliance, then qualify only if eligible |
| `disqualify_opportunity(id, code, reason)` | `opportunities.manage` | Disqualify with a code and a 10–1000 character explanation |
| `reopen_opportunity(id, reason)` | `opportunities.manage` | Back to assessed, compliance re-checked |
| `update_lead(id, changes)` | `opportunities.manage` | Owner (active member), next action, due date; qualified only |
| `add_opportunity_note(id, body)` | `opportunities.manage` | Append a note |
| `request_opportunity_rescore(id)` | `opportunities.manage` | Queue a rescore (one per minute) |
| `request_statistics_refresh(org)` | `analytics.read` | Publish `statistics.refresh_requested` (one per minute) |
| `list_opportunities(org, filters, limit)` | `opportunities.read` | Keyset-paged opportunities or leads, sorted by score, value, recency or due date |
| `get_opportunity_detail(id)` | `opportunities.read` | Opportunity, business, indicators, model, last 10 scores, last 50 notes, potential cases |

The allowlist is exactly these 46 (`tests/db/security-posture.test.ts`).

Perth data POC (also on the allowlist):

| RPC | Permission | Effect |
| --- | --- | --- |
| `start_business_import(org, dataset, region, file_name, synthetic)` | `businesses.manage` | Opens an import with its licence and attribution |
| `import_business_batch(import, seq, items)` | `businesses.manage` | Up to 250 rows; OpenStreetMap rows go through `ingest_business`, ABN rows through `enrich_business_from_abr`; a repeated `seq` returns the first result |
| `finish_business_import(import, status, reason?)` | `businesses.manage` | Completes, fails or cancels the import |
| `request_place_links(org, filters, limit ≤ 500)` | `businesses.manage` | Queues one `place.link_business` job per eligible business |
| `request_place_link(business, relink)` | `businesses.manage` | One business; `relink` starts again from the search |
| `resolve_place_link(business, confirm or reject, note?)` | `businesses.manage` | Confirm links; reject needs a note and removes the identifier |
| `live_listing_begin(business)` | `reviews.read` | Opens a `get_live_listing` request for a linked business (or says to wait) |
| `live_listing_finish(request, outcome, …)` | `reviews.read` | Records the outcome and cost only |
| `start_market_map_run(org, provider, areas, industries, budget_micros, recount)` | `discovery.manage` | Checks the licence (`analysis`, storage), skips fresh cells, queues the first cell |
| `cancel_market_map_run(run, reason)` | `discovery.manage` | Cancels; counted cells are kept |
| `start_place_sweep(org, provider, kind, area, industries, max_rating, budget_micros)` | `discovery.manage` | Checks the licence (`store_place_ids`; for `rated`, `analysis`, storage and, for HTTP, `types.<industry>`), creates one box per industry, queues the first |
| `cancel_place_sweep(run, reason)` | `discovery.manage` | Cancels; places and flags found are kept |
| `place_live_begin(org, place_id)` | `reviews.read` | Opens a `get_live_listing` request for a place in `known_places` (finish with `live_listing_finish`) |
| `get_place_sweep_summary(org)` | `discovery.read` | Places, linked and unexpired flags, in total and by industry (counts only) |
| `set_website_lookup_policy(org, enabled, reason)` | `compliance.manage`, owner only | Turns website email lookups on or off; audited, publishes `compliance.website_lookups_changed` |
| `request_email_lookup(business)` | `contacts.manage` | Queues a website email lookup for an active business with a website (refused while lookups are off, except for test businesses) |
| `request_email_lookups(org, limit)` | `contacts.manage` | Queues lookups for up to 200 active businesses with a website, no email address and no lookup in 30 days; returns `{requested, more}` |
| `get_deliverability(org)` | `campaigns.read` | Per identity: status, warm-up day and today's cap, volume, 7- and 30-day reputation, DNS flags and results; suspension thresholds; suppressions in 30 days |
| `get_email_preview_context(org, business, identity)` | `templates.read`, `businesses.read`, `contacts.read` | A business's template values, the contact a campaign would email (with its eligibility) and the sending identity used (the given one, else an approved one); read-only |
| `get_email_message_preview(message)` | `campaigns.read` | What the pre-send gate would hand to the composer for one message (template version, values, identity, recipient), without its side effects |
| `get_outreach_programme(campaign)` | `campaigns.read` | A programme's cycle, queue counts by skip reason, today's cap and its limiting factor, ramp level and 30-day log, 7-day health, budget this cycle, test-inbox live count, funnel per cycle and per template version, projected remaining business days |
| `preview_outreach_programme(org, audience, ceiling, identity?)` | `campaigns.read` | Planner before creation: audience size, eligible, skipped by reason, first day's cap, projected cycle length (reads only) |
| `list_outreach_exclusion_rules(org)` | `campaigns.read` | The organisation's exclusion rules with their match counts |
| `add_outreach_exclusion_rule(org, rule)` | `campaigns.manage` | Adds an industry, name keyword (normalised like business names), domain, domain-suffix or chain rule; audited, event `outreach.exclusion_rule_changed` |
| `set_outreach_exclusion_rule_active(rule, active, reason?)` | `campaigns.manage` | Turns a rule on or off (off needs a reason); audited, event `outreach.exclusion_rule_changed` |
| `request_identity_dns_check(identity)` | `email.settings` | Queues `email.check_dns` (publishes `email.dns_check_requested`) |
| `set_identity_deliverability(identity, settings, reason)` | `email.settings` | Warm-up, gap between emails, receiving-domain limit and the DNS records the check expects; turning warm-up or pacing off needs a reason; changing DNS expectations clears the verified flags |


### Service RPCs (`service_role` only)
`dispatch_outbox`, `claim_jobs`, `complete_job`, `fail_job`, `defer_job`, `enqueue_job`, `publish_event`, `acquire_job_lock`, `release_job_lock`, `record_cost_event`, `start_worker_run`, `finish_worker_run`, `complete_self_test`; Phase 2: `discovery_begin_page`, `discovery_record_page`, `discovery_fail_run`, `finish_provider_request`, `business_refresh_begin`, `business_refresh_record`; Phase 3: `review_fetch_begin`, `review_fetch_record`, `review_fetch_fail`, `review_assessment_batch`, `record_review_assessments`, `opportunity_score_begin`, `record_opportunity_score`, `opportunity_rescore_sweep`, `statistics_outcome_counts`, `record_probability_estimates`. Every Phase 2 and 3 service RPC checks the caller still holds the job's lease (`RQ004`). Perth data POC: `place_link_begin`, `place_link_record`, `place_link_fail`, `market_map_begin`, `market_map_record`, `market_map_fail_cell`, `place_sweep_begin`, `place_sweep_record`, `place_sweep_fail_cell`, `email_lookup_begin`, `email_lookup_record`, `email_dns_begin`, `email_dns_record` (all lease-checked), and `provider_live_credential` (releases a live API key only for a pending request under two minutes old in a `live` organisation).

### Private internals (not callable through the API)
`publish_event`, `create_job`, `dispatch_outbox`, `dead_letter_job`, `backoff_seconds`, `raise_exception_record`, `wake_deferred_jobs`, `circuit_check`, `circuit_record`, `reap_expired_job_leases`, `trigger_worker`, `run_maintenance`, `write_audit`, `require_permission`, `has_permission`, `member_org_ids`, `permitted_org_ids`, `enforce_state_machine`, `define_state_machine`, `get_setting`, `blocking_controls`, `seed_organisation_defaults`, `broadcast_domain_event`.

Phase 2:
- **Providers:** `provider_call_begin`, `provider_call_finish`, `provider_reject`, `provider_defer`, `abandon_stale_provider_requests`, `provider_runtime`, `seed_mock_provider`, `default_provider_capabilities`, validators (`validate_mock_settings`, `validate_response_mapping`, `valid_endpoint_path`, `validate_request_params`), `cfg_*` config readers, `require_job_lease`.
- **Identity:** `normalise_business_name`, `normalise_phone_au`, `normalise_domain`, `normalise_street`, `name_tokens`, `token_jaccard`, `business_match_score`, `business_match_rule`, `match_thresholds`, `is_valid_acn`, `resolve_business`, `ingest_business`, `add_business_identifier`, `upsert_snapshot`, `merge_business_records`, `business_summary`.
- **Discovery:** `validate_discovery_criteria`, `create_discovery_run`, `enqueue_discovery_page`, `discovery_run_spend`, `pause_discovery_run`, `finish_discovery_run`, `discovery_fresh_until`, `fail_orphaned_discovery_runs`, `schedule_due_discovery_runs`.

Phase 3:
- **Reviews:** `setting_int`, `review_classifications`, `classification_eligibility` (parity-tested), `review_content_sha256`, `refresh_review_indicators`, `enqueue_review_page`, `enqueue_review_assessment`, `create_review_retrieval`, `finish_review_retrieval`, `fail_orphaned_review_retrievals`, `schedule_review_analysis`, `assessment_json`, triggers `protect_review_assessment`, `protect_review_observation`, `on_business_status_reviews`.
- **Opportunities and statistics:** `probability_stages`, `score_components`, `default_scoring_config`, `validate_scoring_config` (all parity-tested), `cfg_require_keys`, `cfg_number`, `seed_scoring_model`, `active_scoring_model`, `opportunity_compliance`, `refresh_opportunity_compliance`, `enqueue_opportunity_score`, `hourly_intelligence_sweep`, `parse_probability_estimates`, triggers `protect_scoring_model`, `prevent_update`, `on_review_indicators_changed`, `on_business_status_opportunities`.

Perth data POC:
- **Imports:** `ingest_business` (now with `p_source` `discovery` or `import`), `import_dataset_licence`, `enrich_business_from_abr`, `finish_business_import`.
- **Place links:** `place_link_provider`, `queue_place_link`, `finish_place_link`, `place_link_next_call`.
- **Market map:** `default_place_types`, `industry_place_types`, `aggregate_retention_days` (counts at most 30 days), `market_band_bounds`, `market_map_spend`, `finish_market_map_run`, `enqueue_market_cell`, `fail_orphaned_market_map_runs`; `run_maintenance` gains the purges in Retention.
- **Place sweeps:** `default_place_queries`, `industry_sweep_queries`, `rect_meets_circle`, `place_sweep_spend`, `finish_place_sweep_run`, `enqueue_place_sweep`, `fail_orphaned_place_sweeps`, `remember_places`, `place_sweep_call`, `place_sweep_close_cell`, trigger `sync_known_place_business`; `capability_cost_category` and `default_provider_capabilities` gain `sweep_place_ids` and `find_rated_places`.

## Error codes

| SQLSTATE | Meaning |
| --- | --- |
| `42501` | Permission denied (or append-only violation) |
| `22023` | Invalid input (message written for staff) |
| `P0002` | Not found |
| `23505` | Duplicate |
| `23514` | Business rule (e.g. last owner) |
| `RQ001` | Invalid state transition |
| `RQ003` | Idempotency key reused for a different event |
| `RQ004` | Job lease not held |

## Retention

| Data | Retention |
| --- | --- |
| Dispatched outbox rows | 7 days |
| Worker runs | 30 days |
| pgmq archive rows | 30 days |
| Cron run history | 7 days |
| Expired job locks | 1 day after expiry |
| Provider snapshots (`external_business_snapshots`) | Until `retain_until` (from the capability's `retention_days`); never written when the licence does not allow storage |
| Provider request log (`provider_requests`) | 180 days after the request; costs remain in `cost_events` |
| Stored reviews (`review_cache`) with their observations and assessments | Until `retain_until` (from the review capability's `retention_days`); never stored when the licence does not allow storage or analysis. Indicators are recomputed after the purge |
| Opportunities, scores, notes, scoring model versions, estimates | Kept with the business. Scores and notes are append-only |
| Place links (`business_place_links`) | Kept with the business: place IDs and our verdicts only, which Google's terms allow |
| Market counts (`market_counts`) | Until `retain_until`, at most 30 days (Google's limit for Aggregate API counts); never written when the licence does not allow storage and analysis. Cells of finished runs: 30 days |
| Known places (`known_places`) | Kept: place IDs only, which Google's terms allow |
| Low-rated flags (`place_rating_flags`) | Until `retain_until`: the licence's retention period, at most 3,650 days; never written when the licence does not allow storage and analysis. Boxes of finished sweeps: 30 days |
| Imports and batch results | Kept (counts only). Imports idle for 24 hours are failed |
| Domain events, audit logs | Indefinite for now. Policy to be set with legal review; purging audit requires the explicit `riq.allow_audit_purge` session flag |
