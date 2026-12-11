# Architecture

## Overview

```
                    ┌──────────────── Vercel ────────────────┐
Browser ──HTTPS──▶  │ proxy.ts (session refresh, redirects)   │
  │                 │ Server Components ─┐                    │
  │                 │ Server Actions ────┼─▶ Supabase (user   │
  │                 │                    │   session, RLS)    │
  │                 │ /api/internal/worker ─▶ Supabase        │
  │                 │   (bearer secret)      (secret key)     │
  │                 └────────────▲────────────────────────────┘
  │                              │ HTTP POST (pg_net, every 10 s if work is ready)
  │                 ┌────────────┴──── Supabase ──────────────┐
  └─Realtime (WS)─▶ │ Postgres: tables + RLS + RPCs           │
                    │   domain_events ─▶ outbox_events         │
                    │   pg_cron: dispatch_outbox (5 s)         │
                    │      └─▶ background_jobs + pgmq queues   │
                    │   realtime.send ─▶ org:<id>:events       │
                    │ Auth · Vault · Storage (later phases)    │
                    └──────────────────────────────────────────┘
```

There is no separate backend server, as the specification requires. Long-running work never runs inside a user request. It is broken into bounded jobs, executed by short worker runs that Supabase Cron triggers.

## Key decisions

### 1. The database is the enforcement point
Supabase exposes the database to the browser, so every rule that matters is enforced in Postgres:
- **RLS** on every table. Reads are filtered by `private.permitted_org_ids(permission)`.
- **No direct writes** from `authenticated`, apart from one column grant (`profiles.full_name`). Every mutation is a `SECURITY DEFINER` RPC with `search_path = ''` that calls `private.require_permission`, validates input, writes `audit_logs` and publishes a domain event **in the same transaction**. supabase-js cannot run multi-statement transactions, so this is the only way to keep these steps atomic.
- **State machines** are enforced by a generic trigger, so even privileged code cannot make an illegal transition.

TypeScript mirrors (permissions, state machines, event catalogue, handler config) exist for UX and type safety. Parity tests fail if they drift from the database.

### 2. Transactional outbox → durable queue → bounded workers
- A domain write and its event commit together: `private.publish_event` inserts into `domain_events` and `outbox_events`.
- `dispatch_outbox` (pg_cron, every 5 s, and opportunistically by workers) turns each event into one `background_jobs` row per subscribed handler and sends a pgmq message. Dispatch runs per event inside a savepoint, so one bad event cannot block the rest. Failures back off and escalate to a critical exception after 10 attempts.
- `trigger_worker` (pg_cron, every 10 s) POSTs to the worker endpoint through pg_net, but only when ready jobs exist and fewer than 2 runs are active.
- The worker (`runWorker`) claims batches from the queues in priority order (critical → default → bulk) with **leases**, runs handlers with a timeout, and reports back with complete, fail or defer. A run stops before its budget (45 s by default, inside the 60 s `maxDuration`).
- **At-least-once delivery.** Handlers must be idempotent. Job rows are unique on `(organisation, handler, idempotency_key)`, and completion is accepted only from the current lease holder.

We considered the Next.js-recommended Workflow SDK, but the specification mandates Supabase Queues and Cron. Keeping state in Postgres also lets the Control Centre, RLS and audit cover job state directly.

### 3. Safety layers for automation
A job runs only if **all** of these pass at claim time (`public.claim_jobs`):
1. Its handler is enabled.
2. None of its kill switches is paused. Switches are per organisation and default to paused; a missing row counts as paused.
3. Its workflow execution is not paused.
4. It still has attempts left (otherwise it is dead-lettered as `exhausted`).
5. Its dependency's circuit breaker allows the call.

Gates 1, 2, 3 and 5 **defer** the job without consuming an attempt. Above these sit the organisation's `execution_mode` and the deployment flag `LIVE_SIDE_EFFECTS_ENABLED`. Both must say "live" before any adapter may cause a real-world effect (`src/lib/safety/live-mode.ts`). There are no live adapters yet.

Provider calls (Phase 2) pass one more gate inside the handler: `provider_call_begin` in the database checks approval, credential, capability, permitted use, rates, concurrency, spend limits and the provider's own circuit before any call, and reserves the estimated cost. Its refusals become a deferral (limits) or a failed run (configuration); see `AUTOMATION_RULES.md` §9. A live adapter would also have to send its requests through the SSRF guard (`src/server/http/safe-fetch.ts`).

