# Business rules

Every business process and state transition. **Implemented** rules are enforced in the database and covered by tests. **Specified** rules come from the product specification and become enforced code in the phase shown. Where they are drafted here before implementation, treat them as the design to review, not as current behaviour.

## 1. Global rules (all phases)

| # | Rule | Enforcement |
| --- | --- | --- |
| G1 | No chargeable success event without the agreed verification criteria being satisfied | P6/P7: DB constraint linking `case_outcomes.verified` to billing |
| G2 | Never guarantee removal or suppress genuine feedback; a low rating alone is never grounds to report | P3 assessment rules; P5 negotiation guardrails |
| G3 | Simulation by default; live side effects need org `execution_mode = 'live'` **and** `LIVE_SIDE_EFFECTS_ENABLED=true` | **Implemented** (`resolveExecutionMode`) |
| G4 | Compliance checks fail closed and cannot be overridden by automation or expected profit | **Implemented** for kill switches (missing = paused); P4+ for consent |
| G5 | Money in integer cents; accepted prices never change when defaults change | P5 (pricing rule versions) |
| G6 | Every privileged change is audited with actor, reason, before and after | **Implemented** (`audit_logs`, append-only) |
| G7 | Delivery is at least once; every handler is idempotent; duplicates of emails, invoices, customers and payments are impossible by unique keys | **Implemented** for events and jobs; per-entity keys added per phase |
| G8 | Instructions inside inbound content never change behaviour; AI never sets prices, terms or payment details | P4/P5 |

## 2. Implemented processes (Phase 1: foundation)

### 2.1 Organisation lifecycle
- Any signed-in staff member may create an organisation (`create_organisation`) and becomes its **owner**. Name: 2–200 characters. The slug is derived from the name, with a random suffix if it is already taken. An ABN, when recorded, must pass the ATO checksum (database check constraint; the ABN editing UI arrives with organisation settings).
- On creation: every kill switch is seeded **paused**, `execution_mode = 'simulation'`, and `organisation.created` and `membership.created` are published.
- `execution_mode` cannot be changed by any user-facing RPC in Phase 1.

### 2.2 Staff membership
- Staff accounts are created by an administrator (`pnpm staff:create`). Public sign-up is disabled.
- `add_member_by_email` and `update_membership` require `members.manage`. **Rank rule:** you may grant or modify only roles ranked at or below your own (owner 100, admin 90, operations 60, finance 50, sales 40, analyst 30, viewer 10).
- Membership status: `active ⇄ suspended`. Suspended members lose all access immediately, because RLS considers only active memberships.
- **Last-owner rule:** an organisation must always keep at least one active owner. Demoting or suspending the last one fails with `23514`.
- Duplicate membership fails with `23505`.

### 2.3 Automation governance
- Five kill switches per organisation (see `docs/AUTOMATION_RULES.md`). Pausing needs `automation.pause`; the reason is optional. Resuming needs `automation.resume` plus a reason of 5–500 characters. Setting the current value again is a no-op (no audit or event).
- Resuming wakes every job deferred specifically by that switch.
- Individual workflow executions can be paused and resumed (resuming requires a reason).

### 2.4 Exceptions
- Raised by the system, de-duplicated by `dedupe_key` while open or acknowledged (`occurrence_count`, `last_seen_at`). Severity only escalates.
- `exceptions.manage` may acknowledge, resolve, dismiss or reopen (from `acknowledged`) along the state machine. Resolve and dismiss **require a note**.

### 2.5 Dead letters
- Created when a job fails permanently or exhausts its attempts. `jobs.manage` may **replay** (optional note) or **discard** (note of 5 or more characters required). Each happens at most once (terminal states).

### 2.6 Pipeline self-test
- `jobs.manage` may request a synthetic self-test with 0–5 simulated failures. Results are labelled synthetic and excluded from business metrics.

## 2a. Implemented processes (Phase 2: data acquisition)

### 2.7 Provider configuration
- `providers.manage` (owner, admin) creates and edits configurations. **Only an owner** may add or remove approved destinations (`provider_allowed_hosts`); removing one suspends every approved configuration that uses it.
- Approval (`draft → approved`) requires: for HTTP, the base URL host on the approved list and a credential when authentication is used; for every kind, at least one enabled capability with at least one permitted use. Suspending or retiring needs a reason. A retired configuration cannot change.
- Changing the address, authentication or capabilities of an approved or suspended HTTP configuration returns it to `draft`.
- Credentials are write-only (Vault). They are never returned, logged, put in events or written to audit entries; only `credential_set_at` is visible.
- Every call is refused unless the configuration is approved, the capability is enabled and the intended use is listed in its `permitted_uses` (licence check, fail closed). Calls defer, never exceed: per-minute and per-day request limits, maximum concurrency, and daily and monthly spending limits (see `FINANCIAL_LOGIC.md` §7.2).

