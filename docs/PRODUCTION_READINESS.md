# Production readiness

What must be true before ReputationIQ handles real businesses, real email and real money, and how to check it. Specification §38–41. Deployment mechanics (Supabase project, Vercel, Cron) are in `DEPLOYMENT.md`; this document is the checklist and the evidence around them.

Nothing here switches anything on. Going live is a sequence of separate, recorded owner decisions (§7).

## 1. Where things stand

| Area | Evidence | Gap |
| --- | --- | --- |
| End-to-end lifecycle | `pnpm simulate` runs discovery → analysis → outreach → negotiation → agreement → case → removal → invoice → payment → completion → analytics on synthetic data, with injected faults (§4). Ten invariants hold for every preset | PGlite only; no real provider, email or bank |
| Tenant isolation | `tests/db/simulation-and-security.test.ts`: another organisation's member calls **every** RPC `authenticated` may execute with the victim's real record ids, and reads every tenant table as that member and as `anon` (§5) | Single connection; Supabase Auth simulated with JWT claims |
| Performance | `pnpm perf`: read paths at 20,000 businesses, index use, job throughput, Monte Carlo (`TESTING.md` §5) | PGlite numbers, not Supabase capacity |
| Configuration | **Administration → Go-live Readiness** (`public.get_readiness_checks`) lists every blocking item (§3) | Checks only what the database and server environment can see |

## 2. Hosted project: changes to apply

Apply migrations with `supabase db push --remote` from the approved commit (`DEPLOYMENT.md` §4.1; never the SQL editor). The development project has every migration through `20261212000100` applied and recorded in its history (2026-12-12). A new project needs all of them. The most recent are:

| Migration | Contents |
| --- | --- |
| `20261211001400_fix_consent_merge.sql` | Consent carried correctly through business merges |
| `20261211001500_commercial.sql` | Negotiation, pricing, quotations, agreements, AI decisions |
| `20261211001600_review_cases.sql` | Review cases, evidence, submissions, outcomes, monitoring |
| `20261211001700_finance.sql` | Invoices, bank details (maker–checker with MFA), statements, reconciliation, reminders |
| `20261211001800_analytics.sql` | Funnel, cohorts, durations, experiments, forecasts, profitability |
| `20261211001900_readiness.sql` | Synthetic labelling of statements and self-tests in simulation; readiness checks |
| `20261211002000_sync_corrected_functions.sql` | Restates two functions corrected in place after the development project had applied them |
| `20261211002100_search_extensions.sql` | `pg_trgm` in the `extensions` schema, for indexed substring search |
| `20261211002200_list_performance.sql` | List indexes; index-first `list_businesses` and `list_review_assessments` with capped totals; trigram business search; `search_records` (command palette) and `get_dashboard_trends` |
| `20261212000100_list_sorting_statistics.sql` | Sortable `list_businesses` (created, name, first seen; either direction, cursor `{k, id}`); direction for assessments, email messages and conversations, with capped totals; `get_list_statistics` for the large lists; supporting indexes |

A migration that a project has already applied must never be edited; correct it with a new migration. Two were edited in place, so the development project kept the earlier text of two functions until `20261211002000`. The drift was found by comparing a fingerprint of every function, constraint, trigger, index, policy, column, grant and schedule with a database built from this repository. Repeat that comparison after any manual change to a project.

Preview with `--dry-run` first. Afterwards, run the security advisors and compare the exposed functions with the allowlist in `tests/db/security-posture.test.ts`.

**Enable MFA (TOTP) in Supabase Auth.** Bank-detail changes require an `aal2` session (`private.require_mfa`), so until MFA is enabled nobody can enter or approve bank details, and invoices cannot be issued.

## 3. Readiness checks

The page shows each check as **Ready**, **Review** or **Blocking**. Anything that cannot be verified is Blocking (fail closed). Only owners and administrators (`organisation.manage`) can open it.