### 4. Multi-tenancy
Everything is scoped by `organisation_id`. A user can belong to several organisations, and the active one is chosen by an httpOnly cookie that is validated against memberships on every request. Realtime topics are per organisation (`org:<uuid>:events`) and private, authorised by an RLS policy on `realtime.messages`. Broadcast payloads carry no metadata; clients re-read through RLS.

### 5. Next.js 16 specifics
- `src/proxy.ts` (formerly middleware) refreshes the Supabase session and does **optimistic** redirects only. Real authorisation is in the DAL (`src/server/auth/session.ts`) and the database.
- **Cache Components are disabled.** Every page is tenant-specific, permission-gated and live, so there is no shared static shell worth caching. It also removes any risk of caching one tenant's data for another. Revisit for public marketing pages if they are ever added.
- Server Actions call `refresh()` after mutations. Client views use TanStack Query (polling as fallback) and are invalidated by realtime events, debounced.

### 6. Observability
- `workflow_executions` give every workflow instance its current state, timestamps, duration, SLA due time, waiting and failure reasons, retry count, accumulated cost and responsible actor (specification §3 and §36).
- `domain_events` form an append-only timeline with correlation and causation ids.
- `exception_records` hold everything automation could not resolve, de-duplicated with occurrence counts and severity escalation.
- `worker_runs`, cron run history and queue metrics drive the Control Centre health tiles, with thresholds configurable per organisation.

## Code map

| Concern | Location |
| --- | --- |
| Schema, RLS, RPCs, cron | `supabase/migrations/*.sql` |
| Event catalogue + Zod metadata | `src/lib/events/catalog.ts`, `envelope.ts` |
| Worker loop, error taxonomy | `src/lib/jobs/worker.ts`, `errors.ts`, `types.ts` |
| Handlers + registry | `src/lib/jobs/handlers/`, `registry.ts` |
| Supabase job store | `src/server/jobs/supabase-job-store.ts` |
| Session DAL | `src/server/auth/session.ts` |
| Server Actions | `src/server/actions/*.ts` |
| Read queries (shared server/client) | `src/lib/data/queries.ts` |
| Live-mode gate | `src/lib/safety/live-mode.ts` |
| Env validation | `src/lib/env/public.ts`, `server.ts` |
| Provider interface, capabilities, mapping, registry | `src/lib/providers/` (`types.ts`, `capabilities.ts`, `mapping.ts`, `errors.ts`, `registry.ts`) |
| Mock provider (synthetic world) | `src/lib/providers/mock/` |
| Provider call plumbing for handlers | `src/lib/jobs/handlers/provider-call.ts` |
| Discovery criteria, reference data, coverage | `src/lib/discovery/` |
| Name, phone, domain normalisation and matching (mirror of SQL) | `src/lib/identity/` |
| SSRF request guard | `src/server/http/safe-fetch.ts` |
| Beta-Binomial, Wilson, shrinkage | `src/lib/statistics/beta.ts` |
| Review classifications, assessment schema, rules assessor | `src/lib/intelligence/` (`classification.ts`, `assessment.ts`, `rules-assessor.ts`) |
| Probability stages, estimates, opportunity scoring | `src/lib/intelligence/` (`stages.ts`, `estimates.ts`, `scoring.ts`) |
| Review and opportunity UI | `src/components/reviews/`, `src/components/opportunities/`, routes `/reviews/*`, `/opportunities/*`, `/leads`, `/analytics/probabilities` |

## Scaling notes (designed, not yet load-tested on Supabase)

- Hot paths are indexed: partial indexes on ready jobs, pending outbox entries and open exceptions. Pagination is by cursor (`seq` and `id`), and every query is bounded with `limit`.
- Claims use `FOR UPDATE SKIP LOCKED` and pgmq visibility timeouts, so several workers can run safely in parallel.
- Discovery is split into one job per provider page, each checkpointed (segment page token) and recorded in one transaction, so a run of any size never occupies a single request. Review retrieval works the same way (one job per page). Assessment runs in batches of 100 reviews per job, and rescoring in batches of 200 opportunities per job. Simulation (Phase 8) will follow the same pattern on the `jobs_bulk` queue.
- Measured so far, on the PGlite harness only: 101–127 jobs/s through the full pipeline, and 7.3–7.9 discovery pages/s (148–160 listings/s) excluding provider latency. See `TESTING.md` §5. Production figures will be reported once measured.
