# Progress

_Last updated: 2026-12-12._

## Phase 1: Foundation ✅ (code complete; see "Not yet verified")

### Delivered

**Database (6 migrations, 31 tables, all with RLS)**
- Tenancy and RBAC: organisations (ABN-validated, `execution_mode` defaults to `simulation`), profiles synced from `auth.users`, 13 permissions, 7 ranked roles, memberships with last-owner protection. Privileges are revoked by default and granted explicitly.
- Append-only `audit_logs`, settings, feature flags, per-organisation **kill switches**. These default to paused and fail closed: a missing row counts as paused.
- Generic **state-machine engine** (`private.enforce_state_machine`) for background jobs, workflow executions, exceptions, dead letters and circuit breakers.
- **Event engine:** catalogue of 12 Phase 1 event types; immutable `domain_events` with idempotency keys, correlation and causation ids; transactional outbox.
- **Job engine:** outbox dispatch on Supabase Cron every 5 s, three pgmq queues by priority, leases, retries with exponential backoff and jitter, dead letters with replay and discard, circuit breakers with automatic half-open probes, job locks, per-workflow pause, lease reaping and maintenance.
- `workflow_executions` tracking status, timestamps, duration, SLA, waiting reason, retry count, cost and responsible actor (specification §3).
- Cost ledger in AUD micro-dollars with original currency and FX rate. Exception records are de-duplicated with occurrence counts.
- Realtime broadcast of compact event summaries to private per-organisation topics, authorised by RLS.
- 14 user RPCs and 11 service-only RPCs. Every user RPC checks permission, validates input, audits and publishes in one transaction.

**Application**
- Supabase Auth (email/password; public sign-up disabled; staff created by script); `proxy.ts` session refresh and redirects; server-side DAL; open-redirect protection.
- App shell in the style of the Supabase dashboard (dark by default, light and system themes): top bar with organisation switcher, an always-visible simulation/live indicator (plus a red bar in live mode) and account menu; an icon rail of the section 34 sections that expands on hover; a section menu listing pages, with planned items shown with their phase; a drawer with the full navigation below laptop width.
- **Automation Control Centre:** health tiles against configurable thresholds; kill switches (resuming requires a reason); queues; pipeline self-test with 0–5 simulated failures; dead letters with replay and discard; circuit breakers; recent jobs (TanStack Table). Polling plus realtime invalidation.
- **Live Activity** (realtime, cursor-paginated), **Exceptions** (state-machine-driven actions), **Staff** (rank-limited role management), **Permissions** matrix, **Audit Logs**, **System Health** (cron, worker runs, configuration presence).
- Worker endpoint `/api/internal/worker`: bearer secret with timing-safe comparison, bounded budget, `maxDuration` 60 s. Liveness probe `/api/health`.
- Security headers, no `X-Powered-By`, secrets isolated behind `server-only`.

**Documentation (specification §42)**
- Root: `CLAUDE.md`, `README.md`, `PROJECT_PLAN.md`, `PROGRESS.md`.
- `docs/`: `ARCHITECTURE`, `BUSINESS_RULES`, `AUTOMATION_RULES`, `DATABASE_SCHEMA`, `SECURITY`, `TESTING`, `DEPLOYMENT` (describe what is built), and `PROVIDER_INTERFACE`, `EMAIL_ENGINE`, `NEGOTIATION_ENGINE`, `STATISTICAL_MODELS`, `FINANCIAL_LOGIC`, `COMPLIANCE` (designs for Phases 2–8, each marking what is implemented and what is specified only).
- `STATISTICAL_MODELS.md` defines every formula, denominator, interval and limitation, plus the known-answer test cases each analytic must pass before it ships.
- `COMPLIANCE.md` is an engineering summary for legal review, not legal advice. Its launch gates (§11) need owner approval.

### Verified (2026-12-11)

| Check | Result |
| --- | --- |
| `pnpm typecheck` | ✅ clean |
| `pnpm lint` (ESLint 10) | ✅ clean |
| `pnpm test`: 22 files, 174 tests | ✅ all pass (unit 62, components 8, db 104) |
| `pnpm build` (Next 16.5.1, Turbopack) | ✅ 14 routes |
| `pnpm test:e2e`: 9 Playwright tests against a production build | ✅ all pass |

DB suites run the real migrations on PGlite. They cover security posture (RLS everywhere, grant allowlists, `search_path` pinning), tenant isolation and RBAC, the event engine, the job engine (retries, dead letters, replay, kill switches, leases, circuit breakers, locks, cost ledger, worker time-budget deferral), TS ↔ DB parity, event metadata contracts, state-machine enforcement, realtime authorisation, UI read models and a synthetic load test.

**Measured performance (PGlite harness, single process, not production):** over two runs, 200 self-test workflows were enqueued in 0.34–0.72 s and processed exactly once in 1.57–1.98 s (101–127 jobs/s) across 2 worker runs. Production throughput on Supabase has **not** been measured yet. Details in `docs/TESTING.md` §5.

### Not yet verified

- **Against a real Supabase stack.** Docker is not usable on the development machine (no permission on the Docker socket), so `supabase start`, the authenticated UI flows and the real pgmq/pg_cron/pg_net/Vault/Realtime extensions have not been exercised. The PGlite shims emulate them. To enable Docker locally: `sudo usermod -aG docker $USER`, then log out and back in.
- Authenticated end-to-end tests: they need that stack.
- Deployment to Vercel and Supabase (not attempted; requires approval).

### Known limitations and decisions

- PGlite runs PostgreSQL 19 while Supabase runs 17. Migrations avoid version-specific features, but the first `supabase db reset` is the real check.
- MFA (TOTP) is enabled in Supabase config, and the session exposes `aal`. Enforcing `aal2` lands with banking settings (Phase 7).
- Password reset and invite emails are not wired; staff are created with `pnpm staff:create`.
- Cache Components are disabled on purpose (see `docs/ARCHITECTURE.md`).

## Phase 2: Data acquisition ✅ (code complete, simulation only; see "Not yet verified")

### Delivered

**Database (3 migrations, 19 new tables, 50 in total, all with RLS)**
- **Providers** (`20261211000600_providers.sql`): 5 new permissions (`businesses.read`/`.manage`, `discovery.read`/`.manage`, `providers.manage`); states and 20 industries; provider configurations with a state machine (draft → approved → suspended/retired); per-capability price, permitted uses, storage permission, retention and freshness; owner-only approved destinations; write-only credentials in Vault (the secret id is excluded from the column grant); a request log and daily usage.
- **The provider call gate** (`provider_call_begin`/`provider_call_finish`). It checks approval, credential, capability, permitted use, per-minute and per-day rates, concurrency, daily and monthly spend, and a per-provider circuit breaker, under a row lock. It reserves the estimated cost before the call and settles it into the cost ledger after. A material change to an approved provider returns it to draft.
- **Business identity** (`20261211000700_business_identity.sql`): canonical businesses, legal entities (ABN/ACN checksums), locations, identifiers, licensed snapshots kept apart from CRM records, duplicate candidates and append-only merge history.
  - Matching: same listing first, then deterministic rules, then a weighted score. Defaults: link at ≥ 0.90; queue for review at ≥ 0.60.
  - Normalisation is parity-tested between SQL and TypeScript.
  - Merges move identifiers, locations, snapshots and child records. Refresh skips the call while the data is fresh.
