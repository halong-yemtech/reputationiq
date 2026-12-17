# Outreach strategy

How ReputationIQ contacts target businesses by email: who is contacted, what is sent and when, what is tracked, and how the rollout is staged. Owner decisions of 2026-12-16. Engine details are in `EMAIL_ENGINE.md`; the legal summary is in `COMPLIANCE.md`.

**Since 2026-12-17:** besides these sequences to qualified leads, the **outreach programme** emails every business on the list once per cycle, at a volume that ramps from 50 to 2,000 a day while delivery is healthy, skipping law firms, major enterprises and anyone who replied or ordered. It is built for testing only (test inbox and simulation); see `OUTREACH_PROGRAMME.md`, which adds a legal-basis decision to the go-live gates below.

## 1. Where we start

| Fact (2026-12-16) | Consequence |
| --- | --- |
| 100 businesses, all in Western Australia (Australia/Perth, no daylight saving) | One time zone today. The engine still schedules each recipient in their own state's zone. |
| 24 opportunities, all `assessed`, none qualified | Nobody can be enrolled yet. A business is contacted only after a person verifies a disputable review and qualifies the lead. |
| Website lookups found 28 addresses for 17 businesses (one site says "no unsolicited email"); 38 lookups still queued | Contactable leads are scarce. Every address matters, so bounces and complaints must stay near zero. |
| No consent records | Real prospects can only be emailed on inferred consent (conspicuous publication, the message relevant to the role). That needs legal review before go-live (§8). |
| MailerSend: only the trial domain is verified; the CRM is not deployed | Real email can reach only the account owner's own address, and webhooks and replies cannot reach the CRM yet. |
| Price AUD 19 per removed review, success fee only | The offer is low-risk for the business: nothing to pay unless the review comes down. Lead with that. |

## 2. Who is contacted

- **Qualified leads only.** An opportunity is `qualified` and compliance-`eligible`: a person verified at least one review that breaks Google's policies. Nobody is emailed on a score alone.
- **Audience filters** per campaign: states, industries, minimum score. Highest score first.
- **One sequence at a time.** A business is in at most one active sequence, and never twice in one campaign.
- **Address rules.** The contact must be an active email address of an active business, not suppressed, not harvested, and (for real prospects) eligible for marketing. Generic role addresses published by the business (info@, admin@) are the expected case.

## 3. The sequence

Three emails. Each stops the moment the business replies, unsubscribes, bounces, complains or a negotiation starts.

| Step | When | Purpose | Content outline |
| --- | --- | --- | --- |
| 1. Introduction | Day 0, in the next sending window | Show the specific problem and the no-risk offer | Name the business and the number of reviews that appear to break Google's policies; how removal works (a policy-based request, never fake or mass reporting); AUD 19 per review, only once it is removed; one clear reply-to-start ask. No attachments, at most two links. |
| 2. Follow-up | 3 business days after step 1 | A short nudge for people who missed it | Two to four sentences; restate the one benefit; same thread subject. |
| 3. Last note | 7 business days after step 2 | Close the loop politely | Say this is the last email; offer to send the review list; how to opt out. |

Rules for every template: the sender is identified (legal name, ABN, postal address in the footer), the subject is not misleading (no "Re:" on a first email), one working unsubscribe link, plain language, under about 150 words, personalised with the business name and review count. The deliverability score on each template version flags the rest.

## 4. When email is sent

