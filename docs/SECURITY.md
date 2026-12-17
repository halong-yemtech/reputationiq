# Security

## Threat model (summary)

| Asset | Threats | Primary controls |
| --- | --- | --- |
| Tenant data | Cross-tenant reads/writes; privilege escalation by staff | RLS on every table; permission checks inside every RPC; role-rank rule; fail-closed grants |
| Automation | Runaway or unintended outreach; replayed jobs causing duplicates | Kill switches (default paused, fail closed); simulation mode; idempotency keys; lease-checked completion |
| Secrets (DB secret key, worker secret, provider keys) | Leakage to the browser, logs or repo | `server-only` modules; env validation that never echoes values; Vault for DB-side secrets; `.env*` git-ignored |
| Worker endpoint | Unauthorised triggering, timing attacks | Bearer secret (≥ 32 chars) compared in constant time on SHA-256 digests; excluded from the session proxy; no-store |
| Staff accounts | Credential stuffing, account enumeration | Supabase Auth with sign-up disabled, minimum 12-character passwords with mixed classes, rate limits, identical error for unknown email and wrong password, TOTP MFA available |
| Audit trail | Tampering | Append-only trigger blocks update, delete and truncate; writes only through `private.write_audit` |
| Bank details (Phase 7) | Payment-redirection fraud | Restricted admin UI; MFA (`aal2`) required in SQL; dual approval; full audit; AI and inbound email can never write them |
| AI and inbound email (Phases 4–5) | Prompt injection; data exfiltration | Inbound content treated as data; structured, Zod-validated outputs; deterministic pricing; allowlisted actions; escalation |
| Custom provider endpoints (Phase 2) | SSRF | Owner-approved destination list in the database (local, internal and reserved names refused); approval refused unless the base URL's host is on it; server-side request guard (`src/server/http/safe-fetch.ts`): HTTPS on port 443 only, no IP literals or URL credentials, every resolved address checked against private, loopback, link-local, CGNAT, multicast and reserved ranges (IPv4, IPv6 and embedded IPv4 forms), the checked address pinned for the connection, at most 3 same-host redirects, JSON only, 5 MB and time limits. **Implemented; not yet used, because no live adapter exists** |
| Provider credentials (Phase 2) | Leakage through the API or UI | Write-only: stored in Supabase Vault by `set_provider_credential`; the configuration table's column grant excludes the secret id; the form never displays a stored value |
| Provider spend (Phase 2) | Runaway cost from a loop or misconfiguration | Per-provider rate, concurrency, daily and monthly limits and per-run budgets enforced in the database under a row lock; limits never raised automatically |

## Controls implemented in Phase 1