### 2.8 Discovery campaigns and runs
- `discovery.manage` creates campaigns as **drafts**. A campaign must be **active** to run (on demand, scheduled every ≥ 60 minutes, or continuous every ≥ 15 minutes).
- Criteria: one or more states and industries (each pair is one **segment**, at most 60 per campaign); a city or suburb requires a single state; optional postcodes, keyword, categories, rating range (1–5) and review-count range. Criteria are validated by the same rules in SQL (`private.validate_discovery_criteria`) and Zod.
- **One active run per campaign** (unique index). A run's budget is the campaign's budget per run at start; it is never raised automatically.
- **Freshness:** a manual run is refused while the previous full sweep is still within the provider's `freshness_seconds`, unless staff explicitly choose to sweep again (recorded in the audit entry).
- **Incremental:** when enabled, segments that stopped at the page limit resume from their saved page token (checkpoint) in the next run.
- Each page is one job (`discovery.fetch_page`). Results outside the requested segment or criteria (state, rating, review count) are counted as **filtered** and not stored; unknown values never satisfy a criterion.
- **Budget:** before each page, finished cost plus reserved (pending) estimates plus the next page's estimate must fit the run budget; otherwise the run pauses with `budget_exhausted`. Resuming may add budget to that run only, as a recorded staff action.
- **Failover:** when the primary provider's circuit is open and the campaign has an approved fallback, the run switches to the fallback (`discovery.provider_failover`). Page tokens belong to one provider, so the segment restarts on the fallback; deduplication absorbs the overlap, and listings from both providers converge on the same canonical business. A limit or rate refusal defers the page instead (the run shows why it is waiting); a configuration refusal (not approved, capability disabled, use not permitted) fails the run with the reason.
- Pause (queued or running), resume (paused or failed, optionally adding budget), cancel (reason required). A run whose page job dead-letters is marked `failed` with the reason; a queued or running run with no live job is failed by the scheduler's orphan check.

### 2.9 Business identity and deduplication
Applied to every listing in `private.ingest_business` (called by `discovery_record_page` for each listing), in order:
1. **Same listing:** an existing `provider_id` identifier for the same provider key and listing id, or (when the configuration may store place IDs) the same place ID.
2. **Candidates** are found by blocking (same phone, domain or ABN, or same postcode and first name token). Synthetic and real records are never compared.
3. **Deterministic rules** (identical normalised name, no conflicting ABN): name + ABN + postcode; name + phone; name + domain + postcode. A match links the listing to the existing business.
4. **Weighted score** (0–1): name similarity 0.5 (token Jaccard, 1 for identical), phone 0.2, domain 0.15, ABN 0.15, postcode 0.1, street 0.05; 0 when ABNs conflict. At or above `identity.auto_match_threshold` (default 0.90, clamped 0.80–1.00) the listing is linked automatically; at or above `identity.review_threshold` (default 0.60) a new business is created **and** a pending duplicate candidate is queued for a person.
5. Otherwise a new canonical business is created (`business.discovered`).
- Normalisation (SQL and TypeScript are parity-tested): names lowercased, `&` read as "and", punctuation removed, and filler words (`the`, `and`, `of`, `pty`, `ltd`, `limited`, `proprietary`, `co`, `company`, `inc`, `incorporated`) dropped; Australian phones to E.164; domains without scheme, `www.` and path, with generic email/hosting domains ignored; streets lowercased with whitespace collapsed. ABNs and ACNs must pass their checksums.
- **Enrich, never overwrite:** a later listing fills empty fields but does not replace values already on the canonical record.
- **Merging** (`merge_businesses`, or confirming a candidate) keeps one record, moves identifiers, locations, snapshots and child records to it, marks the other `merged` with `merged_into_id`, supersedes other pending candidates involving it, and writes an **append-only** `business_merge_history` row (updates and deletes are refused). Confirming a candidate keeps the earlier record. "Different businesses" needs a reason and stops the pair being suggested again.
- **Refresh** (`request_business_refresh`, `businesses.manage`): only active businesses with a listing at the chosen provider. Fresh data is not paid for again (`outcome: fresh`); a listing the provider no longer returns is recorded as `not_found`, never as closed.

## 3. Implemented state machines

Enforced by the `private.enforce_state_machine` trigger (an invalid move raises `RQ001`). Mirrored in `src/lib/state-machines/definitions.ts`, and the tables below are generated from that file. `tests/db/parity.test.ts` proves the mirror equals the database.

