# Testing

What is tested, how, and what the tests can and cannot tell you (specification §38, §40).

## 1. Commands

```bash
pnpm test         # all Vitest projects: unit, components, db
pnpm test:unit    # unit + components only (fast, no database)
pnpm test:db      # migrations, RLS, RPCs, event and job engine on PGlite
pnpm test:e2e     # Playwright against a production build (no database)
pnpm verify       # typecheck + lint + test + build
pnpm simulate     # end-to-end synthetic lifecycle with invariants (--preset, --set key=value, --json)
pnpm perf         # read paths, plans, job throughput and Monte Carlo at scale (--businesses, --jobs, --json)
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
| `simulation-and-security.test.ts` | Phase 9. A compact end-to-end simulation (`tests/simulation/engine.ts`) fills a victim organisation through every lifecycle stage; its invariants must hold and no staff action may be refused. Then a member of another organisation calls every RPC `authenticated` may execute, with the victim's real record ids and valid action verbs, and must be refused by each; that member and `anon` must see no victim rows in any tenant table. The go-live readiness checks against the configured organisation and a new one |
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

### End-to-end simulation (Phase 9)

`pnpm simulate --preset full` on 2026-12-11, same machine:
- 150 synthetic businesses (two states × two industries) and 4,673 reviews assessed;
- 80 leads qualified, 134 emails and 52 replies;
- 12 negotiations, 13 quotes and 10 agreements;
- 19 cases, 13 of them removed, with reporting spread over 2 simulated days by the daily submission cap;
- 8 invoices: 7 paid, 1 escalated after reminders;
- 2,724 events and 1,575 jobs.

No refused actions, and every invariant held. Wall time 84 s.

| Invariant | What it proves |
| --- | --- |
| Every business record is labelled synthetic | No simulated row can reach live analytics (45 tables checked) |
| No email used a real provider; no live provider calls | Simulation never leaves the process |
| A duplicate webhook is applied once | Provider retries cannot double-count delivery |
| A removal is never assumed from a missing review | Outcomes come from an official decision or an agreed verification |
| An outcome is billed at most once; invoice totals add up | Money integrity across lines, totals and releases |
| A paid invoice is backed by bank transactions; a bank line is imported once | Reconciliation and statement deduplication |
| Inbound replies are labelled synthetic | Simulated prospects stay test data |

The simulation found two real defects, both now fixed: bank statements imported in simulation were not labelled synthetic, and the pipeline self-test's workflow execution was not either (`20261211001900_readiness.sql`).

### Performance at scale (Phase 9)

`pnpm perf` on 2026-12-11, same machine: a compact simulated lifecycle plus 20,000 bulk-seeded synthetic businesses with an opportunity each (20,018 businesses, 20,012 opportunities). Times are per call as a signed-in owner, so row-level security is included; 7 runs after one warm-up.

| Read path | Median ms | p95 ms |
| --- | --- | --- |
| Businesses: first page / middle page (keyset) | 4.2 / 4.2 | 4.8 / 5.4 |
| Businesses: name search / state and industry | 9.9 / 1.4 | 11.1 / 1.9 |
| Business detail | 2.2 | 2.7 |
| Opportunities: first page | 72.4 | 154.2 |
| Control centre / sales pipeline / receivables | 2.9 / 1.4 / 1.8 | 4.8 / 3.3 / 2.7 |
| Discovery coverage / executive summary | 12.2 / 12.4 | 14.1 / 14.5 |
| Funnel, 90 days | 490.3 | 520.3 |
| Cohorts, 12 months | 84.7 | 95.7 |
| Unit economics, 90 days | 139.3 | 229.5 |
| Durations / profitability / forecast inputs | 2.1 / 1.9 / 6.7 | 3.0 / 2.3 / 10.1 |

| Other measure | Result |
| --- | --- |
| Index use (EXPLAIN) | Business list page, segment filter and phone duplicate check each use their index; the activity feed uses the event sequence index |
| Job engine | 1,000 / 1,000 jobs succeeded; enqueue 704/s, processing 331/s |
| Monte Carlo | 1,000 iterations 38 ms; 10,000 iterations 434 ms; 50,000 (the maximum) 1,925 ms, run in chunks of 1,000 by the job |
| Bulk seeding | 8,342 businesses/s; 10,206 opportunities/s |

**Findings.** The funnel, cohorts and unit economics recompute every unit on each call, so they grow linearly with history: about 0.5 s for the funnel at 20,000 opportunities. That is acceptable for analytics pages, but past roughly 100,000 units they need a pre-aggregated daily snapshot. Note that an early full simulation spent 247 s in review analysis: function statistics (`track_functions`) showed 45,000 deferrals. The mock provider's per-minute rate limit, counted in real time, kept deferring fetches that the accelerated clock kept making due. This was an artefact of the simulation, not of the product. Raising the simulated provider's limit brought the stage to 15–19 s. As everywhere in this section: PGlite on one connection, not Supabase capacity.

## 6. Specification §40 coverage

| Area | Status |
| --- | --- |
| Background job retries, tenant isolation, security permissions | **Tested** (Phase 1) |
| Event idempotency, dead letters, circuit breakers, state transitions (platform machines) | **Tested** (Phase 1) |
| Provider adapters, API normalisation, deduplication, API cost tracking | **Tested** (Phase 2) against the mock provider; no live adapter exists |
| Review assessment, opportunity scoring, statistical foundations | **Tested** (Phase 3): known-answer statistics, every mock scenario, SQL validation of assessor and scorer output, compliance gating |
| Email eligibility, template rendering, email idempotency, webhooks, conversation matching | **Covered** by `contacts-consent.test.ts`, the event contracts and the Phase 9 simulation (consent, bounces, complaints, duplicate webhooks applied once, replies threaded to their message). No dedicated test of every rendering rule |
| Reply classification, negotiation boundaries, pricing, agreement verification | **Covered** by the event contracts and the simulation (price questions, counteroffers, approval of AI drafts, agreement authority checks). Pricing boundaries have no dedicated table of cases |
| Case state transitions, outcome verification | **Covered** by state-machine parity, the event contracts and the simulation invariant that no removal is assumed from a missing review |
| Partial success billing, duplicate billing prevention, invoice calculations, reconciliation, reminders | **Covered** by the simulation invariants (billed once, totals add up, payments backed by bank lines, statements imported once) and its late and unpaid payers |
| Bayesian posteriors, cohort metrics, survival analysis, Monte Carlo reproducibility, A/B assignment | **Tested** with the known-answer cases in `STATISTICAL_MODELS.md` §14; the simulation runs an A/B experiment and a forecast on its own history |
| End-to-end synthetic simulation, security testing, performance testing | **Tested** (Phase 9): `simulation-and-security.test.ts`, `pnpm simulate`, `pnpm perf` |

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
