# Automation rules

How events, jobs, retries and controls behave. These rules are implemented in `supabase/migrations/20261211000300_event_engine.sql` and `src/lib/jobs/` and tested in `tests/db/event-engine.test.ts` and `tests/db/job-engine.test.ts`. Data acquisition (Phase 2, §9) adds `20261211000600_providers.sql`, `20261211000700_business_identity.sql` and `20261211000800_discovery.sql`, tested end to end with the real handlers and the mock provider in `tests/db/discovery.test.ts` (event schemas in `tests/db/event-contracts.test.ts`, handler configuration in `tests/db/parity.test.ts`).

## 1. Events

Every event row (`public.domain_events`) carries: unique id, `seq` (monotonic cursor), `event_type`, `event_version`, `entity_type` and `entity_id`, `correlation_id`, `causation_id`, `occurred_at` and `recorded_at`, actor type and id, `source`, permitted `metadata` (≤ 16 KB, strict per-type schema), `idempotency_key` (unique per organisation), and an `is_synthetic` flag.

- **Immutable.** Update and delete are rejected by trigger. They are only removed when their organisation is deleted.
- **Idempotent publish.** Re-publishing the same key returns the existing event. Reusing a key for a *different* event raises `RQ003`.
- **Correlation.** If no correlation id is given, one is inherited from the causing event, or the event's own id is used.
- **Metadata is minimal by design.** Strict schemas reject unknown keys, so personal data cannot leak into the event log by accident.

### Phase 1 catalogue (implemented)

| Event | Entity | Metadata |
| --- | --- | --- |
| `organisation.created` | organisation | `slug` |
| `membership.created` | membership | `role_key` |
| `membership.updated` | membership | `role_key`, `status`, `previous_role_key`, `previous_status` |
| `automation.control_changed` | organisation | `control_key`, `is_paused` |
| `system.self_test_requested` | workflow_execution | `simulated_failures` (0–5) |
| `system.self_test_completed` | workflow_execution | `outcome`, `attempts`, `duration_ms` |
| `job.dead_lettered` | background_job | `handler_key`, `attempts`, `error_class`, `dead_letter_id` |
| `job.replayed` | background_job | `handler_key`, `dead_letter_id` |
| `exception.raised` | exception_record | `category`, `severity` |
| `exception.status_changed` | exception_record | `from`, `to` |
| `circuit.opened` | circuit_breaker | `dependency_key`, `consecutive_failures` |
| `circuit.closed` | circuit_breaker | `dependency_key`, `manual_reset?` |

### Phase 2 catalogue (implemented)

| Event | Entity | Metadata |
| --- | --- | --- |
| `provider.config_changed` | provider_config | `provider_key`, `change` (created, updated, reverted_to_draft, approved, suspended, retired, draft, credential_set), `status` |
| `provider.allowed_host_changed` | organisation | `host`, `allowed` |
| `business.discovered` | business | `provider_key`, `discovery_run_id`, `source` (`discovery`) |
| `business.match_suggested` | business | `candidate_id`, `candidate_business_id`, `score` |
| `business.match_resolved` | business | `candidate_id`, `candidate_business_id`, `decision` (`distinct`) |
| `business.merged` | business (the kept record) | `merged_business_id`, `method` (manual, candidate), `candidate_id`, `score` |
| `business.refresh_requested` | business | `provider_key` |
| `business.refreshed` | business | `provider_key`, `outcome` (refreshed, fresh, not_found), `changed_fields` |
| `discovery.campaign_changed` | discovery_campaign | `change`, `status` |
| `discovery.run_started` | discovery_run | `campaign_id`, `trigger` (on_demand, scheduled, continuous), `provider_key`, `segments` |
| `discovery.run_paused` | discovery_run | `reason` (staff, budget_exhausted) |
| `discovery.run_resumed` | discovery_run | `resume_count`, `added_budget_micros` |
| `discovery.run_finished` | discovery_run | `status` (completed, failed, cancelled), `pages`, `businesses_new`, `businesses_matched`, `cost_micros` |
| `discovery.provider_failover` | discovery_run | `from_provider_key`, `to_provider_key`, `segment_index` |

No event carries a business name, address, phone number or review text; consumers read those through RLS.

### Phase 3 catalogue (implemented)

