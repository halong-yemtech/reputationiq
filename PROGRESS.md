# Progress

_Last updated: 2026-12-16._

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
- `docs/`: `ARCHITECTURE`, `BUSINESS_RULES`, `AUTOMATION_RULES`, `DATABASE_SCHEMA`, `SECURITY`, `DEPLOYMENT` (describe what is built), and `PROVIDER_INTERFACE`, `EMAIL_ENGINE`, `STATISTICAL_MODELS`, `FINANCIAL_LOGIC`, `COMPLIANCE` (designs for Phases 2–8, each marking what is implemented and what is specified only).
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

**Measured performance (PGlite harness, single process, not production):** over two runs, 200 self-test workflows were enqueued in 0.34–0.72 s and processed exactly once in 1.57–1.98 s (101–127 jobs/s) across 2 worker runs. Production throughput on Supabase has **not** been measured yet.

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
- What this means: the database work per page is small. It says nothing about real provider latency or Supabase capacity.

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

### Long-lived branches (2026-12-12)

- **`develop` and `staging`** were created from `main` (`eb74bfe`). Work branches now start from `develop` and are squash-merged into it. Releases are promoted `develop` → `staging` → `main` with merge commits, and `fix/` branches may go straight to `staging` or `main` as hotfixes (`GIT_WORKFLOW.md` §3).
- **Enforced locally:** the hooks treat all three branches like `main`: no commits on them, no pushes to them, no deletion.
- **Enforced in CI:** it runs on pushes to all three and rejects a pull request into `staging` or `main` from any other branch.
- **Enforced by GitHub:** the owner made the repository public, which allows rulesets on the free plan. Both rulesets from `.github/rulesets/` are active: `develop` (squash only, linear history) and `staging` and `main` (merge commits only). Each requires a pull request and the two CI checks, and blocks force pushes and deletion. Rebase merging is turned off for the repository.
- **CI** had not run before the repository was made public; it runs on every pull request now.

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

**Measured performance** (PGlite harness, single process, not production):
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
- Staff actions the system refuses are reported, not hidden. Ten invariants are checked at the end; the CLI exits 1 if any fails.
- The accelerated clock moves due dates back and makes queued work due. Limits counted per real minute (provider requests, emails) are raised for the simulated organisation, because an accelerated clock cannot stretch them.

**Security sweep** (`tests/db/simulation-and-security.test.ts`): after a compact simulation, a member of another organisation calls all 128 user-executable RPCs. Each `uuid` argument is filled with a real victim record of the matching kind, and each action argument is tried with common verbs until validation passes. Every RPC refused with `42501`, apart from four that act only on the caller. That member and `anon` saw no victim rows in any of the tenant tables.

**Performance** (`scripts/perf.mts`, `pnpm perf`): read paths as a signed-in owner at 20,000 businesses, plan checks for the hot list queries, job throughput and Monte Carlo timing.

**Go-live readiness:**
- `public.get_readiness_checks` (`organisation.manage`) runs 19 database checks across safety, access, commercial, email and integrations. Anything it cannot verify fails, including MFA where the Auth tables are absent.
- The **Administration → Go-live Readiness** page adds the server-configuration and live-side-effect checks from the environment.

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
| `pnpm perf` (20,000 businesses, 1,000 jobs) | ✅ recorded |

### Not yet verified

