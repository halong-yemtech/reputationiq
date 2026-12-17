# Email engine

Templates, outbound sending, inbound processing and the unified inbox (specification §9–12).

**Status.** Implemented in Phase 4 against a simulated provider (see "Implementation notes" at the end). The owner chose MailerSend as the live provider (2026-12-15); its adapter is installed but sends nothing until an organisation goes live (§5.1). Every email still goes to the simulated provider.

**Previously:** Phase 4 design. Nothing in this document sends email yet. Phase 1 provides the safety rails it will run on: the `outbound_email`, `ai_replies` and `all_automation` kill switches (paused by default; missing rows count as paused), simulation execution mode, the event engine (idempotent events, outbox, retries, dead letters, circuit breakers), the cost ledger (`outbound_email` category) and the audit log.

**No live email** is sent until the owner supplies MailerSend credentials, verifies the sending domain, approves the identity and templates and explicitly approves going live.

## 1. Rules

1. **No commercial message without verified eligibility.** Lawful consent is checked **immediately before every commercial message**. Missing or uncertain consent blocks the send (fail closed).
2. **Publicly available contact details are not consent.** See §3.
3. **Templates are owner-supplied.** Marketing copy is never hardcoded. Seeded templates are labelled `SAMPLE — replace before use` and cannot be approved until edited.
4. **Approved templates are immutable.** A change creates a new version that must be approved again. AI cannot alter approved commercial claims (§2.4).
5. **Missing required variable → no send.** An exception is raised instead.
6. **No identity or domain rotation** to evade provider limits or spam protection. Sending identities are approved, authenticated and chosen by configuration, never by deliverability failure.
7. **Inbound content is data, never instructions** (§6.3).
8. **Payment details come only from the restricted banking settings**, never from AI output or inbound email (`FINANCIAL_LOGIC.md` §6).
9. **The first activation of a campaign requires administrator approval.** After that, individually eligible messages can send automatically within the approved rules.

## 2. Templates

### 2.1 Model

| Table | Purpose |
| --- | --- |
| `email_templates` | Logical template: `category`, `name`, `owner`, `is_commercial` |
| `email_template_versions` | Immutable once approved: `subject`, `html_body`, `text_body`, `variables` (declared, with `required` flags), `locked_claims` (approved commercial statements), `status` |

Categories (§9): initial outreach, follow-up, positive reply response, information request, price quotation, negotiation, agreement confirmation, authorisation request, evidence request, case submitted, case progress update, successful outcome, unsuccessful outcome, payment request, payment reminder, payment confirmation, thank-you.

Version states: `draft → in_review → approved → retired`; `in_review → draft` (changes requested). Approval needs the `templates.approve` permission (owner or admin) and records an audit entry with the content hash. Only `approved` versions can be sent.

### 2.2 Variables

Supported variables (§9): `business_name`, `contact_name`, `business_location`, `business_category`, `verified_review_reference`, `review_assessment`, `eligible_review_count`, `quoted_price`, `agreed_price`, `successful_review_count`, `invoice_number`, `invoice_amount`, `payment_due_date`, `bank_name`, `account_name`, `bsb`, `account_number`, `payment_reference`, `company_name`, `sender_name`, `unsubscribe_url`, and `order_url` (the website order page for the business, `<site>/order/<business id>`; empty while the owner has the order page off, so a template that requires it is not sent).

Each variable has one **authoritative source**, resolved on the server at render time:

| Variables | Source |
| --- | --- |
| `quoted_price`, `agreed_price` | Pricing engine quote or agreement snapshot (integer cents, formatted `A$1,234.50`) |
| `invoice_*`, `payment_due_date`, `payment_reference` | Issued invoice |
| `bank_name`, `account_name`, `bsb`, `account_number` | The bank details snapshot on the invoice, taken from the approved banking settings |
| `review_assessment`, `verified_review_reference`, `eligible_review_count` | Human-verified assessments only |
| `unsubscribe_url` | Signed, per-recipient token (§4.6) |

No variable can be supplied by an AI draft or copied from an inbound message.

### 2.3 Rendering

