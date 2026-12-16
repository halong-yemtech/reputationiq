# Business rules

Every business process and state transition. **Implemented** rules are enforced in the database and covered by tests. **Specified** rules come from the product specification and become enforced code in the phase shown. Where they are drafted here before implementation, treat them as the design to review, not as current behaviour.

> **2026-12-16:** the negotiation, quote, agreement, review case, experiment, forecast, market map and place sweep processes were removed. The order flow that replaced them (offer email → visit → order → approval → report to Google by hand → Google's decision → invoice → payment) is in `ORDER_FLOW.md`. Sections below about the removed processes are kept as reference only.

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

## 2b. Implemented processes (Phase 3: review intelligence)

### 2.10 Review retrieval
- **Who:** `reviews.analyse` (owner, admin, operations) requests an analysis for one business or in bulk (up to 200 per request, newest first, with state, industry and listed-review filters). There is one active retrieval per business (unique index).
- **Licence (fail closed):**
  - The provider's `get_business_reviews` capability must list `analysis` among its permitted uses and allow storage with a retention period. Otherwise the request is refused with the reason.
  - The licence is checked again before every page. If it was withdrawn in between, the retrieval fails and stores nothing.
- **Freshness:** stored reviews still within the provider's freshness window are not fetched again (`outcome: fresh`) unless staff explicitly ask.
- **One page per job** (`review.fetch_page`), at most `review_analysis.max_pages` pages (default 5, 1–20).
- **Complete or sample:**
  - The retrieval is `complete` only when the provider says its data is complete and every page was read.
  - Anything less is a `sample`.
  - Sample figures are labelled as such and never scaled up to the listing's reported review count.
- **Storage:** reviews are kept apart from CRM records, until the licence's retention ends, with the provider's permitted uses.
  - Each review keeps a hash of `rating:text`. A changed text is re-assessed, and the earlier assessment stays as history.
- **Observations:** every retrieval records which stored reviews were `returned`.
  - A **complete** retrieval also records the stored reviews it did not return as `not_returned`.
  - **A review that is not returned is never treated as removed.**
  - A sample says nothing about reviews it did not include.
- **Automatic analysis after discovery** is off by default (`review_analysis.auto_on_discovery`). When on, it covers new businesses with at least `auto_min_reviews` listed reviews, up to `auto_daily_limit` a day, and stops while `provider_calls` or `all_automation` is paused.
- **Merging and archiving:** merging moves reviews, assessments and retrievals to the kept record. Merging or archiving cancels active retrievals.
- **Retention:** `run_maintenance` deletes expired reviews with their assessments and observations, then recomputes the business's indicators.

### 2.11 Assessment and human verification
- **The assessor** (`rules` 1.1.0, deterministic) classifies each review into one of the 14 classifications. Its output is validated with Zod, then again in SQL. It records:
  - eligibility, sentiment, complaint category, confidence, required verification;
  - evidence spans (code-point offsets, no copied text);
  - reasons;
  - the assessor key and version, and the hash of the input.
- **Eligibility follows the classification** (`private.classification_eligibility`, parity-tested):
  - genuine complaints, negative sentiment, low ratings and reviews with too little to assess (rating only, or a few words) are `not_eligible`. A person can still correct an assessment later, for example when the business's records show a reviewer was never a customer;
  - policy classes are `potentially_eligible`;
  - legal issues are `needs_review`.
  - **A low rating is never grounds for a report.**
- **Positive reviews are never cases** (owner decision, 2026-12-16). The business is our client and does not dispute its own 4 or 5 star reviews. The assessor (from 1.1.0) classifies them `no_identifiable_violation`, keeping what its rules matched as secondary classifications and reasons. In SQL, only reviews rated 1 to 3 stars count as flagged, confirmed or needs-review, appear in the verification queue, make a business eligible or count as confirmed cases; earlier assessments of positive reviews stay as recorded but no longer count.
- **Review text is data.** Instructions in it are ignored, and it is rendered as text, never markup.
- **Assessor output is immutable.** Only verification fields change. A person (`reviews.verify`: owner, admin, operations) either:
  - **confirms** the classification; or
  - **corrects** it, choosing a classification and explaining in at least 10 characters. The verified eligibility follows from the chosen classification.
- **Verification moves only forward:** `unverified → confirmed | corrected`, `confirmed → corrected`. Each step is audited and publishes `review.assessment_verified`.
- **Indicators per business** are aggregates, with no review content: dataset, star counts, negative share, recent negatives (90 days), flagged / confirmed / needs-review counts. They are recomputed on every path that changes reviews or assessments.

### 2.12 Opportunities and compliance
- **When an opportunity appears:** a business becomes one after its reviews are assessed and at least one review is flagged, confirmed, or needs review. Scoring (§2.14) moves it from `identified` to `assessed`.
- **Compliance is separate from scoring and fails closed** (`private.opportunity_compliance`):
  - `eligible`: at least one review a **person confirmed** as a potential policy violation;
  - `needs_review`: flags awaiting a person, or reviews needing legal review or the business's records, or nothing assessed yet;
  - `ineligible`: everything else, or the business is not active. "Negative reviews alone are never grounds for a dispute."
- **Compliance is re-evaluated** in the same transaction whenever review indicators change, and whenever the business is archived or merged.
- **Qualification** (`opportunities.manage`: owner, admin, operations, sales):
  - only from `assessed`, and only when compliance is `eligible` at that moment (it is re-checked first);
  - a check constraint makes `qualified` without eligibility impossible, so **no score, expected value or automation can qualify an ineligible business**;
  - the qualifier becomes the owner if there is none.
- **Losing eligibility:** a qualified lead whose eligibility is lost (for example a confirmation corrected) returns to `assessed` in the same statement. This is audited (`opportunity.compliance_lost`) and raises an exception for staff.
- **Disqualification:**
  - needs a reason code (`not_a_fit`, `no_legitimate_cases`, `compliance`, `duplicate`, `business_closed`, `other`) and an explanation of 10–1000 characters;
  - **reopening** returns the opportunity to `assessed`, with an explanation, only while the business is active;
  - a merged business's opportunity is disqualified as `duplicate` automatically;
  - an open opportunity whose only flagged reviews are rated 4 or 5 stars is disqualified as `no_legitimate_cases` automatically (no person, audited `opportunity.auto_disqualified`), and reopened to `assessed` automatically (`opportunity.auto_reopened`) if a review rated 1 to 3 stars later becomes a potential case. A person's disqualification is never reopened automatically.

### 2.13 Leads
- **A lead is a qualified opportunity.** Its owner (an active member) and next action and due date can change only while it is qualified, through `update_lead`, with audit and `opportunity.lead_updated`.
- **Notes** are append-only (1–2000 characters).
- **Contact details on record are not consent.** Leads carry no outreach. Outreach arrives in Phase 4, behind campaign approval and lawful-basis checks.

### 2.14 Scoring models and estimates
- **Versions:** scoring model versions are `draft → active → retired`, one active version per organisation.
  - Only drafts can change. Versions that have been active are kept unchanged.
  - Creating and activating need `scoring.manage` (owner, admin). Activation needs a reason of at least 10 characters.
  - Each organisation starts with a seeded default version.
- **Validation:** the configuration (weights, industry suitability, references, planning economics, priors, shrinkage strength) is validated identically in SQL and Zod (parity-tested).
  - Money is integer cents (planning price) or integer micros (costs).
  - **The planning price is a ranking assumption, never a price or term.**
- **Scoring** (`opportunity.score`) runs after assessment, after each verification, on staff request and after material changes to estimates. Every score is kept with its model and scorer versions. Formulas: `STATISTICAL_MODELS.md` §15.
- **Estimates** are no longer recomputed (the statistics refresh was removed on 2026-12-16): scoring uses the last stored estimates, or the model's priors where there are none.

## 2c. Implemented processes (Phase 4: outreach)

Details in `EMAIL_ENGINE.md` §11 and `COMPLIANCE.md` §2.
- **Contacts** are entered by staff (with their source), fetched from a provider under licence, or found on the business's own website by a website email lookup (owner-enabled; `COMPLIANCE.md` §2). A published address is never consent; an address from a site that says it wants no unsolicited email can never rely on inferred consent from publication.
- **Eligibility** for commercial email is decided by the database immediately before every send: express consent with evidence, or verified inferred consent; never with a suppression, a harvested address, or a provider contact whose licence excludes outreach.
- **Templates** are owner-supplied, versioned and approved; approved versions never change.
- **Campaigns** need an administrator's approval before the first activation and after any material change. One active sequence per business. Any real reply, unsubscribe, hard bounce, complaint, decline, loss of eligibility or of the opportunity's qualification stops the sequence; automatic replies pause it.
- **Inbox:** a person can take over a conversation, which holds automated mail until someone with `inbox.resume_automation` resumes it with a reason. Staff replies answer a message from the contact and take over automatically.

### 2.14a Deal journey

**Pipeline → Deal tracker** (`get_deal_journeys`) and the *Deal journey* card on a business follow one business from outreach to payment: **emailed** (first campaign email sent) → **replied** (first matched reply that is not an automatic reply) → **negotiating** → **agreed** (agreement accepted) → **case submitted** → **removal verified** → **invoiced** → **paid** (every issued invoice paid). Read-only: the stages are derived from the records, never set by hand.

- *Removal verified* is a case outcome (not void): the disputed review was verified as removed by Google's decision or the agreed verification. A review that is merely missing is never counted.
- *Next* shows what waits on us, in this order: an overdue invoice, a verified removal not yet invoiced, an escalated negotiation, a reply needing attention, an agreement unsigned for five days, an agreement with no case submitted after seven days, an expired quote.
- *Outcome* is in progress, paid, closed (declined, or every case unsuccessful) or stopped (bounced or suppressed before any reply).

### 2.14b Website orders

Owner decision of 2026-12-16. Outreach email links to the public website's order page, `/order/<business id>` (`{{order_url}}`), where the business picks which of its Google reviews to have checked. **Pipeline → Orders** manages what arrives; the agreement stays the usual manual step.

- **The page** (`get_order_page`) shows a business only while the owner has turned the order page on (**Administration → Email → Order page**, with the website's address), the business is active and a pricing version is active. It lists up to 100 of the newest 1 to 3 star reviews still stored and still returned by the provider, marks those our assessment flagged (as a possible issue, never a promise) and those already in an order, and shows the active price per removal (AUD 19 today, GST only if registered). Anything else answers "not available".
- **An order** (`submit_review_order`, the only other function open to the public) needs a name, a valid email and the tick confirming the person may act for the business; phone, role and message are optional. It takes 1 to 50 distinct reviews of that business, each rated 1 to 3 stars, stored, returned and not already in an open or accepted order or a case. Limits: 3 open orders per business, 5 per business a day, 100 per organisation an hour. A repeat with the same key returns the same order. The price shown is stored on the order and its reviews keep the assessment and flag of the moment.
- **Test orders:** an order is a test when the business is synthetic, the organisation is not live, or the email is the owner's test inbox. A test order adds no contact and stops only test email sequences.
- **A real order** records the person as a `customer_supplied` contact of the business (a contact the business gave us, never consent by itself) and stops the business's active email sequences as a reply would.
- **Staff** (`orders.manage`: owner, admin, operations, sales) decide each review. **Accept** only a review a person has verified as a potential breach of Google's policies; the database refuses any other. **Decline** with a reason (3 to 500 characters); a genuine complaint is declined however negative. A decision can be undone while the order is open.
- **Closing:** *accept* once every review is decided and at least one accepted (each still verified); *decline* (pending reviews are declined too) or *cancel* (spam, duplicate, withdrawn) with a reason of 10 to 1,000 characters. Then verify the person's authority and send the quote and agreement from the negotiation as for any client.
- Every step is audited and publishes `order.received`, `order.item_decided`, `order.status_changed` or `order.page_changed`. Website orders are recorded as the `webhook` actor `website`, with the sender's address and browser.

## 2d. Implemented processes (Perth data POC)

Details in `DATA_IMPORTS.md`, `PROVIDER_INTERFACE.md` §11, `AUTOMATION_RULES.md` §12 and `COMPLIANCE.md` §6. Place sweeps (§2.19) were added after the first POC slice.

### 2.15 Open-data imports

- **Who:** staff with `businesses.manage`, on the Data Sources page.
- **How:** the file is read and converted in the browser, and only mapped rows are uploaded, in numbered batches of up to 250.
  - A repeated batch number returns the first result and changes nothing, so a retried upload is safe.
  - An import idle for 24 hours is failed by maintenance.
- **OpenStreetMap** rows go through the same matching as discovery (§2.9), so an imported business that is already on record is matched, not duplicated.
  - Unclear matches go to the duplicate review queue.
  - Imported businesses have `source = 'import'` and a `dataset_osm` identifier (`osm:node/…`).
- **ABN Bulk Extract** rows only enrich. An ABN is added when exactly one business has the same postcode and a matching name; otherwise the row is counted as unmatched or ambiguous and nothing changes.
- A test import marks every business it creates as synthetic.

### 2.16 Google place links

- One link per business (`business_place_links`).
  - Requested in bulk with filters: state, industry, postcode range, synthetic or real, and whether to retry businesses with no match or a failed lookup. Up to 500 businesses at a time.
  - Or requested one at a time from the business page.
- **Outcomes:**
  - A clear address match links the business: its place ID becomes a `place_id` identifier.
  - A partial match waits for a person (`uncertain`).
  - Two mismatches, or no candidates, give `no_match`.
  - A place ID already linked to another business is never linked twice; it waits for a person.
- **Decisions:** confirming an uncertain link links it. Rejecting needs a note and removes the identifier. Re-checking starts again from the search.
- **Real and synthetic apart:** test providers link only synthetic businesses, and real providers only real ones.

### 2.17 Live listing

- **Who:** staff with `reviews.read`, on a linked business's page, when they ask for it.
- **What they see:** Google's rating, review count and up to five reviews, with the attribution. Nothing is stored.
- **Policy hints** run the Phase 3 rules on those reviews in the browser, as a prompt for a closer look. They are not assessments and cannot make an opportunity eligible.

### 2.18 Market map

- **Who:** staff with `discovery.manage` start a run (provider, areas, industries, budget, and whether to recount fresh cells); staff with `discovery.read` see the results.
- **What it counts:** each area × industry × rating band is one count. Fresh counts are reused instead of paid for again.
- **One at a time:** a single active run per organisation. It can be cancelled with a reason, and counted cells are kept.
- **What the table shows:** one provider's counts at a time. Real counts are preferred over test counts, which are labelled. "Under 4.0" is the sum of the under-3.0 and 3.0–3.9 bands.

### 2.19 Place sweeps and the low-rated finder

- **Who:** staff with `discovery.manage` start a sweep (search, provider, area, industries, threshold for the finder, budget); staff with `discovery.read` see the results; a live listing needs `reviews.read`.
- **Two searches:** *every place* (place IDs only) and *low-rated places* (rated from 1.0 up to a threshold between 1.0 and 4.9). Places with no rating are never low-rated.
- **What is kept:**
  - Place IDs only, in `known_places`, for as long as needed (Google allows it).
  - For the finder, a flag that the place matched the threshold on a date, only when the licence permits analysis and storage, and deleted at `retain_until` (the licence's retention period).
- **Searches and types:** each industry has built-in searches and Google place types (`DATA_IMPORTS.md` §6), which a provider's request parameters can override. Builders, cleaners and landscapers have no Google type, so a live low-rated search or market map refuses them.
  - Names, ratings and reviews are never stored; a person opens a place to see them live.
- **Licence checks** (fail closed): the provider must be approved and allow storing place IDs; the finder needs `analysis`, `may_store` and a retention period, and a live provider needs its place types per industry before the sweep starts.
- **In the CRM or not:** a place is *In CRM* when a business of the same kind (real or test) has it as its `place_id` identifier. A trigger keeps this in step as links are added and removed. Sweeps never create businesses or contacts.
- **One at a time:** a single active sweep per organisation. It can be cancelled with a reason; what was found is kept.
- **Real and synthetic apart:** test providers' places and flags are marked synthetic and labelled on the page, and a real business is never shown against a synthetic place.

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

### Phase 3 state machines

#### `review_retrieval`

Initial: `queued` · Terminal: `completed`, `failed`, `cancelled`

| From | Allowed next states |
| --- | --- |
| `cancelled` | — (terminal) |
| `completed` | — (terminal) |
| `failed` | — (terminal) |
| `queued` | `running`, `failed`, `cancelled` |
| `running` | `completed`, `failed`, `cancelled` |

#### `review_verification` (column `verification_status` of `review_assessments`)

Initial: `unverified` · Terminal: none

| From | Allowed next states |
| --- | --- |
| `confirmed` | `corrected` |
| `corrected` | — |
| `unverified` | `confirmed`, `corrected` |

#### `scoring_model`

Initial: `draft` · Terminal: `retired`

| From | Allowed next states |
| --- | --- |
| `active` | `retired` |
| `draft` | `active`, `retired` |
| `retired` | — (terminal) |

#### `opportunity`

Initial: `identified` · Terminal: none (outreach states arrive in Phase 4)

| From | Allowed next states |
| --- | --- |
| `assessed` | `qualified`, `disqualified` |
| `disqualified` | `assessed` |
| `identified` | `assessed`, `disqualified` |
| `qualified` | `assessed`, `disqualified` |

#### `business_import`

Initial: `running` · Terminal: `completed`, `failed`, `cancelled`

| From | Allowed next states |
| --- | --- |
| `cancelled` | — (terminal) |
| `completed` | — (terminal) |
| `failed` | — (terminal) |
| `running` | `completed`, `failed`, `cancelled` |

#### `place_link`

Initial: `queued` · Terminal: none

| From | Allowed next states |
| --- | --- |
| `failed` | `queued` |
| `linked` | `rejected`, `queued` |
| `no_match` | `queued` |
| `queued` | `linked`, `uncertain`, `no_match`, `failed` |
| `rejected` | `queued` |
| `uncertain` | `linked`, `rejected`, `queued` |

#### `market_map_run`

Initial: `queued` · Terminal: `completed`, `failed`, `cancelled`

| From | Allowed next states |
| --- | --- |
| `cancelled` | — (terminal) |
| `completed` | — (terminal) |
| `failed` | — (terminal) |
| `queued` | `running`, `completed`, `failed`, `cancelled` |
| `running` | `completed`, `failed`, `cancelled` |

#### `place_sweep_run`

Initial: `queued` · Terminal: `completed`, `failed`, `cancelled`

| From | Allowed next states |
| --- | --- |
| `cancelled` | — (terminal) |
| `completed` | — (terminal) |
| `failed` | — (terminal) |
| `queued` | `running`, `completed`, `failed`, `cancelled` |
| `running` | `completed`, `failed`, `cancelled` |

#### `review_order`

Initial: `received` · Terminal: `accepted`, `declined`, `cancelled`

| From | Allowed next states |
| --- | --- |
| `accepted` | — (terminal) |
| `cancelled` | — (terminal) |
| `declined` | — (terminal) |
| `in_review` | `accepted`, `declined`, `cancelled` |
| `received` | `in_review`, `accepted`, `declined`, `cancelled` |

## 4. Specified processes and draft state machines (later phases)

Each becomes an enforced state machine in the phase shown. Transition lists are drafts for review.

### 4.1 Business discovery job (P2)
**Implemented** in Phase 2: see §2.8 and the `discovery_run` state machine in §3.

### 4.2 Contact eligibility (P4)
**Implemented** in Phase 4 as a computed decision (`private.marketing_eligibility`) rather than a stored state: eligible, needs verification, not eligible, suppressed. The Phase 4 state machines are `sending_identity`, `email_template_version`, `email_campaign`, `campaign_enrolment`, `email_message` and `conversation` (mirrored in `src/lib/state-machines/definitions.ts`).

Original draft:
`unknown → eligible | ineligible | needs_review`; `eligible → suppressed` (unsubscribe, hard bounce, complaint). `suppressed` is terminal for marketing. **Public availability of an address is not consent.** Missing or uncertain consent resolves to `ineligible` (fail closed). Eligibility is re-checked immediately before every commercial message.

### 4.3 Opportunity (P3)
**Implemented** in Phase 3 up to qualification: see §2.12 and the `opportunity` state machine in §3. Phase 4 adds `contacted → engaged`, and Phase 5 adds `won | lost`. Compliance stays a separate gate that no score can override.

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
| customer_agreed | awaiting_authorisation, closed_unsuccessful |
| awaiting_authorisation | awaiting_evidence, closed_unsuccessful |
| awaiting_evidence | under_verification, closed_unsuccessful |
| under_verification | approved_for_reporting, not_eligible, awaiting_evidence, closed_unsuccessful |
| approved_for_reporting | ready_for_submission, closed_unsuccessful |
| ready_for_submission | submitted, closed_unsuccessful |
| submitted | awaiting_google_decision |
| awaiting_google_decision | still_visible, temporarily_unavailable, removal_suspected, rejected |
| temporarily_unavailable | still_visible, removal_suspected, awaiting_google_decision, rejected |
| removal_suspected | removal_verified, still_visible, temporarily_unavailable, rejected |
| still_visible | awaiting_google_decision, rejected, temporarily_unavailable, removal_suspected, closed_unsuccessful |
| rejected | appeal_eligible, closed_unsuccessful |
| appeal_eligible | appeal_submitted, closed_unsuccessful |
| appeal_submitted | appeal_resolved |
| appeal_resolved | removal_verified, closed_unsuccessful |
| removal_verified | closed_successful |

Rules: no state may skip evidence, authorisation or human approval. `removal_suspected` never bills. Only `removal_verified`, backed by official decision evidence or the contractually agreed verification method, creates a chargeable outcome, and at most one per case (unique). If a verified review reappears, an exception is raised and the agreement terms apply.

Implementation (`20261211001600_review_cases.sql`): the closing and rejection transitions not in the specification's list (an agreement ending before reporting, a written rejection received while a check shows the review missing, later checks of a still-visible review) were added; the mandatory steps are enforced by the `review_cases_guard` trigger for every caller, including service code.

### 4.9 Outcome verification (P6)
A status check yields one of: `present`, `unavailable`, `provider_unavailable`, `partial_results`, `request_failed`, `listing_unavailable`, `official_removal_confirmed`, `official_rejection_confirmed`, `unknown`. **Only** `official_removal_confirmed`, or the agreed verification method, can move a case to `removal_verified`. Each check records timestamp, provider, returned status, completeness, verification source, cost and next check time.

### 4.10 Invoice (P7), statuses from specification §20
`draft → issued → sent → partially_paid → paid`; `issued|sent|partially_paid → overdue → partially_paid|paid|disputed|written_off`; `issued|sent|overdue → disputed → sent|cancelled|written_off`; `draft|issued → cancelled`. A successful review case can appear on at most one non-cancelled invoice line (unique).

Implementation (`20261211001700_finance.sql`): also `issued → partially_paid|paid` (payment before the email is sent), `partially_paid → sent|disputed` (a refund of the only payment, or a dispute), `disputed → overdue` (resolved after the due date), and `paid → partially_paid|sent|overdue` (refunds reopen a paid invoice). A sent invoice is cancelled by marking it disputed first. Issued invoices are immutable apart from status fields (trigger).

### 4.11 Payment and reconciliation (P7)
Bank transaction: `imported → matched | unmatched | exception → reconciled`, plus `unmatched|exception → dismissed` for lines that are not customer payments (with a reason), and `exception → reconciled` when a person settles an overpayment refunded or credited outside the system. A proposed payer-and-amount match stays `unmatched` until a person confirms it. Matching is deterministic first (unique payment reference, amount, customer, date, outstanding balance). Multiple candidate invoices send the transaction to the exception queue. **A customer's email claiming payment never marks an invoice paid.** Supported cases: full, partial, over, duplicate, refund and unmatched payments.

### 4.12 Payment reminders (P7)
Configurable schedule (before due, after due, second overdue, human escalation). **Stops** when payment is verified, the invoice is cancelled or disputed, a payment arrangement is recorded, or a human pauses it. Also gated by the `payment_reminders` switch. Only the most advanced reminder that is due is sent; earlier ones are recorded as skipped. Escalation raises an exception for a person; it is not an email.

### 4.13 Partial success billing (P7)
Example from the specification: three eligible cases at A$250, two verified, one pending. Depending on the agreement's billing terms, either invoice A$500 now or wait for the remaining case. Unsuccessful or unverified cases are never billed under a success-only agreement.
