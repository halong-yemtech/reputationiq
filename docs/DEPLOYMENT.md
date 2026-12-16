# Deployment

How to run the system locally and how it would be deployed to Supabase and Vercel.

> **Nothing has been deployed.** Deploying to production, connecting real providers and enabling live side effects each require **explicit approval from the owner** (`COMPLIANCE.md` §11). The production steps below are a runbook for when that approval is given.

## 1. Environments

| Environment | Database | App | Side effects |
| --- | --- | --- | --- |
| Tests | PGlite in-process (`pnpm test`) | — | None |
| Local | Supabase CLI stack (`pnpm db:start`, needs Docker) | `pnpm dev` + `pnpm worker:dev` | Simulation only |
| Staging (recommended) | Separate Supabase project | Vercel preview | Simulation only |
| Production | Supabase project in `ap-southeast-2` (Sydney) | Vercel, functions in `syd1` | Simulation until the launch gates are passed |

## 2. Local development

Prerequisites: Node 22 or later (verified on 22.22), pnpm 12 (pinned in `packageManager`), the Supabase CLI and Docker (for the local stack).

```bash
pnpm install
pnpm db:start                       # Supabase local stack; applies supabase/migrations
cp .env.example .env.local          # then fill in the values printed by `supabase status`
#   NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, SUPABASE_SECRET_KEY,
#   WORKER_SECRET (32+ random characters), LIVE_SIDE_EFFECTS_ENABLED=false
pnpm staff:create --email you@example.com --name "Your Name"   # prints a one-time password
pnpm dev                            # http://localhost:3000; sign in, create the organisation
pnpm worker:dev                     # stands in for Supabase Cron → worker (5 s between runs; --interval to change)
```

Public sign-up is disabled (`enable_signup: false` in `supabase/config.jsonc`). Staff accounts are created by an administrator with `pnpm staff:create` and added to an organisation from **Administration → Staff**.

The local stack runs `pg_cron`, but its worker trigger does nothing until the Vault secrets in §4.3 exist, which is why `pnpm worker:dev` is used locally. `pnpm worker:dev` and `pnpm staff:create` read `.env`, then `.env.local` (which wins); each worker run finishes before the next starts, so it can also stand in for the scheduler against a hosted project until a deployed worker is connected. `pnpm db:reset` re-applies all migrations to an empty database.

### Synthetic test data in a development project

`pnpm seed:hosted` fills the linked development project with a synthetic organisation, **Synthetic seed data** (slug `synthetic-seed`). The large default has about 2,000 businesses and 60,000 reviews, with every lifecycle stage populated; `--scale small` gives 150 businesses. `pnpm seed:hosted --remove` deletes the organisation, every row it owns and its synthetic staff accounts.

How it works:
- The end-to-end simulation runs locally on PGlite with this repository's migrations, so every row comes from the real RPCs, triggers and job handlers.
- The organisation's rows are copied table by table through the Management API.
- Three staff accounts (`owner@`, `admin@` and `checker@simulation.example`) are created through the Auth Admin API. They have no password and cannot sign in.
- Owners of the project's other organisations become owners of the synthetic one, so they can switch to it in the app.

Safety:
- The organisation stays in simulation mode, every business row is labelled synthetic, and all its automation controls are paused.
- Nothing is sent to anyone.
- Removal refuses an organisation that is live or holds real businesses.

Requirements:
- The script needs `SUPABASE_ACCESS_TOKEN`, `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_SECRET_KEY` in `.env`.
- It refuses to run if the URL's project is not the linked one, or if the project's schema is missing a column the data needs (apply the migrations first).

Three tenant tables stay empty, by design:
- `job_locks` holds a lock only while a job runs;
- `provider_allowed_hosts` is used only by real HTTP providers;
- `feature_flags` has no code path that writes it yet.

Never run it against production.

## 3. Configuration reference