- **Staging:** nothing in this phase has run against a Supabase project. Readiness checks that read Vault, Cron and Auth MFA have run only against the test shims (Cron) or their absence (Vault, MFA).
- **The readiness page in a browser:** it compiles and builds but has not been viewed against data.
- **The hosted Supabase project:** migrations `20261211001400` to `20261211001900` are not applied.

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
- **Businesses table fits the window.** On screens at least 1024 × 640 px the All Businesses page no longer scrolls: the header, filters and statistics stay put and only the table scrolls, both ways, with its header row and the Business column pinned. The page opts in with `data-page-fill` (the app layout's `page-fit` variant). Smaller screens keep normal page scrolling, with the table scrolling inside a 75% height box. Columns: Business, Enrichment, Industry, Address, Phones, Website, Rating, Reviews, Emails and Website state.
  - *Enrichment* shows five tiles: provider listing, ABN, email, website and retrieved reviews. A solid tile means found, a tinted tile means partly found (a sample of reviews), a dashed tile means missing and a dotted tile means hidden by permissions. Hovering or focusing lists each one, and screen readers get the same list as text.
  - *Phones* shows Australian formatting, where the number came from (the provider, staff or an import) and a count of other contact numbers. *Emails* shows the first active address and a count of the rest, and needs `contacts.read`. *Reviews* shows the listed count and how many were retrieved.
  - *Website state* is worked out from the address on record, without visiting the site: own domain, hosted page (site builders, booking and ordering platforms, directories), social page, test domain (reserved `.example` addresses on synthetic records) or no website.
  - Street, ABN, contacts and retrieved-review counts come from one extra set of parallel reads per page (`fetchBusinessListExtras`), under the person's own row-level security, so no migration was needed. From this machine that set adds about one round trip to the hosted database (about 0.5–1 s; most of it network distance). Folding these fields into `list_businesses` would remove it.
- **Compact businesses page, with controls in the table header.** The page header is one line: title, count and Possible duplicates. The table card starts with a slim statistics strip (four figures, a sparkline, Clear filters and Analysis). Analysis opens the breakdown charts in a side panel instead of pushing the table down. Search, sort and filters are in the column headers:
  - Business: sort, a search box (name, phone, website, postcode or ABN) and a status and record-type menu.
  - Industry and Address (state): filter menus that show the chosen value beside the column name, with ✕ to clear it.
  - The header stays when nothing matches, so the search can still be changed.
  - At 1860 × 964 the table now has 736 px (12 rows) instead of 457 px (7 rows); at 1366 × 768, 540 px (8 rows) instead of 261 px (3 rows).
  - The pieces are reusable: `PageHeader compact`, `ListStatistics variant="strip"` (`StatStrip`, `AnalysisSheet`), `SortableHead extra`, and `HeaderSearch`, `ColumnFilter` and `ClearListFilters` in `table-header-controls.tsx`.
- **No synthetic badges.** At the owner's request, the "Synthetic" badge is gone from every page (about 50 places), along with the dashboard's "Simulation: includes synthetic records" badge and the expenses "Simulated" badges. The `is_synthetic` flag, the Real/Synthetic record-type filters and the Simulation indicator in the top bar remain. This relaxes the per-record labelling in specification §39: synthetic records are still flagged in the database and still filterable, but no longer marked row by row.
  - Not changed:
    - the "SYNTHETIC TEST DATA" note on the customer-facing agreement page (`/agree/[token]`);
    - the note that a synthetic ABN is not registered;
    - "[Synthetic]" / "[Synthetic review]" at the start of simulated email subjects and review text, which the simulation writes into the content itself.
- **Businesses: statistics card, clickable rows, numbered pages, card view and relationship stage.**
  - **Overview card.** The title, the actions (Clear filters, Analysis, Table/Cards, Possible duplicates) and the statistics share one card above the list, with a soft brand glow (`bg-hero-glow`). It has five tiles, each with a small picture (`src/components/businesses/business-overview.tsx`):
    - businesses, with a 30-day first-seen trend;
    - average rating, with stars and a histogram of rating bands;
    - reviews on record, with a meter of businesses that have a rating;
    - contact details, with phone and website meters;
    - where they are, with the top three states (wide screens only).
  - The tiles read the same cached statistics as the Analysis panel (`ListAnalysis`), so the page makes one statistics call. On windows under 800 px tall the pictures are hidden, which gives that height to the table.
  - Clicking anywhere on a row (or card) opens the record in the detail drawer and rings the row while it is selected. It stays marked after the drawer closes. Links, buttons and the rating popover keep their own behaviour, and Ctrl/⌘-click opens a new tab. `SelectableRow`, `SelectableCard` and `SelectionScope` are in `src/components/common/selectable.tsx`.
  - Paging has round page buttons (first, last and those around the current page), Previous and Next, and a Rows per page choice of 25, 50, 100 or 200 (`PageNumberPager`; `page` and `size` in the URL). Changing the size keeps the first visible row on screen.
  - Table or Cards (`view=cards`). The card view has its own toolbar (search, status, industry, state, order), since it has no column headers.
  - A Stage column and badge show how far the relationship has come: Not contacted, Email sent, Replied, Agreement signed, Documents verified, Reported to Google, Processing reviews, Invoiced, Payment received, Client. Each badge has a 9-step meter and a description. The stage comes from records only (`private.business_stage`).
  - Migration `20261212000200_business_list_pages.sql` adds `list_businesses_page`: numbered pages, the size of your choice, and every column (street, ABN, source, contacts, retrieved reviews, stage) in one call instead of two. It also adds the indexes the stage needs.
    - **Applied to the hosted development project on 2026-12-12** (recorded in `supabase_migrations.schema_migrations`), with the owner's approval. The businesses there by stage: 1,661 not contacted, 97 emailed, 76 replied, 6 processing reviews, 3 invoiced, 17 clients.
    - A database without the migration still works: the page falls back to the keyset list plus the second read, with Previous/Next only and "Not available" for the stage. The fallback stops asking for the missing call for 5 minutes after it is refused.
- **Businesses table: rating sort, presence filters, low-rating highlight, address under the name, column and density choices.**
  - **Opening the drawer.** Clicking anywhere on a row selects it (the ring). Only the business cell opens the detail drawer: the avatar, name or address. In the Cards view, that is the card's top area. The `data-open-record` marker sets this (`selectable.tsx`).
  - **Columns:** Business (with the address beneath the name), Stage, Rating, Reviews, Enrichment, Industry, Phones, Website, Emails. The Address and Website state columns are gone, and the state filter moved to the Business column's menu. Rating and Reviews moved next to Stage, so low ratings sit beside the name.
  - **Rating:** the column sorts (lowest first, businesses without a rating last either way). Its filter offers Low (below 3.5), 3.5 to 3.9, 4.0 to 4.4, 4.5 and above, or No rating. With review access it also offers "Has 1–2★ reviews" or none.
  - **Presence filters:** Emails (has an email or none; needs contacts access) and Website (has one or none, plus the website check: site active, site inactive for any reason, domain not found, or not checked).
  - **Website checks.** Under each website address, two small round badges show whether the domain exists and whether the site responds (tick, cross or dash, plus a short label such as "Site active"). A tooltip gives the detail and when it was checked. Results live in `public.website_checks`, kept in step with each business's domain by a trigger.
    - Sites are never visited in simulation mode. Synthetic records get a stand-in result worked out from the domain (about 80% active, 14% inactive with HTTP 503, 8% domain not found) that says it is simulated. Real records show "Not checked" until live checks are approved.
    - The Enrichment column's website item shows partial when the site is inactive or the domain is not found.
  - **Stage filter** in the Stage column (and the card toolbar): each stage under its phase (Prospect, Outreach, Onboarding, Disputing reviews, Billing, Client) with a colour dot and how many businesses are at it under the other filters. The counts come from the statistics call the page already makes; choosing a stage adds one more call, in parallel.
  - **Stage badges** are coloured by phase, show "n/9", a meter in phase colours (hidden for Not contacted) and, on hover or focus, the whole path with the steps done, the current step and those ahead. The overview's fifth tile is now **Pipeline**: businesses contacted, their share, clients, and one bar split by phase with a labelled count for each. The Analysis panel adds a "By stage" chart.
  - **Low ratings stand out.** A business rated below 3.5 has a warning stripe and tint on its row (an orange bar on its card), a "Low rating" label beside the name and "Below 3.5" under the stars. The label carries the meaning, not only the colour. The Reviews column adds "N low-rated (1–2★)" from the retrieved reviews.
  - **Styling:**
    - column headers with icons and small capitals;
    - avatars coloured from the name;
    - icons beside phones, websites and emails.
  - **Columns menu** in the footer: hide or show any column but Business, choose Comfortable or Compact rows (compact hides second lines), or reset to the default. The choice is kept per person in a cookie (`riq.table.businesses`), so the server renders it with no flash (`TablePreferences`, `src/lib/table-preferences.ts`).
  - **Migration `20261212000400_business_list_filters.sql`:**
    - `list_businesses_page` version 2 (the rating sort, the filters, and 1–2★ and flagged counts per row);
    - `get_list_statistics` takes the same filters for businesses, so the overview figures match the table;
    - `public.website_checks` with its trigger and backfill (`private.refresh_website_check`), plus `by_stage`, `site_active`, `site_inactive` and `site_unchecked` in the businesses statistics;
    - helpers `private.business_rating`, `private.check_business_filters` (unknown values 22023; email and review filters need contacts or reviews access, 42501) and `private.business_extra_match` (including the site and stage filters).
    - **Applied to the hosted development project on 2026-12-12** with the owner's approval and recorded. Website checks there: 1,208 active, 194 inactive, 114 domain not found (all synthetic, so all simulated).
    - A database without it shows a notice above the list that the new sort and filters are not applied, instead of silently ignoring them.
- **Every review from the rating.** Clicking a rating (businesses table and cards, business, opportunity and conversation pages) opens the listed rating with two tabs.
  - **Reviews** lists every stored review still within its retention period (newest 1,000), newest first. It has:
    - a search of the text and reviewer, with matches marked;
    - chips that filter by star score, each showing how many reviews have that score (counted under the other filters, so a chip says what choosing it shows);
    - "With text" and "Potential violations" toggles, and a sort (newest, oldest, lowest or highest rated).
  - Each review shows the reviewer, stars, age, and its assessment (potential violation, confirmed by a person, or needs review). A review the latest retrieval did not return says so; it is never shown as removed. Long reviews open with "Read more", and the list shows 40 at a time.
  - **Rating breakdown** keeps the bars and the arithmetic behind the average.
  - Reviews are read with `fetchBusinessReviews` (`review_cache` under its `reviews.read` row-level security, with the current assessment) and cached for a minute. Owner replies are not stored by any provider adapter yet, so the popover has no replies filter.
- **The business page's look across the app.**
  - `PageHeader` is now a hero card with a soft brand glow, the page icon, title, description and actions. Its children sit inside the card: list pages put their headline figures there.
  - `HeroTiles`/`HeroTile` (`src/components/common/hero-tiles.tsx`) are the businesses overview tiles made reusable. `ListStatistics` has a `hero` variant that draws its figures as these tiles; `ListAnalysis` (with a `size`) puts the Analysis panel in the header's actions. Opportunities, leads, inbox, email queue, review assessments, the verification queue, activity and audit logs use them.
  - About 40 other pages had a row of `StatCard`s under the header; those rows now sit inside the hero. `StatCard` matches the hero tiles (small icon chip beside the label, larger figure, chart along the bottom) and turns translucent inside a hero.
  - Table headers everywhere use small capitals (`TableHead`), with a stronger rule under the header row. `SectionHeading` has a brand accent bar. Loading skeletons match the new hero.
  - Fixed: score notes on Potential Opportunities overflowed into the Expected value column.
  - Server-paged lists (opportunities, leads, inbox, email queue, review assessments, the verification queue, audit logs) now sit in one `ListPanel` (`src/components/common/list-panel.tsx`), as on All Businesses: filters on top, then the table, then the pager, all in one card. `ListToolbar` is more compact (h-8 controls; active filters tinted brand).
  - `NameAvatar` (`src/components/common/name-avatar.tsx`) gives each business a coloured initials chip on businesses, opportunities, leads and the inbox, where it carries an unread dot.
  - Hero figures with a 30-day trend show the sparkline beside the figure, so every tile in a row keeps the same height.
  - Fixed: squeezed columns on Leads and Review Assessments, and email addresses that wrapped over two or three lines in the inbox and email queue (now one line with the full address on hover). On Leads, below 2xl the case counts move under Expected value to leave room for owner and next action.
  - Checked at 1440 px in light and dark: no table wider than its panel except All Businesses, which scrolls by design. At 1280 px Leads, Review Assessments and the inbox scroll sideways inside their panel.
  - **The rating opens a drawer.** Clicking a business's rating (the Rating column on All Businesses, and the business, opportunity and conversation pages) opens a side drawer titled with the business name. It holds what the popover held: the reviews with the star-score filter and counts, search and sort, and the rating breakdown tab.
  - **One slim hero on every page.** `PageHeader` now uses the All Businesses sizes everywhere (small icon chip, 18 px title, description held to two lines with the full text on hover). The app's gutters and spacing between blocks match All Businesses too.
  - **Lists fill the window.** `FillPage` plus `ListPanel fill` make opportunities, leads, inbox, email queue, review assessments, the verification queue and audit logs fit the window on large screens as All Businesses does: the table scrolls inside its card under a pinned header row and the pager stays in view. Views of those pages without a list (unmatched email, recent retrievals) scroll as ordinary pages (`FillPage when`).
  - **Every other table matches All Businesses.** `DataTable`, behind about 45 pages (invoices, agreements, negotiations, campaigns, cases, payments, clients, admin and analytics tables), now has: filters inside the column headings with counts (a facet goes to the column with its key, or `column`), shown in the toolbar too while active; an initials chip in business, client and customer columns (`avatar`); a tinted toolbar with the search turning brand when used; and the round page-number pager of All Businesses.
- **Pages load their parts together.**
  - List statistics start loading at the same time as the list. Before, they started only after the list had loaded. `preloadListStatistics` covers businesses, opportunities, leads, inbox, email queue, review assessments, the verification queue, activity and audit logs.
  - Names for activity, audit logs, opportunities and leads come from one parallel read of the people you can see (`fetchStaffNames`), not a read that waits for the list.
  - The signed-in person's context (`get_my_context`) is kept in memory for a minute. It is cleared when memberships change.
  - Measured from this machine (about 170 ms to Sydney per round trip): the businesses page went from four waves of database calls to one. The list and its statistics now run side by side, about 0.55 s each.
- **Fixed: `/login`, `/onboarding`, `/agree/…` and `/u/…` returned 404 in `next dev`.** Next 16.5 turns on strict route matching. The drawer's catch-all (`(app)/@drawer/[...catchAll]`) also matches those URLs, and the `(app)` layout's implicit `children` slot had no default file, so Next dropped those routes. `src/app/(app)/default.tsx` (calls `notFound()`) completes them; the production build did not report the problem.
- **Slow queries (migration `20261212000500_query_performance.sql`).** Measured on the hosted project with `EXPLAIN ANALYZE`:
  - five indexes: the verification queue, a covering index for dashboard trends, the current-review check, activity statistics, and open outbox rows;
  - the assessments, activity and audit statistics make one pass with `GROUPING SETS` instead of 8–11 scans of spilled copies (assessments about 0.7 s to 0.3 s warm, and far less cold);
  - `get_dashboard_trends` reads the window's assessments once.

  Output is unchanged; the migration notes how that was checked. It keeps the businesses statistics from `20261212000400` and runs after it: it was first written as `…0300`, which would have undone the business filters on the hosted project.
  - **Applied to the hosted development project on 2026-12-12** with the owner's approval, and recorded in `supabase_migrations.schema_migrations`. The five indexes exist, and `get_list_statistics` uses the one-pass form while keeping the business filters and stages.
  - Through the app afterwards, the pages that use these functions load with no errors. The dashboard took 10 s on an earlier first visit and now takes about 2.2 s (1.2 s on a repeat). Review assessments, the verification queue and activity take 1.1–1.4 s on a repeat visit. These times include the round trips to Sydney and the browser's rendering.


### Not yet verified
- `pnpm test`, `pnpm test:db` and `pnpm test:e2e` were not run for this work (the owner deferred testing). Component tests next to restyled components may need their queries updated. `tests/db/security-posture.test.ts` and `tests/db/read-models-discovery.test.ts` pass with the new migrations (the latter now covers numbered pages, the rating sort, the new filters and the website checks). `pnpm test:db` passed in full (263 tests) before the UI changes.
- Checked on a production build against the hosted project: all 58 list and settings pages return 200 with no console errors; the stage filter, the site filters and both tooltips work; screenshots in light and dark.
- Load testing at millions of rows on Supabase. The indexes and capped counts are designed for it; only the seed data volume has been measured.

### Known limitations and decisions
- `DataTable` lists are bounded work queues (200–500 rows); their "All" views show the most recent rows only. Move a list to server paging (`ListToolbar` + `Pager`) if it must browse beyond that.
- Totals beyond the cap read "10,000+" rather than an exact figure, by design. List statistics are exact up to 100,000 rows (50,000 for assessments, activity and audit), and above that they describe the newest rows and say so.
- Activity and audit filters on a rare record type or actor can scan many rows to fill a page. Add a composite index if that proves slow at volume.
- The breadcrumbs follow the URL, so while a drawer is open they name the record rather than the list underneath.

## Perth data POC (2026-12-12, branch `feat/p10-perth-data-poc`, simulation only)

Goal: build the business list for Perth from open data, link each business to its Google listing, show Google ratings and reviews live without storing them, and size the market by rating. There is no scraping, and no vendor that resells Google reviews. Only place IDs are stored from Google. How to run it: `docs/DATA_IMPORTS.md`.

### Delivered
- **Migrations:**
  - `20261212000600_open_data_imports.sql`:
    - `business_imports` and `business_import_batches`;
    - `ingest_business` gains a source (`discovery` or `import`);
    - match-only ABN enrichment;
    - RPCs `start_business_import`, `import_business_batch` and `finish_business_import`;
    - state machine `business_import` and 2 events.
  - `20261212000700_google_places_poc.sql`:
    - capabilities `find_place_ids`, `check_place_match`, `get_live_listing` and `count_places`;
    - `business_place_links` with state machine `place_link`;
    - handler `place.link_business`;
    - user RPCs `request_place_links`, `request_place_link`, `resolve_place_link`, `live_listing_begin` and `live_listing_finish`;
    - service RPCs `place_link_begin`, `place_link_record`, `place_link_fail` and `provider_live_credential`;
    - 3 events.
  - `20261212000800_market_map.sql`:
    - `market_areas` (Perth seeded), `market_map_runs`, `market_map_cells` and `market_counts`;
    - handler `market.count_cell`;
    - RPCs `start_market_map_run`, `cancel_market_map_run`, and the service RPCs `market_map_begin`, `market_map_record` and `market_map_fail_cell`;
    - 2 events;
    - maintenance purges and orphan checks.
  - `20261212000900_place_sweeps.sql` (place sweeps and the low-rated finder):
    - capabilities `sweep_place_ids` and `find_rated_places` (disabled on live configurations until an admin sets them);
    - `place_sweep_runs` with state machine `place_sweep_run`, `place_sweep_cells`, `known_places` (place IDs only) and `place_rating_flags` (licence-bound, with `retain_until`);
    - a trigger keeping `known_places.business_id` in step with place links;
    - handler `place.sweep_cell`;
    - user RPCs `start_place_sweep`, `cancel_place_sweep`, `place_live_begin` and `get_place_sweep_summary`; service RPCs `place_sweep_begin`, `place_sweep_record` and `place_sweep_fail_cell`;
    - 2 events, and maintenance for expired flags, old boxes and orphaned sweeps.
  - `20261212001000_rating_flag_retention.sql`: `place_sweep_record` keeps a low-rated flag for the licence's full retention period instead of at most 30 days, after the legal review. Market counts keep the 30-day limit.
- **Converters:**
  - OpenStreetMap: `src/lib/imports/osm.ts`, from Overpass JSON to import rows, mapped to the 20 industries, with a 50 km filter and no emails.
  - ABN Bulk Extract: `src/lib/imports/abr.ts`, plus the streaming CLI `scripts/data/abr-to-ndjson.mts`. It keeps no individuals' names.
- **Providers:**
  - The mock gains synthetic place IDs, address checks, live listings and counts.
  - Live Google adapters: `src/server/providers/google-places.ts` (Places API (New) and the Places Aggregate API), registered by host and used only in live mode with a just-in-time credential.
  - The address comparison is in `src/lib/places/match.ts`.
  - Sweeps: `sweepPlaceIds`, `countPlacesInRect` and `listPlacesInRect` on the interface. The mock has a synthetic world per area and industry (`src/lib/providers/mock/sweep.ts`) with Google's 60-result cap and page tokens. The live adapters use Text Search (IDs only, rectangle restriction) and `computeInsights` over a polygon (`INSIGHT_COUNT`, then `INSIGHT_PLACES`).
- **UI:**
  - **Data Sources** (`/data-sources`): the import panel, with a browser-side preview and batched upload; bulk Google linking; the "Needs a decision" list; recent imports.
  - **Market Map** (`/market-map`): a counts-by-band table with Under 4.0 and per-10k figures, runs with progress and cancel, and a start dialog with a budget suggestion.
  - The business page gains a **Google listing** section: link status and checks, find, re-check, confirm or reject, and **Show live listing** with attribution and browser-only policy hints.
  - **Place Sweeps** (`/place-sweeps`): start a sweep of every place or of low-rated places; progress and cancel; low-rated places marked In CRM or Not in CRM, each with a **Live** side panel; coverage by industry; recent sweeps.
  - All three pages are in the navigation. `LiveListingPanel` now takes a business or a swept place.
- **Fixtures:** `tests/fixtures/imports/perth-sample.overpass.json` and `abr-sample.xml`, both synthetic.
- **Docs:**
  - New `docs/DATA_IMPORTS.md`.
  - `COMPLIANCE.md` §6, §9, §10 and §11 (gate 8).
  - `PROVIDER_INTERFACE.md` §11, `AUTOMATION_RULES.md` §12 (§12.4 for sweeps), `BUSINESS_RULES.md` §2.15–2.19 and the new state machines, and `DATABASE_SCHEMA.md`.
  - `DATA_IMPORTS.md` §6 explains sweeps, their request parameters and costs.

### Checked (2026-12-12)
- `pnpm typecheck` passes, and `pnpm lint` passes with no warnings.
- All migrations apply on PGlite.
- A temporary end-to-end run on PGlite in simulation, using the fixtures, the real job worker and the test handler registry:
  - **OpenStreetMap:** 11 rows gave 8 businesses. 1 was not a business, 1 had no name and 1 was outside 50 km; no emails were kept, and a repeated batch was recognised and not reapplied.
  - **ABN:** 3 ABNs were added to the matching businesses. The cancelled, individual and out-of-state records were dropped by the converter.
  - **Google links:** all 8 jobs succeeded, with 6 linked, 1 needing a decision (confirmed) and 1 with no match.
  - **Live listing:** returned 5 reviews and stored nothing; only the request's outcome and cost were logged.
  - **Market map:** 10 cells completed for A$0.15 (test costs), and the bands add up. A second run reused all 10 fresh cells.
  - **Safety:** linking real businesses with only the test provider was refused with a clear message.
- **Place sweeps,** in a second temporary run on PGlite in simulation, using the mock provider:
  - *Every place,* dental and plumbing over Perth: 138 boxes (34 split, none at the depth limit), 2,520 synthetic place IDs from 275 free calls. Run again for dental, it found nothing new.
  - *Low-rated (≤ 3.9),* same industries: 10 boxes and A$0.27 in test costs; 430 places flagged, every one rated 3.9 or below in the mock world, with flags kept for 30 days.
  - *Flaky provider* (30% failures): retries worked; one box dead-lettered and was marked failed, and the sweep still completed.
  - A live listing for a swept place worked. Linking a test business to a swept place set its CRM link, unlinking cleared it, and a real business was not attached to a synthetic place.
  - *Guards:* an unknown kind, a missing threshold, a place not in the sweeps, a provider without `store_place_ids`, and a live provider without place types were all refused with clear messages. The budget stop and cancel worked, and the summary and events were right.
- **Researched defaults and Google's terms** (2026-12-12, after the owner asked for research):
  - Every industry now has built-in searches (57 in all) and Google Table A place types, checked against Google's place-types page. Builders, cleaners and landscapers have no Google type, so live low-rated searches and market maps refuse them up front. Overrides go in request parameters (`DATA_IMPORTS.md` §6).
  - The provider form now has a *Request parameters (JSON)* field. Before this, saving an HTTP provider wiped its request and pagination parameters, because the form never sent them.
  - From Google's policy pages and the archived Service Specific Terms (31 March 2025): place IDs may be kept indefinitely, and Aggregate API counts for 30 days. The low-rated flag is not mentioned, so it waits for legal review. That version also limits the Aggregate API to pre-production testing. Counts and flags are now capped at 30 days, and both pages show "Google Maps" attribution for real data.
  - Checked on PGlite: one box per industry and search, a 30-day cap with a 90-day licence, refusals naming the industries without types, and overrides accepted.
- **Found and fixed by that run:** `run_maintenance` (since the market map migration) failed every time: its loop variable `r` hid the `r` alias in the provider-request purge. Fixed in `20261212000800` and `20261212000900`.
- **Found and fixed by the first run:**
  - A place-ID pattern used `{1,300}`, which Postgres rejects (the limit is 255). Every lookup failed, and the provider's concurrency slot made the rest wait.
  - `candidates_checked` was counted only on mismatches.
  - The ABR fixture's ABNs failed the checksum the database enforces.

### Not yet verified
- `pnpm test` passed on 2026-12-12 (43 files, 548 tests), and CI passed on the pull request. `event-contracts.test.ts` now drives every POC event through one scenario: an OpenStreetMap import, Google links, a market map and a low-rated sweep. CI also ran the production build and `pnpm test:e2e` on each pull request, and they passed. The new RPCs have no dedicated DB tests yet, and the new queries (place links, market map, place sweeps) have no read-model contract tests.
- The owner reviewed the pages in a browser on 2026-12-12. The ten POC page queries, including the low-rated list's embedded query (flags → known places → businesses), ran without errors against the hosted project (read-only, with no data yet), so they have not yet run with real rows.
- **Applied to the hosted project on 2026-12-12** with `supabase db push --remote`: migrations `20261212000600` to `20261212000900`, 31 in all, none pending. A read-only check found the Perth market area, both sweep capabilities on the existing provider configurations, the two `place_sweep` events and the three new job handlers. The new tables are empty.
- **No real data and no live Google call.** The Google adapters follow Google's published API reference but have never run against the service.

### Owner gates before real data (`COMPLIANCE.md` §11, gate 8)
1. **Legal review: done (owner, 2026-12-12).** Cleared: the OpenStreetMap (ODbL) and ABR (CC BY 3.0 AU) data for internal use, the privacy notice, place IDs kept indefinitely, and production use of the Places Aggregate API. Low-rated flags may be kept indefinitely; they now follow the licence's retention period (`20261212001000`, `DATA_IMPORTS.md` §8).
2. A Google Cloud project with billing alerts, and an API key restricted to the Places API (New) and the Places Aggregate API, entered by the owner in Integration Settings.
3. Approved hosts `places.googleapis.com` and `areainsights.googleapis.com`; `http` provider configurations with reviewed licence fields and `types.<industry>` parameters; a probe.
4. The organisation set to `live`, `LIVE_SIDE_EFFECTS_ENABLED=true`, and `provider_calls` resumed.
5. Separate approvals for the first real import and for the first live Google call.

### Known limitations and decisions
- **ABN matching** is strict: the same postcode and a matching name, with exactly one candidate. ABNs registered at a head-office postcode will not match a branch.
- **The market map** has one area (Perth). Counts are of rated listings only; unrated listings are not counted.
- **Without live mode,** the market map and live listings show synthetic data, labelled as such.
- **Low-rated flags** are kept for the `find_rated_places` licence's retention period, at most 3,650 days, as no licence may set a longer one. Market counts stay at 30 days at most. Flags stored before `20261212001000` keep their old `retain_until` until a sweep lists the place again.
- **The rating drawer** has no live-listing tab. Imported businesses have no stored rating, so the drawer does not open for them. The live listing is on the business page.

## Navigation and connection fixes (2026-12-13)

Found in the owner's dev server log, which showed slow pages and errors.

- **Pages beside drawer routes reloaded in full.** These are `/negotiations/decisions`, `/businesses/duplicates`, `/cases/evidence`, `/discovery/new`, `/email/campaigns/new`, `/opportunities/scoring` and `/admin/integrations/new`.
  - The proxy drops the `next-url` header for them so they open as pages, not drawers. Next 16.5 checks a hash of that header against the `_rsc` search parameter, so every client navigation or refresh got a 307.
  - The router then failed ("Failed to fetch RSC payload … `chunk.reason.enqueueModel` is not a function") after about 20 attempts in 3.5 s, and reloaded the whole page.
  - Fixed by setting `experimental.validateRSCRequestHeaders: false`. The check protects CDNs that cache by URL alone, and every response here is `private, no-store`. On a production build, an RSC request with a mismatched `_rsc` now gets 200, not 307.
- **New connection to Supabase on most page loads.** Node's `fetch` closes idle connections after 4 s, while Supabase keeps them open for at least 45 s.
  - From the owner's machine, a new connection cost about 1.4 s, sometimes 3 s, before the first query; a warm one took about 0.5 s.
  - `src/lib/supabase/server-fetch.ts` (`undici` agent, 30 s keep-alive) is now used by the user, service and proxy clients. Measured after 6 s idle: about 0.5 s instead of about 1.4 s.
- **"fetch failed" crashed pages** when a connection dropped (`/place-sweeps`, `/leads`). Reads (GET and HEAD) are now retried once on a fresh connection; writes and RPCs are never retried.
- **Next.js DevTools button hidden** in development (`devIndicators: false`), as the owner asked; errors still show a badge when they happen. `undici` is loaded from `node_modules` at run time, not bundled (`serverExternalPackages`).
- **Region pinned to Sydney.** `vercel.json` sets the Vercel function region to `syd1`, next to the database, instead of relying on a dashboard setting.
- **Checked:**
  - `pnpm build`: no errors or warnings.
  - The ten POC page queries, an auth call and an RPC work through the new fetch against the hosted project.
  - The owner's dev server restarted cleanly with the change.
- **Not fixable in code:**
  - In `next dev`, a page compiles on its first visit (1–2 s).
  - Every database round trip from outside Australia costs about 0.5 s.
  - Production (`syd1`, next to the database) avoids both. `pnpm build && pnpm start` shows production speed locally.

## Navigation and visual components (2026-12-13, branch `feat/navigation-and-visual-components`)

The owner asked for a less crowded sidebar with only the essential menus, and for components other than tables where they show the logic better.

- **Sidebar.** Eleven sections instead of ten groups of 58 links: Home and Inbox; Grow (Prospects, Opportunities, Outreach); Revenue (Pipeline, Cases, Finance); Insight (Analytics); Automation and Settings at the foot.
  - Only the open section lists its pages, and only its essential ones (two to four). Other sections can be peeked open with their chevron, remembered in the browser.
  - Search moved from the top bar to the top of the sidebar. The collapsed rail opens a menu of each section's pages, with the rest under *More*.
  - Shorter page names (Businesses, Market map, Review cases, Bank transfers). The page headings are unchanged.
  - The case views (reporting queue, monitoring, appeals) and the inbox's taken-over view are no longer sidebar items; they are already tabs on their pages.
- **Section bar.** Under the top bar, every page of the open section is a tab, with the less used ones under *More*. Nothing is reachable only by URL: every page is in the section bar and the command palette.
- **Visual components** (`src/components/visual/`), each with its numbers written out or described to screen readers:
  - **Pipeline:** the stages from qualified lead to active client as one connected strip, with the ratio between neighbouring counts (labelled as a comparison of counts, not a conversion rate). Open negotiations as a board by stage (in conversation, quote sent, counter offer, escalated, expired), with quote totals per column. Agreements and closed negotiations as 100% bars with a table view.
  - **Review cases:** a Table / Board switch (`?layout=board`) that keeps the case view, and a bar of where the cases in the view are by stage.
  - **Case page:** a lifecycle stepper (Agreement, Preparation, Approval, Google decision, Outcome). It shows attention for appeals and still-visible reviews, and the step where a closed case stopped, with the reason in words.
  - **Market map:** the rating mix per industry as 100% bars (under 3.0 to 4.5+), industries with the most under 4.0 first, above the exact-count table. New diverging `--rate-1..4` tokens, validated for colour-vision deficiency in light and dark; the light middle steps are below 3:1 contrast, so the legend carries values and the table has the exact counts.
  - **Integration Settings:** providers as cards (the table is a switch away). Each card has a "ready to use" checklist (approved, credential, approved destination) and its limits.
  - **Dashboard:** review cases by lifecycle stage as one bar, instead of a donut of about twenty statuses.
- **Checked:** typecheck, lint, `pnpm test` (45 files, 558 tests, including new navigation, case-lifecycle and component tests) and `pnpm build` all pass. The owner's dev server reports no compile or runtime errors. The new pages need a signed-in session to render, so they still need a look in the browser.

## App shell polish (2026-12-14, branch `feat/app-shell-polish`)

- The app shell sits 8px in from every edge of the window, in a rounded, bordered frame on a slightly darker background (`background-alternative`).
- The record drawer and the mobile menu are inset the same 8px and rounded, so every panel keeps the same margin.
- The sidebar's *Collapse* button at the foot is replaced by a round button on the sidebar's right edge, just above the first sections: an 18px circle with a green (brand) border and a double arrow, which fills green on hover and shows a tooltip ("Collapse sidebar" / "Expand sidebar"). The arrow points the way the sidebar will move and turns over with a spring when it changes width. On hover the button pops up slightly and the two chevrons stretch that way, the leading one first, then settle with a bounce; on click it squeezes in. The spring is a theme easing, `ease-spring` (CSS `linear()`, about 18% overshoot), for transforms only. Motion is off for people who ask for reduced motion.
- Checked: typecheck and lint pass; the owner's dev server reports no compile or runtime errors.

## Grey brand colour (2026-12-14, branch `style/grey-brand`)

- The brand colour is now grey (charcoal) instead of green, in light and dark themes, as the owner asked: brand, links, primary buttons, focus rings, the active navigation marks, the sidebar handle, the product mark and the first chart colour. Light theme buttons are charcoal with white text; dark theme buttons are light grey with dark text.
- Green is kept for meaning only, as a new `success` token: the success badge (and every `ok` status), good deltas on stat cards, healthy meters and circuit breakers, running kill switches, system health and readiness passes, granted permissions, passed AI decisions, matched signals, a verified banking session, an active website, and done checklist items.
- The public website (`../reputationiq-website`) uses the same grey direction.
- Checked: typecheck and lint pass.

## Brand identity (2026-12-15, branch `style/brand-identity`)

- The owner supplied the ReputationIQ logo (a magnifier with an emerald star and tick, and the "ReputationIQ" wordmark with "IQ" in emerald) and a palette. This replaces the grey brand colour above.
- **Logo:** `BrandMark` draws the new logo inline from `src/components/app-shell/brand-paths.ts` (the icon traced from the owner's artwork, the wordmark in Plus Jakarta Sans Bold as outlines). Its navy parts follow the `logo-ink` token, so it is navy on light pages, white in the navy sidebar and light in the dark theme. The default Next.js `favicon.ico` is replaced by `src/app/icon.svg` (it switches to a light ring when the browser is dark) and `src/app/apple-icon.png` (the reversed mark on navy). The proxy already lets `.svg` and `.png` through, so both load before sign-in. The full logo set is in the website's `public/brand`.
- **Palette:** Deep Navy `#0F294A` is the brand: primary buttons, page and card headings (new `heading` token), focus rings and the sidebar. Links use a lighter navy step (`#1F5393`, 7.7:1 on white) so they stand out from navy headings. Emerald `#10B981` is the logo accent and the `success` colour (`#047857` for text on light surfaces, so it passes AA). Neutrals are the palette's cool slates: page `#F8FAFC`, cards white, soft surfaces `#F1F5F9`, lines `#E2E8F0`, body text `#1E293B`, captions `#64748B`. The dark theme keeps the same roles on a navy-tinted near black, with pale navy buttons.
- **Navy navigation:** the sidebar, the mobile menu and the sign-in page's side panel are navy in both themes, using a `dark surface-navy` scope: text and controls come from the dark theme tokens, the scope sets the navy surfaces, a white logo and an emerald mark for the current page.
- The data-visualisation palette (`--viz-*`) and rating colours are unchanged, because they are validated for colour-vision deficiency. Email footers use the palette's line and caption greys.
- Checked: typecheck and lint pass; the sidebar, page header, badges and sign-in page were checked in light and dark themes on the owner's dev server. Tests were not run.

## Git checks and GitHub squash commits (2026-12-15, branch `fix/git-squash-commits`)

- **Pre-push:** checks only the commits the remote does not already have. Before, a work branch rebased onto `develop` was rejected for `develop`'s own squash commits (GitHub records the author under the account's profile name, not the local git name).
- **Squash commits:** the checks recognise a squash commit GitHub made (committer `noreply@github.com`). The ` (#123)` GitHub appends to the title no longer counts towards the 72-character header limit, and the body, which is the pull request description in Markdown, is not held to the 100-character wrap. These two rules made the *Repository policy* check fail on pushes to `develop` (#24, #26) and would have failed every promotion into `staging`. Local commits keep the full rules (`GIT_WORKFLOW.md` §2, §4 to §6).
- Checked: the CI policy check passes again on the `develop` pushes of #24 and #26 and on the current `staging..develop` range; local commits are still held to both limits. No new tests were written.

## Logo on invoices and emails (2026-12-15, branch `feat/brand-documents`)

- The logo artwork moved from `src/components/app-shell/brand-paths.ts` to `src/lib/brand/logo.ts`, so the PDF and email code can use it outside the UI.
- **Invoice PDF:** the logo sits at the top left, with the document heading (now navy) and number on the right. It is drawn as vector paths (`src/lib/brand/pdf.ts` converts the SVG paths to PDF operators), so the PDF needs no image files (`FINANCIAL_LOGIC.md` §4.5).
- **Email:** HTML parts get the logo at the top, a static PNG at `public/brand/email-logo.png` on a white tile for dark mode. Non-commercial messages from text-only templates (payment requests, reminders) now get an HTML copy of their text so the logo shows; commercial messages from text-only templates and staff replies are unchanged. The image URL comes from `APP_BASE_URL` and carries no recipient token (`EMAIL_ENGINE.md` §2.3).
- Checked: typecheck and lint pass; a sample invoice PDF, a text-only invoice email and an HTML commercial email were rendered and inspected. Tests were not run.

## Install without a lockfile (2026-12-15, branch `ci/install-without-lockfile`)

- At the owner's request, `pnpm-lock.yaml` is no longer tracked (it is in `.gitignore`, with `/temp_data`).
- CI installs with `pnpm install --no-frozen-lockfile` and keys the pnpm store cache on `package.json`. `vercel.json` sets Vercel's install and build commands, overriding the dashboard, through `npx --yes pnpm@12.29.0`: without a lockfile Vercel detects npm, and its fallback `pnpm` is a legacy version that fails on Node 22 (`ERR_INVALID_THIS`), as the first preview deployment of this branch showed. The version must match `packageManager` (`DEPLOYMENT.md` §4.2).
- The trade-off is recorded in `SECURITY.md`: installs are not reproducible and pick up new releases within the `package.json` ranges.
- Checked by the pull request's CI run and Vercel preview deployment; `npx --yes pnpm@12.29.0` was tried locally (corepack 0.24 cannot run pnpm 12, so corepack is not used). Nothing was installed in the project, so the running dev server was not touched.

## Google Maps scrape import (2026-12-15, branch `feat/gmaps-scrape-import`)

The owner decided to store Google Maps listings and reviews scraped with scrape.ly, so the proof of concept runs on real Perth businesses (option C, after the conflicts with Google's terms, the 2026-12-12 no-scraping decision and reviewer privacy were set out). They also chose 3,650-day retention and full reviewer names. See `DATA_IMPORTS.md` §9 and `COMPLIANCE.md` §3 and §6.

- Migration `20261215000100_gmaps_scrape_import`:
  - Provider type `file`: a source that is never called. Its capabilities stay disabled, and triggers keep it read-only except its status.
  - Dataset `gmaps_scrape` with its licence text "None (scraped)".
  - Review counters on `business_imports`.
  - `private.gmaps_scrape_source` creates the `gmaps_scrape` source on first use and audits it.
  - Two RPCs:
    - `import_scraped_listings` ingests listings through the discovery matcher, keeping rating, review count and place ID.
    - `import_scraped_reviews` stores reviews in `review_cache` under one retrieval per business.
  - `finish_business_import` now also completes those retrievals: complete or sample, by the listing's review count. When an import stops, it cancels them.
- Data Sources: an *Import the Google Maps scrape* card (`businesses.manage` and `providers.manage`).
  - It reads both exports in the browser and needs an acknowledgement before it imports.
  - The imports table gains a Reviews column and a "Not licensed" badge.
- Provider screens show the `file` type. A file source has a read-only summary instead of the form, and only *Retire* as a status action. Discovery campaigns cannot pick it.
- Checked: typecheck and lint pass. Tests were not run before merging. The migration was applied to the hosted project on 2026-12-15, after PR #33.

## Scraped businesses without reviews removed (2026-12-15, branch `chore/remove-scraped-listings-without-reviews`)

- The free-credit scrape returned reviews for only 100 of the 1,130 businesses imported. At the owner's request, `scripts/data/remove-scraped-listings-without-reviews.sql` removes the other 1,030 (731 whose reviews were not collected and 299 with no Google reviews) and keeps the 100 with reviews.
- It is not a migration: the owner runs it once, by hand, in the Supabase SQL editor, so it can never run on its own against later imports. It removes only real `gmaps_scrape` businesses with no cached review, no CRM work and no merge history, and writes one audit entry listing the removed place IDs. Preview and check queries are at the top of the file.
- `DATA_IMPORTS.md` §9 describes it, and now gives the import's batch sizes as 50 listings and 100 reviews.
- Checked: run on PGlite after importing both real exports (1,030 removed, 100 kept with all 2,143 reviews; a second run changes nothing), and its selection counted read-only on the hosted project (1,030 of 1,130).

## Google Maps scrape import fixes (2026-12-15, branch `fix/gmaps-scrape-import`)

- The first real import failed at its first batch with "Something went wrong". The ID checks used regular expressions such as `^[A-Za-z0-9_-]{10,300}$`, but PostgreSQL allows a repetition count of at most 255. Every call to `import_scraped_listings` and `import_scraped_reviews` therefore raised `2201B`.
- Migration `20261215000200_gmaps_scrape_import_fixes` replaces both functions, checking lengths separately. Nothing else changes, and `20261215000100` is left as applied.
- The import now sends 50 listings or 100 reviews per request, not 250. Each listing runs the full matcher, and signed-in requests on the hosted database stop after 8 seconds (`statement_timeout` of `authenticated`).
- Checked by running both real exports through the RPCs on PGlite (a scratch script, not a committed test).

## Email deliverability guardrails (2026-12-15, branch `feat/email-deliverability`)

- New page **Email → Deliverability**: per sending identity, the 7-day bounce and complaint rates against the suspension limits, today's volume against the warm-up cap, pacing, the latest DNS check, and a guide to the MailerSend DNS records (SPF, two DKIM CNAMEs, return path, DMARC, reply MX).
- Real identities warm up from 20 emails a day to their daily limit over 42 days, send at least 90 seconds apart (with jitter) and at most 20 an hour to one receiving domain. A real identity over its 7-day limits (hard bounces 5%, complaints 0.3%, or three complaints) is suspended automatically and its campaigns pause; warnings at half.
- *Check DNS* runs `email.check_dns`, which sets the SPF, DKIM and DMARC flags that approval needs. *Settings* per identity: warm-up, gap, domain limit and the DNS records to expect.
- Template pages and the editor show a deliverability score with the reasons (subject, length, links, images, promotional wording, personalisation).
- Migration `20261216000200_email_deliverability` (applied to the hosted project 2026-12-15); handler `email.check_dns`; RPCs `get_deliverability`, `request_identity_dns_check`, `set_identity_deliverability`, `email_dns_begin`, `email_dns_record`; events `email.dns_check_requested`, `email.dns_checked`.
- Checked: typecheck and lint pass; the event-contract, parity and security tests pass with the new events, handler and RPCs; DNS evaluation and template scoring were run offline against sample records and copy (a scratch script). No real DNS was queried.
- Fix (branch `fix/deliverability-link-count`): the score counted a link twice when it appeared in both the text and the HTML part (the HTML match kept the `href="` prefix), so a first email with one link was marked "More than one link". Links are now counted by target, ignoring case, entities, trailing punctuation and a trailing slash. Checked with a scratch script: the saved review-audit template now scores 100.

## Simulation badges removed (2026-12-15, branch `feat/remove-simulation-badges`)

- At the owner's request, the badges that said "Simulation", "Simulation mode" or "Simulated" are gone: the top bar, the Control Centre, Go-live Readiness, Integration Settings and the synthetic opportunity cards on the Pipeline.
- Live mode is unchanged: the top-bar "Live" badge, the full-width live bar and the "Live mode" badges still show, so a live deployment is never silent. Simulation, the default, now shows no badge.
- Kept, because they are not badges or label test records rather than the mode: the "Simulation mode" notice on Integration Settings, the "Test data" and "Synthetic" record badges, and the "Simulated" provider kind.
- Nothing in the database changes: simulation is still enforced there.
- Checked: typecheck and lint pass. Tests were not run.

## MailerSend adapter (2026-12-15, branch `feat/mailersend-adapter`)

- The owner chose MailerSend for outreach email. Sending identities can now use provider *MailerSend* (Admin → Email); the unconnected Resend option is gone from the form.
- The adapter (`src/server/email`, request and webhook logic in `src/lib/email/mailersend.ts`) sends only while the organisation and the deployment are both live; in simulation every message still goes to the simulated provider. Open and click tracking are off. A send with an unknown outcome is blocked for a person, never retried, because MailerSend has no idempotency key.
- Webhooks at `/api/webhooks/email/mailersend`: delivery, bounces, complaints, unsubscribes and inbound replies, verified with MailerSend's HMAC signature. New settings `MAILERSEND_API_TOKEN`, `MAILERSEND_WEBHOOK_SECRET`, `MAILERSEND_INBOUND_SECRET` (`.env.example`).
- Migration `20261216000100_mailersend_provider` (applied to the hosted project 2026-12-15); RPC `ingest_provider_unsubscribe` (service role).
- Checked: typecheck and lint pass; request building, error handling, signatures and webhook parsing were run offline against sample payloads (a scratch script, not a committed test). Nothing was sent and no MailerSend account was used.

## Theme toggle hydration warning (2026-12-15, branch `fix/theme-toggle-hydration`)

- With the light theme saved, every page logged a hydration error: the top bar's theme button said "Switch to light theme" on the server (the theme is unknown there) and "Switch to dark theme" in the browser.
- The button now says "Toggle theme" until the page has hydrated (`useSyncExternalStore` with a server snapshot), then the theme-specific label. The icon was already switched by CSS.
- Checked: typecheck and lint pass. Tests were not run.

## Website email lookups (2026-12-15, branch `feat/website-email-lookup`)

- The owner needs an email address for every prospect, and the scraped listings carry none. Staff can now have the system read a business's own website for the addresses it publishes: *Find email on website* in a business's Contacts, or *Find missing emails* on the business list (up to 100 businesses with a website, no email and no lookup in 30 days).
- Owner decisions: an owner-only switch (Admin → Compliance → Website lookups), off by default and audited, that allows reading business websites and nothing else; no legal-review reference required. Recorded in `COMPLIANCE.md` §2, which no longer says address-harvesting tools are never used.
- What is read: robots.txt (obeyed for the `ReputationIQ` token), the home page and up to three contact or about pages on the business's own domain, through the guarded fetcher (`safeFetchPage` in `src/server/http/safe-fetch.ts`). Social, directory and site-builder domains, redirects to other domains, and addresses a site hides (scripts, Cloudflare protection, "[at]") are not read or decoded. Only addresses on the business's own domain or a common personal mail service are kept.
- Found addresses are contacts with source `website` and the page they were on. They carry no consent and stay ineligible until consent is recorded. A page saying "no unsolicited email" marks them, and eligibility then refuses inferred consent from publication.
- Test businesses get a simulated `.example` address and no request is made.
- Migration `20261215000300_website_email_lookup` (applied to the hosted project 2026-12-15; it had been run by hand, so only its history row was recorded); handler `website.find_emails`; RPCs `set_website_lookup_policy`, `request_email_lookup`, `request_email_lookups`, `email_lookup_begin`, `email_lookup_record`.
- Checked: typecheck and lint pass; the migrations load on PGlite, and the extractor was run against sample pages (a scratch script, not a committed test). Tests were not run, and no real website was read.

## Deal tracker (2026-12-15, branch `feat/deal-journey`)

- New page **Pipeline → Deal tracker**: every business in outreach with its progress through eight stages (emailed, replied, negotiating, agreed, case submitted, removal verified, invoiced, paid), a funnel with step-to-step conversion, what needs action next (overdue invoice, removal to invoice, escalation, reply waiting, unsigned agreement, no case submitted) and the money invoiced and received. Filters by stage, next action and outcome; CSV export and analysis come with the table.
- A *Deal journey* card on each business shows the same stages as a timeline with dates and links to the conversation, negotiation, agreement and invoice.
- "Removal verified" uses the existing case outcomes: the disputed review verified as removed, never a review that is merely missing.
- Quotations is no longer one of the Pipeline section's essential sidebar links (the section allows four); it stays in the full menu.
- Migration `20261216000300_deal_journey` (applied to the hosted project 2026-12-15); RPCs `get_deal_journeys`, `get_deal_journey`; stage logic in `src/lib/journey/stages.ts`.
- Checked: typecheck and lint pass; the RPCs returned the complete journey (emailed to paid) for the business in the full event-contract scenario (a temporary check, not committed).

## Outreach phase 1: test inbox, business hours, tracking (2026-12-16, branch `feat/outreach-test-inbox`)

- Strategy in `docs/OUTREACH_STRATEGY.md`: qualified leads only; three emails (day 0, then 3 and 7 business days later), Monday to Friday 9 am to 5 pm in the recipient's time zone, public holidays skipped; delivery, bounces, complaints, unsubscribes and replies always tracked, opens and clicks per sending identity; go-live gates.
- **Owner decisions:** real email only to the owner's test inbox while the organisation stays in simulation, behind an owner switch and enforced in SQL; consent skipped only for test email; open and click tracking per identity (on for testing, off for prospects until decided); the three-email schedule above.
- **Test campaigns.** Every campaign saved in the app is a test campaign. The send gate sends its email (and replies in its conversations) to the test inbox, keeps the business's address as the intended recipient and prefixes "[Test]". Bounces, complaints, unsubscribes and replies on test email end only the test sequence and never suppress, invalidate or unsubscribe the real business; test mail does not count as contact in the relationship stage, deal journey, funnel, durations or forecast. In a live organisation a campaign that is not a test is held (phase-1 lock).
- **Real test email.** The owner's switch, a real identity and `LIVE_SIDE_EFFECTS_ENABLED` together make test-inbox email real; everything else stays simulated. Test email leaves out MailerSend's plan-only fields so it works on any plan.
- **Scheduling.** Follow-up delays are business days at the same local time; sending windows and delays skip public holidays (national and WA days to 2027 built in, others added by staff), per campaign.
- **Tracking.** Per-identity open and click tracking passed to MailerSend; `activity.opened` and `activity.clicked` are stored as counts and first times on the message and shown in the queue and on Email, Delivery.
- **Fix:** saving a MailerSend sending identity was refused ("Unknown email provider"); `upsert_sending_identity` now accepts it.
- **Screens:** Administration, Email gains Test inbox (owner), Open and click tracking, and Public holidays; the campaign form shows the test notice, business-day delays (3 and 7 suggested) and the holiday switch; the queue labels test email with the intended recipient and the test inbox; campaigns show a test badge.
- Migration `20261216000700_outreach_test_inbox` (applied to the hosted project 2026-12-16); RPCs `set_test_inbox`, `set_identity_tracking`, `add_public_holiday`, `remove_public_holiday`; events `compliance.test_inbox_changed`, `email.holidays_changed`. The simulation engine and the event-contract scenario create their campaigns as real (`test_mode: false`) with holidays not skipped, so they run on any day.
- Checked: typecheck and lint pass; the security-posture, parity, event-contract and simulation tests pass. A temporary check (deleted) confirmed business days and holidays (Christmas and Boxing Day observed, WA Day only in WA, Easter 2027, the local time kept across the April daylight-saving change), the owner-only test inbox, holiday add and remove, and a full simulation with a test campaign: all 22 campaign emails and 4 replies went to the test inbox, 12 inbound replies (5 unsubscribes, 1 not interested) and a bounce left no suppression and every contact active, and no business moved to "contacted". MailerSend request and webhook mapping checked with a temporary script. Not checked in a browser or against MailerSend.

## Positive reviews are not cases (2026-12-16, branch `fix/positive-reviews-not-cases`)

- **Why:** 17 of the 24 hosted opportunities were flagged only on 5-star reviews (glowing testimonials read as "potential fake engagement" or "potential legal issue"), including all three that have an email address. A business never disputes its own positive reviews.
- **Assessor 1.1.0:** a review rated 4 or 5 stars is `no_identifiable_violation` (not eligible), with the matched classes kept as secondary classifications and the matched rules in its reasons.
- **SQL:** only reviews rated 1 to 3 stars count as flagged, confirmed or needs-review, make an opportunity eligible, count as confirmed cases (and so `eligible_review_count`), or appear in the verification queue and its statistics. Existing assessments are not changed.
- **Set aside automatically:** an open opportunity whose only flagged reviews are positive is disqualified as "No legitimate cases" by the system (audited, `opportunity.status_changed` with `positive_reviews_only`), and reopened automatically if a review rated 1 to 3 stars later becomes a potential case. A person's disqualification is never reopened. The opportunity page shows "(automatically)" when no person disqualified it.
- **Synthetic data:** the mock's potential cases came mostly from spam on 5-star reviews, so the simulated world had almost none left. About 10% of 3-star synthetic reviews now carry a policy issue (the occasional 5-star spam stays, to exercise the rule). The end-to-end simulation test uses a wider market (40 businesses a segment, 2 pages, about 11 qualified leads), and its staff qualify only compliance-eligible opportunities; the review test expects 4 and 5 star reviews to be "no identifiable violation".
- Migration `20261216000800_positive_reviews_not_cases` (applied to the hosted project 2026-12-16: 17 opportunities set aside by the system, 7 remain); it backfills indicators and compliance for every business and opportunity.
- Checked: typecheck, lint and the full test suite pass (the simulation and review tests three runs each). A temporary check (deleted) confirmed the assessor on a 5-star review with threat, link and legal matches, the set-aside (reason, audit, event, idempotent), the verification queue and statistics showing only 1 to 3 star reviews, a confirmed 5-star review not counting, the automatic reopening, and a person's disqualification left alone.

## Simulated replies follow the scenario seed (2026-12-16, branch `fix/seeded-email-simulation`)

- **Why:** the end-to-end simulation test failed now and then with no quote sent (CI on the develop to staging pull request #65, and earlier on `main`). The simulated provider drew each email's outcome from its message id, a random UUID, so the replies changed on every run despite the scenario seed. Only 2 of the 7 synthetic replies ask about the service, so a run whose 11 or so replies included neither had no negotiation and no quote.
- **Fix:** `email.simulation` takes an optional `seed`. With it, `outcomeKey` (`src/lib/email/simulation.ts`) draws a message's bounce, complaint and reply from the seed and the recipient, so a scenario replays the same way (§39); without it, outcomes are drawn per message as before. The simulation engine passes its scenario seed. No migration.
- Checked: typecheck, lint and the full test suite pass (45 files, 560 tests). Two runs of the test's scenario through `pnpm simulate` gave the same counts: 12 replies, 4 negotiations, 4 quotes, 4 agreements, 15 cases submitted, 4 invoices issued, 3 paid.

## Website lookups wait longer for slow sites (2026-12-16, branch `fix/website-lookup-timeouts`)

- 37 of the first 98 hosted lookups ended "The site did not answer in time." Timed by hand, such sites answered in 4.5 to 5.5 s, mostly after a redirect to `www.`, while the lookup allowed 4 s for robots.txt and 6 s a page, redirects included.
- robots.txt now has 8 s and each page 10 s (`src/lib/website/email-lookup.ts`). The lookup's own budget drops from 32 s to 28 s, so reading still ends with at least 4 s of the job's 32 s limit left for its two RPCs; a slow site gets fewer contact pages read.
- The 37 lookups were requested again on the hosted project and run with the local worker: 15 found addresses, 13 found none, 9 are still unreachable (7 still time out, including AustraliaStartups.org). In all, 42 of the 98 businesses looked up now have an address.
- Checked: typecheck, lint and the full test suite pass; the re-run above used this code through `pnpm dev`.

## Website order page and Orders (2026-12-16, branch `feat/website-orders`)

- **Owner decisions:** email links to a page on the public website, `/order/<business id>`, listing the business's 1 to 3 star reviews to tick, with name, email and a tick confirming authority; the CRM manages the orders and the agreement stays manual; the page shows the active price (AUD 19 per removal). Rules in `docs/BUSINESS_RULES.md` §2.14b.
- **Database:** migration `20261216000900_review_orders` (applied to the hosted project 2026-12-16; the order page is off until the owner turns it on). The website calls `get_order_page` and `submit_review_order` from its server with the publishable key: the first functions open to the public role, both answering nothing until the owner turns the order page on. Submission is validated, rate-limited (3 open orders per business, 5 a day, 100 an hour per organisation), idempotent and audited; a real order adds the person as a customer-supplied contact and stops the business's sequences; synthetic businesses, simulation and the test inbox make test orders. Staff can accept a review only once a person has verified it as a potential policy breach.
- **CRM:** Pipeline, Orders (list with status views, and an order page to verify, accept or decline each review, close the order, and go on to the negotiation); Administration, Email, Order page (owner: switch and website address); `{{order_url}}` for templates. Orders is an essential Pipeline page in the sidebar, and Deal tracker moves to the section bar. Permissions `orders.read` (owner, admin, operations, sales, finance, analyst) and `orders.manage` (owner, admin, operations, sales).
- **Website** (`reputationiq-website`, branch `feat/order-page`): the order page, `/api/order`, never indexed; needs `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`.
- Checked: typecheck and lint pass in both repositories; the security-posture (anon allowlist), parity and event-contract tests pass. A temporary PGlite check (deleted) ran every rule above: the page off and on, validation messages, another business's or a 4-star review refused, idempotent repeat, double ordering and the fourth open order refused, test orders adding no contact, the read models parsing, accepting an unverified review refused, decide, undo, close and the locked closed order, and `{{order_url}}`. The website ran locally against a mock of the two functions: page, unavailable and malformed links, every API answer, and desktop and mobile screenshots. On the hosted project after applying: the four order events exist, the public role has no table grants and can call only the two order functions (and Supabase's own `rls_auto_enable` event trigger, which cannot be called), and the order page is off.

## Order page as a three-step checkout (2026-12-16, branch `feat/order-page-rating`)

- The website order page was redesigned after a reference checkout the owner chose: its own header with three steps (selection, your details, confirmation) and no site navigation; reviews grouped by star rating with per-group select all and "Show all"; a sticky order summary (selected, price per removed review, most you could pay, nothing today); on phones a bottom bar. Website PR #3 (the first design shipped in PR #2); the rating estimate on website branch `feat/order-rating-meter`.
- **Rating estimate (owner decision, added after the first version left it out):** the summary shows the business's rating now against the estimate if every selected review were removed (3.4 ★ → 3.8 ★, +0.4), a scale from today's rating to the most the listed reviews allow, and the fewest further reviews that reach the next tenth ("For 3.9 ★, select 1 more 1-star review"); phones show it in the bottom bar. Worked out from the listing's rating and review count, marked as an estimate ("Only Google decides whether a review is removed"), and hidden without a rating. It changes what people select, not what is disputed: staff still accept only reviews a person verified as a potential policy breach, which the database enforces.
- Left out of the reference on purpose: volume discounts (flat AUD 19, owner decision); a removal-rate claim (no figure to back it); email codes, billing address and tax number (the agreement stays manual). A note above the reviews offers to select the reviews our check flagged.
- Migration `20261216001000_order_page_rating`: `get_order_page` returns the business's overall rating and review count from the newest retained listing snapshot that allows display.
- Checked: typecheck and lint pass; the migration loads (security-posture and parity tests). Website steps 1 and 2 checked in a browser against the hosted data (nothing submitted), and all three steps against a local mock.

## Website email lookups reach websites (2026-12-16, branch `fix/website-lookup-fetch`)

- No worker had ever run against the hosted project (the Vault secrets `riq_worker_url` and `riq_worker_secret` are not set and the CRM is not deployed), and "All automation" was paused, so the 98 lookups requested from *Find missing emails* stayed queued. The owner resumed "All automation" (the other four controls stay paused), and the local worker loop ran the queue through `pnpm dev`.
- **Every request failed.** The guarded fetcher pins the checked address through the socket's `lookup` and answered with a single address. Node 20+ connects with `autoSelectFamily` and asks for all addresses (`all: true`), so every website read, and every live provider call through `safeFetchJson`, failed with "Invalid IP address: undefined" and was reported as "The site could not be reached." `pinnedLookup` (`src/server/http/safe-fetch.ts`) answers in both forms and is used by both transports. The 17 lookups marked unreachable by the bug were requested again.
- **Lookups never started from a slow worker.** `website.find_emails` had a 40 s time limit in a 45 s worker budget; the worker starts a job only with its limit plus 2 s left, so any run whose setup took over 3 s deferred every lookup. The worst case of a lookup is about 28 s of reading (robots.txt 4 s, four pages at 6 s) plus two RPCs, so the limit is now 32 s.
- Checked: typecheck and lint pass; with plain Node 22 the old lookup fails with `ERR_INVALID_IP_ADDRESS` and the new one connects; through `safeFetchPage`, a site the bug had marked unreachable answered 200.

## Forecast uses the active price (2026-12-15, branch `fix/forecast-price-fallback`)

- The owner set the price to AUD 19 per review, flat, no discounts, not registered for GST (hosted pricing version 2), and the lead-scoring planning price to match (hosted scoring model version 2). Both were applied through the staff RPCs as the owner, audited.
- Until an agreement is accepted, the forecast assumed a fixed A$250 per review. Migration `20261216000600_forecast_price_fallback` makes `private.forecast_inputs` use the active pricing version's standard unit price instead, and say so in the forecast's assumptions; with no active version it assumes A$0 and says that.
- Checked on PGlite with a temporary script: A$250.00 ex GST with the seeded pricing, A$19.00 (not registered for GST) after activating the owner's price, A$0 with none active.

## Templates with {{else}} can be saved (2026-12-15, branch `fix/template-else-validation`)

- Saving a template version that used `{{#if x}}…{{else}}…{{/if}}` failed with "Unknown variable {{else}}", including the editor's starter text: the database check treated the bare `{{else}}` as a variable name. The application parser always accepted it.
- Migration `20261216000400_template_else_validation` replaces `private.validate_template_content`: a bare `{{else}}` is skipped; `{{#if else}}` and unknown names are still refused. Nothing else changes.
- Checked on PGlite with a temporary script: the starter text, a template with `{{else}}` and `{{ else }}` save; `{{#if else}}`, `{{first_name}}` and `{{elsewhere}}` are refused.

## Email preview (2026-12-15, branch `feat/email-preview`)

- Every email can be previewed as the recipient would see it: the logo, the body, the sender identification footer and the unsubscribe link, from the same composer a send uses. HTML at desktop or phone width in a sandboxed frame, the plain-text part and the headers; a larger view opens in a dialog.
- **Template page and editor:** sample values, or a chosen business's real values (its contact and the sending identity), live while editing. Notices say when the email would be blocked (a missing required value), when the business has no eligible address and why, when the identity is not approved, and when the logo or unsubscribe links are not configured.
- **Email queue:** a *Preview* button on every message shows it as the pre-send gate would compose it; a sent one is composed again from today's records, and says so.
- **HTML upload:** the template editor takes an `.html`/`.htm` file (button or drag and drop). Scripts, frames, forms, event handlers and `javascript:` links are removed; from a whole web page only the email part is kept; a clean file is kept exactly, tags included. An empty plain-text body is created from the HTML and an empty subject from the file's title; a summary says what changed, and the upload can be undone. Nothing is saved until Save draft.
- Migration `20261216000500_email_preview`: `private.template_variables_for` (now also used by `email_render_variables`, so a preview and a send resolve the same values) and the read-only RPCs `get_email_preview_context` and `get_email_message_preview`.
- Checked: typecheck and lint pass; on PGlite (a temporary script) the context, the composed preview (logo, footer, headers, "would be blocked" for a missing review count) and a queued message's preview are right, another organisation is refused, and `email_render_variables` returns the same values. The HTML import (a temporary test, deleted): the uploaded client-email page keeps only its email table (2 scripts and 4 form groups removed, nothing the database refuses left), the saved Toredi HTML is kept unchanged with every tag, and the generated plain text reads correctly. Not checked in a browser.

## Simple order flow (2026-12-16, branch `refactor/simple-flow`)

The owner asked for the CRM and website to follow the client demo and for everything else to go. The flow is now: find leads → offer email with the personal order link → visit → order on the website → staff approve each review → report to Google by hand, in parts → Google's decision per review → invoice for removed reviews only → payment → reminders. Details in `docs/ORDER_FLOW.md`.

- **Removed** (migration `20261216001100_remove_unused_modules`): negotiations and AI replies, quotations, terms, agreements and clients, review cases with evidence and status checks, experiments, forecasts, the hourly statistics refresh, the analytics RPCs (funnel, cohorts, durations, executive summary, profitability, unit economics, receivables, expenses, readiness, dashboard trends), market map and place sweeps, the deal tracker. 142 functions, 25 tables, 10 job handlers, 3 cron jobs, 8 state machines, 11 permissions and the AI kill switch. Event types that already have events (`statistics.*`) are kept as history. On the hosted project the removed tables are empty apart from one market area (reference data for the removed market map).
- **Added** (migration `20261216001200_order_flow`): order numbers (`ORD2026-105`) and a secret status link; phone, billing address, optional ABN (checksum) and terms acceptance on the order; per-review status (to check, approved, declined, reported, removed, stays online) with the Google policy, report part and outcome; `google_reports`; `order_page_visits` (source and furthest stage); `lead_calls` and `business_notes` (append-only); invoices per order, drafted 7 days after the first removal and due in 7 days; the order confirmation email with `{{order_number}}` and `{{status_url}}`; `get_sales_stats`. Website functions: `track_order_page`, `search_order_businesses`, `get_order_status`, `find_order_status` (anonymous, rate-limited, fail closed). Staff functions: `decide_order_item` (approve with a policy / decline / undo), `cancel_review_order`, `record_google_report`, `set_google_reference`, `record_review_outcome`, `create_order_invoice`, `log_lead_call`, `add_business_note`. Every one checks permission, validates, audits and publishes an event.
- **Staff app**: a new sidebar (Today, Analytics | Search, Cases, Google authorisations, Call list | Finance, Sales | Settings) and new pages: Today, Analytics, Search, Cases, Google authorisations, Call list, Finance follow-up calls and collection export, Sales offers, order link and new reviews; the business page is now the customer file (order selector, progress, reviews with approve/decline, reports to Google, Google's decisions, documents, contact and marketing, invoice and payment, history of calls, notes and emails). Kept for finding leads and running the email campaigns: Find leads, Discovery runs, Coverage, Leads with their scoring models, Businesses, Imports, Campaigns, Templates, the email queue and delivery pages, and Replies (the inbox for answers to offer emails, now without the negotiation panel). Kept for money: Invoices, Bank payments and Match payments. The old pages of the removed modules are gone.
- **Order emails in a test**: a test order (every order while the organisation is in simulation) has no contact, so its emails (confirmation, invoice, reminders) go to the test inbox without an unsubscribe link instead of being blocked. Email to a real recipient still needs the link.
- **Left out on purpose** (owner decisions and the non-negotiables): referral discounts, postcards, automated reporting, email verification codes, an attorney step, GST and any claim of Google affiliation.
- Checked: typecheck and lint pass; both migrations apply on PGlite after all earlier ones, and every column the new queries select exists. The tests were updated for the removed modules and the new flow (security allowlists, event contracts, navigation) but, as the owner prefers, not run. The pre-push run of `pnpm test` passed (519 tests). Both migrations are applied to the hosted project (2026-12-16); there the one existing order became `ORD2026-001`. The staff pages were not opened in a browser.
- **Docs removed** (owner request, 2026-12-16): `docs/PRODUCTION_READINESS.md` and `docs/TESTING.md`, after `docs/NEGOTIATION_ENGINE.md` above. Links to all three were taken out of the other docs; old migration comments still name them.
- **Navigation consolidated to the order flow** (owner requests, 2026-12-16): the sidebar shows every section open with all its menu items, and each item gathers the pages of one job as tabs above the page; nothing is behind a chevron or "More". 14 items instead of 36 pages: Today (Today, Analytics) | Search (Search, All businesses), Cases (Cases, Google authorisations), Call list | Finance: Invoices (invoices, Follow-up calls, Collection export), Payments (Bank payments, Match payments) | Sales: Find leads (discovery, Imports, Data providers), Leads (leads, New reviews, Order link), Campaigns (campaigns, Offers, Templates, Email queue), Replies | Settings: Staff (staff, Audit logs), Email (settings, Deliverability, Compliance), Banking, Automation (control centre, System health, Exceptions). The section bar above the page became these item tabs (`page-tabs.tsx`); buttons that only linked to a sibling tab were removed.
  - Deleted as not needed for the flow: the Coverage, Discovery runs, Delivery monitoring and Permissions pages, with their read queries and tests. The database functions behind them (`get_discovery_coverage`, `get_email_delivery_stats`) are kept, unused.
  - Unused code removed after a reachability check from every page, route and script: the activity feed, finance charts and breakdowns, the visual board, stage flow, lifecycle stepper and segmented bar, the usage meter, the assessments table, the refresh-estimates and bulk-analysis controls (with the `requestStatisticsRefresh` and `requestReviewAnalysisBulk` actions; the statistics refresh RPC no longer exists), a duplicate create-invoice button (the customer file creates invoices), the Bayesian estimate helpers, the simulation scenario module, the scroll-area primitive, and unused schemas, constants and helpers. Tests of removed code went with it. Database functions left without a caller (such as `request_review_analysis_bulk`) are kept; removing them needs a migration.
- **Record drawer removed; Next's RSC header check back on** (owner request, 2026-12-16): the dev server listed `× validateRSCRequestHeaders` because that check was switched off. It was off only because the record drawer's intercepting routes also captured static pages beside the records, and the proxy's workaround (dropping the `next-url` header) broke the check. Records now open on their own pages (they already existed, each with a back link), so the `@drawer` slot, `RouteDrawer`, `drawer-routes.ts`, the proxy's header dropping and `src/app/(app)/default.tsx` are gone, and the setting is back to Next's default. Checked on the running dev server: `/login` and `/u/…` answer 200, protected pages redirect to sign-in, and an RSC request with a wrong `_rsc` is redirected to the right one. The rating side panel is unchanged.
- **Interface and speed overhaul** (owner request, 2026-12-17), reviewed from screenshots of every page and timed with database tracing.
  - *Design:* light theme by default (dark is softer slate, still one click away); Inter typeface; full-window shell with white bars on a light canvas; flat page headers with the figures as plain cards below (no card inside a card); sentence-case table headers; larger, clearer stat cards; designed empty, no-access, error and not-found states; toasts at the top right; every button whose action is running shows a spinner (`loading` on `Button`, applied to 45 buttons); skeletons match the new layout.
  - *Speed:* the time was network, not queries: the database is in Sydney, each round trip from elsewhere costs at least 0.2 s and each new connection about 0.6 s more. The server now uses one HTTP/2 connection for all of a page's parallel queries, keeps it warm while someone is using the app, and bounds every call at 15 s (a call once hung a page for 33 s). Sidebar items and page tabs start loading their page, data included, when the pointer reaches them (`IntentLink`; kept 30 s). Measured on a production build from outside Australia: a sidebar click settles in about 0.85 s cold and about 0.1 s after a 0.3 s hover; the slowest database call fell from 3.1 s to 0.9 s.
  - *Local use:* `next dev` compiles each page on its first visit (2 to 8 s measured). `pnpm preview` builds and serves the production version, which is what staff get on Vercel (functions run in Sydney, next to the database).
  - Checked: typecheck, lint and a production build pass; pages seen in a headless browser in both themes with a temporary read-only account, since removed (audited). Tests not run.
- **Design system pass** (owner request, 2026-12-17), reviewed from screenshots at 1440, 1024 and 390 px wide in both themes, with a second refinement round.
  - *Figures:* a page's key figures are one panel divided by hairlines (`StatCardGrid`, `HeroTiles`, `StatStrip` tiles), not a card per figure, and no icon squares; columns follow the number of figures (no empty cell). On a phone, Today's eight figures went from five screens of cards to one panel. Colour marks attention only: `toneWhen` keeps warning and critical for figures that are not zero, and decorative fixed tones were removed (Charged was shown in warning brown).
  - *Headers:* page titles without the duplicated icon tile (`PageIcon` removed); section headings without the decorative bar; the top bar and the item's tabs read as one header block, aligned to the same left edge.
  - *Details:* radius base 6 px (controls about 5 px, cards about 8 px); enrichment icons on All businesses are light brand tints instead of solid navy squares; the sidebar's collapse handle is quiet until the sidebar is hovered or the handle focused (it sat on the Today row in bright green); breadcrumb separators belong to their crumbs (valid list markup, no stray chevron on phones); business-name cells keep a minimum width so tablet tables scroll instead of wrapping names over six lines; the sign-in page uses the same type scale.
  - Checked: typecheck and lint pass; every staff page reviewed in a contact sheet; a temporary read-only account was used for the screenshots with the owner's approval and removed afterwards (audited). Tests not run.
- **Outreach programme** (owner request, 2026-12-17; `docs/OUTREACH_PROGRAMME.md`): campaigns of kind `programme` email the whole business list, one email per business per cycle, cycle after cycle. Owner decisions: 1 email per cycle; ramp from 50 to a ceiling of 2,000 a day, up one level after 3 healthy business days (bounces < 2 %, complaints < 0.1 %), down at 3 % / 0.2 %; business-day mornings only (Mon–Fri, 9:00–12:00 in each business's own time zone, never on a public holiday in its state; a database constraint) in hourly batches of the day's cap ÷ window hours; skipped: no usable address, law firms, major enterprises, government and education domains, chains (domain on ≥ 5 businesses), suppressed addresses; the next cycle includes everyone who has not replied or ordered; each email uses the newest approved version of the programme's template; funnel per cycle and template version (sent, delivered, opened, clicked, visited, replied, ordered). **Built for testing only:** programmes are test-only by table constraint, save RPC and send gate; at most 20 a day really reach the test inbox, the rest are simulated. Legal basis for real sending still to be decided (§9) before the go-live gates (§10).
  - Migration `20261217000100_outreach_programme` (not yet applied to the hosted project): campaign kind, cycles and ramp columns; `outreach_queue`, `outreach_cycles`, `outreach_ramp_log`, `outreach_exclusion_rules` (seeded per organisation); scheduler `schedule_email_work(p_now)` runs programmes; send-gate changes (programme cap, derived pacing, domain cap, per-cycle budget, follow-latest template, test-inbox cap); RPCs `get_outreach_programme`, `preview_outreach_programme`, `list/add_outreach_exclusion_rule(s)`, `set_outreach_exclusion_rule_active`. UI under Campaigns (kind Sequence / Programme, programme page with cycle, today, ramp log, health, skipped by reason, funnel, exclusions); pages fall back gracefully on a database without the migration.
  - Fixed: sequence enrolment stalled once 200 or more top leads had no usable address; simulated and test email counted toward a real identity's reputation, warm-up and caps (simulated bounces could suspend it). Simulation now also produces opens (35 %) and clicks (6 %).
  - Checked: typecheck and lint pass; `pnpm test` 520 passed (44 files), including `tests/db/outreach-programme.test.ts`, `tests/db/read-models-outreach.test.ts` and `tests/unit/email-programme.test.ts`. Scale check (`scripts/outreach-scale-check.mts`, PGlite single-threaded, 440,000 businesses, 60 % with an address): queue fill 25 s, scheduler run 1.5 s mean (15 s worst), daily append 17 s, rule counts 15 s (scheduler only), programme page 0.3 s, planner 13 s. Hosted Postgres is usually several times faster; at that size the planner (a user call, 8 s limit on Supabase) may need the stored counts instead.
  - Mornings and holidays (owner, 2026-12-17): the programme window must end by 12:00, run Monday to Friday and skip holidays (constraint `email_campaigns_programme_morning`, save RPC messages); batches and pacing follow the window's length. Migration `20261217000200_public_holidays_all_states` generates every state's and territory's public holidays by rule (Easter, nth weekdays, weekend substitutes; regional days and proclaimed days' likely alternatives skipped state-wide) for 2026–2030, with a yearly job keeping three years ahead; before, only national and WA days to 2027 were known.

## Next

Phases 1–9 and the Perth data POC are complete in simulation. For the POC (including place sweeps): the DB tests pass, the migrations are applied to the hosted project, and the owner's browser review and legal review are done (all 2026-12-12). Migration `20261212001000` (low-rated flag retention) is applied to the hosted project too. What remains are owner gates 2 to 5 above: the Google Cloud project and API key, the approved hosts and `http` provider configurations, live mode, and the approvals for the first real import and the first live Google call. Otherwise, what remains is outside the code: enable MFA (TOTP) in Supabase Auth, run the staging rehearsal, and take the go-live decisions.