| Check | Blocking when | How to resolve |
| --- | --- | --- |
| Server configuration | A required server variable is missing or invalid | Set it in Vercel (`DEPLOYMENT.md` §3) and redeploy |
| Live side effects | (Review) the deployment flag is on | Expected only after approval (§7) |
| Execution mode | (Review) the organisation is live | Expected only after approval (§7) |
| Automation controls | A control has no row (it counts as paused) | Re-run the organisation bootstrap or insert the row through the Control Centre |
| Failed jobs | (Review) dead-lettered jobs are open | Replay or discard each from the Control Centre, with a reason |
| Open exceptions | A critical exception is open (Review for errors) | Resolve it from **Exceptions** |
| Two administrators | Fewer than two active owners or administrators | Invite a second administrator; maker–checker needs two people |
| Multi-factor authentication | An owner or administrator has no verified authenticator, or MFA cannot be checked | Each enrols a TOTP authenticator; enable MFA in Supabase Auth first |
| Bank details | None are active | Propose and approve them in **Administration → Banking** (two people, both with MFA) |
| Pricing | No version is active | Activate one in **Pricing** |
| Service terms | None approved after legal review | Approve terms with the legal review reference |
| Email templates | No approved outreach, payment request or reminder template | Submit and approve one of each (two people) |
| AI autonomy | (Review) the AI answers some intents without approval | Confirm the allowed intents, or switch to supervised |
| Sending identity | None approved | Add and approve one in **Administration → Email** |
| SPF, DKIM and DMARC | No approved identity has all three verified | Publish the DNS records and record verification |
| Email provider | (Review) only the simulated provider is used | Configure the chosen provider after approval |
| Discovery provider | (Review) only the mock provider is approved | Configure the chosen provider and store its credential |
| Worker trigger | The Vault secrets are missing | `DEPLOYMENT.md` §4.3 |
| Schedules | No active `riq-*` Cron jobs (Review if one failed last run) | Re-apply the schedule migrations; inspect `cron.job_run_details` |

The test database has no Vault or Auth MFA tables, so the simulated organisation always shows *Worker trigger* and *Multi-factor authentication* as Blocking. That is the intended fail-closed behaviour.

## 4. Rehearsal before go-live

On the approved commit, record the output of each in `PROGRESS.md`:

```bash
pnpm verify                                   # typecheck, lint, all tests, build
pnpm simulate --preset full --json sim.json   # every invariant ✓, no refused actions
pnpm simulate --preset hostile_market         # and each other preset, to see the exceptions they raise
pnpm perf --businesses 50000                  # compare with TESTING.md §5
```

`pnpm simulate` exits with status 1 if any invariant fails. Its presets:

| Preset | Exercises |
| --- | --- |
| `baseline` | The defaults: modest failure rates everywhere |
| `full` | Two states × two industries × 40 businesses, 80 leads: the whole lifecycle at moderate volume |
| `low_delivery` | Hard and soft bounces, complaints |
| `hostile_market` | Few replies, many counteroffers, low acceptance |
| `unreliable_providers` | API failures, duplicates, missing reviews, a provider outage (circuit breaker opens, a run fails, staff reset it) |
| `tough_google` | Few removals, appeals |
| `slow_payers` | Late and unpaid invoices, reminders, escalation |

Override any value with `--set key=value` (for example `--set reply_rate=0.5 --seed 7`). Every record the simulation creates is labelled synthetic, and the invariants check that.

Then on **staging** (a Supabase project, not PGlite):

1. Apply migrations, create the owner, enrol MFA, create the organisation.
2. Resume `all_automation` and run the pipeline self-test from the Control Centre. It must complete, and a run with simulated failures must retry, then succeed or dead-letter as configured.
3. Work through the readiness page until only expected *Review* items remain.
4. Measure worker throughput and the read paths at the expected volume (`DEPLOYMENT.md` §7) and record the numbers next to the PGlite baseline.

## 5. Security

Automated (run on every push by the pre-push hook and CI):

