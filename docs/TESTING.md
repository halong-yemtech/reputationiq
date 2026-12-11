# Testing

What is tested, how, and what the tests can and cannot tell you (specification §38, §40).

## 1. Commands

```bash
pnpm test         # all Vitest projects: unit, components, db
pnpm test:unit    # unit + components only (fast, no database)
pnpm test:db      # migrations, RLS, RPCs, event and job engine on PGlite
pnpm test:e2e     # Playwright against a production build (no database)
pnpm verify       # typecheck + lint + test + build
```

No Docker or network is needed for `pnpm test`. Playwright needs its browser installed once (`pnpm exec playwright install chromium-headless-shell`).

## 2. Test projects

| Project | Location | Environment | Purpose |
| --- | --- | --- | --- |
| `unit` | `tests/unit/**/*.test.ts`, `src/**/*.test.ts` | Node | Pure logic: ABN validation, state machine mirror, RBAC mirror, event catalogue and envelope, job error taxonomy, worker loop (against an in-memory store), handler registry, schemas, live-mode resolution, bearer verification, error mapping, health signals. Phase 2: mock provider determinism, paging and faults, registry fail-closed, response mapping, discovery criteria and form schemas, money parsing, coverage helpers, the SSRF request guard and a scan forbidding direct network calls in provider and job code. Phase 3: statistics known answers (Wilson, Beta quantiles, posteriors) with closed-form and binomial-sum oracles, shrinkage, stage estimates; the rules assessor against every mock scenario, prompt injection, evidence offsets, determinism and schema rejections; opportunity scoring (a hand-computed expected value, weights, no sample extrapolation, estimate fallback); cents helpers, input schemas, cursors and navigation. Repository: the git policy (branch names, commit messages, identity and attribution, secret scanning) |
| `components` | `src/**/*.test.tsx` | happy-dom + Testing Library | Control Centre components: kill switch flows (reason required to resume, server errors shown), recent jobs table sorting, health tiles. Phase 2: campaign form (cost ceiling, validation, server field errors), run controls (cancel needs a reason, resume adds budget), mapping tester. Phase 3: review text (evidence highlighting by code point, text never rendered as markup), verification dialog (confirm; correction needs a classification and a note), opportunity actions (qualification only when eligible, disqualification needs a code and an explanation) |
| `db` | `tests/db/**/*.test.ts` | Node + PGlite | The **real migrations** run against in-process Postgres, testing what TypeScript cannot: RLS, grants, `SECURITY DEFINER` RPCs, triggers, state machines, outbox, queues, leases, retries, dead letters, circuit breakers, locks, cost ledger, realtime authorisation |
| e2e | `tests/e2e/*.spec.ts` | Playwright (Chromium headless shell) | The production build: auth redirects, login page, security headers, health endpoint, worker endpoint authentication |

### Database test harness

`tests/db/harness.ts` loads `tests/db/shims/supabase-platform.sql` and then every file in `supabase/migrations` in order (except the extension bootstrap, which the shims replace). A migrated template database is built once per test file and **cloned for each test**, so tests are isolated and fast. Helpers run statements as a given user (`authenticated` role with JWT claims set) or as `service_role`.

### What the db tests cover