| Variable | Where | Required | Notes |
| --- | --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Browser and server | Yes | Public by design |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Browser and server | Yes | Publishable key; RLS protects data |
| `SUPABASE_SECRET_KEY` | Server only | Yes | Bypasses RLS. Used by the worker and admin scripts. **Never** prefix with `NEXT_PUBLIC_` |
| `WORKER_SECRET` | Server only | Yes | ≥ 32 characters. The same value is stored in Vault as `riq_worker_secret` |
| `WORKER_BUDGET_MS` | Server only | No | 5,000–50,000 (default 45,000). Must stay below the route's `maxDuration` (60 s) |
| `LIVE_SIDE_EFFECTS_ENABLED` | Server only | No | Only the exact string `true` enables live mode, and only for organisations whose `execution_mode` is also `live`. Default `false` |
| `MAILERSEND_API_TOKEN` | Server only | No | MailerSend API token with the email send permission. Read only when an organisation and the deployment are live |
| `MAILERSEND_WEBHOOK_SECRET` | Server only | No | Signing secret of the MailerSend activity webhook (`/api/webhooks/email/mailersend`) |
| `MAILERSEND_INBOUND_SECRET` | Server only | No | Signing secret of the MailerSend inbound route that forwards replies to the same URL |
| `APP_URL` | `scripts/dev-worker.mts` | Local only | Base URL the local worker loop calls |

`GET /api/health` returns `{status, configured, time}`. It says whether server configuration is complete without revealing which values are set.

## 4. Production runbook (after approval)

### 4.1 Supabase project

1. Create the project in **`ap-southeast-2` (Sydney)**. Use a strong database password stored in the team password manager.
2. Auth settings: disable public sign-ups; set the Site URL and redirect URLs to the production domain; enable MFA (TOTP); set the session and refresh-token lifetimes per the security review.
3. Link and push migrations from a clean checkout of the approved commit:

   ```bash
   supabase link --project-ref <project-ref>
   supabase db push --remote   # applies supabase/migrations in order (CLI 3.x targets the local stack without --remote)
   ```

   The first migration enables `pg_cron`, `pg_net`, `pgmq` and `supabase_vault`; `20261211000500` and `20261211000800` schedule the cron jobs (§4.3).

   **Always apply migrations with `supabase db push --remote`, never by pasting them into the SQL editor.** Preview first with `--dry-run`. The SQL editor records no migration history, so a later `db push` tries to re-run everything; and a statement that fails part-way through a pasted file is easy to miss. If a project was set up by hand, record the history once with `supabase migration repair --status applied <versions…>` after checking the schema matches.

   Check afterwards: `select jobname, schedule from cron.job` lists the five jobs in §4.3, and `select count(*) from cron.job_run_details where status <> 'succeeded'` stays at 0.
4. Check the security advisors in the dashboard (no tables without RLS, no exposed functions beyond the allowlist in `tests/db/security-posture.test.ts`).

### 4.2 Vercel project

1. Import the repository. Framework: Next.js. `vercel.json` sets the install and build commands, overriding the dashboard: `pnpm install --no-frozen-lockfile` and `pnpm run build`, both run as `npx --yes pnpm@<version>`. No lockfile is tracked (`SECURITY.md`), and without one Vercel treats the project as npm and its own `pnpm` is a legacy version that fails on Node 22 (`ERR_INVALID_THIS`). Keep that version equal to `packageManager` in `package.json`, which CI uses.
2. The function region is **`syd1`**, next to the database: `vercel.json` sets it, so a missed dashboard setting cannot leave functions in Vercel's default US region, where every query would cross the Pacific. Check it under Settings → Functions.
3. Set the environment variables from §3 for Production (and separately for Preview, pointing at the staging project). Mark server-only values as sensitive.
4. Deploy. Confirm `GET /api/health` reports `configured: true`.

### 4.3 Connect Supabase Cron to the worker

Run in the SQL editor of the project, substituting the production URL and the same `WORKER_SECRET` as in Vercel:

```sql
select vault.create_secret('https://<app-domain>/api/internal/worker', 'riq_worker_url');
select vault.create_secret('<WORKER_SECRET>', 'riq_worker_secret');
```

Schedules installed by the migrations:

| Job | Schedule | Action |
| --- | --- | --- |
| `riq-dispatch-outbox` | every 5 s | `private.dispatch_outbox(500)`: outbox → jobs and queues |
| `riq-trigger-worker` | every 10 s | `private.trigger_worker()`: if work is ready and fewer than 2 runs are active, POST to the worker with the bearer secret |
| `riq-reap-job-leases` | every minute (`* * * * *`) | Return jobs with expired leases to the queue |
| `riq-discovery-scheduler` | every minute (`* * * * *`) | Start due scheduled discovery runs; close abandoned provider requests; fail orphaned runs |
| `riq-maintenance` | daily 03:17 UTC | Bounded clean-up (`COMPLIANCE.md` §9) |

pg_cron accepts only cron expressions and `'[1-59] seconds'`; anything else (for example `'1 minute'`) is rejected with `invalid schedule`. The test shim enforces the same grammar.

To rotate the worker secret: set the new value in Vercel, redeploy, then update the Vault secret (`select vault.update_secret(id, '<new>') from vault.secrets where name = 'riq_worker_secret'`). Requests between the two steps fail with 401 and are retried on the next tick.

### 4.4 First administrator and the company

The app serves one company; there is no organisation to choose or switch in the interface. (Every row still carries the company's id, because row security, audit and the safety gates are built on it.)

1. With production values in a local `.env` or `.env.local` (never committed; the script reads `.env`, then `.env.local`, which wins), run `pnpm staff:create --email <owner email> --name "<name>" --company "<company name>"`. This creates the owner account and the company, once; the script refuses `--company` when a company already exists. The one-time password is printed once. Kill switches start **paused** and the execution mode is `simulation`.
2. The owner signs in and sets up MFA.
3. Add staff with `pnpm staff:create` (without `--company`), then give them a role under **Administration → Staff**. Until then they see "Your access isn't set up yet".

### 4.5 Verification after deploy

- `/api/health` returns `ok` and `configured: true`.
- Sign-in works, and the proxy redirects signed-out users to `/login`.
- In the **Automation Control Centre**, resume `all_automation` (with a reason) and run the **pipeline self-test**. It should complete, and a self-test with simulated failures should retry and then succeed or dead-letter as configured. Pause `all_automation` again if business automation is not yet intended.
- The **System Health** page shows the worker running and outbox lag within thresholds.

## 5. Going live (separate approvals)

Work through `PRODUCTION_READINESS.md` first: the **Go-live Readiness** page must show no blocking items, and the rehearsal there must be recorded.

Live side effects need **all** of the following. Each is a deliberate, recorded owner decision:

1. The launch gates in `COMPLIANCE.md` §11 are complete.
2. A real provider adapter is configured and approved (`PROVIDER_INTERFACE.md` §10).
3. `LIVE_SIDE_EFFECTS_ENABLED=true` is set in Vercel Production and redeployed.
4. The organisation's `execution_mode` is set to `live`. There is deliberately no UI or RPC for this in Phase 1. It is a SQL update by the owner, recorded in the change log. A guarded, audited RPC with MFA will be added with the first live integration.
5. The relevant kill switches are resumed from the Control Centre, each with a reason (audited).

Any one of these can be reverted on its own to stop live effects. The fastest is pausing `all_automation` in the Control Centre, which takes effect on the next job claim.

## 6. Rollback

- **App:** promote the previous Vercel deployment.
- **Database:** migrations are forward-only. Fix with a new migration. Before any production migration, take a backup (on plans with point-in-time recovery, note the restore point) and review the migration on staging first.
- **Automation:** pause `all_automation` while investigating. Queued jobs wait, and nothing is lost.

## 7. Scaling notes

The worker runs inside a Vercel function with a 60 s `maxDuration` and a 45 s default work budget, at most 2 concurrent runs (enforced in `private.trigger_worker`). Throughput has been **measured only on PGlite** (`TESTING.md` §5), which is not representative of Supabase. Before relying on larger volumes, run the synthetic load test against staging and record the results in `PROGRESS.md`. Large discovery and simulation jobs are split into bounded, resumable jobs and never run inside a single request.