- Syntax: `{{variable}}` and conditionals `{{#if variable}}…{{else}}…{{/if}}`. No loops, no helpers, no code execution.
- The HTML part HTML-escapes every value. The text part is rendered separately (not derived from HTML).
- **Uploading HTML.** The editor takes an `.html` or `.htm` file (Upload HTML file, or drop it on the HTML field), read in the browser and placed in the draft; nothing is saved until Save draft. `prepareUploadedHtml` (`src/lib/email/html-import.ts`) removes what the database refuses (scripts, frames and embedded objects, forms and their controls, event handlers, `javascript:` links) and external stylesheets. When the file is a whole web page with forms or scripts (an editor or an audit tool), it keeps only the email part: the outermost table, or an element named "email", "mail" or "message", with the most text. A file that needs no change is kept byte for byte, so its `{{variable}}` tags are untouched; a summary lists what was removed and any tags that were not kept, and the upload can be undone. With an empty plain-text body, one is created from the HTML (`htmlToPlainText`: paragraphs and rows on their own lines, links as "text (address)"), and an empty subject takes the file's title. "Create plain text from HTML" does the same later. The generated text is a starting point to read, not a replacement for writing the text part. Files over 1 MB are not read; the stored HTML limit is 200,000 characters.
- An unknown variable in a template is a validation error at save time. A required variable resolving to empty or null at send time is a **render failure**: the message moves to `blocked`, an exception is raised (`category: template`), and the sequence waits.
- Commercial templates must include the sender identification block and `{{unsubscribe_url}}`. This is validated at approval.
- **Logo.** The system puts the logo at the top of every HTML part: a static PNG at `/brand/email-logo.png` under `APP_BASE_URL` (mail clients block SVG and inline images), drawn on a white tile so it stays legible in dark mode. A non-commercial message from a text-only template (payment requests, reminders) gets an HTML copy of its rendered text, escaped and with web links made clickable, so the logo can show. Commercial messages from text-only templates and staff replies are sent as written. The text part never changes. The image URL is the same for every message and carries no recipient token, so it is not a tracking pixel; a client that loads it still appears in the web server's access log. Without `APP_BASE_URL`, email is sent without the logo.

### 2.4 Protecting approved claims

`locked_claims` lists the approved commercial statements (for example service description, success-fee basis, "no fee unless removal is verified"). AI-composed replies, and the validator that checked their free text against these claims, were removed on 2026-12-16.

### 2.5 Preview, test sends and A/B tests

- **Preview** renders with sample or selected-record data, labelled preview. As built (2026-12-15): `buildEmailPreview` (`src/lib/email/preview.ts`) runs the same `composeEmail` as a send, so the preview shows the logo, the sender identification footer, the unsubscribe link and the headers (`List-Unsubscribe`, `Reply-To`) exactly as sent. The HTML part shows in a sandboxed frame (no scripts; links open in a new tab) at desktop or phone width, with the plain-text part and the headers alongside.
  - *Template preview* (template page and editor, live while editing): sample values, or a chosen business's real values from `get_email_preview_context`, through a chosen sending identity. The business's values come from `private.template_variables_for`, which `email_render_variables` (the send path) also uses, so a preview and a send cannot disagree. The recipient is the contact a campaign would pick (the first eligible email address); without one, the preview says why.
  - *Message preview* (Email queue → Preview): one queued, held or sent message as the pre-send gate would compose it (`get_email_message_preview`). A sent message is composed again from today's records, and says so.
  - A missing required value shows a labelled placeholder and a "would be blocked" notice, as the send would hold the message. Unsubscribe and reply addresses are placeholders: real ones carry a signed, per-recipient token made only at send time. Missing `APP_BASE_URL` (logo) or unsubscribe configuration is flagged. Nothing is sent and no record changes.
- **Test send** goes only to verified staff addresses. In simulation it goes to the simulated sink (§7).
- **A/B tests** use multiple approved versions as experiment arms (`STATISTICAL_MODELS.md` §8). Assignment is per business, and each version keeps its own performance metrics.

## 3. Consent and eligibility

Each contact address has an `email_eligibility` record:

