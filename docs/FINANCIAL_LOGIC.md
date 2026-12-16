# Financial logic

How money is represented, priced, billed, collected, reconciled and budgeted (specification §14, §19–22, §27, §32).

> **2026-12-16:** quotes, agreements, review cases and their outcomes were removed. An invoice is now made per order, one line per review Google removed, at the order's flat price (`ORDER_FLOW.md`). Sections below that describe quotes, agreements, case outcomes, receivables, expenses or profitability are kept as reference only.

**Status.**

| Part | Status |
| --- | --- |
| §1 money representation for operational costs, §7.1 cost ledger | **Implemented and tested** (Phase 1: `cost_events`, `public.record_cost_event`) |
| §7.2 budgets: data-provider daily and monthly limits, discovery run budgets, provider call costing | **Implemented and tested** (Phase 2) |
| §7.2 budgets for industries, geographic segments, opportunities and organisation-wide windows; reconciliation against provider bills | Specified, not implemented |
| §2–§3 pricing, GST, chargeable outcomes | **Implemented** (Phase 5 pricing, Phase 6 outcomes) |
| §4 invoices, §5 payments and reconciliation, §6 banking details, §8 receivables | **Implemented** (Phase 7, `20261211001700_finance.sql`; see "Phase 7 implementation notes" below) |

The tax and accounting statements below summarise our understanding for design purposes. **They must be confirmed by a registered tax agent or accountant before production.**

## 1. Representing money

| Kind | Type | Unit | Why |
| --- | --- | --- | --- |
| Customer money (prices, quotes, invoices, payments, refunds) | `bigint` | **Cents** (AUD) | Exact, matches bank transaction precision |
| Operational costs (API calls, tokens, email fees) | `bigint` | **Micro-dollars** (1 AUD = 1,000,000) | Per-token and per-request costs are fractions of a cent |
| Rates (GST, discounts, margins) | `integer` | **Basis points** (1000 = 10%) | No floating-point percentages |
| FX rates | `numeric(18, 8)` | AUD per unit of source currency | Stored next to the original amount |

Rules:

- **No floating point for money** anywhere: not in SQL (no `real`/`double precision`), and not in TypeScript (amounts are integers, checked with `Number.isSafeInteger`; aggregates are computed in SQL).
- PostgREST returns `bigint` as a JSON number. Values above 2⁵³ would lose precision, which is far beyond any plausible single amount (about A$90 trillion in cents), but aggregates over large tables are returned as text and parsed with `BigInt` where needed.
- Display formatting (`A$1,234.50`) happens only at the edge (UI, templates), using `Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" })` on `cents / 100` for display only, never fed back into calculations.
- Customer money is AUD only. Multi-currency invoicing is out of scope.

## 2. Pricing, GST and rounding

### 2.1 GST

- `gst_registered` (boolean) and `gst_rate_bps` (default 1000) live in the pricing rule version and are copied into each agreement snapshot.
- Agreed unit prices are stored **excluding GST** (`price_basis = ex_gst`). Quotes and agreements show the unit price ex GST, the GST amount and the **GST-inclusive total** prominently. Legal review should confirm presentation under the Australian Consumer Law single-price rules.
- GST is calculated **once per invoice** on the subtotal: `gst_cents = round_half_up(subtotal_cents × gst_rate_bps / 10000)`. Our understanding is that rounding GST to the nearest cent at invoice level is acceptable to the ATO. To be confirmed by the accountant.
- Not registered → `gst_cents = 0`, and the document is an "Invoice", not a "Tax invoice".

### 2.2 Rounding

`round_half_up(n × d / 10000)` for non-negative integers is `(n × d + 5000) div 10000`. SQL uses the same integer expression (not `round()` on floats), so TypeScript previews and SQL results are identical. This is parity-tested.

### 2.3 Margin floor

The minimum contribution margin (`min_contribution_margin_bps`, `m`) protects against quoting below cost. Because unsuccessful cases cost money but are not billed, the cost that must be recovered per **billable** case is:

```
expected variable cost per billable case  c_b = expected variable cost per case / P(success | case)
margin floor price                        p_min_margin = ⌈ c_b / (1 − m/10000) ⌉
effective floor                           max(minimum_unit_price_cents, p_min_margin)
```

`P(success | case)` and costs come from `STATISTICAL_MODELS.md` §6 (posterior mean by default; an administrator can choose the conservative lower credible bound). While evidence is thin, the configured `minimum_unit_price_cents` governs, and the margin check is advisory and shown to staff.

