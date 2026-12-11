# Negotiation engine

AI-assisted negotiation, deterministic pricing and customer agreements (specification §13–15).

**Status.** Implemented in Phase 5 (simulation only), migration `20261211001500_commercial.sql`. Code: `src/lib/commercial/pricing.ts` (pricing mirror), `src/lib/ai/negotiation.ts` (schemas, prompts, validator), `src/lib/ai/models.ts` (simulated model and Claude), handlers `ai.classify_inbound` and `negotiation.respond`. See "Implementation notes" at the end for where the build differs from this design.

## 1. Division of responsibility

| Decision | Made by | Never made by |
| --- | --- | --- |
| Prices, discounts, totals, GST | **Pricing engine** (deterministic SQL RPC, mirrored in TypeScript for previews) | The language model |
| Service terms, billing conditions, success criteria | **Approved terms version** (legal review required before production) | The language model, inbound email |
| Payment instructions | **Restricted banking settings** via invoice templates | The language model, inbound email |
| Intent of a reply, wording of a response, which approved option to offer | Language model, **as a proposal** | — |
| Whether a proposal is executed | **Deterministic validator** plus autonomy mode, kill switches and takeover state | The language model |

The model chooses among options the system has computed. It never produces a number that the system then trusts.

## 2. Autonomy modes (§13)

Per organisation, with per-action overrides. Changing the mode needs `ai.configure` (owner or admin) and is audited.

| Mode | Behaviour |
| --- | --- |
| 1. Manual | AI drafts. Staff edit and send. |
| 2. Supervised | AI prepares responses. Actions in the approval list (default: any quote, discount, agreement request, anything with an escalation flag) wait for staff approval. Others may send. |
| 3. Controlled automation | AI responses that pass every validator in §5 send automatically. Anything else falls back to mode 2. |

Mode 3 sends nothing while `ai_replies` or `outbound_email` is paused, the conversation is under manual takeover, or the organisation is in simulation (in simulation, "sending" goes to the simulated provider).

## 3. Context given to the model

- Conversation history: inbound messages are wrapped as **untrusted data**.
- Business profile and human-verified review assessments (never unverified AI assessments presented as fact).
- **Approved service facts**: a versioned knowledge base of the process, timelines, the success-fee basis, what the service will not do (suppress genuine reviews, guarantee removal).
- **The offer ladder**: a list of priced options computed by the pricing engine for this deal (for example `opt_std`: standard unit price; `opt_vol3`: 3+ cases volume tier; `opt_disc_5`: 5% discount, which is within the automatic limit). Each option has an id, unit price in cents, total and conditions. The model sees the options it may offer. The **minimum acceptable price is enforced by the validator**, not disclosed to the model or the customer.
- Previous offers and their status, plus the customer's stated objections.

## 4. Model call

- Model `claude-opus-5-5` with adaptive thinking and an explicit effort level (its default is `medium`). Structured outputs (`output_config.format` with a JSON Schema generated from the Zod schema below) make the response parse. Forced `tool_choice` is not used, because that model rejects it.
- Refusals: the response's `stop_reason` is checked before content is read. Server-side fallbacks are enabled (`fallbacks: "default"`, beta `server-side-fallback-2026-07-01`). A remaining `refusal` becomes a human task, never a retry loop.
- Prompt caching for the stable prefix (system prompt, service facts). Conversation-specific content comes after the cache breakpoint.
- Called from a job handler (`controlKeys: ["all_automation", "ai_replies"]`, `dependencyKey: "ai:anthropic"`) with a timeout below the job lease. 429 and 529 map to `RetryableError` honouring `retry-after`. Token usage is recorded as `ai_input_tokens` and `ai_output_tokens` cost events.
- The API key is server-only (`ANTHROPIC_API_KEY`). No AI call is made from the browser.

### Structured output (validated with Zod before use)

```ts
const negotiationProposal = z.strictObject({
  reply_intent: z.enum([
    "answer_question", "explain_process", "provide_assessment", "send_quote",
    "respond_to_objection", "offer_discount", "request_agreement",
    "request_authorisation", "request_evidence", "decline_request", "escalate",
  ]),
  confidence: z.number().min(0).max(1),        // self-reported; see §7
  recommended_response: z.string().max(6000),  // plain text; rendered into an approved template block
  proposed_next_status: z.enum([...negotiationStatuses]),
  proposed_option_id: z.string().nullable(),   // must be one of the offered ladder ids
  applied_pricing_rule: z.string().nullable(), // must equal that option's pricing_rule_version_id
  approval_required: z.boolean(),
  escalation_reason: z.enum([
    "unusual_contract_request", "threat_or_complaint", "legal_issue",
    "suppress_genuine_review", "unsupported_factual_claim", "discount_outside_limits",
    "ambiguous_agreement", "unverified_authority", "other",
  ]).nullable(),
  cited_fact_ids: z.array(z.string()),         // service facts relied on
});
```

