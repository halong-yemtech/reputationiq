# ReputationIQ

Operations CRM and automation platform for an Australian reputation-management business that provides **legitimate** Google review dispute services on a success-fee basis.

> **Status: Phase 4 of 9 (outreach).** Phase 4 added contacts and consent evidence, marketing eligibility and suppression, versioned templates, campaigns with approval, a simulated outbound email engine, signed inbound webhooks, one-click unsubscribe and the unified inbox. Earlier: Phase 1 built authentication, the multi-tenant database, the event engine, the durable job queue and the Automation Control Centre. Phase 2 added data provider configuration and the guarded call path, discovery campaigns and runs, the business database with deduplication and merging, coverage, and API cost tracking against a synthetic mock provider. Phase 3 added licensed review retrieval, versioned policy-based review assessment with human verification, opportunity scoring with compliance kept separate, Beta-Binomial probability estimates, and lead management. Outreach, negotiation, cases, invoicing and the remaining analytics arrive in later phases. See [`PROGRESS.md`](PROGRESS.md) and [`PROJECT_PLAN.md`](PROJECT_PLAN.md).
>
> Everything runs in **simulation mode**. No email is sent, no real provider is called (only the synthetic mock exists), nothing is reported to Google and no money moves.

## Stack

Next.js 16 (App Router) · React 19 · TypeScript (strict) · Supabase (Postgres 17, Auth, Realtime, Queues/pgmq, Cron/pg_cron, pg_net, Vault) · Tailwind CSS 4 · shadcn/ui · TanStack Query & Table · Zod 4 · React Hook Form · Vitest · Playwright · pnpm. Deploys to Vercel.

## Quick start

Prerequisites: Node 22+, pnpm 12+, Docker (for the local Supabase stack).

```bash
pnpm install
pnpm db:start                     # supabase start: local Postgres, Auth, Realtime, Studio
cp .env.example .env.local        # then paste the URL/keys printed by `supabase status`
# generate a worker secret:
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
pnpm staff:create --email you@example.com --name "Your Name"   # prints a temporary password
pnpm dev                          # http://localhost:3000
pnpm worker:dev                   # second terminal: runs queued jobs every 5 s
```

Sign in, create an organisation at `/onboarding`, then open **Automation Control Centre** and run a pipeline self-test.

To try discovery: every organisation starts with an approved, synthetic **mock** provider. Kill switches start paused, so resume `all_automation` and `provider_calls` in the Control Centre (a reason is required). Then create a campaign under **Discovery**, activate it and choose **Run now**. Results appear under **Businesses**, **Coverage** and **Providers**, all labelled *Synthetic*.

Public sign-up is disabled: staff accounts are created with `pnpm staff:create` and added to an organisation under **Administration → Staff**.

`pnpm install` also enables the repository's git hooks. Branches, commit messages and pull requests follow [docs/GIT_WORKFLOW.md](docs/GIT_WORKFLOW.md).

### Without Docker

The database layer is fully testable without Docker: `pnpm test:db` applies every migration to an in-process Postgres (PGlite) with Supabase platform shims and runs the RLS, RPC and job-engine suites. The UI needs a real Supabase project (local or hosted).

## Commands

| Command | What it does |
| --- | --- |
| `pnpm dev` | Next.js dev server |
| `pnpm build` / `pnpm start` | Production build / serve |
| `pnpm typecheck` | Generate route types and run `tsc` |
| `pnpm lint` | ESLint |
| `pnpm test` | All Vitest projects: unit, components, db |
| `pnpm test:unit` / `pnpm test:db` | Subsets |
| `pnpm test:e2e` | Playwright against a production build |
| `pnpm verify` | typecheck + lint + test + build |
| `pnpm worker:dev` | Calls the worker endpoint on an interval (local Cron substitute) |
| `pnpm staff:create` | Creates a staff login (admin API) |
| `pnpm db:start` / `pnpm db:reset` | Local Supabase stack / re-apply migrations |

## Documentation

| Document | Contents |
| --- | --- |
| [CLAUDE.md](CLAUDE.md) | Rules and conventions for contributors (human or AI) |
| [PROJECT_PLAN.md](PROJECT_PLAN.md) | Scope and the nine-phase roadmap |
| [PROGRESS.md](PROGRESS.md) | What is done, verified, and next |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | System design and key decisions |
| [docs/BUSINESS_RULES.md](docs/BUSINESS_RULES.md) | Business processes and every state transition |
| [docs/AUTOMATION_RULES.md](docs/AUTOMATION_RULES.md) | Events, jobs, retries, kill switches |
| [docs/DATABASE_SCHEMA.md](docs/DATABASE_SCHEMA.md) | Tables, RLS, RPCs |
| [docs/PROVIDER_INTERFACE.md](docs/PROVIDER_INTERFACE.md) | Business data providers: interface, configuration, guarded call path, SSRF guard, mock (Phase 2) |
| [docs/EMAIL_ENGINE.md](docs/EMAIL_ENGINE.md) | Outbound/inbound email design (Phase 4) |
| [docs/ORDER_FLOW.md](docs/ORDER_FLOW.md) | The order flow from offer email to payment, its rules and the staff pages |
| [docs/STATISTICAL_MODELS.md](docs/STATISTICAL_MODELS.md) | Every formula, denominator, interval and limitation; what Phase 3 implements (§15) |
| [docs/FINANCIAL_LOGIC.md](docs/FINANCIAL_LOGIC.md) | Money, GST, invoicing, reconciliation, cost ledger |
| [docs/SECURITY.md](docs/SECURITY.md) | Threat model and controls |
| [docs/COMPLIANCE.md](docs/COMPLIANCE.md) | Spam Act, Privacy Act, ACL, Google policy guardrails |
| [docs/TESTING.md](docs/TESTING.md) | Test strategy and how to run it |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Supabase + Vercel setup, secrets, cron |
| [docs/GIT_WORKFLOW.md](docs/GIT_WORKFLOW.md) | Branches, commit messages, pull requests, and the hooks and CI that enforce them |

## Important

Legal and commercial terms (service agreement, privacy policy, outreach consent model, success criteria) **must be reviewed by qualified Australian legal professionals before any production launch.** This software does not guarantee review removal and must not be used to suppress genuine customer feedback.