- **Discovery** (`20261211000800_discovery.sql`): campaigns (criteria, states × industries, primary and fallback provider, schedule, page limits, run budget), runs, segments with page-token checkpoints, pages and a coverage grid.
  - A run fetches one page per job and records it, with deduplication, in one transaction.
  - It pauses at its budget and resumes from the checkpoint with optional extra budget. It fails over when the primary's circuit is open.
  - Scheduled and continuous runs respect provider freshness. Orphaned runs are failed.
  - Retention: snapshots are purged at `retain_until`, the request log after 180 days.
- 14 new event types, 2 job handlers (`discovery.fetch_page`, `business.refresh`, both gated by `all_automation` and `provider_calls`), the `riq-discovery-scheduler` cron (every minute), 16 new user RPCs (30 in total) and 6 new service RPCs. Every one checks permission or lease, audits and publishes.

**Providers in TypeScript**
- `BusinessDataProvider` interface, 11-capability registry, normalised types, a configurable JSON response mapping with a tester, and error mapping (rate limit → defer, auth/invalid request → permanent, timeout/unavailable → retry).
- `MockBusinessDataProvider`: a deterministic, seeded synthetic world. It supports paging, criteria narrowing, configurable latency, failure rate, rate limiting, partial data and reviews that are "not returned" (never treated as removed). Everything it returns is labelled synthetic.
- The registry fails closed. It knows only the mock, and live mode without an installed adapter fails the run. **No live adapter exists.**
- **SSRF request guard** (`src/server/http/safe-fetch.ts`): HTTPS on port 443 only, owner-approved hosts, every resolved address checked against private and reserved ranges and pinned for the connection, same-host redirects only, JSON only, size and time limits. It is ready for the first live adapter. A test forbids direct network calls in provider and job code.

**Application (13 new routes)**
- **Discovery:** campaigns list, create/edit form with a live cost ceiling, campaign detail with Run now (optional "ignore freshness"), run detail with segments, stop reasons and provider requests; pause, resume (with extra budget) and cancel (reason required). Pages refresh on domain events.
- **Businesses:** filterable, keyset-paged list; detail with identifiers, duplicates, licensed snapshots, locations, merge history and children; merge and refresh actions; a duplicate review queue (merge or "different businesses" with a reason).
- **Coverage** (industry × state grid), **Industries**, **Providers** (status, circuit, usage meters against limits, failures, latency, recent requests), **Acquisition Jobs** (runs and provider jobs).
- **Admin → Integrations:** provider configuration (connection, limits and costs, per-capability licence scope, mapping and tester), approval workflow, write-only credential, approved destinations.

**Documentation:** `PROVIDER_INTERFACE.md` rewritten to describe the implementation. Phase 2 sections were added to `BUSINESS_RULES`, `AUTOMATION_RULES` (§9), `DATABASE_SCHEMA`, `FINANCIAL_LOGIC` (§7.2), `COMPLIANCE` (§6, §9, §10, §10a), `SECURITY` and `TESTING`.

### Verified (2026-12-11)

| Check | Result |
| --- | --- |
| `pnpm typecheck` | ✅ clean |
| `pnpm lint` | ✅ clean |
| `pnpm test`: 30 files, 306 tests | ✅ all pass (unit 101, components 16, db 189; about 41 s) |
| `pnpm build` | ✅ all 13 new routes compiled |
| `pnpm test:e2e`: 9 Playwright tests against a production build | ✅ all pass (unauthenticated redirects for the new routes included) |

The discovery DB suite runs the real handlers against the mock provider on PGlite. It covers:
- end-to-end runs with paging, deduplication, costs, coverage and events;
- freshness and forced re-runs creating no duplicates;
- rating filters; run budget pause and resume;
- provider rate limits, and daily and monthly spending limits with one exception per window;
- circuit-open failover across providers;
- fail-closed live mode; incremental checkpoints;
- staff run controls with reasons; permissions and tenant visibility; validation messages;
- scheduling; orphaned runs; merging and append-only history;
- refresh and freshness; retention purge; owner-only destinations and write-only credentials.

Read-model contract tests cover every new page query.

**Measured performance (PGlite harness, single process, not production):**
- Setup: a 16-segment sweep (8 states × 2 industries, 3 pages of 20 each).
- Result: 48 pages, 972 listings seen, 890 new businesses, 82 matched and 40 duplicate candidates.
- Time: 6.1–6.6 s over two runs (7.3–7.9 pages/s, 148–160 listings/s).
- What this means: the database work per page is small. It says nothing about real provider latency or Supabase capacity. Details in `docs/TESTING.md` §5.

### Hosted Supabase development project (2026-12-11)