### Database
- `alter default privileges ... revoke` for `public`, `anon` and `authenticated` on tables, sequences and functions. Every grant is explicit and tested.
- `anon` has no table grants and `execute` on exactly two RPCs, `get_order_page` and `submit_review_order` (the website's order page, 2026-12-16). Both are `SECURITY DEFINER`, answer nothing unless the owner has turned the order page on, return only a business's name, area, price and its 1 to 3 star reviews, and validate, rate-limit and audit every order in the database. The website calls them from its server with the publishable key.
- Before 2026-12-16 `anon` had **no** grants. `authenticated` has `select` on RLS-protected tables, a single column update (`profiles.full_name`), and `execute` on exactly 30 RPCs (14 in Phase 1, 16 added in Phase 2). These are asserted in `tests/db/security-posture.test.ts`.
- Every `SECURITY DEFINER` function sets `search_path = ''` (tested), and objects are schema-qualified.
- Helpers in schema `private`, which the Data API does not expose.
- Tenant isolation verified across every user RPC and table (`tests/db/tenant-isolation-and-rbac.test.ts`).
- Realtime: private topics, authorised per organisation via RLS on `realtime.messages`. Payloads omit metadata.

### Application
- Session handled by `@supabase/ssr` cookies. `proxy.ts` refreshes the session and redirects optimistically; the DAL (`getClaims`, which verifies the JWT, plus `get_my_context`) gates every page and action.
- **User actions use the user's own session**, so the database enforces their permissions. The secret key is used only by the worker and admin scripts.
- Server Actions: Zod validation, Next.js built-in Origin/Host CSRF check, a uniform `ActionResult`, error messages filtered so Postgres internals are never shown.
- Post-login redirect restricted to same-origin relative paths (`safeNextPath`, tested against `//host`, `/\host`, absolute and `javascript:` URLs).
- Headers on every route: `X-Frame-Options: DENY`, `Content-Security-Policy: frame-ancestors 'none'; base-uri 'self'; form-action 'self'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, a restrictive `Permissions-Policy`, and `X-Powered-By` removed (verified by Playwright).
- `robots: noindex`.
- There is no active-organisation cookie: the app runs one company, and the session takes the organisation from the signed-in person's own membership, re-read on every request. Tenant isolation is still enforced by RLS on `organisation_id`.

### Operations
- Health probe reveals only whether configuration is complete, never which values are set.
- Logs are structured JSON without secrets or message bodies.

## Controls added in Phase 2

- **Provider calls are decided in the database.** `provider_call_begin` checks approval, credential, capability, permitted use, rate, concurrency, spend and circuit state before any call. The worker only calls providers through it, and service RPCs check the job's lease (`RQ004`).
- **No direct network calls from provider code.** A test (`tests/unit/safe-fetch.test.ts`) fails if code in `src/lib/providers`, `src/lib/jobs` or `src/server/providers` (where live adapters will live) uses `fetch`, `http`, `https`, `axios`, `undici`, XHR or WebSocket directly. A live adapter must go through the request guard.
- **Live calls are impossible today.** The registry knows only the mock; any other kind, or live mode without an installed adapter, fails closed (tested).
- **Approved destinations are owner-only** (role rank ≥ 100, checked in SQL, in addition to `providers.manage`). Changes are audited and published.
- **Credentials are write-only.** See the threat model above.
- **Response mappings are validated** in SQL (known target fields, path syntax) and in TypeScript, and a page that does not match is recorded as `invalid_response` and not stored at all.
- **Tenant isolation and RBAC** extended to every Phase 2 table and RPC (`tests/db/discovery.test.ts`, `tests/db/security-posture.test.ts`).

## Controls added in Phase 3

- **Review content is untrusted data.** The assessor is deterministic rules: no model reads or acts on review text. Instructions embedded in a review are ignored (tested). The interface renders review text as text, never as HTML (component test). No event or audit entry carries review text.
- **Assessor output is validated twice.** First by the strict Zod schema, then field by field in SQL (`record_review_assessments`):
  - unknown or missing fields are refused;
  - eligibility must follow from the classification;
  - evidence spans must lie inside the review;
  - reasons are bounded.
  The stored output is immutable, and only the verification columns can change (`42501` otherwise).
- **Compliance cannot be bypassed from the application.** `qualified` requires `compliance_status = 'eligible'` by check constraint, and compliance is recomputed in the database from human-verified assessments. No score, Server Action or handler can set it.
- **Scores are checked, not trusted.** `record_opportunity_score` re-validates the worker's result: component and score ranges, known flags, and contribution equal to revenue minus costs in integer micros. Probability estimates must satisfy Beta-Binomial conjugacy.
- **Append-only history:** opportunity scores, notes and review observations refuse updates. Scoring model versions change only as drafts.
- **New permissions:**
  - `reviews.read`, `reviews.analyse`, `reviews.verify`;
  - `opportunities.read`, `opportunities.manage`;
  - `scoring.manage` (sensitive; owner and admin only);
  - `analytics.read`.
  Each is enforced by RLS and inside every RPC. The 16 new user RPCs and 10 service RPCs are in the security-posture allowlists. Tenant isolation is tested for the new tables (`tests/db/review-intelligence.test.ts`, `opportunities.test.ts`).

## Security testing in Phase 9

- **Cross-tenant RPC sweep** (`tests/db/simulation-and-security.test.ts`). A simulation fills a victim organisation with every kind of record. A member of another organisation then calls every function `authenticated` may execute (introspected from `pg_proc`, so a new RPC is covered automatically). Each `uuid` argument gets a real victim record of the matching kind, and each action argument is tried with common verbs until input validation passes, so the probe reaches the permission check. All 128 refused with `42501`; only four RPCs that act on the caller alone are allowlisted by name.
- **Cross-tenant read sweep.** Across every table with an `organisation_id`, that member and `anon` see none of the victim's rows.
- **Fail-closed readiness.** `public.get_readiness_checks` reported MFA enrolment, administrators, bank details, Vault and Cron, and failed any check it could not verify. It was removed on 2026-12-16 with the go-live readiness page.
- **Synthetic labelling.** The simulation's invariants found that bank statements and self-test executions in a simulated organisation were stored as real data; both are fixed in `20261211001900_readiness.sql`.

## Planned hardening (tracked)

- Full script-level CSP with nonces once third-party scripts are known (Phase 4+).
- Enforce MFA (`aal2`) for owners and admins and for sensitive RPCs (`auth.jwt()->>'aal'` checked in SQL) by Phase 7.
- Rate limiting on Server Actions and webhooks (Phase 4): per-IP and per-user buckets in Postgres or the platform firewall.
- Webhook signature verification with replay windows (Phase 4).
- Supabase Storage private buckets with signed URLs for evidence and invoices (Phases 6–7).
- Dependency audit (`pnpm audit`) and a review of the security advisors on the production project before go-live. The Phase 9 sweeps above are the automated part of the security test pass.
- **No lockfile is tracked** (owner's decision, 2026-12-15). Every install, locally, in CI and on Vercel, resolves the newest versions `package.json` allows, so builds are not reproducible and a compromised or broken release within those ranges is picked up on the next install. `pnpm audit` needs a lockfile: run it after a local `pnpm install`, which writes an untracked one, and it covers only that install. Tracking `pnpm-lock.yaml` again, and going back to `--frozen-lockfile` in CI and `vercel.json`, restores both.

## Reporting

Report suspected vulnerabilities privately to the project owner. Do not open public issues for security problems.