- **Business hours in the recipient's time zone:** Monday to Friday, 9 am to 5 pm, from the business's state (`private.state_timezone`; daylight saving handled by Postgres; no state falls back to the organisation's zone).
- **Public holidays skipped** (per campaign, on by default): national days plus the recipient's state days. National and WA days to December 2027 are built in; staff add other states and later years in Administration, Email.
- **Business days for follow-ups:** a delay of 3 means three working days later, at the same local time, then the next open window. Weekends and (when the campaign skips them) holidays do not count.
- **Even pacing:** at least 90 seconds between emails from one identity plus up to 30 seconds of jitter, at most 20 an hour to one receiving domain, and the identity's warm-up cap (20 a day, rising to its limit over six weeks).

## 5. Tracking

| Signal | Source | Default |
| --- | --- | --- |
| Sent, delivered, bounced (hard/soft), complaint | Provider webhooks | Always on |
| Unsubscribe | Our link, one-click header, or the provider | Always on |
| Reply and its category | Inbound routing to `reply+<token>@` | Always on |
| Opens | Provider pixel | Per identity, **off** |
| Clicks | Provider link rewriting | Per identity, **off** |

Opens and clicks are on for the identity used with the test inbox, and off for prospects until the owner decides. Reasons: Apple Mail and others load pixels automatically, so open rates mislead; rewritten links and pixels hurt the deliverability of one-to-one business email; and tracking people who did not ask for it is a privacy question. Opens and clicks are counts and first times on each message, never a status, and do not stop a sequence.

Measures to watch (Email, Delivery): delivered ≥ 98 %, hard bounces < 2 %, complaints < 0.1 % (the guard suspends an identity at 0.3 %), reply rate, and positive replies per 100 businesses. Review the templates after the first 50 real sends.

## 6. Phase 1: test inbox (now)

The whole pipeline runs (selection, scheduling, windows, holidays, rendering, sending, tracking, replies), but **every campaign email goes to the owner's test inbox instead of the business.**

- Campaigns saved in the app are **test campaigns** (`email_campaigns.test_mode`). They enrol qualified leads with any usable address: consent is not needed because nothing reaches the prospect. Suppressed, invalid and harvested addresses are still skipped.
- The send gate swaps the recipient for `outreach_policies.test_inbox_address`. No test inbox: the email waits. The business's address stays on the message as the intended recipient; the subject starts with "[Test]".
- **Real email only to the test inbox.** While the organisation is in simulation, a test message is really sent only when the owner turned on "Send real email to the test inbox", the identity is a real (MailerSend) one, and the server has `LIVE_SIDE_EFFECTS_ENABLED=true`. Otherwise it is simulated. Every other side effect still needs live mode.
- **Phase-1 lock:** a campaign that is not a test never sends while the organisation is live; its email is held. Lifting the lock needs a migration and the owner's decision.
- **Nothing touches the real business.** Bounces, complaints, unsubscribes and replies on test email end only the test sequence. No suppression, no invalid contact, no unsubscribe, and test mail is not counted as contact (relationship stage, deal journey, funnel, durations, forecast).
- Test email leaves out MailerSend's plan-only fields (`list_unsubscribe` and custom headers) so it works on any plan; the footer's unsubscribe link still works and records the click on the message.

### Running phase 1

1. **Sending identity.** Administration, Email: new identity, provider MailerSend, from an address on a domain verified in MailerSend; run the DNS check and approve it once SPF, DKIM and DMARC pass. A MailerSend trial domain can send only to the account owner's own address, so use that address as the test inbox, or verify your own domain. Turn on opens and clicks for this identity.
2. **Test inbox.** Administration, Email, Test inbox: enter your address; turn on "Send real email to the test inbox" when you want real delivery (owner only, with a reason).
3. **Server.** `.env`: `MAILERSEND_API_TOKEN`, `LIVE_SIDE_EFFECTS_ENABLED=true` (safe while the organisation is in simulation: only test-inbox email becomes real), `UNSUBSCRIBE_TOKEN_SECRET` and `APP_BASE_URL`.
4. **Kill switches.** Resume "Outbound email" (All automation is already running).
5. **Leads.** Verify reviews and qualify leads; check each has an address.
6. **Templates.** Approve the initial-outreach template and two follow-ups.
7. **Campaign.** Email, Campaigns, New: three steps (0, 3, 7 business days), Mon–Fri 9–5, holidays skipped; submit, approve, activate.
8. **Run** `pnpm dev` and `pnpm worker:dev`. Email goes out in Perth business hours.
9. **Tracking and replies** need the CRM on a public URL with the MailerSend webhook (`/api/webhooks/email/mailersend`) and inbound route configured. Until then sends are recorded, but delivery, opens, clicks and replies are not.

## 7. Phase 2 and later

Phase 2 is emailing real prospects with a small batch (20 a day during warm-up), then widening by state and industry as the measures hold. Later: more templates and A/B tests (the experiments feature), then other states with their own holidays.

## 8. Go-live gates (before any real prospect is emailed)

1. Legal review of the consent basis for published business addresses, the message content and the footer (Spam Act 2003; `COMPLIANCE.md` §11).
2. Our own sending domain with SPF, DKIM, DMARC and the return-path verified; a MailerSend plan that allows `list_unsubscribe` and custom headers.
3. The CRM deployed: webhooks, inbound replies and unsubscribe pages on a public URL; the worker scheduled.
4. A full test cycle in the test inbox: three steps, a reply, an unsubscribe, a bounce.
5. An owner decision on open and click tracking for prospects.
6. A migration that lifts the phase-1 lock and lets campaigns be created as real, and a decision on test conversations (a business tested in phase 1 is skipped by real campaigns until then).
7. The organisation switched to live mode by an owner, with the readiness checks passing.