The project `ReputationIQ` (Sydney, Postgres 17) holds one staff user and one organisation in simulation mode, with no businesses yet. Its migrations had been run by hand in the SQL editor. Checked through the Management API:
- **Schema matches the repo:** 50 tables, all with RLS; the functions signed-in users can execute are exactly the 30 in the allowlist; every `SECURITY DEFINER` function pins `search_path`. Realtime trigger and policy, queues, event types, handlers and permissions are present. The only extra function is Supabase's own `rls_auto_enable` event trigger, which cannot be called as an RPC.
- **Bug found and fixed:** two cron schedules were written as `'1 minute'`, which real pg_cron rejects (`invalid schedule`). No cron jobs existed. Both migrations now use `* * * * *`. The PGlite pg_cron shim now enforces pg_cron's schedule grammar, with a test. The five jobs were created on the project and run successfully.
- **Auth aligned with `supabase/config.jsonc`:** public sign-up off, passwords ≥ 12 characters with lower case, upper case and digits, re-authentication to change a password, localhost redirect URLs.
- **Migration history recorded** (with the owner's confirmation): the nine migrations are marked applied (`supabase migration repair`), and `supabase db push --dry-run` reports the database up to date. From now on, apply migrations only with `supabase db push --remote` (preview with `--dry-run`).

### Not yet verified

- **Authenticated pages in a browser.** They have been compiled and type-checked, their queries contract-tested on PGlite, and the hosted schema checked as above. None has been rendered against the hosted project in a browser.
- **Any live provider.** None is selected, so the request guard, Vault credential reads and HTTP mapping have never touched a real API. Choosing a provider is a launch gate (`COMPLIANCE.md` §11.3): licence review for storage, display, analysis and training rights, then explicit approval.

### Known limitations and decisions

- **Failover** happens only when the primary's circuit is open. A segment restarts on the fallback because page tokens belong to one provider; deduplication absorbs the overlap.
- **Budgets:** provider day/month and per-run budgets are implemented. Organisation-wide, industry, segment and opportunity budgets, and reconciling estimates against provider invoices, are not.
- **Content:** no review content and no contacts are stored yet (Phases 3 and 4). Snapshots hold only rating, review count, categories and completeness.
- **Mock ABNs** are random but checksum-valid, so one could coincide with a real registration. They are flagged synthetic and never looked up.
- **Merging** keeps the earlier record when a candidate is confirmed. A manual merge lets staff choose.

## Repository workflow (2026-12-11)

Rules for branches, commit messages, pull requests and identity are in `docs/GIT_WORKFLOW.md`.
- **Locally:** git hooks enforce them, enabled by `pnpm install`: `pre-commit`, `commit-msg` and `pre-push`. The logic is in `scripts/git/`.
- **On GitHub:** the `CI` workflow enforces the same rules and runs typecheck, lint, all tests and e2e.
- **What they check:**
  - every commit carries only the owner's git identity, with no attribution trailers or assistant names;
  - Conventional Commits; `<type>/<description>` branches;
  - no direct commits or pushes to `main`;
  - secret files and token-shaped values are refused, as are credentials in the remote URL.
- **Verified:** 15 unit tests, plus every rule exercised end to end in a throwaway repository. A full-project first commit passes the secret scan. `pnpm test`: 31 files, 321 tests pass.
- `.env.example` was being ignored by `.env*` and is now included.
- **Not done yet** (owner action):
  - the first commit and push;
  - the GitHub branch ruleset and merge settings (`GIT_WORKFLOW.md` §7);
  - moving the push token out of the remote URL (§8).

## Phase 3: Review intelligence ✅ (code complete, simulation only; see "Not yet verified")

Work is on branch `feat/review-intelligence`, not yet committed.

### Delivered

**Database (2 migrations, 10 new tables, 60 in total, all with RLS)**
- **Review intelligence** (`20261211000900_review_intelligence.sql`):
  - Permissions `reviews.read`, `reviews.analyse`, `reviews.verify`, and settings `review_analysis.*` (page limit; automatic analysis after discovery, off by default).
  - **Retrieval through the provider gate**, with the intended use `analysis`, one page per job:
    - The licence (analysis permitted, storage, retention) is checked at request time and again before every page.
    - A retrieval is `complete` only when the provider says so and every page was read. Otherwise it is a `sample`, labelled as one and never extrapolated.
    - Reviews are stored apart from CRM records until the licence's retention ends. A changed text is re-assessed, with the earlier assessment kept as history.
    - Observations are `returned`, or `not_returned` for reviews a complete retrieval did not return. **A review that is not returned is never treated as removed.**
  - **Assessments:**
    - immutable and versioned (assessor key and version, input hash);
    - validated again in SQL: strict fields, eligibility tied to the classification, evidence spans inside the text;
    - human verification (confirm, or correct with a note) under a state machine, audited, with an event.
  - **Per-business indicators** (aggregates only), refreshed on every path that changes reviews.
  - **Merges and retention:** merges move reviews. Retention purges reviews with their assessments and recomputes indicators.
- **Opportunities and statistics** (`20261211001000_opportunities.sql`):
  - Permissions `opportunities.read`/`.manage`, `scoring.manage` (sensitive) and `analytics.read`.
  - **Versioned scoring models:** drafts only change; one active version, seeded per organisation; validated identically in SQL and Zod.
  - **Probability estimates** per stage and segment, with a Beta-Binomial conjugacy check on write.
  - **Opportunities** with **compliance kept separate from scoring:**
    - eligible only when a person has confirmed a potential violation;
    - a check constraint makes `qualified` impossible otherwise, so no score or automation can qualify an ineligible business;
    - a lead that loses eligibility drops back, with an exception for staff.
  - **Score history and notes:** append-only. Leads carry an owner, a next action and a due date.
- **Engine additions:**
  - 11 event types and 5 job handlers (`review.fetch_page`, `review.assess`, `opportunity.score`, `opportunity.rescore_sweep`, `statistics.refresh_estimates`);
  - 2 cron jobs (`riq-review-scheduler` every minute, `riq-intelligence-hourly`);
  - 4 state machines (`review_retrieval`, `review_verification`, `scoring_model`, `opportunity`);
  - 16 new user RPCs (46 in total) and 10 new service RPCs, each checking permission or lease, auditing and publishing.

**Logic in TypeScript** (`src/lib/statistics/`, `src/lib/intelligence/`)
- **Statistics:** Wilson interval, Beta CDF and quantile (Lentz continued fraction, safeguarded Newton), posterior, leave-one-out shrinkage prior, and the low-evidence rule. "67% (16–99%), n = 1, low evidence", never 100% from one trial.
- **The 14 classifications of §7**, with policy area, eligibility, evidence and required verification:
  - genuine complaints, low ratings and reviews with too little to assess are never grounds for a dispute;
  - legal issues go to legal review, not to a policy report.
- **The `rules` assessor 1.0.0:** deterministic. It records evidence spans (code points) and reasons, its output is validated with Zod, and review text is treated as data (instructions in it are ignored).
- **Eight separated stage probabilities**, each with its own unit and condition. Only the documented funnel chain is multiplied, and stages without outcome data yet are labelled as prior-only assumptions.
- **Opportunity scoring:**
  - ten configurable components, and expected value in integer micros with costs weighted by stage;
  - collection is charged once per business;
  - expected cases count only retrieved, assessed reviews; a sample is never scaled up;
  - flags for sample, prior-only, low evidence and unverified cases.
- **Mock provider reviews:** scenario templates (one or more per classification, labelled "[Synthetic review]"), up to 40 per listing, with `partial` completeness beyond that.

**Application (7 new routes, plus a card on the business page)**
- **Review Assessments** (`/reviews/assessments`): filterable, keyset-paged current assessments, with evidence highlighted and verification.
- **Review Analysis Queue** (`/reviews/queue`): flags awaiting a person, recent retrievals (complete or sample, cost) and "Analyse businesses" in bulk.
- **Business page:** a review-intelligence card with the dataset label, star distribution, flagged/confirmed counts, stored reviews with assessments, "Analyse reviews" and verification.
- **Potential Opportunities** (`/opportunities`) and **Leads** (`/leads`), sorted by score, value, recency or due date.
- **Opportunity detail:** compliance (separate from the score), score breakdown (components with weights, stage probabilities used, expected economics), potential cases with verification, the lead editor, append-only notes, score history, and qualify, disqualify, reopen and rescore actions.
- **Scoring Models** (`/opportunities/scoring`): versions, the active weights and assumptions, a draft editor (money entered in dollars, stored as cents or micros) and activation with a reason.
- **Probability Models** (`/analytics/probabilities`): estimates per stage with 95% credible intervals, n, pending, the prior, and segments with observed outcomes; manual refresh.
- The five Phase 3 navigation items are enabled.

**Documentation:**
- `STATISTICAL_MODELS.md` §15 is new (what is implemented, the formulas, the limitations).
- Phase 3 sections were added to `BUSINESS_RULES` (§2.10–2.14 and the state machines), `AUTOMATION_RULES` (§10, events and cron), `DATABASE_SCHEMA`, `COMPLIANCE` (§5, §6, §9, §10, §10a), `SECURITY`, `TESTING`, `FINANCIAL_LOGIC` (§7.2), `PROVIDER_INTERFACE`, `ARCHITECTURE` and the README.
- Spec §35's "statistical models and model versions" map to `scoring_model_versions` and `probability_estimates` for now.

### Found and fixed while testing

- `update_lead` appended to a `text[]` with an untyped literal (`v_changed || 'owner_id'`), which Postgres reads as an array literal. Every lead update failed; it now uses `array_append`.
- `opportunity.identified` was keyed by business. A re-created opportunity hit `RQ003` and dead-lettered its scoring job. The event is now keyed by opportunity.
- An invalid assessment-list cursor raised a raw cast error. It now returns the staff-facing `22023`.
- **Insufficient information** (rating only, or a few words) was `needs_review`. Such a review made its business an opportunity and filled the verification queue, which in effect treated a low rating as grounds. It is now `not_eligible`, because nothing in it can be confirmed. A person can still correct it later, for example from the business's records.
- Synthetic outcomes are now excluded from a **live** organisation's estimates (`STATISTICAL_MODELS.md` §1.6). In simulation they are used and labelled.

### Verified (2026-12-11)

| Check | Result |
| --- | --- |
| `pnpm typecheck` | ✅ clean |
| `pnpm lint` | ✅ clean |
| `pnpm test`: 41 files, 471 tests | ✅ all pass (unit 17 files / 215 tests, components 9 / 28, db 15 / 228; about 2 minutes) |
| `pnpm build` (by the e2e web server) | ✅ all 7 new routes compiled |
| `pnpm test:e2e`: 9 Playwright tests against a production build | ✅ all pass (signed-out redirects for every new route included) |

**New database suites** (real handlers, mock provider, PGlite):
- `review-intelligence.test.ts`, 13 tests;
- `opportunities.test.ts`, 13 tests;
- `read-models-intelligence.test.ts`, 5 tests;
- `parity` gained classification, stage, component and scoring-config parity (20 accept/reject cases);
- `event-contracts` now drives all 11 new events.

Coverage is listed in `docs/TESTING.md` §2.

**Measured performance** (PGlite harness, single process, not production; `docs/TESTING.md` §5):
- Setup: 27 synthetic businesses analysed in bulk.
- Result: 99 pages, 978 reviews fetched, stored and assessed, and 20 opportunities scored.
- Time: 5.4–5.5 s over two runs (about 18 pages/s, 180 reviews/s). A statistics refresh plus rescoring 20 opportunities took 0.33–0.37 s.
- What this means: provider latency is excluded, and the figures say nothing about Supabase capacity.

### Not yet verified

- **The hosted Supabase project.** The two new migrations have **not** been applied to it. Apply them with `supabase db push --remote` after a `--dry-run` preview, with the owner's go-ahead.
- **Authenticated pages in a browser.** They have been compiled and type-checked, and their queries contract-tested on PGlite. None has been rendered against real data in a browser.
- **Any live provider.** None is selected. Review retrieval has only run against the mock. A real review provider's licence must be reviewed for storage, analysis, display and training rights before use (`COMPLIANCE.md` §11.3).

### Known limitations and decisions

- **The assessor is keyword rules**, deterministic and versioned. It is meant to triage for a person, not to decide: precision on real reviews is unmeasured, and every flag needs human confirmation before it counts. An AI or ML assessor can be added behind the same `ReviewAssessor` interface and SQL validation, subject to the data-use terms.
- **Six of the eight stage probabilities are assumptions until Phases 4–7 record outcomes.** Expected values are planning figures for ranking. `P(flag_confirmation)` is pooled across classifications.
- **The planning price per case** lives in the scoring model as an assumption. It is never a quoted price or term.
- **Budgets:** review retrievals are limited by the provider's day and month budgets and the page limit. There is no per-retrieval or per-opportunity budget yet.
- **Monitoring** (re-checking a review's status after a report) is Phase 6.
- **Compliance wording:** the interface says "potential violation" and never "fake", "illegal" or "removable". Customer-facing wording waits for Phase 4–5 templates and legal review.

## Phase 4: Outreach ✅ (code complete, simulation only; merged to `main` in PR #2)

The pre-push hook ran the full suite before the merge (42 files, 496 tests passing), after fixing the three failures it found (see the fix migration `20261211001400`).

### Delivered

**Database (3 migrations, 14 new tables, 74 in total, all with RLS)**
- **Contacts and consent** (`20261211001100`):
  - contacts from staff entry or a licensed provider fetch (`contacts.fetch`, use `display`);
  - append-only consent evidence, verified by a second person for inferred bases;
  - suppression by address or domain;
  - the owner-only outreach policy (conspicuous publication off until a legal review is referenced);
  - `private.marketing_eligibility`, the single fail-closed decision.
- **Outbound** (`20261211001200`):
  - sending identities (simulated provider restricted to reserved example domains; real providers need SPF/DKIM/DMARC verified);
  - versioned templates with review and approval;
  - campaigns with approval before the first activation and after material changes;
  - sequence steps, enrolments (one active sequence per business), the message queue and delivery events;
  - the pre-send gate (`email_send_begin`) and `riq-email-scheduler`.
- **Inbound and inbox** (`20261211001300`):
  - signed-webhook ingestion (delivery outcomes applied in the same transaction; inbound mail matched by alias, In-Reply-To, References, then sender);
  - deterministic inbound processing, unsubscribe, takeover and staff replies.
- 13 permissions, 19 event types, 4 handlers, 6 state machines, 1 cron job, 29 user RPCs and 12 service RPCs.

**Logic** (`src/lib/email/`): template language and renderer (escaping, conditionals, required variables), message composition with the compliance footer and `List-Unsubscribe` headers, the simulated provider, signed unsubscribe tokens, webhook signature verification and normalisation, inbound rules, and the outcome simulator.

**Routes:** `POST /api/webhooks/email/[provider]`, `POST /api/unsubscribe` (one-click), `/u/[token]` (public unsubscribe page).

**Pages:** Campaigns (list, new, detail with edit, audience count, approval and run actions, recipients), Email Templates (list, versions, editor with live preview, approval, test send to yourself), Email Queue, Delivery Monitoring (rates with Wilson intervals), Unified Inbox (views, thread, business context, takeover, staff reply), Email Settings (identities), Compliance (policy, suppression list), and a contacts card on the business page.

**Configuration:** new optional variables `APP_BASE_URL`, `UNSUBSCRIBE_TOKEN_SECRET`, `EMAIL_WEBHOOK_SECRET` (`.env.example`). Without the first two, commercial email is blocked; without the third, the webhook answers 503.

### Checked (2026-12-11)

| Check | Result |
| --- | --- |
| `pnpm typecheck` | ✅ clean |
| `pnpm lint` | ✅ clean |
| All 14 migrations applied to an in-memory database | ✅ (74 tables) |
| `pnpm test`, `pnpm build`, `pnpm test:e2e` | **Not run.** Development first, as the owner asked; testing follows separately |

### Not yet verified

- **Tests:** the suite passes, including the contacts/consent test and the event contracts for every Phase 4 event. Read-model and component tests for the new pages do not exist yet.
- **The hosted Supabase project:** the owner applied the Phase 3 and Phase 4 migrations; the fix migration `20261211001400` still needs applying.
- **Any real email:** only the simulated provider exists. A real provider needs the owner's selection, terms review, domain verification and explicit approval to go live.

### Known limitations and decisions

- Reply classification is rules only (unsubscribe, complaint, automatic reply, payment-detail changes, clear refusals); everything else goes to a person. AI classification is Phase 5.
- The compliance footer is appended by the system instead of being required as template placeholders.
- Attachments on inbound mail are recorded as metadata only; files are not stored (evidence handling is Phase 6).
- Opportunity states are unchanged: outreach status lives on enrolments and conversations. Deal states arrive with Phase 5.
- Template A/B testing and per-version performance tracking are Phase 8.

## Phase 5: Negotiation, pricing and agreements ✅ (code complete, simulation only; merged to `main` in PR #3)

Work was on branch `feat/p5-negotiation`.

### Delivered

**Database** (`20261211001500_commercial.sql`, 10 new tables, 84 in total, all with RLS):
- **Pricing:** versioned pricing (`pricing_versions`, one active per organisation) in integer cents and basis points: standard and floor price, largest automatic discount, volume tiers, industry prices, packages, GST, quote validity and payment terms. `private.price_ladder` computes the options a quote may use; the floor price never leaves the database. A default version is seeded for every organisation.
- **Terms:** versioned service terms that can be approved only with a legal-review reference and no placeholder text.
- **AI settings and facts:** autonomy mode (manual, supervised, controlled), unattended intents, confidence threshold and effort; approved service facts (immutable: retire and replace).
- **Negotiations, AI decisions and quotations:** one open negotiation per conversation (starting one stops the business's sequences); every model output recorded unchanged with its validation result, tokens and cost; immutable, numbered quotes that supersede each other and expire hourly (`riq-commercial-hourly`).
- **Agreements and clients:** agreement content fixed when the link is sent (hash stored); a single-use acceptance link (only its hash is stored, cleared on acceptance); acceptance needs a typed name and two confirmations and records IP, user agent and an immutable snapshot with its hash. Authority is verified automatically only when the representative's email domain matches the business website; otherwise a person verifies it (`agreements.verify`). A verified agreement makes the business a client.
- The pre-send gate also holds AI-written replies while a conversation is taken over.
- 10 permissions, 12 event types, 2 handlers, 5 state machines, 1 cron job, 22 user RPCs and 6 service RPCs.

**AI** (`src/lib/ai/`):
- `negotiation.ts`: the structured-output schemas, prompts (inbound text is wrapped as untrusted data) and the deterministic validator: the option must be in the ladder, any amount or percentage in the text must be the option's, and no guarantees, deceptive urgency, bank details, term changes or unknown facts. Customer messages about lawyers, threats, removing all negative reviews, unclear authority or custom contracts force an escalation.
- `models.ts`: a deterministic simulated model (default, offline, replies marked synthetic) and Claude (`claude-opus-5-5`, structured outputs, server-side refusal fallback), used only when `AI_PROVIDER=anthropic` and `ANTHROPIC_API_KEY` are set.
- Handlers `ai.classify_inbound` (the model classifies replies the rules could not; a commercial reply on a qualified, eligible lead starts a negotiation) and `negotiation.respond` (proposal, validation, then the database routes it to blocked, escalated, draft, awaiting approval or sent).

**Pages:** Active Negotiations (list, detail with AI proposals to approve, edit or reject, price options, confirmed reviews, staff quotes including special prices with `pricing.approve_special`, agreement preparation), AI Conversations, Sales Pipeline, Quotations, Agreements (list, detail with sending, authority verification and termination, terms versions), Pricing Rules (versions, editor with live preview, activation), Clients, AI Settings, the public acceptance page `/agree/[token]`, and a negotiation card on the inbox thread.

**Configuration:** optional `AI_PROVIDER` (`simulated` by default) and `ANTHROPIC_API_KEY`.

### Checked (2026-12-11)

| Check | Result |
| --- | --- |
| `pnpm typecheck` | ✅ clean |
| `pnpm lint` | ✅ clean |
| All 15 migrations applied to an in-memory database | ✅ (84 tables) |
| `pnpm test`, `pnpm build`, `pnpm test:e2e` | **Not run** during development; the pre-push hook runs the suite |

### Not yet verified

- **Tests:** no Phase 5 tests were written. Parity, event-contract and security-posture lists were updated for the new permissions, events, handlers, state machines, RPCs and cron job.
- **Claude:** the Anthropic adapter has not been called; it needs the owner's API key and a decision to pay for it.
- **The hosted Supabase project:** this migration is not applied.

### Known limitations and decisions

- Terms are not seeded: an owner must write terms, have them legally reviewed and approve them before any agreement can be prepared. The starter text offered in the editor contains placeholders that block approval.
- Rules-classified commercial replies also start negotiations; the model is called only for replies the rules could not classify.
- When the model refuses or returns invalid output, the proposal is recorded as an escalation for a person, never retried in a loop.
- AI cost is an estimate (list prices converted to AUD) and is marked as such in the cost ledger.

## Phase 6: Review case management ✅ (code complete, simulation only; merged to `main` in PR #4)

### Delivered

**Database** (`20261211001600_review_cases.sql`, 5 new tables, 89 in total, all with RLS):
- **Cases:** one independent case per agreed review (`review_cases`), opened by the `cases.open_for_agreement` handler when a customer accepts an agreement, with an immutable, hashed snapshot of the review as its first evidence item. Cases move to evidence preparation only when authority to act is verified, and close if authority is rejected or the agreement ends before reporting.
- **State machine `review_case`** (BUSINESS_RULES §4.8 plus the monitoring transitions) and a guard trigger that enforces the mandatory steps for every caller: verified authority before evidence; a justification and supporting evidence before verification; every evidence item reviewed, at least one verified, and an approver who neither prepared the case nor wrote its justification before approval; a confirmed manual submission before "submitted"; and, for "removal verified", either verified official-decision evidence or the agreed method (missing from two complete checks at least `cases.removal_verification_days` apart, confirmed by a person).
- **Evidence** (`case_evidence`): never edited; verified or rejected by someone other than the person who added it. Files stay in the document store; cases hold references.
- **Reporting:** staff open Google's official page, submit by hand, and confirm one case at a time (`case_submissions`), with a daily cap (`cases.max_submissions_per_day`, default 20). There is no bulk path.
- **Monitoring:** `riq-case-monitoring` (every 10 minutes, at most 200 cases a run) queues `case.check_status`, which pages through the licensed provider under the "monitoring" use and records only whether the review id was returned (`case_status_checks`). A complete check without the review moves a case to "temporarily unavailable", and after a second complete check the agreed number of days later to "removal suspected" with an exception asking a person to confirm. Partial results, provider failures and missing listings are recorded and never interpreted as removal. Check intervals come from `cases.monitoring_schedule`.
- **Outcomes:** a verified removal records one chargeable outcome per case (`case_outcomes`, unit price plus GST in cents, unique per case), publishes `case.removal_verified`, and queues the client notification through the existing reply gate; if that cannot be sent, staff get an exception. Verified removals stay monitored; a review that comes back raises a critical exception and `case.reappeared`.
- Declined reports can be appealed (`appeal_eligible`, manual appeal submission, decision).
- The mock provider accepts `removed_review_ids` to simulate a removal.
- 4 permissions (`cases.read/manage/verify/approve`), 9 event types, 2 handlers, 1 state machine, 1 cron job, 9 user RPCs and 5 service RPCs.

**Pages:** Review Cases with views (open, preparation, reporting queue, outcome monitoring, appeals, successful, closed), the case page (evidence with snapshot, justification, verification and approval, the official link and the manual submission form, Google's decision, agreed-method verification, appeals, status checks with cost, outcome and record), Evidence Management (verify or reject across cases), and Successful Outcomes.

### Checked (2026-12-11)

| Check | Result |
| --- | --- |
| `pnpm typecheck` | ✅ clean |
| `pnpm lint` | ✅ clean |
| All 16 migrations applied to an in-memory database | ✅ (89 tables) |
| Event contracts (the full case lifecycle: evidence, maker-checker verification and approval, report, check, rejection, appeal, removal, reappearance), parity, security posture | ✅ |

### Not yet verified

- **Tests:** no dedicated Phase 6 tests (guard-trigger refusals, the agreed-method path, the daily cap, read-model contracts) were written yet.
- **The hosted Supabase project:** this migration is not applied.
- `cases.official_reporting_url` points at Google's public help page; confirm the right official channel before production.

### Known limitations and decisions

- Official decisions are recorded by a person with `cases.verify`, with a description and reference of Google's written decision; the evidence item is created verified by that person.
- A removal-verified case stays open (monitored for reappearance) until it is paid; closing it as successful is part of invoicing (Phase 7).
- Staff "check now" is limited to once an hour per case.

## Phase 7: Finance ✅ (code complete, simulation only; merged to `main` in PR #5)

### Delivered

**Database** (`20261211001700_finance.sql`, 8 new tables, 97 in total, all with RLS):
- **Bank details** (`banking_details`): versioned and immutable. A change is proposed and approved by two different owners or admins, both in an MFA session (`aal2` from the JWT); cancelling needs no MFA. Approved details take effect after `billing.bank_change_delay_hours` (default 24). Audit entries mask the account to its last 3 digits. No AI, template or inbound path can propose a change.
- **Invoices** (`invoices`, `invoice_lines`, `invoice_counters`): verified removals are added to the agreement's draft by the `invoice.create_for_outcomes` handler (or by staff from the agreement page), respecting the billing terms. Issuing allocates a gap-free number (`INV-000001`) and a payment reference with ISO 7064 check digits, freezes the active bank details onto the invoice, and queues the payment request in the client's conversation from the latest approved `payment_request` template. The invoice becomes `sent` only when the email is sent. Issued invoices are immutable apart from status. An outcome is on at most one unreleased invoice line; cancelling releases it.
- **Payments** (`bank_imports`, `bank_transactions`, `payment_allocations`): CSV statements (≤ 2,000 rows) de-duplicated per line; the `payments.reconcile` job matches by payment reference first, sends overpayments, duplicates and ambiguous matches to exceptions, treats negative lines against a referenced invoice as refunds, and only proposes payer-and-amount matches for a person to confirm (unless `billing.auto_match_by_name` is on). Manual payments need a statement-line reference; an email is never evidence.
- **Reminders** (`invoice_reminders`, `billing.send_reminder` handler): before due, overdue and escalation on `billing.reminder_schedule`, from the approved `payment_reminder` template; never while disputed, paused or under an arrangement; gated by `payment_reminders`. Escalation raises an exception.
- **Closing the loop:** a paid invoice closes its cases as successful; an agreement with every case closed and every invoice settled completes and publishes `transaction.closed`.
- `riq-billing-hourly` activates approved bank details, auto-issues drafts (`billing.auto_issue`; skipping reappeared outcomes), marks overdue invoices and queues reminders.
- Email rendering fills invoice and bank variables only from the invoice's frozen snapshot.
- 8 permissions, 6 settings, 3 state machines, 9 event types, 3 handlers, 1 cron job, 11 user RPCs and 3 service RPCs.

**Pages:** Invoices (views by status), the invoice page (lines, amounts, frozen bank details, payments, reminders, emails, actions with reasons, PDF), Bank Transfers (statement import with preview, manual payment, transactions, imports), Reconciliation (proposals, allocate, settle, dismiss), Accounts Receivable (aging and by client), Expenses (cost ledger by category, provider and day) and Banking Settings (TOTP enrolment and verification through Supabase Auth, proposals, maker-checker decisions, history). Agreements list their invoices.

**Invoice PDF:** generated on demand by a small built-in PDF writer (standard Helvetica, A4, wrapping and page breaks; "DRAFT" and "SYNTHETIC" labels).

### Checked (2026-12-11)

| Check | Result |
| --- | --- |
| `pnpm typecheck` | ✅ clean |
| `pnpm lint` | ✅ clean |
| All 17 migrations applied to an in-memory database | ✅ (97 tables) |
| Event contracts (the Phase 6 lifecycle continued: draft invoice, MFA maker-checker bank details, issue and send, reminders, statement import, reconciliation to paid, agreement completion), parity, security posture | ✅ 115 passed |
| Unit and component tests | ✅ 269 passed |
| Invoice PDF opened and rendered with poppler (4-page sample) | ✅ |

### Not yet verified

- **Tests:** no dedicated Phase 7 tests yet (each reconciliation case, refund reversal, reminder stop conditions, same-person approval and `aal1` refusals, CSV parser formats, read-model contracts).
- **The hosted Supabase project:** this migration is not applied, and MFA (TOTP) must be enabled in Supabase Auth before bank details can be changed.
- **Tax and legal review:** invoice wording, GST treatment and ATO tax invoice requirements must be confirmed by an accountant before production.

### Known limitations and decisions

- Payment requests are replies in the client's negotiation conversation, so an invoice needs one (and an approved template); otherwise it stays `issued` with an exception. They carry the commercial footer that replies get.
- PDFs are rendered on demand from the stored record, not stored.
- A removal-verified case is monitored until its invoice is paid; once closed as successful, monitoring stops.
- Bank detail changes are not yet emailed to owners and admins; they appear in the audit log and activity feed.
- No credit notes: a wrong invoice is disputed, cancelled and reissued.

## Phase 8: Quantitative analytics ✅ (code complete, simulation only; merged to `main` in PR #6)

### Delivered

**Statistics library** (`src/lib/statistics/`, pure TypeScript, all §14 known answers checked):
- `random.ts`: seeded xoshiro256** generator (SplitMix64 seeding, per-chunk streams), normal, gamma, beta and binomial draws.
- `survival.ts`: descriptive statistics, Kaplan–Meier (Greenwood SE, log-log interval, median, sparse-tail flag), Aalen–Johansen cumulative incidence and a seeded percentile bootstrap.
- `abtest.ts`: sample size, Newcombe interval, relative lift, z-test, Fisher exact, P(B > A), sample-ratio mismatch, Holm and Benjamini–Hochberg, O'Brien–Fleming spending, and `compareArms`.
- `montecarlo.ts`: the funnel simulation (`mc-1`) with parameter and process uncertainty, conservative and optimistic scenarios, P10/P50/P90, MCSE, histograms, P(loss) and P(target); bit-identical for a seed however chunks run.
- `validation.ts`: confusion matrix, precision/recall/F1, ROC AUC, average precision, Brier score, calibration bins with ECE and PSI.

**Database** (`20261211001800_analytics.sql`, 3 new tables, 100 in total, all with RLS):
- `private.funnel_units`: one row per unit per stage (qualification, delivery, reply, positive reply, agreement, case submission, dispute success, payment, end to end) with success, failure or pending against configurable horizons (`analytics.horizons`). Every Phase 3 probability stage is now observed from records.
- Read RPCs: funnel (period, segment by industry or state), monthly cohorts with maturity, durations with censoring and competing outcomes, the executive summary (§33), monthly profitability ex GST, period unit economics, and forecast inputs.
- **Experiments** (`experiments`, `experiment_assignments`): pre-registered and locked once started; first-email template tests on one campaign; SHA-256 assignment with layer exclusivity; the variant is applied when the first email is queued and exposure is logged when it is sent. Completing needs the planned sample and duration. Hourly guardrails stop an experiment whose arm exceeds the complaint, unsubscribe or bounce limit with posterior probability ≥ 0.95 (`experiments.guardrails`) and raise an exception.
- **Forecasts** (`forecast_runs`): the request snapshots measured inputs and lists every assumption; the `forecast.run` job runs the simulation; at most three at once; iterations capped by `analytics.forecast_max_iterations`.
- 2 permissions (`experiments.manage`, `forecasts.run`), 4 settings, 1 state machine, 3 event types, 2 handlers, 1 cron job (`riq-analytics-hourly`), 11 user RPCs and 4 service RPCs.

**Pages:** Executive Dashboard, Profitability, Conversion Funnels, Cohort Analysis, A/B Testing (registration with live sample-size calculation, results withheld until the plan is met, SRM check, guardrails), Forecasting (expected-value chain), Monte Carlo Simulation (runs, request form, distributions, inputs and assumptions) and Statistical Reports (cumulative incidence curves with bootstrap intervals and "among completed" statistics). Charts use a palette validated for colour-vision deficiency in light and dark, and each sits beside a table of exact values. Every navigation item now links to a page.

### Checked (2026-12-11)

| Check | Result |
| --- | --- |
| `pnpm typecheck`, `pnpm lint` | ✅ clean |
| All 18 migrations applied to an in-memory database | ✅ (100 tables) |
| Event contracts (an experiment registered, started, guardrail-checked and stopped; a forecast requested and run by the job; every analytics read RPC executed against the full lifecycle data), parity, security posture | ✅ 116 passed |
| Unit and component tests | ✅ 272 passed |
| Statistics known answers (Freireich KM, Newcombe, Fisher, sample size 686, O'Brien–Fleming, generator reference values) by script | ✅ |
| Monte Carlo: same seed twice identical; 10,000 iterations in about 0.5 s; 50,000 iterations with 200,000 businesses in about 15 s | ✅ |
| `pnpm build` | ✅ |

### Not yet verified

- **Tests:** no dedicated Phase 8 test files yet (the library's known answers, assignment balance over 100,000 ids, guardrail stops, the experiment protect trigger, read-model contracts for the new queries).
- **Charts in a browser:** the pages compile and build but have not been viewed against data.
- **The hosted Supabase project:** this migration is not applied.

### Known limitations and decisions

- Experiments test the first campaign email's template version only; a guardrail breach stops the whole experiment.
- Unit economics are period ratios, not cohort-attributed.
- Forecast unit costs are fixed 90-day averages; no correlation between stages beyond the shared rate draw and no time phasing.
- Model validation metrics exist as a library; there is no model registry or drift job yet.
- Statistical reports read the newest 20,000 units per interval.

## Phase 9: Simulation, security, performance and readiness ✅ (simulation only; see "Not yet verified")

Specification §38–41. Work is on branch `feat/p9-readiness`.

### Delivered

**End-to-end simulation** (`tests/simulation/engine.ts`, `src/lib/simulation/scenario.ts`, `pnpm simulate`):
- One call runs a synthetic organisation through every stage as staff and prospects would: setup with three people; configuration (sending identity, approved templates, pricing, legally reviewed terms, supervised AI, bank details by maker–checker with MFA, a service fact); discovery with API failures, duplicates and an optional provider outage; review analysis with checker verification; qualification; consented outreach; an A/B subject-line experiment; delivery with bounces, complaints and duplicate webhooks; prospects who ask the price, counteroffer and accept; agreements with authority checks; cases with evidence, four-eyes approval, submission, Google decisions and appeals; invoices; statements with on-time, late and unpaid payers, an unrelated deposit and re-imported files; reminders and escalation; completion; statistics, the experiment's results, a forecast and the pipeline self-test.
- A strict scenario schema with seven presets (`baseline`, `full`, `low_delivery`, `hostile_market`, `unreliable_providers`, `tough_google`, `slow_payers`), every rate overridable with `--set`. Payment behaviour is stratified so the proportions hold with few invoices.
- Staff actions the system refuses are reported, not hidden. Ten invariants are checked at the end; the CLI exits 1 if any fails (`docs/TESTING.md` §5).
- The accelerated clock moves due dates back and makes queued work due. Limits counted per real minute (provider requests, emails) are raised for the simulated organisation, because an accelerated clock cannot stretch them.

**Security sweep** (`tests/db/simulation-and-security.test.ts`): after a compact simulation, a member of another organisation calls all 128 user-executable RPCs. Each `uuid` argument is filled with a real victim record of the matching kind, and each action argument is tried with common verbs until validation passes. Every RPC refused with `42501`, apart from four that act only on the caller. That member and `anon` saw no victim rows in any of the tenant tables.

**Performance** (`scripts/perf.mts`, `pnpm perf`): read paths as a signed-in owner at 20,000 businesses, plan checks for the hot list queries, job throughput and Monte Carlo timing (`docs/TESTING.md` §5).

**Go-live readiness:**
- `public.get_readiness_checks` (`organisation.manage`) runs 19 database checks across safety, access, commercial, email and integrations. Anything it cannot verify fails, including MFA where the Auth tables are absent.
- The **Administration → Go-live Readiness** page adds the server-configuration and live-side-effect checks from the environment.
- `docs/PRODUCTION_READINESS.md` holds the migrations to apply, the meaning and fix of each check, the rehearsal, security, monitoring, backups, incident steps and the go-live approval record.

### Found and fixed by the simulation

- Bank statements imported while an organisation is in simulation were stored as real money (`is_synthetic = false`) and reconciled synthetic invoices. They are now labelled synthetic, as are their transactions, events and reconciliation jobs (`20261211001900_readiness.sql`).
- The pipeline self-test's workflow execution was not labelled synthetic. A self-test is now always synthetic (same migration).
- Engine issues the simulation exposed, fixed in the engine:
  - The provider's circuit breaker stays open in real time after an outage, so staff now reset it, as the runbook says.
  - AI reply drafts wait for approval, so the simulation approves them.
  - Rate limits are counted per real minute, so they are raised for the simulated organisation (see "Delivered").
  - A bounded drain left review analysis half finished at 150 businesses, so drains now run until nothing is claimable.
  - Google submissions are capped at 20 per rolling 24 hours. When a simulated day's quota is used, the clock now moves to the next day, so the cap stays enforced instead of refusing the rest.

### Checked (2026-12-11)

| Check | Result |
| --- | --- |
| `pnpm simulate --preset full` | ✅ 84 s. 150 businesses, 80 qualified, 134 emails, 10 agreements, 19 cases (13 removed) over 2 simulated days, 8 invoices (7 paid, 1 escalated). No refused actions; every invariant held |
| `simulation-and-security.test.ts` | ✅ 7 passed in about 18 s (simulation, invariants, RPC sweep, RLS sweep, readiness) |
| `pnpm perf` (20,000 businesses, 1,000 jobs) | ✅ recorded in `docs/TESTING.md` §5 |

### Not yet verified

- **Staging:** nothing in this phase has run against a Supabase project. Readiness checks that read Vault, Cron and Auth MFA have run only against the test shims (Cron) or their absence (Vault, MFA).
- **The readiness page in a browser:** it compiles and builds but has not been viewed against data.
- **The hosted Supabase project:** migrations `20261211001400` to `20261211001900` are not applied (`docs/PRODUCTION_READINESS.md` §2).

### Known limitations and decisions

- Performance figures are PGlite on one connection, not Supabase capacity. The funnel, cohorts and unit economics recompute every unit on each call (about 0.5 s for the funnel at 20,000 opportunities) and will need a daily snapshot past roughly 100,000 units.
- The cross-tenant sweep proves refusal, not the absence of every logic flaw. RPCs that act only on the caller are allowlisted by name, and a new RPC with such a scope must be added to that list deliberately.
- The simulation is deterministic in its scenario draws, but job ordering and generated ids vary, so counts differ slightly between runs. The invariants and refusals must hold on every run.

## Hosted development project: drift fix and seed data (2026-12-11)

- **Drift found and fixed.** A fingerprint of every function, constraint, trigger, index, policy, column, grant, schedule and reference row was compared with a database built from this repository. Two functions differed, because their migrations had been corrected in place after the project applied them:
  - `private.classification_eligibility` mapped "insufficient information" to `needs_review`, so the project rejected the assessor's own output;
  - `private.protect_marketing_consent` failed with "malformed array literal" when a merge moved a consent record.

  `20261211002000_sync_corrected_functions.sql` restates both. With the owner's approval it was applied through the Management API, and the comparison now shows no differences.
- **Migration history recorded.** With the owner's approval, `20261211000900` to `20261211002000` were recorded as applied. They had been run in the SQL editor, so a future `db push` would have re-run them.
- **Seed data.** `pnpm seed:hosted` (`scripts/seed-hosted.mts`) loads the synthetic organisation described in `docs/DEPLOYMENT.md` §2, and `--remove` deletes it. Load, verification, reads as the owner under row-level security, and removal were each run against the project.
- **Engine:**
  - Bulk review analysis now repeats until every business is analysed; one request takes at most 200.
  - The synthetic provider's daily spending limit is lifted, because the accelerated clock cannot reach tomorrow.
  - Staff merge true duplicates (the mock's ground truth), add notes to qualified leads, and record the outreach policy.
  - A `seed` scenario was added: 4 states × 5 industries × 100 businesses.

## UI overhaul and list performance (2026-12-12, branch `feat/ui-overhaul`)

### Delivered
- **Theme and shell.** New neutral palette and radius, card shadows, a validated chart palette (`--viz-1..8`) and a yellow rating colour. Collapsible sidebar with grouped navigation and a distinct icon for every page (reviews use a yellow star), breadcrumbs, a ⌘K command palette that searches businesses, cases and invoices (`search_records`), a navigation progress bar, theme toggle. (The workspace switcher was later removed with the organisation concept; see below.)
- **Components** (`src/components/common/`): `PageHeader` with the page's icon, `StatCard` (change and sparkline), `ChartCard` with `TrendChart`, `DonutChart`, `BarList` and a table view for every chart, `DataTable` (search, facets, sort, page sizes), `ListToolbar` (URL-driven search and filters with a spinner), `Pager`, `ViewTabs`, `SegmentedLinks`, `EmptyState`, `StarRating`, `Spinner`, skeletons, and record-page building blocks (`BackLink`, `SectionCard`, `DetailGrid`, `Timeline`).
- **Dashboard** rebuilt: 7/30/90-day KPIs with change against the previous period and sparklines; charts for discovery and analysis, outreach, revenue, cases by status, opportunity pipeline and review eligibility (`get_dashboard_trends`).
- **Pages** restyled onto these components, with server paging kept where the list is large (businesses, assessments, opportunities, leads, email queue, inbox) and `DataTable` for bounded work queues.
- **Loading:** a `loading.tsx` skeleton beside every page; client router cache for 30 s; package import optimisation for icons and charts.
- **Performance** (`20261211002100`, `20261211002200`, applied to the development project with the owner's approval):
  - assessments list: index-first page selection and a capped count, 2.6–3.9 s → 43 ms in the database;
  - business search: trigram index plus exact phone, domain, postcode and ABN matches, 31 ms; capped total;
  - created-order and status indexes for the other large lists;
  - quotations, agreements, clients, invoices, case evidence and outcomes read the business or case name in the same request instead of a second (and for cases, third) round trip.

- **One company, no "organisation" in the app.** The session uses the signed-in person's membership; the workspace switcher, the create-organisation form and action, and the active-organisation cookie are gone. People without access see an "access isn't set up yet" page with Sign out. The company is created once by `scripts/create-staff-user.mts --company`. Permission names, event areas and safety messages say "company". `organisation_id` stays in the schema for RLS, audit and safety gates, and all data is kept.
- **Icons.** Navigation, page headers and stat cards use the standard icon style, the reviews star included. Yellow is kept only for star ratings themselves.
- **Every table pages, sorts, filters and reports statistics.**
  - Server-paged lists: businesses, assessments, the verification queue, opportunities, leads, email queue, inbox, activity and audit logs.
    - `SortableHead` column headers sort through the URL: businesses by name, first seen or created, either direction; the others by direction, or by score, value or due date.
    - New filters on activity (area, record type, actor, order) and audit logs (action, record type, actor, order).
    - `ListStatistics`: headline cards plus breakdown charts and a 30-day series over every matching row (`get_list_statistics`).
    - Email and inbox now show totals.
  - `DataTable` lists:
    - A totals row, multi-select facets with counts, a column picker and CSV export.
    - An Analyse panel: descriptive statistics, date ranges and group-by.
    - Value formats: AUD cents and micro-dollars, percent, basis points, durations, dates.
    - Sits flush inside cards.
  - Two parallel passes annotated every bounded table in the app with these, and converted about 18 plain record tables to `DataTable`. Chart table views, statistical result tables, invoice lines and the coverage matrix stay plain on purpose.
- **Migration `20261212000100_list_sorting_statistics.sql`.** Its functions were run on PGlite: every sort and direction, keyset paging with no overlap, the legacy cursor, all seven statistics lists, and the `22023` error for an unknown list. Applied to the development project with the owner's approval (2026-12-12) and recorded in its migration history.
- **Empty "Toredi" organisation removed from the development project (2026-12-12).** It held no business data, only its setup rows and the hourly statistics jobs queued for it. The owner ran the deletion in the SQL editor as one transaction: guards for the right organisation and no business data, its queue messages removed, the `riq.allow_audit_purge` opt-in for its 4 audit-log entries, then the cascade. Verified afterwards: no rows, jobs or audit entries left for it, and one organisation remains.
- **Record drawers.** A record opened by a link appears in a wide drawer over the page it came from. This covers businesses, cases, invoices, opportunities, negotiations, agreements, conversations, discovery campaigns and runs, email campaigns and templates, experiments, Monte Carlo runs and integrations. The URL stays the record's own; refreshing, opening it directly or *Open full page* shows the full page. Links inside the drawer replace it in place, and Close, Escape and Back return to the list. Static pages beside those records (possible duplicates, evidence, new campaign and so on) still open as pages. Checked in a production build against the development project: the drawer frame appears in about 0.26 s, content follows as the page's data arrives, and there were no console errors.
- **Rating breakdown.** Clicking a business's rating (businesses list, business, opportunity, conversation) opens how it is made up: reviews by star rating with counts and shares, the sum and division that give the average, and a plain note on how that average relates to the listed figure. The note covers a sample of reviews, a provider that returned fewer reviews than the listing counts, and an average that rounds to the listed rating. The business page's review card shows the same breakdown.

### Not yet verified
- `pnpm test`, `pnpm test:db` and `pnpm test:e2e` were not run for this work (the owner deferred testing). Component tests next to restyled components may need their queries updated. `tests/db/security-posture.test.ts` passes with the new migration.
- Load testing at millions of rows on Supabase. The indexes and capped counts are designed for it; only the seed data volume has been measured.

### Known limitations and decisions
- `DataTable` lists are bounded work queues (200–500 rows); their "All" views show the most recent rows only. Move a list to server paging (`ListToolbar` + `Pager`) if it must browse beyond that.
- Totals beyond the cap read "10,000+" rather than an exact figure, by design. List statistics are exact up to 100,000 rows (50,000 for assessments, activity and audit), and above that they describe the newest rows and say so.
- Activity and audit filters on a rare record type or actor can scan many rows to fill a page. Add a composite index if that proves slow at volume.
- The breadcrumbs follow the URL, so while a drawer is open they name the record rather than the list underneath.

## Next

Phases 1–9 are complete in simulation. What remains is outside the code: apply migrations `20261211001400` to `20261211001900` to the hosted project, enable MFA (TOTP) in Supabase Auth, run the staging rehearsal, and take the go-live decisions in `docs/PRODUCTION_READINESS.md` §7.