Pricing is one flat price per removed review from the active pricing version (see `ORDER_FLOW.md`); the quote engine was removed on 2026-12-16.

## 3. Success-fee billing

### 3.1 Chargeable outcomes

A **chargeable outcome** is created only when a review case reaches `removal_verified` **and** the verification evidence satisfies the agreement's success criteria (official decision evidence or the contractually agreed reliable method). It is never created for `removal_suspected`, `temporarily_unavailable`, or a review that is missing from provider results.

- `chargeable_outcomes`: `case_id` **unique**, so one chargeable outcome per case regardless of event redelivery. `agreement_snapshot_id`, `unit_price_cents` (copied from the snapshot, never from current settings), `verified_at`, `evidence_id`.
- Created in the same transaction as the case transition, with event `case.removal_verified` (idempotency key `case:<id>:removal_verified`).
- If a verified review reappears, an exception is raised and the agreement's reappearance terms decide whether a credit note is issued. This is a human decision, never automatic.

### 3.2 Partial success

The agreement snapshot records `billing_terms`:

| Term | Behaviour |
| --- | --- |
| `per_success` | Invoice each chargeable outcome as it is verified (optionally batched daily) |
| `on_completion` | Wait until every case in the agreement is final, then invoice all chargeable outcomes |
| `periodic` | Invoice chargeable outcomes accumulated at each cutoff (weekly or monthly) |

Worked example (specification §19): three eligible cases at A$250.00 ex GST (25,000 cents each). Two are verified, one is unresolved.

- `per_success` or `periodic`: invoice 2 × 25,000 = 50,000 cents subtotal, GST 5,000, **total 55,000 cents (A$550.00)**. The third case is invoiced only if it is later verified.
- `on_completion`: nothing is invoiced until the third case is final. If it closes unsuccessful, invoice the same 55,000 cents.

**Under a success-only agreement, unsuccessful or unverified cases are never billed.**

## 4. Invoices

### 4.1 Contents

Invoice number, date, customer legal name and address (and ABN where available), service description, one line per successful review case (case reference, quantity 1, agreed unit price), subtotal, GST, total, due date, unique payment reference, and bank transfer instructions from the bank details snapshot (§6). The document is titled "Tax invoice" when GST-registered and includes our ABN. Our understanding of ATO requirements is that tax invoices of A$1,000 or more must also show the buyer's identity or ABN, so we always include it. To be confirmed by the accountant.

### 4.2 Calculation

```
line_amount_cents = quantity × unit_price_cents
subtotal_cents    = Σ line_amount_cents
gst_cents         = gst_registered ? round_half_up(subtotal_cents × gst_rate_bps / 10000) : 0
total_cents       = subtotal_cents + gst_cents
due_date          = issue_date + payment_terms_days        (from the agreement snapshot)
```

Amounts are stored, not recomputed later, and a check constraint enforces `total_cents = subtotal_cents + gst_cents`.

### 4.3 Numbering and references

- **Invoice numbers:** per-organisation sequential (`INV-000123`), allocated from a counter row locked `for update` within the issuing transaction, so numbers have no gaps from rolled-back transactions.
- **Payment references:** unique per invoice, at most 18 characters so they fit the bank reference field: a prefix, the invoice sequence number and a check digit (ISO 7064 mod 97-10). The check digit lets reconciliation reject mistyped references instead of matching them to the wrong invoice.

### 4.4 Preventing duplicate billing

- A chargeable outcome can appear on at most one **non-cancelled** invoice line, enforced by a partial unique index `unique (chargeable_outcome_id) where not cancelled`.
- Invoice creation is a job keyed by `invoice:<agreement_id>:<batch_key>`, so redelivered events do not create a second invoice.
- Cancelling an invoice releases its outcomes for re-invoicing. This needs `invoices.cancel`, a reason and an audit entry.

### 4.5 Status

`draft → issued → sent → partially_paid → paid`, with `overdue`, `disputed`, `cancelled` and `written_off` per `BUSINESS_RULES.md` §4.10. `overdue` is set by the hourly billing job (`riq-billing-hourly`) when `due_date < today` (organisation time zone, default `Australia/Sydney`) and the balance is positive. Writing off needs `invoices.write_off` (owner or admin), a reason and an audit entry.