`proposed_price` is not a model field. The validator derives it from `proposed_option_id`.

## 5. Validation before execution

All checks are deterministic code. Any failure blocks the action and creates a human task with the reason.

1. **Schema**: strict parse, and `stop_reason` is neither `refusal` nor `max_tokens`.
2. **Option and price**: `proposed_option_id` is in the current ladder, the ladder has not expired, and `applied_pricing_rule` matches. Every money amount or percentage appearing in `recommended_response` is extracted (regex over currency and percent forms) and must equal an amount of the chosen option, formatted by the system. Any other number → block.
3. **Floor and limits**: the option's unit price ≥ minimum unit price, the discount ≤ maximum automatic discount, the total ≥ minimum order value, and the contribution margin ≥ the configured minimum (`FINANCIAL_LOGIC.md` §2). Anything outside these is an escalation (`discount_outside_limits`) for staff with `pricing.approve_special`.
4. **Claims**: no guarantee of removal ("guarantee", "will be removed", "100%" and variants), no statement that a review is fake, illegal or removable unless a human-verified assessment supports it (`cited_fact_ids` must include it), no deceptive urgency ("today only", invented deadlines), no contradiction of locked claims (`EMAIL_ENGINE.md` §2.4).
5. **Payment and terms**: the response may not contain bank details, BSB or account-number patterns, payment instructions, or modified terms. Those are sent only through approved invoice and agreement templates.
6. **Escalation triggers** (§13): a non-null `escalation_reason`, or a deterministic detector hit (threat and complaint terms, legal terms, requests to remove genuine reviews, authority doubts), forces a human.
7. **Autonomy and switches**: the mode permits this intent unattended, the conversation is not under takeover, and `ai_replies`, `outbound_email` and `all_automation` are running.
8. **Compliance**: the recipient is still eligible (`EMAIL_ENGINE.md` §3) and not suppressed.

## 6. Negotiation states

`not_started → active → quote_sent → (counter_offer ⇄ quote_sent) → accepted | declined | expired | escalated` (see `BUSINESS_RULES.md` §4.6). Starting a negotiation stops marketing sequences for the business. Events: `negotiation.started`, `quote.generated`, `quote.accepted`.

## 7. Confidence

The model's `confidence` is **self-reported and not calibrated**. It is used only to route work to humans (below a threshold → supervised path), never as a probability in analytics, forecasts or pricing. Calibrated probabilities come from `STATISTICAL_MODELS.md`.

## 8. Pricing engine (§14)

### 8.1 Pricing rule versions

`pricing_rules` → `pricing_rule_versions` (immutable once active). A version holds, all in **integer cents** or basis points:

| Setting | Field |
| --- | --- |
| Standard unit price (per qualifying successful review) | `standard_unit_price_cents` |
| Minimum unit price | `minimum_unit_price_cents` |
| Maximum automatic discount | `max_auto_discount_bps` (500 = 5%) |
| Minimum contribution margin | `min_contribution_margin_bps` |
| Minimum total order value | `minimum_order_cents` |
| Quote validity | `quote_validity_days` |
| Payment terms | `payment_terms_days` |
| Industry-specific prices | `industry_overrides` (category → unit price cents) |
| Volume discounts | `volume_tiers` ([{min_qty, discount_bps}]) |
| Fixed-price packages | `packages` ([{key, qty, price_cents}]) |
| GST | `gst_registered`, `gst_rate_bps` (1000 = 10%), `price_basis` (`ex_gst`) |

Changing settings creates a new version. **Accepted quotes and agreements keep the version and prices they were made with.**

### 8.2 Computing an option

For quantity `q` and industry `c`:

```
base        = industry_overrides[c] ?? standard_unit_price_cents
discount    = max{ tier.discount_bps : tier.min_qty ≤ q }            (0 if none)
discount    = min(discount, max_auto_discount_bps)                     (automatic path)
unit        = base − round_half_up(base × discount / 10000)
unit        = max(unit, minimum_unit_price_cents)                      (never below the floor automatically)
subtotal    = unit × q                                                 (ex GST, cents)
total check: subtotal ≥ minimum_order_cents, else the option is not offered (or a package is offered)
gst         = gst_registered ? round_half_up(subtotal × gst_rate_bps / 10000) : 0
```