| Field | Meaning |
| --- | --- |
| `consent_basis` | `express` (recorded opt-in), `inferred_existing_relationship`, `inferred_conspicuous_publication`, `none`, `unknown` |
| `consent_evidence` | Reference to the evidence: form submission, message, or snapshot of the publication with URL, date and capture |
| `verified_by`, `verified_at` | Human verification where required |
| `status` | `unknown → eligible \| ineligible \| needs_review`; `eligible → suppressed` |

Rules:

- `none` or `unknown` → **ineligible**.
- `inferred_conspicuous_publication` needs recorded evidence that the address is conspicuously published, that no statement says the holder does not want commercial messages, and that the message is relevant to the holder's business role. It also needs human verification and an organisation-level policy approved after legal review (`COMPLIANCE.md` §2). Until that policy is approved this basis is disabled, so such contacts stay ineligible.
- Contact lists produced by address-harvesting software are never eligible.
- Eligibility is evaluated again **at send time** in the same transaction that moves the message to `sending`.

## 4. Outbound engine

### 4.1 Campaigns

`campaign` state machine: `draft → pending_approval → approved → active ⇄ paused → completed | cancelled`. The `pending_approval → approved` step needs `campaigns.approve` (owner or admin) on first activation. Material changes (audience rule, template, sequence, budget increase) return the campaign to `pending_approval`.

