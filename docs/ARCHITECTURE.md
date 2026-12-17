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

### 4. Tenant scoping (one company in the app)
Everything is scoped by `organisation_id` in the database: RLS, audit, events, kill switches and the safety gates all key on it. The app itself runs one company. The session uses the signed-in person's only membership (`memberships[0]` from `get_my_context`), and there is no workspace switcher, company-creation form or active-organisation cookie. Someone with no membership sees an "access isn't set up yet" page. The first administrator and the company are created once with `scripts/create-staff-user.mts --company` (`DEPLOYMENT.md` §4.4). Wording in the UI says "company" where the schema says organisation (`permissionLabel`, `describeDomain`). Realtime topics are per organisation (`org:<uuid>:events`) and private, authorised by an RLS policy on `realtime.messages`. Broadcast payloads carry no metadata; clients re-read through RLS.

### 5. Next.js 16 specifics
- `src/proxy.ts` (formerly middleware) refreshes the Supabase session and does **optimistic** redirects only. Real authorisation is in the DAL (`src/server/auth/session.ts`) and the database.
- **Cache Components are disabled.** Every page is tenant-specific, permission-gated and live, so there is no shared static shell worth caching. It also removes any risk of caching one tenant's data for another. Revisit for public marketing pages if they are ever added.
- Server Actions call `refresh()` after mutations. Client views use TanStack Query (polling as fallback) and are invalidated by realtime events, debounced.
- Every route under `src/app/(app)` has a `loading.tsx` skeleton, so navigation shows the next page's shape at once and, in production, `Link` prefetches up to that boundary. `experimental.staleTimes.dynamic = 30` keeps visited pages in the client router cache for 30 s (back/forward and tab switches are instant; Server Actions still refresh). `optimizePackageImports` trims `lucide-react` and `recharts`.
- Server components must not read constants exported from a `"use client"` module (they receive a client reference, not the value). Shared values live in plain modules, e.g. `src/lib/chart-colors.ts` and `src/lib/paging.ts`.

### 5a. User interface
- **Shell** (`src/components/app-shell/`): a rounded frame 8px in from the window edges (the record drawer and the mobile menu use the same inset), holding a collapsible sidebar (state in the `riq_sidebar` cookie so the server renders it correctly), top bar with breadcrumbs, the live-mode badge (shown only in live mode; simulation shows nothing), theme toggle and account menu, then the section bar; a thin progress bar while a navigation is pending.
  - **Navigation** (`navigation.ts`) has three levels: areas (main; Customers; Business; Settings at the foot), sections (the sidebar's rows) and pages. It holds only the pages the order flow needs (`docs/ORDER_FLOW.md` §4), and the sidebar shows every section open with all its pages. The **section bar** (`section-bar.tsx`) shows the open section's pages as tabs, and the command palette lists them too. A page that supports another (templates and the email queue for campaigns, imports for finding leads, deliverability for email settings, system health and exceptions for automation) is not a navigation item: it opens from that page, which names its path in `related`. Saved views of one list (case views, call list tabs) are tabs on that page, never navigation items. The section and page come from the most specific matching path, own or related (`activeItem`), so `/email/templates/:id` shows Campaigns and `/businesses/:id` (the customer file) shows Search.
  - Search (the command palette, ⌘K / Ctrl+K) sits at the top of the sidebar.
- **Visual components** (`src/components/visual/`): pick the form that matches the logic, not a table by default. `StageFlow` for ordered stages with counts (the sales pipeline); `Board` for records by stage, read only because every state change goes through its action on the record (negotiations, cases); `LifecycleStepper` for one record's place in a fixed sequence (the case page; stages from `src/lib/cases/lifecycle.ts`); `SegmentedBar` and `DistributionRows` for a whole split into parts and for comparing the make-up of several wholes (case stages, agreements, the market map's rating mix); `Checklist` for what something needs before it can be used (provider cards on Integration Settings). Each writes its numbers out or describes itself to screen readers, and a chart sits in a `ChartCard` with a table view or next to the table that has the exact values. Categorical colours come from `SERIES_COLORS` in fixed order; rating bands use the diverging `--rate-1..4` tokens (validated for colour-vision deficiency in light and dark).
- **Command palette** (⌘K / Ctrl+K): page jump plus record search through `public.search_records`, which checks `businesses.read`, `cases.read` and `invoices.read` separately and returns at most a few rows per section.
- **Lists.** Every table pages, sorts, filters and reports statistics, in one of two ways.
  - *Large lists* (businesses, assessments, the verification queue, opportunities, leads, email queue, inbox, activity, audit logs) work on the server. `ListToolbar` holds URL-driven search and filters. `SortableHead` column headers set `sort` and `dir` in the URL; the list RPC orders by a whitelisted column and pages by a keyset cursor on that order (`{k, id}` for businesses), so any page is equally fast. `Pager` shows "x–y of N" with First/Previous/Next, keeping the Previous trail in `sessionStorage`. Totals are exact up to a cap (10,000; 1,000 for assessments) and read "N+" beyond it. `ListStatistics` streams beside the table in `<Suspense>`: headline cards, then breakdown bar charts and a 30-day series behind *Show analysis*. It comes from one `get_list_statistics` call over every row the filters select, not just the page on screen: exact up to 100,000 rows (50,000 for assessments, activity and audit), and flagged `sampled` (newest rows only) beyond. If statistics cannot be read, the panel says so and the list still works.
  - *Bounded lists* (work queues and settings of up to a few hundred rows) use `DataTable`. It has search, multi-select facets with counts, sortable columns, a column picker, page sizes, a totals row (`summary`), CSV export, and an *Analyse* panel. The panel gives descriptive statistics (n, total, mean, median, range, standard deviation) for every measure, including hidden columns, plus date ranges and a group-by of any facet against a count, total or average. Column `format`s (`src/lib/format-value.ts`) decide how values read in the table, the totals, the analysis and the CSV. Money stays in integer cents or micro-dollars until it is displayed. Inside a card, a `DataTable` sits flush with the card's edges, and its toolbar lays out by the table's own width.