- Every table has row-level security; only allowlisted functions are executable by `authenticated` or `anon`; every `security definer` function pins `search_path` (`security-posture.test.ts`).
- **Cross-tenant sweep** (`simulation-and-security.test.ts`): after a simulation fills a victim organisation, a member of another organisation calls every user-executable RPC. Each `uuid` argument is filled with a real victim record of the right kind, and each action argument is tried with every common verb until validation passes, so the probe reaches the permission check. Every RPC must refuse, except four that act only on the caller (`create_organisation`, `get_session_context`, `get_my_memberships`, `mark_notifications_read`). At Phase 9: 128 RPCs, all refused with `42501`.
- **Read sweep**: across all 80+ tenant tables, that member and `anon` see none of the victim's rows.
- Role and permission checks, maker–checker separation, MFA for bank details, immutability of issued invoices and accepted agreements, and idempotency, in the per-phase db tests.

Manual, before go-live:

- Supabase: public sign-ups off; MFA on; Site URL and redirect URLs set to the production domain; security advisors clean.
- Vercel: server-only variables marked sensitive; none prefixed `NEXT_PUBLIC_` except the URL and publishable key.
- Rotate `WORKER_SECRET` from any value used during development (`DEPLOYMENT.md` §4.3).
- Confirm the owner's and administrators' MFA enrolment on the readiness page.

## 6. Operating it

**Monitoring.** Watch these daily at first:

| Where | What to look for |
| --- | --- |
| System Health | Worker runs succeeding; every `riq-*` schedule's last run succeeded |
| Control Centre | Outbox lag and queue depth within thresholds; failed jobs; open circuit breakers |
| Exceptions | Critical and error items; complaints and bounces; authority checks on agreements; payment escalations |
| Go-live Readiness | Nothing newly Blocking |
| Supabase dashboard | Database CPU and connections; `cron.job_run_details` failures; Auth logs |
| Vercel | Function errors and durations on `/api/internal/worker` |

**Backups.** Use a plan with point-in-time recovery. Before every production migration, note the restore point. Rehearse a restore into a staging project once before go-live and record how long it took. Migrations are forward-only: fix forward with a new migration.

**Incidents.** First stop the effect, then investigate:

1. Pause `all_automation` in the Control Centre (takes effect at the next job claim; queued work waits and nothing is lost). Narrower controls (`outbound_email`, `discovery`, and so on) pause one area.
2. If live effects must stop at once, set `LIVE_SIDE_EFFECTS_ENABLED=false` and redeploy.
3. If a secret may have leaked, rotate it (worker secret, Supabase secret key, provider credentials) and review the audit log for the period.
4. Record what happened and what changed in the audit log reasons and `PROGRESS.md`.

## 7. Go-live approvals

Each row is a separate decision by the owner, recorded with a date. None follows from another.

| Gate | Source | Decision recorded |
| --- | --- | --- |
| Legal review: terms, agreement flow, privacy policy, consent policy, marketing templates | `COMPLIANCE.md` §11.1 | |
| Accountant review: GST, invoice format, numbering, retention | `COMPLIANCE.md` §11.2 | |
| Discovery provider chosen; licence reviewed for storage, display, analysis and training | `COMPLIANCE.md` §11.3 | |
| Email provider chosen; SPF, DKIM and DMARC verified; identities approved | `COMPLIANCE.md` §11.4 | |
| Bank details entered and approved by two people with MFA | `COMPLIANCE.md` §11.5 | |
| Security review and test pass, including this document's rehearsal | `COMPLIANCE.md` §11.6 | |
| Deploy to production | `DEPLOYMENT.md` §4 | |
| Set the organisation to `live` | `DEPLOYMENT.md` §5 | |
| Set `LIVE_SIDE_EFFECTS_ENABLED=true` | `DEPLOYMENT.md` §5 | |
| Resume each kill switch, with a reason | Control Centre | |

## 8. Known limits

- Performance and throughput are measured on PGlite (single-process WebAssembly Postgres, one connection). Concurrency between workers, lock contention and Supabase's own limits are untested until staging is measured.
- No real discovery provider, email provider or bank feed exists yet. Each needs an adapter, a contract test against recorded responses, and the approvals above.
- MFA, the `@supabase/ssr` cookie flow and the real Cron, Vault, pgmq and pg_net extensions are covered only by shims in tests (`TESTING.md` §3).
- The simulation accelerates time by moving due dates and making queued work due; it does not test behaviour that depends on real elapsed time, such as rate limits measured per minute.