A campaign defines the audience rule (segments over qualified opportunities), sequence steps (template version, delay, sending window in the recipient's local time), sending identity, per-day and per-campaign budget, and rate limits.

### 4.2 Pipeline

1. **Select recipients** (bounded batches, cursor pagination) from qualified opportunities. A business already in an active sequence or negotiation for the same opportunity is excluded (§6 duplicate outreach).
2. **Schedule** each step as an `email_messages` row in `queued`, with `idempotency_key = campaign_id:business_id:contact_id:step`, unique per organisation.
3. **Pre-send gate** (in the send job, in this order). Any failure blocks or defers the send and records why:
   - kill switches `all_automation` and `outbound_email`, and campaign `active`;
   - execution mode (simulation routes to the simulated provider);
   - eligibility re-check (§3) and suppression (§4.5);
   - sequence stop conditions (§4.4);
   - sending window and rate limits (`DeferJob` if outside the window or over the limit);
   - budget (daily, campaign);
   - render with all required variables.
4. **Send** through the `EmailProvider` adapter with the idempotency key passed as the provider's idempotency header where supported. `email_messages.status`: `queued → rendering → ready → sending → sent`.
5. **Record** `email.sent`, the provider message id and our `Message-ID`, and cost (`outbound_email`).

### 4.3 Delivery tracking

Provider webhooks update the message: `sent → delivered | bounced_soft | bounced_hard | complained`. `bounced_soft` retries a bounded number of times with backoff, then counts as `bounced_hard` for that message. Events: `email.delivered`, `email.bounced`.

### 4.4 Sequence stop conditions

Follow-ups for a business are cancelled (`queued|ready → cancelled`) as soon as any of these happens:

- the recipient replies (any reply, before classification);
- the recipient unsubscribes;
- the address hard-bounces;
- a complaint is received;
- the recipient declines the service;
- an active negotiation begins;
- the sequence limit is reached.

### 4.5 Suppression

`email_suppressions` (organisation-wide, normalised address and optionally domain) is checked before every send. Unsubscribes, hard bounces and complaints are added automatically. Removal from suppression needs new express consent evidence and an admin action, and is audited.

### 4.6 Unsubscribe

- Every commercial message includes a working unsubscribe link and the `List-Unsubscribe` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click` headers (RFC 8058).
- Tokens are HMAC-signed (server secret), identify the organisation and contact, and stay valid for at least 30 days after sending.
- Processing is immediate (the legal limit is five working days). The unsubscribe page needs no login and no confirmation beyond one click. Event: `contact.unsubscribed`.

### 4.7 Sending identities

`sending_identities`: from-name, address, domain, provider, SPF/DKIM/DMARC verification status, warm-up limits, and `status` (`pending_verification → approved → suspended`). Only `approved` identities send. An identity that is suspended for deliverability problems stops sending and raises an exception. Traffic is **not** moved to another domain or identity to get around the problem.

### 4.8 Deliverability (2026-12-15)

What keeps outreach out of spam folders, and stops a problem before it damages the domain. Migration `20261216000200_email_deliverability.sql`; page **Email → Deliverability**.

- **Authentication.** `email.check_dns` reads the sending domain's SPF (one record, including `spf_include`, not `+all`), DKIM (a public key at every record name entered from MailerSend's domain page), DMARC (on the domain or its organisational parent; `p=none` is a warning, `quarantine` or `reject` pass), the reply domain's MX (`inbound_mx_host`, so replies reach the CRM) and the return-path CNAME (`<return_path_host>.<domain>` → `mailersend.net`, so SPF aligns). The results set `spf_verified`, `dkim_verified`, `dmarc_verified` (which approval needs), `mx_verified` and `return_path_verified`. An approved real identity whose records stop passing raises an error exception; it is not suspended for a DNS flicker. Lookups go through `src/server/dns` (registered in the worker); simulated identities pass without a lookup.
- **Warm-up.** A real identity's daily cap starts at 20 and rises (40, 75, 125, 200, 350) to its own daily limit after 42 days, counted from its first send (`private.warmup_cap_for_day`, mirrored in `src/lib/email/warmup.ts`). Turning it off needs a reason.
- **Pacing.** At least `min_gap_seconds` (default 90) between two emails from one identity, plus up to 30 seconds of jitter, so the day's mail goes out evenly inside the recipient's sending window; at most `per_domain_hourly_limit` (default 20) an hour to one receiving domain. The identity row is locked while the gate runs, so concurrent workers cannot both pass. Over a limit, the job is deferred (no attempt used).
- **Reputation guard.** After every hard bounce or complaint on a real identity, the 7-day rates are checked: three complaints, or (with at least `email.reputation_min_sample` emails, default 50) complaints at `email.complaint_suspend_bp` (default 0.3%) or hard bounces at `email.bounce_suspend_bp` (default 5%), suspend the identity at once, pause its campaigns, raise a critical exception and publish `email.identity_changed`. Half a limit raises a warning. Traffic is never moved to another identity.
- **Content.** Every template version shows a deliverability score (`src/lib/email/deliverability.ts`): subject length, capitals, exclamation marks and promotional words; a "Re:" on a first email (misleading under the Spam Act); body length; link count, shorteners and IP links; images with little text; HTML size (Gmail clips at about 100 KB); personalisation. Advisory: approval stays a person's decision.
- Warm-up, pacing and the domain limit apply to real identities only, so simulation runs stay fast; the guard likewise ignores simulated mail. Since 2026-12-17 they apply to email that really leaves the identity, and simulated or test email never counts toward them (§4.10).

### 4.9 Outreach phase 1: test inbox, business days, holidays, tracking (2026-12-16)

Owner decisions; the strategy is `OUTREACH_STRATEGY.md`. Migration `20261216000700_outreach_test_inbox.sql`.

- **Test campaigns.** `email_campaigns.test_mode` (default true; the app always saves true). `schedule_email_work` enrols a test campaign's leads with the first usable address (`private.test_contact_usable`: active, not harvested, not suppressed, active business; consent not needed) and marks the conversation, enrolment and messages `is_test`. A conversation that already carries real mail is never used for a test, and a real campaign skips test conversations.
- **Redirect.** `email_send_begin` treats a message as a test when it or its conversation is a test, sends it to `outreach_policies.test_inbox_address` (held when none is set), records that address in `email_messages.test_inbox_address`, and keeps `to_address` as the intended recipient. The domain limit counts the address actually used. The composer prefixes "[Test]".
- **Real email to the test inbox.** The gate returns `execution_mode = 'live'` for a test message when the organisation is live, or when the owner turned on `test_inbox_live`, the identity and message are not synthetic and the recipient is the test inbox. The worker still needs `LIVE_SIDE_EFFECTS_ENABLED`. Owner-only RPC `set_test_inbox` (audited, event `compliance.test_inbox_changed`).
- **Phase-1 lock.** In a live organisation a campaign message that is not a test is held ("only test campaigns send real email").
- **No effect on the real business.** For test mail, `ingest_email_event` ends only the test enrolment on a hard bounce or complaint (no suppression, no invalid contact, no soft-bounce suppression); `inbound_process_record` ends only that conversation's enrolments on a reply and skips unsubscribe, complaint and declined suppression; `process_unsubscribe` and `ingest_provider_unsubscribe` set `test_unsubscribed_at` only. `business_stage`, `deal_journey_rows`, `funnel_units`, `get_durations` and `forecast_inputs` ignore test mail.
- **Business days and holidays.** Follow-up `delay_days` are business days (`private.add_business_days`: Monday to Friday, skipping `public_holidays` for the recipient's state when the campaign's `skip_public_holidays` is on, same local time). Sending windows skip those holidays too (`private.next_send_window_for`). `public_holidays`: seeded national and WA days to December 2027 (`organisation_id` null) plus the organisation's own (`add_public_holiday`, `remove_public_holiday`; event `email.holidays_changed`).
- **Opens and clicks.** `sending_identities.track_opens` and `track_clicks` (default off; `set_identity_tracking`, audited). The worker passes them to the provider; MailerSend's `activity.opened` and `activity.clicked` webhooks become delivery events `opened` and `clicked` (`_unique` variants ignored), which update `open_count`, `first_opened_at`, `click_count`, `first_clicked_at` and keep the clicked URL on the event. They never change the message status.
- **Campaign hash.** `test_mode` and `skip_public_holidays` join the material hash only when not the default, so earlier approvals stay valid; switching either needs approval again.

### 4.10 Outreach programme (2026-12-17)

Campaigns of kind `programme` email every business on the list once per cycle, at a volume that ramps from 50 to 2,000 a day while delivery stays healthy. The full design, as built, is `OUTREACH_PROGRAMME.md`. Migration `20261217000100_outreach_programme.sql`. What changed in the engine:

- **Scheduler.** `private.schedule_email_work(p_now default now())` runs each active programme through its cycle queue (`outreach_queue`) instead of the qualified-lead selection. Sequences are unchanged, except that candidates without a usable contact (or whose conversation the campaign may not use) are now filtered before the 200-candidate limit, so they no longer stall enrolment.
- **Gate (`email_send_begin`) for programme email:** no opportunity check (a programme has none); the exclusion rules are checked again; a retired template version is replaced by the template's newest approved one (recorded on the message); the daily limit is the programme's day's cap (ramp level, ceiling, identity cap); the pacing gap is `least(min_gap_seconds, 8 h ÷ cap)` with jitter up to a third of it; the receiving-domain hourly limit is at least a quarter of the hourly batch; the budget is per cycle; a programme that is not a test is held; with "Send real email to the test inbox" on, at most 20 programme emails a day are really sent and the rest are simulated.
- **All email:** the daily limit and the budget now count email being sent at that moment, so concurrent workers cannot pass them together. Each message records the gate's decision (`send_mode`: `live` or `simulation`).
- **Real identities (fix):** warm-up, the daily cap, pacing and the domain limit apply to, and count, only email that really leaves the identity (§4.8 said they apply to real identities; simulated mail through a real identity used to count). The warm-up clock starts, the daily cap counts and the reputation guard (`identity_reputation`, the `email_messages_reputation` trigger) counts only real email to prospects: simulated email (provider `simulated`) and test email never do. Test email that really goes to the test inbox is still paced and domain-limited. Simulated identities keep their own limits as before. A warm-up clock started by simulated or test email before the fix was reset by the migration.
- **Simulation:** delivered campaign email is also opened (35 %) and clicked (6 %), as `opened` and `clicked` delivery events; rates `open_rate` and `click_rate` in the `email.simulation` setting.

## 5. Email provider adapter

```ts
interface EmailProvider {
  readonly key: string;
  send(message: OutboundMessage, idempotencyKey: string): Promise<{ providerMessageId: string }>;
  verifyWebhook(rawBody: string, headers: Headers): Promise<VerifiedWebhook>; // throws on failure
  parseDeliveryEvent(payload: unknown): DeliveryEvent;   // delivered, bounced, complained
  parseInboundMessage(payload: unknown): InboundMessage;  // normalised (§6.1)
}
```

Implementations: `SimulatedEmailProvider` (default, §7) and MailerSend (§5.1). Calls are gated like provider calls (kill switch, execution mode, circuit breaker `email:<provider>`, cost).

### 5.1 MailerSend (owner decision, 2026-12-15)

As built, the adapter is `send` only; webhooks are verified and parsed by the route.

- **When it is used.** `email.send` resolves the provider for each message (`resolveEmailProvider`). An identity with provider `mailersend` sends through MailerSend only when the organisation's execution mode is `live` **and** the deployment sets `LIVE_SIDE_EFFECTS_ENABLED=true`; otherwise the simulated provider stands in. The `outbound_email` kill switch, approval of the identity (SPF, DKIM and DMARC verified) and every pre-send check still apply. The adapter is registered by `src/server/email` (server-only), which the worker route imports.
- **Request.** `POST https://api.mailersend.com/v1/email` with the API token (`MAILERSEND_API_TOKEN`) as a bearer token. `buildMailerSendRequest` (`src/lib/email/mailersend.ts`) maps the composed message: from, to, `reply_to` (our `reply+<token>@` alias), subject, text and HTML parts, `list_unsubscribe` (RFC 8058) plus a custom `List-Unsubscribe-Post` header, and `settings` with content tracking off and open and click tracking from the sending identity (off unless turned on, §4.9). MailerSend sets its own Message-ID, so replies are matched by the reply alias first (§6.1). The `list_unsubscribe` field and custom headers need a MailerSend Professional plan; on a lower plan MailerSend refuses the email and it is blocked with that reason, never sent without the header. The one exception is a phase-1 test message to the organisation's own test inbox (§4.9), which is sent without them so tests work on any plan; its footer link still unsubscribes.
- **Answers.** 202 with `x-message-id` is sent. 202 without an id means MailerSend suppressed the recipient: blocked. 429 and 5xx are retried with backoff. 401, 403 and 422 are blocked with MailerSend's message (recipient addresses masked). MailerSend has no idempotency key, so a send whose outcome is unknown (a timeout or a connection dropped after the request left) is **blocked, not retried**, with a note to check MailerSend's activity log; only connection set-up failures, which cannot have sent anything, are retried.
- **Webhooks.** `POST /api/webhooks/email/mailersend`. The `Signature` header is HMAC-SHA256 of the raw body (hex): activity webhooks are signed with `MAILERSEND_WEBHOOK_SECRET`, inbound routes with `MAILERSEND_INBOUND_SECRET`, and each kind must carry its own secret's signature. The body's `created_at` must be within MailerSend's 3-day retry window. `activity.delivered`, `activity.hard_bounced`, `activity.soft_bounced` and `activity.spam_complaint` go through `ingest_email_event`; `activity.opened` and `activity.clicked` become `opened` and `clicked` delivery events (§4.9); `activity.unsubscribed` goes through `ingest_provider_unsubscribe` (same effect as our own link); other activity (sent, deferred, the `_unique` variants) is acknowledged and ignored. `inbound.message` becomes an inbound event (sender, recipients, subject, text, HTML converted to text, threading headers when present, attachment metadata). MailerSend's `webhook.test` ping, signed with the documented test secret, is acknowledged.
- **Not verified against a live account.** The adapter follows MailerSend's published API (read 2026-12-15). Before going live, send a test email to a staff address and confirm the headers, the webhook signature and an inbound reply end to end.

## 6. Inbound processing

Endpoint: `POST /api/webhooks/email/[provider]` (route handler, Node runtime). It does as little as possible synchronously:

1. **Verify** the signature (the provider's scheme, for example HMAC over the raw body) with a timestamp tolerance of 5 minutes. Reject with 401 on failure and do not log the body.
2. **Deduplicate** on the provider event id (unique). Duplicates return 200 with no effect.
3. **Store** the permitted data: headers needed for threading, text and HTML body, and attachments to a private Storage bucket (size and type limits, no execution, never auto-fetched links). Raw MIME is kept only if permitted and only for the retention period.
4. **Publish** `email.received` and return 200. Everything else runs in jobs.

### 6.1 Matching (job)

Order of evidence, strongest first:

1. Our reply-to alias token (`reply+<token>@…`) → conversation.
2. `In-Reply-To` and `References` containing one of our `Message-ID`s → conversation.
3. Provider thread or conversation id.
4. Sender address matching a contact with recent outbound mail → candidate conversation, **needs review** if more than one matches.

Unmatched messages go to the inbox's "unmatched" view. Duplicates are detected by `Message-ID` plus a body hash.

### 6.2 After matching

Since 2026-12-16 nothing replies automatically: inbound mail is classified by deterministic rules (`src/lib/email/inbound-rules.ts`) and a person answers in Replies. The AI steps below describe the removed reply module.

1. **Cancel scheduled marketing follow-ups** for the business. This step is deterministic and happens before classification.
2. **Classify** into exactly one category: interested, asking for price, requesting more information, ready to proceed, negotiating, counteroffer, not interested, unsubscribe, complaint, automatic reply, out of office, payment confirmation, evidence submission, existing customer enquiry, unknown, potential security threat.
3. **Update CRM status** through the relevant state machines. Unsubscribe and complaint suppress immediately. Not interested stops outreach.
4. **Propose the next action** and **execute it only if authorised** by the autonomy mode, kill switches, takeover state and validators. Otherwise create a human task.
5. **Notify a human** for escalations, complaints, threats, legal issues and security threats.

Special cases:

- **Payment confirmation** creates a reconciliation check task. It **never** marks an invoice paid (`FINANCIAL_LOGIC.md` §5).
- **Any request to change bank or payment details** is classified as a potential security threat, raises a high-severity exception and is never actioned automatically (business email compromise protection).
- **Automatic replies and out-of-office** do not count as replies for funnel metrics and do not stop sequences on their own. Their effect on sequences is configurable, and the default is to pause until the stated return date.

### 6.3 Prompt-injection defences

- Inbound text is passed to the model inside clearly delimited data blocks with an instruction that it is untrusted customer content. The system prompt and policy come only from our configuration.
- The model's output is constrained to a schema with enumerated categories. It has **no tools** that change settings, prices, payment details, permissions or consent.
- Every proposed action is validated by deterministic code before execution.
- Links in inbound mail are never fetched automatically, and attachments are never executed or rendered as HTML in the app.

## 7. Simulation

`SimulatedEmailProvider` never opens a network connection. Messages are written to `simulated_email_outbox` with `is_synthetic = true`. A seeded simulator produces delivery, bounce, complaint and reply events (including duplicate webhook deliveries and out-of-order events) so that the pipeline, sequence stops and metrics can be tested end to end. The inbox shows simulated conversations with a "Synthetic" label.

## 8. Unified inbox (§12)

Views: all, unread, new replies, interested, active negotiations, awaiting customer, awaiting AI, human intervention required, agreed deals, customer support, payment enquiries, closed. The thread view shows, next to the messages: business profile, contact and eligibility, review assessments, opportunity score, current deal, quoted price, negotiation history, review cases, outstanding invoice and AI recommendations (marked as recommendations).

**Manual takeover.** Any staff member with `inbox.reply` can take over a conversation. This sets `automation_paused = true` on the conversation. AI replies and automated follow-ups for it stop until someone with `inbox.resume_automation` explicitly resumes, with a reason (≥ 5 characters, audited). This is the same pattern as the Phase 1 kill switches.

## 9. Events

`email.approved` (template version approved), `email.sent`, `email.delivered`, `email.bounced`, `email.replied` (matched inbound reply), `contact.unsubscribed`, plus internal `email.received`, `email.blocked` and `campaign.approved`. Each is added to `public.event_types` and `EVENT_CATALOG` with a strict metadata schema (parity-tested). Metadata never contains message bodies or addresses, only ids and enums.

## 10. Tests (Phase 4)

Template rendering (escaping, conditionals, missing required variable blocks), eligibility (every consent basis, fail-closed defaults), suppression, idempotent sends under duplicate jobs, sequence stop on each condition, webhook signature and replay rejection, duplicate webhook delivery, threading and matching order, classification schema validation with recorded model outputs (no live model calls in CI), and takeover blocking automated replies.

## 11. Implementation notes (Phase 4)

Migrations `20261211001100_contacts_consent.sql`, `20261211001200_email_outbound.sql`, `20261211001300_inbound_inbox.sql`. Code in `src/lib/email/`, handlers `contacts.fetch`, `email.send`, `email.simulate_events`, `email.process_inbound`.

| Design point | As built |
| --- | --- |
| Eligibility (§3) | `private.marketing_eligibility(contact)`. Consent records are append-only (`marketing_consents`); inferred bases need verification by a **second** person (`compliance.manage`). Conspicuous publication is off until the **owner** turns on the policy with a legal-review reference (`outreach_policies`). Provider contacts also need the licence to permit `outreach`. Harvested addresses are never eligible |
| Sender identification (§2.3) | Instead of requiring placeholders in every template, the system appends a footer to every commercial email: company legal name, ABN, postal address, contact address and the unsubscribe link. Templates cannot remove it |
| Logo (§2.3) | `composeEmail` in `src/lib/email/compose.ts`, given the URL by `logoUrlFromEnv` in the `email.send` handler. The PNG is rendered at twice its 190×52 display size from the paths in `src/lib/brand/logo.ts`; regenerate it if the artwork changes |
| Template states (§2.1) | `draft → in_review → approved → retired`, `in_review → draft`. Approval needs `templates.approve`; text containing "SAMPLE — replace" or a BSB-and-number pattern cannot be approved. HTML may not contain scripts, frames, forms or event handlers |
| Rendering (§2.3) | `src/lib/email/template.ts`. Variables used outside `{{#if}}` are always required, as are declared ones; a missing one blocks the message (`email.render_failed` exception). Prices, invoices and bank details resolve to empty until Phases 5 and 7, so templates needing them block |
| Campaign states (§4.1) | `draft → pending_approval → approved → active ⇄ paused → completed / cancelled`. A material change (identity, audience, steps, limits, budget, window) after approval returns the campaign to `pending_approval`; resume checks the approval hash. The approver must differ from the creator when another approver exists |
| Pre-send gate (§4.2) | `email_send_begin`, in order: message and campaign state, enrolment, identity approved (else the campaign pauses; traffic is never moved), conversation takeover, eligibility now, opportunity still qualified and eligible, template still approved, sending window in the recipient's state time zone, campaign and identity daily limits, identity per-minute limit, budget (pauses the campaign, never raised automatically) |
| Message states | `queued → sending → sent → delivered / bounced / complained`; `blocked`, `failed`, `cancelled`. One active sequence per business (unique index) |
| Delivery (§4.3) | Applied by `ingest_email_event` in the webhook's transaction. Out-of-order events are stored, not applied. Hard bounce and complaint suppress and stop outreach; three soft bounces in 30 days suppress |
| Unsubscribe (§4.6) | Tokens are HMAC-signed (`UNSUBSCRIBE_TOKEN_SECRET`), valid 400 days. `/u/[token]` shows a page with one button (link scanners cannot unsubscribe anyone); `POST /api/unsubscribe` is the RFC 8058 one-click endpoint. Without the secret and `APP_BASE_URL`, commercial email is blocked |
| Inbound (§6) | `POST /api/webhooks/email/simulated`: HMAC-SHA256 over `timestamp.body` (`EMAIL_WEBHOOK_SECRET`), 5-minute tolerance, dedupe by event id. Matching: reply alias, In-Reply-To, References, then sender. HTML is converted to text and never rendered; attachments are recorded as metadata only |
| Classification (§6.2) | Deterministic rules (`src/lib/email/inbound-rules.ts`), applied to the new part of the reply only: payment-detail changes (critical exception, automation paused), unsubscribe, complaint, automatic reply / out of office (sequences wait `email.auto_reply_pause_days`), clear refusals. Everything else is "needs a person". AI classification is Phase 5 |
| Inbox (§8) | Views: all open, unread, needs a person, new replies, awaiting customer, taken over, closed, unmatched. Takeover pauses automation for the conversation; a staff reply takes over automatically. Resume needs `inbox.resume_automation` and a reason |
| Simulation (§7) | `SimulatedEmailProvider` (deterministic ids, no network). `email.simulate_events` produces delivery, bounce, complaint and labelled synthetic replies through the same ingestion RPC, each delivered twice to exercise deduplication. Outcomes are drawn per message, or, when `email.simulation` has a `seed` (the simulation engine sets its scenario seed), from the seed and the recipient so a scenario replays the same way. Simulated identities may only use reserved example domains |