Invoices are sent through approved templates (`EMAIL_ENGINE.md`). PDFs are generated server-side, on demand, from the stored invoice record and its frozen bank snapshot (`/invoices/<id>/pdf`, signed-in staff with `invoices.read` only, `cache-control: private, no-store`). They are not stored: the stored record is the source of truth, and the same record always renders the same document. The logo sits at the top left, drawn as vector paths from `src/lib/brand/logo.ts` (`src/lib/brand/pdf.ts`), so the PDF needs no image files. Storing issued PDFs in a private bucket is a later option if the accountant requires the exact file sent.

## 5. Payments and reconciliation

### 5.1 Evidence

**An invoice is never marked paid because a customer says so.** Payment status changes only from verified transaction evidence:

| Source | Trust |
| --- | --- |
| Approved bank data API or accounting integration | Verified |
| Imported bank statement (CSV or file) uploaded by staff with `payments.import` | Verified (the file is retained as evidence) |
| Manual payment confirmation | Only by staff with `payments.confirm`, with a reference to the evidence (for example a statement line) attached; audited |
| Customer email ("we've paid") | **Never.** Creates a task to check the bank feed |

### 5.2 Model

- `bank_transactions`: account, date, amount (cents, signed), description, reference, the bank's transaction id. Unique key: the bank id, or a hash of (account, date, amount, description, statement line index) for CSV imports, so re-importing a statement does not duplicate transactions.
- `payment_allocations`: `(transaction_id, invoice_id, amount_cents)`. An invoice's paid amount is the sum of its allocations. `outstanding = total − paid`.

### 5.3 Matching (deterministic first)

1. **Reference match.** Normalise (upper case, strip spaces and punctuation), validate the check digit, find the invoice.
   - Amount = outstanding → allocate in full and mark paid.
   - Amount < outstanding → allocate it and mark partially paid.
   - Amount > outstanding → allocate the outstanding amount. The excess is an **overpayment** exception (refund or credit is a human decision).
2. **No valid reference.** If exactly one open invoice for a customer whose legal name or known payer alias matches the transaction has outstanding equal to the amount, and the date is after issue, the match is **proposed** for staff confirmation. It is not automatic unless an administrator enables it.
3. **Several candidate invoices** → exception queue. Never guessed.
4. **No candidate** → `unmatched`, shown in the reconciliation view.

Other cases:

- **Duplicate payments:** a second transaction for an already-paid invoice becomes an overpayment exception.
- **Refunds:** a negative transaction is linked to the original allocation. It reduces the paid amount and may return the invoice to `partially_paid`.
- Every match and allocation emits `payment.received` and `payment.reconciled` with idempotency keys derived from the transaction id, so redelivery does not double-count.

### 5.4 Reminders

Reminder schedules (before due, after due, second overdue, escalation) are configured per organisation. They stop when payment is verified, the invoice is cancelled or disputed, a payment arrangement is recorded, or a human pauses them. They are also gated by the `payment_reminders` and `outbound_email` switches (`BUSINESS_RULES.md` §4.12).

## 6. Banking details

The company bank details (bank name, account holder name, BSB, account number, payment instructions, ABN and business details, default payment terms) are the highest-risk data in the system, because changing them redirects customer money.

- **Restricted interface:** Banking Settings is visible only to owners and admins (`banking.manage`).
- **Strong authentication:** changes require an MFA session (`aal2`), checked in the RPC through `auth.jwt()->>'aal'`.
- **Maker–checker:** a change is a *proposal*. A **different** owner or admin must approve it, also with `aal2`. Proposer and approver cannot be the same person (enforced in SQL).
- **Cooling-off and notification:** an approved change takes effect after a configurable delay (`billing.bank_change_delay_hours`, default 24 hours), activated by the hourly billing job. Any owner or admin can cancel it during the delay. Each step publishes `banking.details_changed` and appears in the activity feed; email notification of owners and admins is not built yet.
- **Audit:** every proposal, approval, rejection, cancellation and activation is in `audit_logs` (old and new values masked except the last 3 digits).
- **No AI or inbound path:** no AI tool, template variable or inbound email can create a proposal. Emails asking to change payment details are treated as security threats (`EMAIL_ENGINE.md` §6.2).
- **Snapshots:** each invoice stores the bank details it was issued with, so a later change does not alter issued invoices. Reissuing with new details is an explicit, audited action.
- **Format validation only:** the BSB must be 6 digits and the account number digits only. The system does not verify the account with the bank.

### Phase 7 implementation notes