#### `background_job`

Initial: `queued` · Terminal: `succeeded`, `cancelled`

| From | Allowed next states |
| --- | --- |
| `cancelled` | — (terminal) |
| `dead_lettered` | `queued` |
| `deferred` | `running`, `cancelled`, `dead_lettered` |
| `queued` | `running`, `deferred`, `cancelled`, `dead_lettered` |
| `retry_scheduled` | `running`, `deferred`, `cancelled`, `dead_lettered` |
| `running` | `succeeded`, `retry_scheduled`, `deferred`, `dead_lettered`, `cancelled` |
| `succeeded` | — (terminal) |

#### `workflow_execution`

Initial: `pending`, `running` · Terminal: `succeeded`, `cancelled`

| From | Allowed next states |
| --- | --- |
| `cancelled` | — (terminal) |
| `failed` | `pending`, `running` |
| `pending` | `running`, `waiting`, `cancelled`, `failed` |
| `running` | `waiting`, `succeeded`, `failed`, `cancelled` |
| `succeeded` | — (terminal) |
| `waiting` | `running`, `succeeded`, `failed`, `cancelled` |

#### `exception_record`

Initial: `open` · Terminal: `resolved`, `dismissed`

| From | Allowed next states |
| --- | --- |
| `acknowledged` | `resolved`, `dismissed`, `open` |
| `dismissed` | — (terminal) |
| `open` | `acknowledged`, `resolved`, `dismissed` |
| `resolved` | — (terminal) |

#### `dead_letter`

Initial: `open` · Terminal: `replayed`, `discarded`

| From | Allowed next states |
| --- | --- |
| `discarded` | — (terminal) |
| `open` | `replayed`, `discarded` |
| `replayed` | — (terminal) |

#### `circuit_breaker`

Initial: `closed` · Terminal: none (cyclic)

| From | Allowed next states |
| --- | --- |
| `closed` | `open` |
| `half_open` | `closed`, `open` |
| `open` | `half_open`, `closed` |

### Phase 2 state machines

#### `provider_config`

Initial: `draft` · Terminal: `retired`

| From | Allowed next states |
| --- | --- |
| `approved` | `suspended`, `draft` |
| `draft` | `approved`, `retired` |
| `retired` | — (terminal) |
| `suspended` | `approved`, `draft`, `retired` |

#### `business`

Initial: `active` · Terminal: `merged`

| From | Allowed next states |
| --- | --- |
| `active` | `merged`, `archived` |
| `archived` | `active` |
| `merged` | — (terminal) |

#### `business_match_candidate`

Initial: `pending` · Terminal: `merged`, `distinct`, `superseded`

| From | Allowed next states |
| --- | --- |
| `distinct` | — (terminal) |
| `merged` | — (terminal) |
| `pending` | `merged`, `distinct`, `superseded` |
| `superseded` | — (terminal) |

#### `discovery_campaign`

Initial: `draft` · Terminal: `archived`

| From | Allowed next states |
| --- | --- |
| `active` | `paused`, `archived` |
| `archived` | — (terminal) |
| `draft` | `active`, `archived` |
| `paused` | `active`, `archived` |

#### `discovery_run`

Initial: `queued` · Terminal: `completed`, `cancelled`

| From | Allowed next states |
| --- | --- |
| `cancelled` | — (terminal) |
| `completed` | — (terminal) |
| `failed` | `running`, `cancelled` |
| `paused` | `running`, `cancelled` |
| `queued` | `running`, `paused`, `failed`, `cancelled` |
| `running` | `paused`, `completed`, `failed`, `cancelled` |

## 4. Specified processes and draft state machines (later phases)

Each becomes an enforced state machine in the phase shown. Transition lists are drafts for review.

### 4.1 Business discovery job (P2)
**Implemented** in Phase 2: see §2.8 and the `discovery_run` state machine in §3.

### 4.2 Contact eligibility (P4)
`unknown → eligible | ineligible | needs_review`; `eligible → suppressed` (unsubscribe, hard bounce, complaint). `suppressed` is terminal for marketing. **Public availability of an address is not consent.** Missing or uncertain consent resolves to `ineligible` (fail closed). Eligibility is re-checked immediately before every commercial message.

### 4.3 Opportunity (P3)
`identified → assessed → qualified | disqualified → contacted → engaged → won | lost`. Compliance eligibility is a separate gate: a disqualification for compliance reasons cannot be overturned by score.