| Event | Entity | Metadata |
| --- | --- | --- |
| `review.analysis_requested` | review_retrieval | `business_id`, `provider_key`, `trigger` (staff, bulk, discovery) |
| `review.retrieval_finished` | review_retrieval | `business_id`, `provider_key`, `outcome` (completed, failed, cancelled), `completeness` (complete, sample, null), `pages`, `reviews_returned`, `reviews_new`, `reviews_changed` |
| `review.assessment_completed` | business | `assessor_key`, `assessor_version`, `assessed`, `flagged`, `confirmed`, `needs_review` |
| `review.assessment_verified` | review_assessment | `business_id`, `decision` (confirm, correct), `classification`, `eligibility`, `previous_classification` |
| `opportunity.identified` | opportunity | `business_id`, `compliance_status` |
| `opportunity.scored` | opportunity | `business_id`, `score`, `expected_contribution_micros`, `model_version_id`, `flags` (not broadcast) |
| `opportunity.status_changed` | opportunity | `business_id`, `from`, `to`, `reason_code` (a disqualification code, `compliance_changed`, `merged` or null) |
| `opportunity.lead_updated` | opportunity | `business_id`, `changed` (owner_id, next_action, next_action_due_at) |
| `scoring.model_changed` | scoring_model_version | `version`, `previous_model_version_id` |
| `statistics.refresh_requested` | organisation | `trigger` (schedule, staff) (not broadcast) |
| `statistics.estimates_refreshed` | organisation | `model_version_id`, `estimates`, `material_change` |

Phase 3 events carry no review text either. Spec §23 names `review.retrieved`, `review.assessed`, `opportunity.created` and `opportunity.qualified`. They are implemented as `review.retrieval_finished`, `review.assessment_completed`, `opportunity.identified` and `opportunity.status_changed` (`to = qualified`).

### Planned catalogue (specification §23; added with the phase that implements it)

`email.approved`, `email.sent`, `email.delivered`, `email.bounced`, `email.replied`, `contact.unsubscribed` (P4) · `negotiation.started`, `quote.generated`, `quote.accepted`, `agreement.confirmed`, `authorisation.verified` (P5) · `case.created`, `case.approved`, `case.submitted`, `review.status_checked`, `case.removal_verified`, `case.rejected` (P6) · `invoice.created`, `invoice.sent`, `payment.received`, `payment.reconciled`, `transaction.closed` (P7).

## 2. Dispatch

- `dispatch_outbox(batch ≤ 5000)` locks pending outbox rows with `SKIP LOCKED`. For each one, inside a savepoint, it creates one job per enabled subscription (idempotency key = event id) and marks the row dispatched.
- **On failure** the row stays pending with backoff `backoff_seconds(attempt, 5, 600)`. After 10 failed attempts it becomes `failed`, and a **critical** `outbox.dispatch_failed` exception is raised.
- Runs on pg_cron every 5 s, at the start of every worker run, and again when a worker goes idle (to pick up follow-up events).

## 3. Jobs

### Handler configuration
| Field | Meaning |
| --- | --- |
| `category` | `system` (infrastructure) or `business`. Business handlers **must** include the `all_automation` control (DB check constraint). |
| `queue` | `jobs_critical` → `jobs_default` → `jobs_bulk` (claim priority order) |
| `maxAttempts` | Attempts before dead-lettering |
| `backoffBase/MaxSeconds` | Retry backoff bounds |
| `leaseSeconds` | Exclusive ownership window per attempt |
| `timeoutMs` | Per-attempt wall-clock limit; `timeoutMs + 2 s < lease` (tested) |
| `controlKeys` | Kill switches that gate this handler |
| `dependencyKey` | Circuit breaker key, e.g. `email:resend` |

### Claim gates (in order)
1. Message stale or duplicate (job not runnable or not yet due): skipped, message removed.
2. Handler disabled: deferred 300 s (`handler_disabled`).
3. Any control key paused: deferred 300 s (`paused:<keys>`). **Resuming the switch wakes these jobs immediately.**
4. Workflow execution paused: deferred (`workflow_paused`).
5. `attempts ≥ max_attempts`: dead-lettered as `exhausted`.
6. Circuit `deny`: deferred until the cooldown ends (`circuit_open:<key>`). A `probe` lets one job through.
7. Otherwise: `running`, `attempts + 1`, new `lease_token`, lease expiry = now + `lease_seconds`, pgmq visibility = lease + 15 s.