| File | Covers |
| --- | --- |
| `security-posture.test.ts` | Every table has RLS. Only allowlisted functions are executable by `authenticated` and `anon`. Every `SECURITY DEFINER` function pins `search_path`. Default privileges are revoked |
| `tenant-isolation-and-rbac.test.ts` | Cross-organisation reads and writes are denied. Role ranks, last-owner protection, membership changes and kill switch permissions |
| `event-engine.test.ts` | Idempotent publish, `RQ003` on key reuse, immutability, outbox dispatch to jobs and queues, subscriptions, correlation and causation |
| `job-engine.test.ts` | Claim and leases, completion, retries with backoff, retry-after clamp, dead-lettering and replay, deferral, lease expiry and reaping, kill switches and workflow pause, circuit breaker open, probe and close, job locks, cost ledger, backoff bounds |
| `state-machines.test.ts` | Invalid transitions rejected (`RQ001`), initial states, `state_entered_at`, resolve notes |
| `parity.test.ts` | SQL and TypeScript agree on state machines, RBAC, event catalogue, handlers and subscriptions, control keys and ABN validation. Phase 3: classifications and their eligibility, probability stages, score components, the default scoring model, and scoring-model validation (20 accept/reject cases) |
| `event-contracts.test.ts` | Every catalogued event is emitted by a real code path and its metadata passes the strict schema |
| `realtime.test.ts` | Broadcast payloads carry no metadata and parse with the client schema. Topic authorisation by permission |
| `read-models.test.ts` | The UI's Zod schemas parse the real rows and RPC results the pages query, as a signed-in user, after a JSON round trip |
| `load.test.ts` | Synthetic load: 200 self-test workflows processed exactly once, with timings (§5) |
| `discovery.test.ts` | Phase 2, with the real handlers and the mock provider. Runs end to end (paging, deduplication, costs, coverage, events); freshness and forced re-runs; rating filters; run budget pause and resume; rate limits; daily and monthly spending limits; circuit-open failover; fail-closed live mode; incremental checkpoints; run controls with reasons; permissions and tenant visibility; validation messages; scheduling; orphaned runs; merging and append-only history; "different businesses" needs a reason; refresh and freshness; retention purge; owner-only destinations and write-only credentials |
| `read-models-discovery.test.ts` | The Phase 2 pages' Zod schemas against real rows: provider column grants and capabilities, campaigns, runs and segments, form → criteria round trip, coverage, business cursor paging, business detail from both sides of a duplicate pair |
| `review-intelligence.test.ts` | Phase 3, with the real handlers and the mock provider. Retrieval, storage, assessment and indicators end to end: every mock scenario is classified as written; events, audit and cost (25,000 micros per page). Freshness and forced re-runs creating nothing new. Samples labelled and never extrapolated. `not_returned` never treated as removed. A changed text re-assessed, with history kept. Licence refusals, and a licence withdrawn mid-retrieval. Permissions and RLS. Human verification (confirm, correct, notes, audit, events, queue). Assessor output immutability and eligibility constraints. SQL rejection of malformed assessor output, stale input hashes and missing leases. Merges, retention purge, the automatic sweep (off by default, limits, kill switch), and bulk analysis. |
| `opportunities.test.ts` | Phase 3. Scoring only businesses with potential cases; flags; contribution = revenue − costs. SQL checks of the worker's arithmetic; idempotent per job. Qualification only after a person confirms, whatever the score: refused by the RPC and by the table. A correction drops a lead back with an exception. Merge and archive. Leads: owner, next action, due date, notes append-only, disqualify and reopen, permissions, filters, keyset paging. Beta-Binomial estimates: conjugacy, shrinkage, `no_data_source`, material-change rescoring. Synthetic outcomes excluded for live organisations. Inconsistent estimates rejected. Scoring model drafts, validation, activation, immutability and permissions. The default model matches TypeScript. The hourly sweep. |
| `read-models-intelligence.test.ts` | The Phase 3 pages' Zod schemas against real rows: business review intelligence, assessment lists and the verification queue with cursors, retrievals, opportunity and lead lists with cursors and detail, scoring models, probability estimates |

## 3. Limits of the test setup (read before trusting a green run)