Packages are priced at their fixed `price_cents` for exactly their quantity. Margin check: see `FINANCIAL_LOGIC.md` §2.3. A custom quotation or special price below the automatic floor needs `pricing.approve_special` (owner or admin), a reason, and audit. The AI can only request it.

Integer arithmetic only. `round_half_up` on non-negative integers is `(n × d + 5000) / 10000` with integer division.

### 8.3 Quotes

A quote references `pricing_rule_version_id`, the option, the case references and amounts, and has `valid_until = issued_at + quote_validity_days`. It is immutable once sent. A revised offer is a new quote. Expired quotes cannot be accepted.

### 8.4 What negotiation must not do (§14)

No deceptive urgency, fabricated review claims or misleading promises. These are enforced by validator check 4 and covered by tests.

## 9. Customer agreements (§15)

### 9.1 Content

Before any service delivery an agreement records: customer identity (legal name, ABN where available), the representative and their **authority to act**, selected locations, individual review references, agreed scope, agreed unit price, estimated total, billing conditions (including partial-success terms, `FINANCIAL_LOGIC.md` §3), success verification criteria, payment deadline or terms, terms version, explicit acceptance, and authorisation to act.

### 9.2 Acceptance

- Acceptance happens through a **secure agreement link**: a single-use random token (stored only as a hash), expiring, bound to the agreement version's content hash. The customer reviews the full terms, confirms authority, types their name and accepts. We record timestamp, IP and user agent.
- **Vague positive replies ("sounds good", "go ahead") are not agreements.** A `ready_to_proceed` classification sends the agreement link. It never marks anything accepted.
- On acceptance, an **immutable snapshot** (JSON plus SHA-256 hash) of everything in §9.1 is stored. Later changes need a new agreement version and a new acceptance.
- Authority: where authority is unverified (for example the email domain does not match the business, or the ABN entity differs), the agreement is held as `authorisation.pending` and escalated. Events: `agreement.confirmed`, `authorisation.verified`.
- Terms versions are drafted with placeholders and **must be reviewed by qualified legal professionals before production** (`COMPLIANCE.md`).

States: `draft → sent → accepted → active → completed | terminated`; `sent → expired | declined` (`BUSINESS_RULES.md` §4.7).

## 10. Tests (Phase 5)

Pricing calculations (tiers, caps, floors, packages, GST rounding, minimum order), version immutability (settings change does not alter accepted prices), validator rejection cases (invented amounts, out-of-ladder options, guarantee language, bank details, deceptive urgency, escalation triggers), an adversarial corpus of prompt-injection emails run against **recorded** model outputs (no live API calls in CI), autonomy mode gating, takeover blocking, acceptance-link token handling, and snapshot immutability.

## Implementation notes (Phase 5)

- **Flow.** `email.replied` → `ai.classify_inbound` (rules category, or the model when the rules said unknown) → on a commercial reply from a qualified, compliance-eligible lead, `private.start_negotiation` (sequences stop) and `negotiation.reply_requested` → `negotiation.respond` → `negotiation_respond_record`, which decides blocked, escalated, draft, pending approval or sent.
- **What the model sees** is built by `negotiation_respond_begin`: business summary, human-confirmed cases, the price ladder (never the floor), active service facts, earlier quotes and the last 20 messages. Customer text is passed as untrusted data inside a JSON field.
- **Model choice.** `AI_PROVIDER=anthropic` plus `ANTHROPIC_API_KEY` uses `claude-opus-5-5` with structured outputs (`output_config.format`), an explicit effort from the AI settings, and the server-side refusal fallback. Otherwise a deterministic simulated model drafts replies marked `[Synthetic reply]`.
- **Autonomy.** Manual: every reply is a draft. Supervised: only the unattended intents send without approval. Controlled: replies at or above the confidence threshold send. In every mode a proposal is held when validation failed, an escalation was raised, the model asked for approval, the conversation is taken over, the address is suppressed, or `all_automation`, `ai_replies` or `outbound_email` is paused.
- **Staff edits** of a draft pass the same text rules (`textFailures`) before the database accepts them; the option is re-checked against today's prices on approval.
- **Quotes** are created only by the database from a ladder option (or a special price with `pricing.approve_special` and a reason); the quote block with amounts, GST and validity is appended by the system, so the model's text never carries the authoritative numbers.
- **Agreements** follow §15: content fixed at send time, single-use link, typed name and two confirmations, immutable acceptance snapshot with hash, authority verified automatically only on a matching email domain, otherwise by a person.
