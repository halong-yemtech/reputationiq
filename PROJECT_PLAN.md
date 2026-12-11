# Project plan

## Objective

An automated commercial operating system for an Australian reputation-management company. It discovers businesses, assesses permitted review data, runs compliant outreach, negotiates within deterministic pricing rules, manages **legitimate** review dispute cases, verifies outcomes, invoices on verified success, reconciles bank transfers, and measures everything with statistically sound methods.

The design follows five principles:

1. **Event-driven:** every step publishes an event; work runs in durable, retryable jobs. Nothing important happens inside a single web request.
2. **Database-enforced:** permissions, tenant isolation, state transitions, idempotency and audit live in Postgres, so no client or AI path can skip them.
3. **Fail closed:** missing consent, unknown status, a paused switch or an unverified outcome blocks the action.
4. **Simulation first:** every external integration has a simulated implementation. Live mode needs explicit approval and two independent switches.
5. **Honest numbers:** every metric shows its denominator, observation period and uncertainty. Forecasts are labelled as estimates.

## Business model (summary of specification §2)

- Performance-based by default: the customer agrees scope and price first; an invoice is raised only after a qualifying review outcome is **verified** under the agreed criteria. No upfront payment by default.
- Configurable pricing: per successful review, fixed packages, volume discounts, custom quotes, optional deposits and subscriptions, multi-location agreements.
- Hard rules: no chargeable success event without the agreed verification. No guarantee of removal. No suppression of genuine feedback.

## Pipeline (specification §3)

Discover → enrich → retrieve permitted reviews → assess → score opportunity → check contact eligibility → render approved template → send → monitor delivery → receive replies → classify → negotiate within rules → confirm terms → agreement + authorisation → create one case per review → evidence → prepare legitimate report → submit through supported channel (manual confirmation) → monitor → verify outcome → notify → invoice → bank details → monitor payments → reconcile → close → update models.

Every stage records status, start and end timestamps, duration, failure reason, retry count, related records, responsible actor, cost and audit history. Phase 1 builds this as `workflow_executions` plus the job engine.

## Roadmap (specification §41)

| Phase | Scope | Key deliverables |
| --- | --- | --- |
| **1. Foundation** ✅ | Next.js + Supabase, auth, migrations, CRM layout, event engine, queues, Automation Control Centre | Multi-tenant RBAC + RLS; audit log; state-machine engine; transactional outbox → pgmq → worker with leases, retries, dead letters, circuit breakers, locks, kill switches; cost ledger; Control Centre, Activity, Exceptions, Staff, Permissions, Audit, System Health |
| 2. Data acquisition | Provider abstraction, mock provider, discovery engine, business database, deduplication, API cost tracking | `BusinessDataProvider` + capability registry + SSRF-safe config; discovery campaigns/jobs/checkpoints; canonical business identity; provenance and data licences |
| 3. Intelligence | Review analysis, opportunity scoring, statistical foundations, leads | Zod-validated assessments with model versioning; separated stage probabilities; Beta-Binomial estimates; leads |
| 4. Outreach | Templates, marketing eligibility, campaigns, outbound email, inbound webhooks, unified inbox | Versioned approved templates; consent and suppression enforcement; idempotent sending; webhook verification; threading; manual takeover |
| 5. Commercial | AI reply classification, controlled negotiation, pricing engine, quotations, agreements | Claude with structured, validated outputs; three autonomy modes; deterministic pricing rule versions; immutable agreement snapshots |
| 6. Service | Case management, evidence, official reporting workflow, outcome monitoring | One case per review with strict transitions; human approval; manual submission confirmation; conservative outcome verification |
| 7. Finance | Success notifications, invoices, banking settings, reconciliation, reminders | Invoice PDFs; GST; restricted bank settings with MFA + approval; deterministic matching; reminder stops |
| 8. Analytics | Bayesian models, cohorts, survival, A/B testing, Monte Carlo, forecasting, profitability | Methods in `docs/STATISTICAL_MODELS.md` with known-answer tests |
| 9. Readiness | Synthetic end-to-end simulation, security testing, performance testing, production readiness | Seeded accelerated simulation; load tests with measured results; legal review sign-off |

Each phase ships complete vertical slices: database, permissions, business logic, automation, UI, error handling and tests. Unbuilt sidebar items are shown disabled with their phase number. They are never linked to placeholder pages.

## Gates that need explicit owner approval

- Selecting and connecting any real provider (business data, email, banking, accounting).
- Switching an organisation to live mode or setting `LIVE_SIDE_EFFECTS_ENABLED=true`.
- First activation of any outreach campaign.
- Production deployment.
- Legal review of agreement terms, privacy policy, consent model and success criteria.