- **Record drawers.** A record reached by a link opens in a drawer over the current page, with the record's own URL (shareable). Opening that URL directly, refreshing, or choosing *Open full page* shows the full page. This uses the `@drawer` parallel slot on the app layout with `(.)` intercepting routes. Each one re-exports the record's page inside `RouteDrawer` and has its own loading skeleton, so the drawer opens at once. `default.tsx` and a catch-all page render nothing, which closes the drawer on any other navigation. Links followed inside the drawer replace the history entry, so Close, Escape and Back return to the page underneath. Next.js models interception as rewrites that run before the file system, so `/businesses/:id` would also capture `/businesses/duplicates`. The proxy therefore drops the `next-url` header for the static pages listed in `src/lib/navigation/drawer-routes.ts`; add to that list when adding a static page beside a record route.
- **Pages that fit the window.** A page whose root element has `data-page-fill` fits the window on screens at least 1024 × 640 px (the `page-fit` custom variant in `globals.css`). The layout's `main` stops scrolling (`has-[[data-page-fill]]`), and the page lays out as a flex column whose table area takes the remaining height and scrolls by itself. Its header row and first column stay in place: `Table` takes a `containerClassName` for the scroll box, and the table uses separate borders so that sticky cells keep their borders. All Businesses uses this; smaller screens fall back to normal page scrolling.
- **Controls in the table header.** A list that needs the height can put its search, sort and filters in its column headers instead of a toolbar: `SortableHead`'s `extra` slot, `HeaderSearch` (debounced URL search), `ColumnFilter` (a menu of radio groups, optionally showing the chosen value with a clear button) and `ClearListFilters`, all in `src/components/common/table-header-controls.tsx`. They change the URL the same way `ListToolbar` does. Pair them with `PageHeader compact` and `ListStatistics variant="strip"`, which shows the headline figures in one row and the breakdowns in a side panel (`AnalysisSheet`). Keep the header on screen when nothing matches (render the empty state in a row) so filters can still be changed. All Businesses is the reference page.
- **Selecting, paging and viewing lists.** `SelectableRow` and `SelectableCard` (`src/components/common/selectable.tsx`) open a record's drawer from a click anywhere on the row and ring it while selected; the name link stays the keyboard way in. `PageNumberPager` gives numbered pages and a page size for lists whose read model supports offset pages (`list_businesses_page`). Keyset lists keep `Pager`. `ViewToggle` switches a list between table and cards through `view=cards`.
- **Page heroes.** `PageHeader` is the page's hero card; pass its headline figures as children. For a server-paged list, use `ListStatistics variant="hero"` as the children and `ListAnalysis` in `actions` (both share one statistics read); otherwise a `StatCardGrid` or `HeroTiles` of your own. Column filters may carry a count (`hint`), a colour dot (`color`) and a phase heading (`section`), as the businesses Stage filter does. Put a server-paged list in `ListPanel` (toolbar, table and pager in one card) and give a business row a `NameAvatar`.
- **Table preferences.** `TablePreferences` and `TablePreferencesMenu` (`src/components/common/table-preferences.tsx`) let a person hide columns and choose row density. Mark each hideable cell and header with `data-col="<key>"` (`SortableHead col`). The choice lives in a per-table cookie that the page reads with `parseTablePreferences`, so the server renders it. Rows open their record only from the cell marked `data-open-record`; clicks elsewhere only select the row.
- **Load a page's parts together.** Start every independent read before awaiting any of them: `preloadListStatistics` before the list query, `Promise.all` for the rest. Server components that render later reuse the preloaded promise through React's `cache`. Each round trip to the database costs about 0.2–0.5 s from outside Sydney.
- **Ratings** show how they are made up (`RatingBreakdown`, `RatingPopover`): reviews by star rating with counts and shares, the arithmetic (stars × reviews, total ÷ count), and how that average relates to the listing's own figure. The listed rating is the provider's calculation over every review it counts. When the stored reviews are a sample, or the provider returned fewer than it counts, the breakdown says so and does not present its average as the listing's. The popover loads `business_review_indicators` when the pointer or focus reaches the rating.
- **Statistics and charts** (`src/components/common/stat-card.tsx`, `charts.tsx`): stat cards with period-over-period change and sparklines; area, bar and donut charts on a fixed, colour-vision-checked palette (`--viz-1..8`), each with a legend for two or more series, tooltips and a table view. The dashboard reads `public.get_dashboard_trends` (daily series and breakdowns in the organisation's time zone).
- **Conventions:** theme tokens only; status always carries text; ratings use yellow stars (`--rating`) with the number beside them; record pages use `BackLink`, `SectionCard`, `DetailGrid` and `Timeline` from `src/components/common/detail.tsx`.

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
- List RPCs select the page's ids through an index first and build JSON only for those rows; totals stop counting at a cap. Business search uses a `pg_trgm` GIN index on the normalised name plus exact matches on phone, domain, postcode and ABN. List reads embed related names (`business:businesses(display_name)`) instead of a second request.
- Measured on the hosted development project (2026-12-12, inside the database, as an owner under RLS): first page of assessments 43 ms (was 2.6–3.9 s), businesses 28 ms, business search 31 ms, `search_records` 3–24 ms, dashboard trends 271 ms; other list reads 1–70 ms. Page time from outside Australia is dominated by network round trips (about 200 ms each), which is why production functions run in `syd1` next to the database.
- Claims use `FOR UPDATE SKIP LOCKED` and pgmq visibility timeouts, so several workers can run safely in parallel.
- Discovery is split into one job per provider page, each checkpointed (segment page token) and recorded in one transaction, so a run of any size never occupies a single request. Review retrieval works the same way (one job per page). Assessment runs in batches of 100 reviews per job, and rescoring in batches of 200 opportunities per job. Simulation (Phase 8) will follow the same pattern on the `jobs_bulk` queue.
- Measured so far, on the PGlite harness only: 101–127 jobs/s through the full pipeline, and 7.3–7.9 discovery pages/s (148–160 listings/s) excluding provider latency. Production figures will be reported once measured.