### 4.4 Email delivery (P4)
`queued → rendering → ready → sending → sent → delivered | bounced_soft | bounced_hard | complained`; `queued|ready → cancelled` (sequence stop); `bounced_soft → queued` (bounded retry). A missing required template variable blocks the send and raises an exception.

Follow-up sequences **stop** on a reply, unsubscribe, hard bounce, complaint, decline, the start of an active negotiation, or reaching the sequence limit. The first activation of a campaign requires administrator approval.

### 4.5 Conversation (P4/P5)
`open → awaiting_customer | awaiting_ai | human_required → closed`; `* → human_takeover` (staff action) pauses automated replies until it is explicitly resumed.

### 4.6 Negotiation (P5)
`not_started → active → quote_sent → (counter_offer ⇄ quote_sent) → accepted | declined | expired | escalated`. Every offer references a pricing rule version. Escalation triggers: unusual contractual requests, threats or complaints, legal issues, requests to suppress genuine reviews, unsupported claims, discounts outside limits, ambiguous agreement, unverified authority.

### 4.7 Agreement (P5)
`draft → sent → accepted → active → completed | terminated`; `sent → expired | declined`. Acceptance must be explicit (secure link or a legally reviewed workflow). **Vague positive replies are not agreements.** An accepted agreement stores an immutable snapshot of customer identity, authority, locations, review references, scope, unit price, total estimate, billing conditions, success criteria, payment deadline and terms version.

### 4.8 Review case (P6), statuses from specification §16
| From | To |
| --- | --- |
| discovered | awaiting_assessment |
| awaiting_assessment | potentially_eligible, not_eligible |
| potentially_eligible | offered_to_customer, not_eligible |
| offered_to_customer | customer_agreed, closed_unsuccessful |
| customer_agreed | awaiting_authorisation |
| awaiting_authorisation | awaiting_evidence, closed_unsuccessful |
| awaiting_evidence | under_verification, closed_unsuccessful |
| under_verification | approved_for_reporting, not_eligible, awaiting_evidence |
| approved_for_reporting | ready_for_submission |
| ready_for_submission | submitted |
| submitted | awaiting_google_decision |
| awaiting_google_decision | still_visible, temporarily_unavailable, removal_suspected, rejected |
| temporarily_unavailable | still_visible, removal_suspected, awaiting_google_decision |
| removal_suspected | removal_verified, still_visible, temporarily_unavailable |
| still_visible | awaiting_google_decision, rejected |
| rejected | appeal_eligible, closed_unsuccessful |
| appeal_eligible | appeal_submitted, closed_unsuccessful |
| appeal_submitted | appeal_resolved |
| appeal_resolved | removal_verified, closed_unsuccessful |
| removal_verified | closed_successful |

Rules: no state may skip evidence, authorisation or human approval. `removal_suspected` never bills. Only `removal_verified`, backed by official decision evidence or the contractually agreed verification method, creates a chargeable outcome, and at most one per case (unique). If a verified review reappears, an exception is raised and the agreement terms apply.

### 4.9 Outcome verification (P6)
A status check yields one of: `present`, `unavailable`, `provider_unavailable`, `partial_results`, `request_failed`, `listing_unavailable`, `official_removal_confirmed`, `official_rejection_confirmed`, `unknown`. **Only** `official_removal_confirmed`, or the agreed verification method, can move a case to `removal_verified`. Each check records timestamp, provider, returned status, completeness, verification source, cost and next check time.

### 4.10 Invoice (P7), statuses from specification §20
`draft → issued → sent → partially_paid → paid`; `issued|sent|partially_paid → overdue → partially_paid|paid|disputed|written_off`; `issued|sent|overdue → disputed → sent|cancelled|written_off`; `draft|issued → cancelled`. A successful review case can appear on at most one non-cancelled invoice line (unique).

### 4.11 Payment and reconciliation (P7)
Bank transaction: `imported → matched | unmatched | exception → reconciled`. Matching is deterministic first (unique payment reference, amount, customer, date, outstanding balance). Multiple candidate invoices send the transaction to the exception queue. **A customer's email claiming payment never marks an invoice paid.** Supported cases: full, partial, over, duplicate, refund and unmatched payments.

### 4.12 Payment reminders (P7)
Configurable schedule (before due, after due, second overdue, human escalation). **Stops** when payment is verified, the invoice is cancelled or disputed, a payment arrangement is recorded, or a human pauses it. Also gated by the `payment_reminders` switch.

### 4.13 Partial success billing (P7)
Example from the specification: three eligible cases at A$250, two verified, one pending. Depending on the agreement's billing terms, either invoice A$500 now or wait for the remaining case. Unsuccessful or unverified cases are never billed under a success-only agreement.