Deferral never consumes an attempt.

### Outcomes
| Thrown by handler | Worker action | Effect |
| --- | --- | --- |
| *(returns)* | `complete_job` | `succeeded`; message deleted; circuit success recorded |
| `RetryableError` / any other error | `fail_job(retryable)` | Retry with backoff, or dead letter when attempts are exhausted |
| `JobTimeoutError` (timeout exceeded) | `fail_job(timeout)` | Same as retryable |
| `DependencyError` | `fail_job(dependency)` | Retry, and count a circuit failure |
| `PermanentError`, invalid payload, unknown handler | `fail_job(permanent)` | Immediate dead letter |
| `DeferJob(reason, seconds)` | `defer_job` | Rescheduled, no attempt consumed |
| Lease no longer held | n/a | Counted as `leasesLost`; the result is discarded |

**Backoff** (equal jitter): `cap = min(max, base · 2^(attempt−1))`, `delay = max(1, ceil(cap/2 + U(0,1)·cap/2))` seconds. When a handler supplies `retryAfterSeconds` (for example a provider's `Retry-After`), it replaces the computed backoff, clamped to 1 s–24 h.

**Budget:** a worker run never starts an attempt unless `remaining budget ≥ timeoutMs + 2 s`. Otherwise it defers the job for 1 s with reason `worker_budget_exhausted`.

**Crashed workers:** the pgmq message reappears after lease + 15 s and is re-claimed, which consumes an attempt. Separately, `reap_expired_job_leases` (every minute) marks jobs whose lease expired more than 30 s ago as `retry_scheduled` so their state stays accurate.

### Dead letters
A dead-lettered job gets a `dead_letter_jobs` row, an archived queue message, a `job.dead_lettered` event, an `error` exception (dedupe key `dead_letter:<job>`), and its workflow stage is marked failed. Operators with `jobs.manage` can:
- **Replay:** the job returns to `queued` with attempts reset, `replay_count + 1`, a new message, the exception resolved, and the workflow back to `pending`. The note is optional.
- **Discard:** requires a note of at least 5 characters. The exception is resolved.

### Locks
`acquire_job_lock(org, key, owner, ttl)` / `release_job_lock` give mutual exclusion for work that spans jobs (e.g. "one discovery run per campaign"). An expired lock can be taken over. The handler should `DeferJob` when a lock is busy.

## 4. Circuit breakers

Per organisation and dependency. `closed` → (≥ `failure_threshold` consecutive dependency failures, default 5) → `open`, which publishes `circuit.opened` and raises a warning exception. After `cooldown_seconds` (default 60) the next claim moves it to `half_open` and lets **one probe** through. Probe success closes the circuit (`circuit.closed`, deferred jobs woken); probe failure reopens it. A stuck probe is retried after `max(cooldown, 60 s)`. Operators can close a circuit manually with a note, which also wakes deferred jobs.

## 5. Kill switches

| Key | Gates |
| --- | --- |
| `all_automation` | Every business handler (master) |
| `outbound_email` | Any customer-facing email |
| `ai_replies` | AI-generated replies sent without a human |
| `provider_calls` | Paid business-data and review provider calls |
| `payment_reminders` | Automated reminder sequences |

- New organisations start with **all switches paused**.
- Pausing needs `automation.pause`; the reason is optional. Pausing is always allowed because it is safe.
- Resuming needs `automation.resume` and a reason of at least 5 characters. Both actions are audited and published.
- A paused switch stops new claims only. An attempt already running finishes (bounded by its timeout).

## 6. Workflow executions

Each workflow instance (`workflow_executions`) tracks the stage, status (`pending → running → waiting → succeeded|failed|cancelled`), started, completed and `state_entered_at` timestamps, duration, SLA due time, last and next action, waiting and failure reasons, retry count, cost, responsible actor, and pause state. `set_workflow_execution_paused` pauses one instance (the per-workflow pause control in §36). Resuming requires a reason.

## 7. Pipeline self-test

`request_pipeline_self_test(org, simulated_failures 0–5)` creates a synthetic workflow (`is_synthetic = true`). The `system.self_test` handler runs on `jobs_critical` with 3 attempts and fails the first N attempts on purpose, so operators can watch retries and, with N ≥ 3, a dead letter. On success it calls `complete_self_test`, which checks the lease and is idempotent. The handler category is `system`, so kill switches do not block it. This is deliberate, so the pipeline can be verified while business automation is paused.

## 8. Scheduled maintenance (pg_cron)

| Job | Schedule | Action |
| --- | --- | --- |
| `riq-dispatch-outbox` | every 5 s | `dispatch_outbox(500)` |
| `riq-trigger-worker` | every 10 s | POST to the worker if ready jobs exist and fewer than 2 runs are active (needs Vault secrets) |
| `riq-reap-job-leases` | every minute | Fix state of expired leases |
| `riq-discovery-scheduler` | every minute | `schedule_due_discovery_runs()`: abandon stale provider requests, fail orphaned runs, start due scheduled and continuous runs (§9.4) |
| `riq-review-scheduler` | every minute | `schedule_review_analysis()`: fail orphaned review retrievals; when `review_analysis.auto_on_discovery` is on, queue analyses for recently discovered businesses (§10.3) |
| `riq-intelligence-hourly` | hourly at :23 | `hourly_intelligence_sweep()`: request fresh probability estimates per organisation; score businesses with potential cases but no opportunity (§10.3) |
| `riq-maintenance` | daily 03:17 UTC | Purge dispatched outbox > 7 d and worker runs > 30 d; fail worker runs stuck > 15 min; drop locks expired > 1 d; delete provider snapshots and stored reviews (with their assessments and observations, then recompute those businesses' indicators) past `retain_until`, and finished `provider_requests` > 180 d (costs stay in `cost_events`); delete pgmq archive rows > 30 d and cron run history > 7 d. Deletes run in batches of 50,000. Perth POC additions: delete market counts past `retain_until` and cells of runs finished more than 30 d ago; fail orphaned market map runs, imports idle for 24 h, and queued place links whose job died (or never started within 1 h). Place sweeps: delete low-rated flags past `retain_until` and boxes of sweeps finished more than 30 d ago; fail orphaned sweeps. Place IDs in `known_places` are kept. |

## 9. Data acquisition (Phase 2)

### 9.1 Handlers

| Handler | Trigger | Queue | Attempts | Backoff | Lease | Timeout | Controls |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `discovery.fetch_page` | Queued by the run itself (first page on start or resume, then one page at a time) | `jobs_default` | 5 | 15–900 s | 120 s | 40 s | `all_automation`, `provider_calls` |
| `business.refresh` | `business.refresh_requested` | `jobs_default` | 5 | 15–900 s | 90 s | 35 s | `all_automation`, `provider_calls` |

Neither handler has a `dependency_key`: provider failures are counted against a per-provider circuit (`provider:<key>`) by the database when the call's outcome is recorded, so one failing provider does not block the other.

A provider call is capped at 25 s (`PROVIDER_CALL_CAP_MS`, and `timeout_ms` is limited to 1–25 s in the schema), so the call plus recording it fits inside the handler timeout.

### 9.2 One page, step by step

1. **`discovery_begin_page`** (lease checked). It skips pages that are already recorded or out of order and runs that are no longer queued or running. It then checks the run budget: if finished costs plus the estimates of pending requests plus this page's estimate would exceed the budget, the run pauses with `budget_exhausted`.
2. **`provider_call_begin`** decides, in this order. The provider configuration row is locked, so decisions for one provider are serialised.

   | Check | Result |
   | --- | --- |
   | Configuration missing, not approved, HTTP credential missing, capability disabled, intended use not in the capability's permitted uses | **Reject**: a `provider.call_rejected` warning exception; the discovery run **fails** with the reason |
   | Per-minute rate, daily request limit, concurrency, daily spend, monthly spend | **Defer** with the reason shown on the run (`waiting_reason`); spend limits also raise `provider.budget_exhausted` |
   | Circuit open | **Defer** until the cooldown ends, or **fail over** (below) |
   | Otherwise | **Allow** (or **probe** when half-open), and a `provider_requests` row is opened with the estimated cost |

3. **Adapter call.** In simulation this is the mock provider; live adapters are not installed, and the registry refuses (fails closed) for any provider kind it does not know.
4. **`discovery_record_page`** stores the page, deduplicates each listing, advances the segment checkpoint (page token), and queues the next page in the same transaction.

**Failover.** Only when the primary's circuit is open and the campaign has an approved fallback. Page tokens belong to one provider, so the segment restarts on the fallback; deduplication absorbs the overlap. `discovery.provider_failover` is published.

### 9.3 Errors

| Provider error | Request outcome | Charged | Circuit | Job |
| --- | --- | --- | --- | --- |
| Rate limited | `rate_limited` | no | no | `DeferJob` for the provider's `Retry-After` (default 30 s), no attempt used |
| Unauthorised | `auth_failed` | no | no | Permanent: dead letter; raises `provider.credentials_rejected` |
| Invalid request, not supported (never sent) | `not_sent` | no (request count refunded) | no | Permanent: dead letter |
| Timeout | `timeout` | yes (estimate) | failure | Retry with backoff |
| Unavailable / other error | `error` | no | failure | Retry with backoff |
| Response does not match the mapping | `invalid_response` | yes | success (the provider answered) | Retry; raises `provider.invalid_response` |

On the final attempt the handler fails the run (`discovery_fail_run`, `discovery.run_failed` error exception) so it never stays "running" with no job behind it. A failed run can be resumed from its checkpoint. Provider requests left `pending` by a crashed worker are closed as `abandoned` (charged as an estimate) by the scheduler.

### 9.4 Scheduling

- `on_demand` campaigns run only when staff start them. `scheduled` campaigns run every `schedule_interval_minutes` (≥ 60), `continuous` campaigns wait that long (≥ 15) between sweeps.
- At most one queued, running or paused run per campaign; a due campaign with one is checked again in 5 minutes.
- A due campaign whose provider is not approved is skipped and raises `discovery.provider_unavailable`.
- **Freshness:** if the last completed sweep finished within the provider's `freshness_seconds` and no segment stopped at the page limit, the next run waits until it goes stale. Staff can override this for an on-demand run ("ignore freshness"), knowingly paying for a new sweep.
- Up to 50 due campaigns are processed per minute, locked with `SKIP LOCKED`.

### 9.5 Exceptions raised

| Category | Severity | When |
| --- | --- | --- |
| `provider.call_rejected` | warning | A call was refused by configuration (deduplicated per provider, capability and reason) |
| `provider.budget_exhausted` | warning | A daily or monthly spend limit was reached |
| `provider.credentials_rejected` | error | The provider answered 401/403 |
| `provider.invalid_response` | error | The response did not match the configured mapping |
| `discovery.budget_exhausted` | warning | A run paused at its budget |
| `discovery.run_failed` | error | A run failed |
| `discovery.provider_unavailable` | warning | A scheduled run was skipped because its provider is not approved |

## 10. Review intelligence and opportunities (Phase 3)

### 10.1 Handlers

| Handler | Trigger | Queue | Attempts | Backoff | Lease | Timeout | Controls |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `review.fetch_page` | Queued by the retrieval (first page on request, then one page at a time) | `jobs_default` | 5 | 15–900 s | 120 s | 40 s | `all_automation`, `provider_calls` |
| `review.assess` | Queued after the last page; chains itself in batches of 100 | `jobs_default` | 5 | 10–600 s | 60 s | 20 s | `all_automation` |
| `opportunity.score` | `review.assessment_completed`, `review.assessment_verified`, staff rescore, sweeps | `jobs_default` | 5 | 10–600 s | 60 s | 20 s | `all_automation` |
| `opportunity.rescore_sweep` | `statistics.estimates_refreshed` with `material_change` | `jobs_bulk` | 5 | 10–600 s | 60 s | 20 s | `all_automation` |
| `statistics.refresh_estimates` | `statistics.refresh_requested`, `scoring.model_changed` | `jobs_default` | 5 | 10–600 s | 120 s | 30 s | `all_automation` |

**Delivery is at least once, and every handler is idempotent:**
- A page already recorded is skipped.
- An assessment is recorded only if the review still has none and its text hash still matches what was assessed.
- A score is recorded once per job.
- Estimates are upserted.

### 10.2 One retrieval, step by step

1. `request_review_analysis` (or the bulk form, or the scheduler) checks the licence and freshness, creates the retrieval and queues page 1.
2. `review_fetch_begin` checks the lease, the retrieval, that the business is active, and the licence again. It then opens a guarded provider request through `provider_call_begin`, the same gate as discovery (§9.2), for the use `analysis`.
3. The adapter returns a page (the mock in simulation; no live adapter exists).
4. `review_fetch_record` stores the page and records observations. It then either queues the next page, or finishes the retrieval: completeness, cost from the provider requests, `review.retrieval_finished`, indicators refreshed, assessment queued.
5. `review.assess` reads up to 100 unassessed reviews (`review_assessment_batch`) and runs the versioned assessor. `record_review_assessments` validates every field again in SQL. When nothing is left, `review.assessment_completed` is published.
6. That event queues `opportunity.score`. `opportunity_score_begin` creates the opportunity if the business has potential cases and returns the inputs, active model and estimates. The handler computes the score in TypeScript, and `record_opportunity_score` checks the arithmetic and stores it.

**Errors** follow §9.3. On the final attempt a page failure fails the retrieval (`review.retrieval_failed` exception), so it never stays running with no job behind it.

### 10.3 Scheduling

- **Automatic analysis after discovery** (off by default) covers active businesses discovered in the last 7 days with at least `review_analysis.auto_min_reviews` listed reviews, never analysed. Limits: up to 20 per organisation per minute and `review_analysis.auto_daily_limit` per rolling 24 hours (default 200). Nothing is queued while `all_automation` or `provider_calls` is paused.
- **Hourly:** a statistics refresh per organisation with an active model, deduplicated per hour. Businesses with potential cases but no opportunity (for example after a failed scoring job) are scored, up to 200 per organisation.
- **Rescoring after a material change** runs in batches of 200 opportunities per job.

### 10.4 Exceptions raised

| Category | Severity | When |
| --- | --- | --- |
| `review.retrieval_failed` | warning | A retrieval failed (licence withdrawn, provider error after retries) |
| `opportunity.compliance_lost` | warning | A qualified lead lost compliance eligibility and went back to assessed |
| `opportunity.no_scoring_model` | warning | Scoring found no active model version |

Provider refusals and limits raise the `provider.*` exceptions of §9.5.

## 11. Outreach (Phase 4)

| Handler | Trigger | Controls | Notes |
| --- | --- | --- | --- |
| `contacts.fetch` | `business.contacts_requested` | `all_automation`, `provider_calls` | Provider gate with use `display`; stores contacts only when the licence allows storage; never records consent |
| `email.send` | Queued by `riq-email-scheduler` (or a staff reply) | `all_automation`, `outbound_email` | Pre-send gate in `email_send_begin` (`EMAIL_ENGINE.md` §11); holds without using an attempt; blocks (exception) on render failure, missing unsubscribe configuration or provider unavailable |
| `email.simulate_events` | `email.sent` | `all_automation` | Simulated provider only |
| `email.process_inbound` | `email.received` | `all_automation` | Rules classification; effects applied in SQL |

**Cron:** `riq-email-scheduler` (every minute) enrols qualified, compliance-eligible leads with an eligible contact into active campaigns (up to 50 per campaign per run, one active sequence per business) and queues send jobs for due messages, skipping conversations a person took over. Nothing runs while `all_automation` or `outbound_email` is paused (both are paused by default).

**Events** (strict metadata, no addresses or bodies): `contact.created`, `contact.changed`, `contact.suppressed`, `contact.unsubscribed`, `business.contacts_requested`, `business.contacts_fetched`, `compliance.policy_changed`, `email.identity_changed`, `email.template_changed`, `campaign.changed`, `campaign.enrolment_stopped`, `email.sent`, `email.blocked`, `email.delivered`, `email.bounced`, `email.complained`, `email.received`, `email.replied`, `conversation.changed`. Spec §23's `email.approved` maps to `email.template_changed` (`approved`).

**Exceptions:** `email.render_failed`, `email.blocked`, `email.complaint`, `email.security_threat` (critical), `email.unmatched_inbound` (info, daily), `campaign.paused` (budget or identity).

## 12. Perth data POC: place links, the market map and place sweeps

### 12.1 Handlers

| Handler | Trigger | Queue | Attempts | Backoff | Lease | Timeout | Controls |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `place.link_business` | Queued by `request_place_links` / `request_place_link`, one job per business (idempotency key `place_link:<business>:<run>`) | `jobs_bulk` | 5 | 15–900 s | 90 s | 40 s | `all_automation`, `provider_calls` |
| `market.count_cell` | Queued by `start_market_map_run` for the first cell, then by each cell for the next | `jobs_bulk` | 5 | 15–900 s | 60 s | 15 s | `all_automation`, `provider_calls` |
| `place.sweep_cell` | Queued by `start_place_sweep` for the first box, then by each box for the next (idempotency key `place_sweep:<run>:<seq>`) | `jobs_bulk` | 5 | 15–900 s | 90 s | 40 s | `all_automation`, `provider_calls` |

All three run in the bulk queue so they never hold up outreach or billing work, and both go through `provider_call_begin`, so rate limits, concurrency, spending limits and circuits apply exactly as in §9.2.

### 12.2 One place link, step by step

1. `place_link_begin` (lease checked) returns the next call, or `skip` when the link is no longer queued.
   - The first call is `find_place_ids`; later calls are `check_place_match` for the next unchecked candidate.
   - The request's idempotency key includes the step and candidate, so a retry never pays twice for the same call.
2. The adapter is called, capped at 10 s per call. At most four steps run per job: one search and up to two checks, with room to spare.
3. `place_link_record` stores what the step allows.
   - **find:** up to five candidate IDs. With none, the link becomes `no_match`.
   - **check:**
     - `match` → `linked`, which also adds a `place_id` identifier;
     - `unsure` → `uncertain`, waiting for a person;
     - `mismatch` → the next candidate. After two mismatches the link becomes `no_match`.
   - If the place ID already belongs to another business, the link is held as `uncertain` with a note rather than linked twice.
4. On the final failed attempt, `place_link_fail` marks the link `failed` with the reason. The daily maintenance job does the same for queued links whose job died.

Staff decide `uncertain` links with `resolve_place_link`: confirming links the business, and rejecting needs a note and removes the identifier. `request_place_link(..., relink)` starts again from the search.

### 12.3 One market cell, step by step

1. `market_map_begin` (lease checked) checks that the run is active.
   - Budget: if spend plus this call would exceed the budget, the run fails with `budget_exhausted` and counted cells are kept.
   - An HTTP provider needs the industry's `types.<industry_key>` request parameter, or the run fails with the reason.
   - It then opens the provider request with the cell's area, industry and rating bounds. Fresh cells were already skipped when the run started.
2. The adapter's `countPlaces` returns a count.
3. `market_map_record` re-checks that the licence still allows storage, upserts `market_counts` with `retain_until`, advances the run and queues the next cell. The last cell completes the run (`market_map.run_finished`).
4. Errors are retried with backoff. When a cell's last attempt fails, `market_map_fail_cell` records it and queues the next cell.
   - `unauthorised` and `not_supported` are systemic: every cell would fail the same way, so the run fails at once with the reason.
   - More than 20 failed cells also fail the run.

### 12.4 One sweep box, step by step

A box is one industry (and, for an ID sweep, one of its searches) over a rectangle. A run starts with one box per industry, or per industry and search, each the square around the area's circle. Split boxes keep their search.

1. `place_sweep_begin` (lease checked) checks that the run is active and the job is the current one (`seq`).
   - It resumes the job's own box on a retry, from its first call, or takes the next pending box.
   - Budget, the live provider's request parameters and `provider_call_begin` are checked before **every** call, as for market cells. The request's idempotency key includes the box, step and page.
2. The handler makes the call, capped at 10 s, and passes the answer to `place_sweep_record`, which says what to call next. At most three calls run per job.
   - **Every place:** a page of up to 20 IDs is added to `known_places`. The next page follows while there is a page token, up to three pages; the token stays in the worker's memory.
   - **Low-rated:** a count of 0 closes the box. A count over 100 splits it. Otherwise the list call follows, and `place_sweep_record` re-checks that the licence still allows storage, then adds the IDs to `known_places` and upserts their flags with `retain_until`.
3. A box whose search filled the provider's limit (60 results, or a count over 100) is **split** into the quarters that touch the area's circle, down to the run's depth limit (8). At the limit it is marked `capped`, and what was found is kept.
4. The next box is queued; when none is left the run completes (`place_sweep.run_finished`).
5. Errors are retried with backoff. When a box's last attempt fails, `place_sweep_fail_cell` marks it failed and queues the next.
   - `unauthorised` and `not_supported` fail the run at once.
   - More than 20 failed boxes fail the run.
   - A run that reaches 20,000 boxes stops splitting: later full boxes are marked `capped`.