- **Invoice creation:** `case.removal_verified` → job `invoice.create_for_outcomes` adds the outcome to the agreement's open draft (or a new one); the `on_completion` billing term waits until every case is closed. Staff can also create an invoice from the agreement page. Auto-issue (`billing.auto_issue`, hourly) skips drafts holding an outcome whose review reappeared; a person decides those.
- **Issuing** allocates the number and payment reference, sets the dates, freezes the active bank details onto the invoice, and queues the payment request as a reply in the client's negotiation conversation, rendered from the latest approved `payment_request` template. If there is no conversation, sending identity or approved template, the invoice stays `issued` and an exception (`billing.invoice_not_sent`) is raised. The invoice becomes `sent` only when the email is actually sent; a blocked, bounced or failed email raises an exception.
- **Statements:** CSV import (≤ 2,000 rows, ≤ 900 KB) is parsed on the server, fingerprinted (SHA-256) and de-duplicated by the bank's transaction id or a hash of the line. Each new credit publishes `payment.received`; reconciliation runs in the `payments.reconcile` job, 200 transactions per run.
- **Manual payments** need `payments.confirm` and a statement-line reference; the database rejects an email as evidence.
- **Reminders:** `billing.reminder_schedule` (`before_due_days`, `overdue_days`, `escalate_after_days`). Only the most advanced reminder that is due is sent; earlier ones are marked skipped, so a late-imported invoice does not receive a burst of reminders. Escalation raises an exception for a person instead of emailing.
- **Completion:** a paid invoice closes its cases (`removal_verified → closed_successful`); an agreement whose cases are all closed and invoices all settled becomes `completed` and publishes `transaction.closed`.
- **Not built yet:** email notification of bank detail changes, credit notes (cancel and reissue instead), bank data API or accounting integrations.

## 7. Operational costs and budgets

### 7.1 Cost ledger (implemented)

`public.cost_events`, written only through `public.record_cost_event` (worker and service role):

| Field | Rule |
| --- | --- |
| `amount_micros` | AUD micro-dollars, ≥ 0 |
| `original_currency`, `original_amount_micros`, `fx_rate_to_aud` | For AUD the rate must be 1 and the amounts equal (check constraint) |
| Conversion | `amount_micros = round(original_amount_micros × fx_rate_to_aud)`, with the rate rounded to 8 dp before storage so the check constraint holds exactly |
| `category_key` | One of 14 categories (§32): discovery, business details, contact data, review retrieval and review monitoring APIs; AI input and output tokens; outbound email; storage; database processing; human assessment; human reporting; customer support; payment processing |
| `idempotency_key` | Unique per organisation. Re-recording the same key is a no-op, so job retries do not double-count |
| `is_estimate` | Estimated at call time; trued up later by an adjusting entry referencing the provider's bill |
| `is_synthetic` | Simulation costs, excluded from real reporting |
| Links | `job_id`, `workflow_execution_id`, `entity_type` and `entity_id`, `correlation_id`, `provider_key`, for attribution |

Each recorded cost is also added to the job's `background_jobs.cost_micros`. Tested in `tests/db/job-engine.test.ts`: idempotency under duplicate delivery, FX conversion and rounding, rejection of a non-positive rate, and accumulation onto the job.

### 7.2 Budgets

Budgets per day, month, campaign, data provider, industry, geographic segment and individual opportunity (§32):

```
allowed if  spent(window, scope) + reserved(window, scope) + estimate ≤ limit(scope)
```

- A **reservation** is written before the spend and released or converted when the actual cost is recorded, so concurrent workers cannot overshoot together.
- On breach: defer the work to the next window or pause the campaign, and raise an exception.
- **Limits are never increased automatically.** Increases are administrator actions with audit.
- Real providers have no unlimited setting (`PROVIDER_INTERFACE.md` §4).

#### Implemented in Phase 2

**Provider call costing** (`provider_call_begin` / `provider_call_finish`):

| Step | Rule |
| --- | --- |
| Estimate | `round(cost_micros_per_request × fx_rate_to_aud)`, from the capability's configured price in the provider's currency |
| Reservation | Opening a call inserts a `pending` `provider_requests` row carrying the estimate, and adds the estimate to `provider_usage_daily.cost_micros` for the day. The provider's configuration row is locked while deciding, so two workers cannot both pass a limit with one slot left |
| Charged outcomes | `ok`, `not_found`, `invalid_response` (the provider answered), and `timeout` and `abandoned` (it may have answered). Timeouts and abandoned calls are recorded with `is_estimate = true` |
| Not charged | `rate_limited`, `error`, `auth_failed`; `not_sent` also gives back the day's request count |
| Settlement | The day's usage is adjusted by `actual − estimate`; a charged call writes one `cost_events` row (idempotency key `provider_request:<id>`, original currency and amount, FX rate, category from the capability: discovery or business details API) |
| Calendar | Days and months are in the organisation's time zone (default `Australia/Sydney`) |