- **PGlite is not Supabase.** PGlite 0.6.3 runs **PostgreSQL 19** compiled to WASM, single connection. Supabase runs **PostgreSQL 17** (`supabase/config.jsonc`). SQL that behaves differently between those versions would not be caught.
- **Platform pieces are shims**, written from public documentation (the pg_cron shim validates schedules with pg_cron's grammar since a hosted run rejected `'1 minute'`, which the shim had accepted): roles and default privileges, `auth.*`, pgmq (create, send, read, delete, archive, set_vt), pg_cron (schedule only, nothing runs on a timer), pg_net (records requests, sends nothing), Vault (no encryption) and Realtime (`realtime.messages`, `topic()`, `send()`). Behaviour of the real extensions under load, concurrency and failure is **not** tested.
- **No concurrency.** One connection means row locks, `for update skip locked` races and lease contention between parallel workers are exercised only logically, not truly concurrently.
- **No real Supabase Auth.** Sessions are simulated by setting JWT claims. The `@supabase/ssr` cookie flow, `getClaims()` and MFA are not covered by automated tests.
- **E2E runs without a database.** The production build is started with placeholder configuration. Authenticated pages, Server Actions against real data and the worker against a real database are **not** covered end to end yet.
- **No live providers.** There are none. The mock provider is synthetic and labelled so; the SSRF guard is tested with injected resolvers and transports, never against the network.

Closing these gaps needs Docker (for `supabase start`) or a staging Supabase project. Planned (Phase 9): run the db suite against the local Supabase stack in CI, authenticated Playwright flows with a seeded staff user, and a concurrency test with several workers.

## 4. Conventions

- **Known answers for maths.** Statistical code ships only with the reference cases in `STATISTICAL_MODELS.md` §14.
- **Parity tests** are required whenever SQL and TypeScript both encode a rule (state machines, permissions, events, handlers, pricing in Phase 5).
- **Contract tests** for every read query (`read-models.test.ts`) and every event type (`event-contracts.test.ts`).
- **Idempotency** is tested by delivering the same event or job twice.
- **No live calls in CI**: provider, email and AI adapters are tested with recorded fixtures and recorded model outputs.
- **SQLSTATE assertions** (`expectSqlState`) rather than message matching, except where the message is shown to staff.

## 5. Measured performance

From `tests/db/load.test.ts`, two runs on 2026-12-11 (PGlite, WASM, single connection; Intel i7-10700, 8 CPUs, 12 GB):

| Measure | Result |
| --- | --- |
| Workflows enqueued | 200 |
| Enqueue time | 337–716 ms |
| Processing time | 1,573–1,980 ms |
| Worker runs | 2 |
| Throughput | 101–127 jobs/s |
| Duplicates | 0 (each workflow completed exactly once) |

**These numbers are not a capacity claim for Supabase.** They show that the engine processes a burst correctly and give a baseline for regressions. Capacity on Supabase must be measured on a staging project (`DEPLOYMENT.md` §7).

### Discovery (Phase 2)

Measured on 2026-12-11 with a temporary test (not kept in the suite) on the same machine. It used the real `discovery.fetch_page` handler, the mock provider with no simulated latency, and one campaign of 16 segments (8 states × plumbing and cafes), 3 pages per segment, 20 listings per page. Two runs:

| Measure | Run 1 | Run 2 |
| --- | --- | --- |
| Pages fetched and recorded | 48 | 48 |
| Listings seen | 972 | 972 |
| New businesses / matched / duplicate candidates | 890 / 82 / 40 | 890 / 82 / 40 |
| Wall time | 6,557 ms | 6,080 ms |
| Throughput | 7.3 pages/s, 148 listings/s | 7.9 pages/s, 160 listings/s |

This measures the database work per page (matching, deduplication, recording, queueing the next page) on single-connection PGlite. It excludes provider latency, which has not been measured because no real provider is connected and which will likely dominate, together with the provider's rate limit. It says nothing about Supabase capacity.

### Review intelligence (Phase 3)

Measured on 2026-12-11 with a temporary test (not kept in the suite) on the same machine.

**Setup:**
- 27 synthetic businesses from one discovery page, analysed in bulk with the real handlers and the mock provider (no simulated latency), then a statistics refresh.
- Each review is fetched page by page, stored, assessed by the rules assessor and recorded with SQL validation.
- Each business with potential cases is scored. The refresh recomputes estimates, and the material change rescores every open opportunity.

| Measure | Run 1 | Run 2 |
| --- | --- | --- |
| Retrievals completed / pages | 26 / 99 | 26 / 99 |
| Reviews stored and assessed | 978 | 978 |
| Opportunities scored | 20 | 20 |
| Wall time, analysis to scores | 5,490 ms | 5,353 ms |
| Throughput | 18 pages/s, 178 reviews/s | 18.5 pages/s, 183 reviews/s |
| Statistics refresh + rescoring 20 opportunities | 369 ms | 334 ms |

Same caveats as above: single-connection PGlite, no provider latency, not a Supabase capacity figure.

## 6. Specification §40 coverage

| Area | Status |
| --- | --- |
| Background job retries, tenant isolation, security permissions | **Tested** (Phase 1) |
| Event idempotency, dead letters, circuit breakers, state transitions (platform machines) | **Tested** (Phase 1) |
| Provider adapters, API normalisation, deduplication, API cost tracking | **Tested** (Phase 2) against the mock provider; no live adapter exists |
| Review assessment, opportunity scoring, statistical foundations | **Tested** (Phase 3): known-answer statistics, every mock scenario, SQL validation of assessor and scorer output, compliance gating |
| Email eligibility, template rendering, email idempotency, webhooks, conversation matching | Phase 4 |
| Reply classification, negotiation boundaries, pricing, agreement verification | Phase 5 |
| Case state transitions, outcome verification | Phase 6 |
| Partial success billing, duplicate billing prevention, invoice calculations, reconciliation, reminders | Phase 7 |
| Bayesian posteriors, cohort metrics, survival analysis, Monte Carlo reproducibility, A/B assignment | Phase 8, with the known-answer cases in `STATISTICAL_MODELS.md` §14 |
| End-to-end synthetic simulation, security testing, performance testing | Phase 9 |

## 7. Current results

Run on 2026-12-11, after Phase 3:

| Check | Result |
| --- | --- |
| `pnpm typecheck` | Pass |
| `pnpm lint` | Pass |
| `pnpm test` | **41 files, 471 tests passed**: unit 17 files / 215 tests, components 9 / 28, db 15 / 228 (about 2 minutes) |
| `pnpm build` | Pass. Built by the e2e web server (`next build && next start`); includes the 7 Phase 3 routes |
| `pnpm test:e2e` | 9 / 9 passed, including signed-out redirects for every Phase 3 route |

Not run: anything against a real Supabase project or the local Supabase stack. Docker is not available to this environment's user, so `supabase start` could not run. The two Phase 3 migrations have not been applied to the hosted development project.
