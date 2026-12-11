# Progress

_Last updated: 2026-12-11._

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

## Next: Phase 3 (review intelligence)

1. Review retrieval and monitoring through the provider gate, stored under licence rules apart from CRM records, with observations ("returned" / "not returned") rather than removal assumptions.
2. Policy-based review assessment against Google's published content policies, with evidence and human confirmation. A low rating or negative sentiment is never grounds for a report.
3. Opportunities and qualification, scoring and probability estimates with the known-answer tests in `STATISTICAL_MODELS.md`.