**Provider limits** (checked in this order before every call, after approval and licence checks):

| Limit | On breach |
| --- | --- |
| Requests per minute, per day, concurrency | Defer until the window frees up |
| Daily spend `daily_limit_micros` | Defer to the next day; `provider.budget_exhausted` warning (one per provider per day) |
| Monthly spend `monthly_limit_micros` | Defer to the next month; `provider.budget_exhausted` warning (one per provider per month) |

**Discovery run budget** (`discovery_begin_page`):

```
committed = Σ cost of finished requests + Σ estimate of pending requests   (this run)
page allowed if  committed + estimate(next page) ≤ run budget
```

- The budget is copied from the campaign (`run_budget_micros`, 1 micro to AUD 1,000,000) when the run starts.
- On breach the run **pauses** with `budget_exhausted` (`discovery.run_paused`, `discovery.budget_exhausted` warning). It is never raised automatically.
- Staff with `discovery.manage` resume it and may add budget (0 to AUD 1,000,000, audited); it continues from its checkpoint.
- The campaign form shows the ceiling before saving: segments × max pages = maximum search requests, × price = maximum cost, with spending stopped at the run budget.

**Not yet:** organisation-wide daily and monthly windows, per-industry and per-segment budgets, opportunity budgets (Phase 3 onward), and the true-up of estimates against a provider's invoice.

#### Implemented in Phase 3

- **Review retrievals** go through the same gate, with the intended use `analysis`. Each charged page writes a `cost_events` row like any provider call. A retrieval stores its cost: the sum of its provider requests (`review_retrievals.cost_micros`). Provider day and month limits defer pages; there is no separate retrieval budget yet.
- **Expected value of an opportunity** (`STATISTICAL_MODELS.md` §15.4) is a planning figure, kept in integer micros:
  - The planning price per case is stored in the scoring model version in **cents** (customer money). It is converted once, as `× 10,000`, into micros for the expected-value arithmetic.
  - Every expected cost is in micros and rounded to whole micros per term.
  - The database refuses a score whose contribution is not exactly revenue minus costs.
- **Acquisition costs to date:** an opportunity's expected acquisition cost includes the actual provider costs already recorded for that business (`provider_requests.cost_micros`).
- **The planning price is not a price.** It ranks opportunities and is never shown to a customer, quoted or used for an invoice. Prices are set in Phase 5 by versioned pricing rules (`NEGOTIATION_ENGINE.md`), never by scoring or AI.

## 8. Receivables

Accounts receivable = Σ outstanding on issued, unpaid, non-cancelled invoices. Ageing buckets by days past due: current, 1–30, 31–60, 61–90 and over 90. Disputed invoices are shown separately. Reports separate **invoiced revenue (ex GST)**, **collected cash** and **receivables**, and GST is shown as a liability, never as revenue. Revenue recognition policy is for the accountant to set. The system records the dates (verification, invoice, payment) needed for whichever policy is chosen.

## 9. Tests

Implemented: cost ledger idempotency, FX conversion and rounding, positive-rate validation and per-job accumulation (`tests/db/job-engine.test.ts`). Phase 2: provider daily and monthly spend limits defer calls and raise one exception per window, charged versus uncharged outcomes, idempotent settlement, run budget pause and resume with added budget (`tests/db/discovery.test.ts`); dollars-to-micros parsing (`tests/unit/discovery.test.ts`). Phase 3: dollars-to-cents parsing and formatting (`tests/unit/intelligence-ui-logic.test.ts`), a hand-computed expected value in integer micros (`tests/unit/opportunity-scoring.test.ts`), the database's exact revenue-minus-costs check, and review retrieval cost (25,000 micros per mock page) (`tests/db/opportunities.test.ts`, `review-intelligence.test.ts`).

Phase 5 and 7: pricing parity (TypeScript and SQL), GST rounding at boundaries (for example subtotals ending in 5 after scaling), invoice totals constraint, partial-success billing under each billing term, duplicate-billing prevention under redelivered events, invoice numbering under concurrency, payment-reference check digit, every reconciliation case in §5.3, refund reversal, reminder stop conditions, and maker–checker enforcement for bank details (same-person approval rejected, `aal1` rejected).
