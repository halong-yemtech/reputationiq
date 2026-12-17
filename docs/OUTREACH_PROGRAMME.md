# Outreach programme

How ReputationIQ emails every business on its list, one email per business per cycle, cycle after cycle, at a volume that rises only while delivery stays healthy. Owner decisions of 2026-12-17. The engine underneath is `EMAIL_ENGINE.md`; the earlier qualified-lead sequences and the go-live gates are in `OUTREACH_STRATEGY.md`.

**Status: built for testing only** (migration `20261217000100_outreach_programme.sql`; §11). Programmes run in simulation and through the test inbox. No email reaches a business until the go-live gates in §10 are met, including a legal basis decision (§9): a table constraint and the RPCs refuse a programme that is not a test.

## 1. Owner decisions (2026-12-17)

| Topic | Decision |
| --- | --- |
| Scope | Up to the whole business list (the brief's example: 440,000). |
| Emails per business per cycle | **One.** |
| Daily volume | Start at **50 a day**, rise to a ceiling of **2,000 a day** while delivery is healthy. One sending domain; no account or domain rotation (repository rule 8). |
| Who is skipped | No usable email address; law firms; major enterprises; suppressed addresses (unsubscribe, hard bounce, complaint, "not interested": the law requires these to stay out). |
| Next cycle | Everyone not contacted-and-replied: a business that **replied** (or ordered) is never contacted again; everyone else is included in the next cycle. |
| Templates | Updated over time; each email uses the newest approved version of the programme's template. |
| Hours | **Business-day mornings only:** Monday to Friday, 9:00 to 12:00 in the business's own Australian time zone, never on a public holiday in its state. Enforced by the database: a programme's window must end by 12:00, its days must be Monday to Friday and it must skip holidays (§5.5). |
| Tracking | Every stage: sent, delivered, opened, link visited, replied, ordered. |
| Legal basis | **Build and test only; decided later.** Real sending stays locked (§9, §10). |

## 2. What a programme is

A programme is an email campaign of kind `programme` (the existing kind is `sequence`):

- **One step**, always step 1 at day 0. Its template follows the latest approved version (§7).
- **Audience:** every active business, optionally narrowed by states and industries. Not limited to qualified leads; no minimum score.
- **Cycles:** cycle 1 works through the whole audience once. When every business in it has been emailed or skipped, cycle 2 starts on the next business day, and so on.
- **Ramp:** the daily volume follows the ramp (§5); the campaign's `daily_send_limit` is the ramp's ceiling.
- **Approval:** the same two-person approval as any campaign; the approval covers the template (not a version), the audience, the ceiling, the ramp settings and the budget.
- **Test mode:** every programme is a test programme for now (§8).

## 3. The cycle queue

Selecting the next businesses from 440,000 every minute must be cheap, so each cycle gets a queue:

- **`outreach_queue`** (`campaign_id`, `cycle`, `business_id`, `position`, `state`, `status`, `skip_reason`, `decided_at`): one row per business for the cycle. `position` is a random order fixed when the row is added, so every cycle reaches all states and industries evenly rather than alphabetically.
- **Filling:** at the start of a cycle, every active business in the audience is added in one set-based `INSERT … SELECT`: `pending` if it passes the coarse checks (§4), otherwise `skipped` at once with the first reason in this order: `no_email`, `suppressed`, `excluded:<reason>`, `replied`, `ordered`. Businesses added to the CRM (or to the audience) during a cycle are appended once a day, and businesses skipped for `no_email` that have an address by then are re-opened.
- **Taking:** each scheduler run takes the next `pending` rows in `position` order whose state's sending window is open now, re-checks each one fully, and either enrols it (`enrolled`) or marks it `skipped` with the reason (also `inactive`, `out_of_audience`, `active_elsewhere`, `conversation_conflict`, or `ineligible` for real sending without consent). A skipped business does not block the queue.
- **Cycle end:** when no row is `pending` and no enrolment of the cycle is still active, the cycle is complete (event `email_campaign.cycle_completed` with its counts, kept in `outreach_cycles`) and the next cycle starts on the next business day: the next of the programme's sending days that is not a national holiday (when it skips holidays).
- **Enrolments** carry their `cycle`; a business has at most one enrolment per programme per cycle, and at most one active enrolment anywhere.

## 4. Who is emailed

A business is enrolled in the current cycle only if all of these hold at that moment:

1. The business is `active` and inside the programme's audience (states, industries).
2. It has a usable email address: an active email contact, not harvested, not suppressed (address or domain). In test mode consent is not checked, as for test campaigns; for real sending the consent rules of `EMAIL_ENGINE.md` §3 apply (§9).
3. It is **not excluded** (§6).
4. It has **never replied** to us: no real (non-test) inbound email matched to it other than automatic replies and out-of-office notices and duplicates (mail not yet classified counts, unless the sender marked it automatic), and it has **never ordered**: no real (non-test) order (an order is the strongest reply). A reply in a test conversation came from the test inbox, not the business, so it does not keep the business out of later cycles; it does count in the programme's funnel (§8.1).
5. It is not already in an active sequence or programme.
6. It has not already been enrolled in this cycle.

The address used is the earliest-added usable one, as for campaigns. Businesses without an address are counted as skipped (`no_email`) so the programme page shows how many there are. The exclusions (3) are checked again by the send gate just before each email.

## 5. Volume: ramp, batches and pacing

### 5.1 The ramp

The daily cap moves through fixed levels:

`50 · 75 · 100 · 150 · 200 · 300 · 400 · 500 · 650 · 800 · 1,000 · 1,250 · 1,500 · 1,750 · 2,000`

The programme's ceiling (`daily_send_limit`, at most 2,000 by default) stops the climb. Once each business day, before the first send, the ramp is evaluated on the programme's own email of the last 7 days (at least 50 sent, else it holds):

| Health (7 days) | Decision |
| --- | --- |
| Hard bounces < 2 % and complaints < 0.1 %, and at least 3 business days at this level | **Up** one level |
| Hard bounces ≥ 3 % or complaints ≥ 0.2 % | **Down** one level (not below the first) |
| Otherwise | **Hold** |

Every decision is logged (`outreach_ramp_log`: day, previous and new level, level cap, the day's cap and what limits it, sent, delivered, bounce and complaint rates, decision `start`/`up`/`down`/`hold`, reason) and shown on the programme page. A step down also raises a warning for a person. The first evaluation is the programme's first business day (`start`). "3 business days at this level" counts the business days evaluated at the level before today. The ramp counts the programme's own email, simulated email included, so it can be watched end to end in simulation. The existing identity guard still suspends a real sending identity at its thresholds (5 % bounces, 0.3 % complaints by default), which pauses the programme. Reaching 2,000 a day takes 42 business days (8 to 9 weeks) when every step is healthy.

The day's cap is also limited by the sending identity's own cap (whichever is lowest applies; the page shows which): a simulated identity's daily limit always; a real identity's warm-up cap and daily limit when the programme's email really goes to businesses (not while it is a test, since test and simulated email never count toward a real identity's caps, §8.2).

### 5.2 Batches

The day's cap is sent in **hourly batches**: `hourly batch = ceil(day's cap ÷ window hours)`, three batches for the 9:00 to 12:00 window, enrolled a few per minute within the hour, so the morning's email is spread across the window instead of leaving in one burst. Only businesses whose own window is open are taken: 9:00 to 12:00 in Sydney for the eastern states, then 12:00 to 15:00 Sydney time (9:00 to 12:00 in Perth) for Western Australia.

### 5.3 Pacing

The engine's gap between sends from one identity (`min_gap_seconds`, default 90 s, plus jitter) allows only about 120 emails in a 3-hour morning. For programme email the gap is derived from the day's cap and the window: `least(identity gap, window ÷ cap)`, with jitter up to a third of the gap, so 2,000 a day in a 3-hour morning goes out about every 5 seconds (MailerSend's API allows far more; the receiving-domain cap below keeps any one provider's share even). The per-receiving-domain hourly cap is likewise raised for programme email to at least a quarter of the hourly batch, because many small businesses share large mailbox providers (Gmail, Outlook, BigPond). Pacing and the domain cap apply to email that really leaves a real identity (as before, simulated email is not paced).

### 5.4 Budget

For a programme the budget (`budget_micros`) applies **per cycle**: the cost of the current cycle's email (`email_campaigns.cycle_spent_micros`). At the start of the next cycle the count starts again. The gate counts email being sent at that moment too, so concurrent workers cannot overspend; reaching the budget pauses the programme (`budget_exhausted`) and raising it needs approval.

### 5.5 Mornings, working days and public holidays

- **Window:** 9:00 to 12:00 by default, in the business's own time zone (`private.state_timezone`; daylight saving handled by Postgres). A programme may use another morning window, but it must end by 12:00 and start before it ends.
- **Days:** Monday to Friday only.
- **Public holidays:** never on a public holiday in the business's state. Holidays for every state and territory are generated by rule (`20261217000200_public_holidays_all_states`): national days with their weekend substitutes, every state's own days, and regional days (Royal Queensland Show, Royal Hobart Regatta and Recreation Day in Tasmania, Melbourne Cup) skipped across their whole state. Proclaimed days follow their usual rule, and the other likely date is skipped too (WA King's Birthday, Victoria's AFL Grand Final Friday). A yearly job keeps the days three years ahead; staff can still add or remove an organisation's own days.
- **Enforced three times:** a table constraint (`email_campaigns_programme_morning`), the save RPC (clear messages) and, as for every campaign, the send gate and the scheduler, which check the window and holidays for each business at the moment of taking and of sending.

## 6. Exclusions

Rules live in `outreach_exclusion_rules` (organisation, kind, value, reason, active), maintained on the programme page. Every rule applies to every programme of the organisation.

| Kind | Matches | Seeded with |
| --- | --- | --- |
| `industry` | `businesses.industry_key` | `legal` (law firms, conveyancers, migration agents) |
| `name_keyword` | a whole word or phrase in the business's normalised name | lawyer(s), legal, solicitor(s), barrister(s), law firm, attorney(s); large companies by name (Microsoft, Google, Telstra, Woolworths, Coles, Commonwealth Bank, Westpac, ANZ, NAB, BHP, Qantas, Bunnings, …) |
| `domain` | the business's website domain or its contact email's domain, exactly or as a parent domain | the same large companies' domains (microsoft.com, telstra.com.au, …) |
| `domain_suffix` | any domain ending in it | `.gov.au`, `.edu.au` (government and education are not prospects) |
| `chain` | a website domain shared by at least N businesses in the CRM | N = 5 (a chain or franchise network is treated as an enterprise) |

A business matching any active rule is skipped with the rule's reason (`excluded:law_firm`, `excluded:enterprise`, …). The programme page lists the skipped counts by reason, and every rule with the number of active businesses it matches (counted by the scheduler once a day and after a rule changes).

As seeded: the law-firm words above; `.gov.au` and `.edu.au`; chains of 5; and about 60 major enterprises operating in Australia by name and main domains. Names that are also place names or common words are matched by a longer phrase or by domain only (for example "Macquarie Bank" and `macquarie.com`, not "Macquarie", which would exclude every business in Port Macquarie; "Apple Store" and `apple.com`, not "Apple"). Consumer mailbox domains run by large companies (`bigpond.com`, `optusnet.com.au`, `tpg.com.au`) are not listed: many small businesses use them. Website domains of shared platforms (Facebook, Google sites, Wix, …) are never stored as a business's own domain, so they never make a chain. Staff add rules (normalised like business names: "JB Hi-Fi" matches `jb hi fi`), and turning a rule off needs a reason; both are audited.

## 7. Templates

- The programme's step names a **template**, not a version. Each email uses the newest **approved** version of that template at the moment it is created, and records that version (`email_messages.template_version_id`). If that version is retired before the email goes, the gate uses the newest approved one instead (and records it); if none is approved, the email is not sent (the enrolment stops with `template_unavailable`), and the programme takes nobody until a version is approved (a person is told).
- A template change goes through the normal template review: a new version is drafted, reviewed and approved; from then on new email uses it. The programme does not need re-approval for a new version of the same template; changing to a different template does.
- Results are reported per template version (§8), so the effect of each update is visible.

## 8. Tracking and testing

### 8.1 Funnel

For each cycle and each template version the programme reports:

| Stage | Source |
| --- | --- |
| Queued, skipped by reason | `outreach_queue` |
| Sent, delivered, bounced, complaints | `email_messages` and provider events |
| Opened, clicked | `first_opened_at`, `first_clicked_at` (identity tracking on) |
| Visited the order page | a visit with source `email` by the business within 30 days of its programme email |
| Replied | a reply (not automatic, not a duplicate) on the email's conversation after the email |
| Ordered | an order by the business within 30 days of its programme email |

A test email counts test visits, replies and orders (they come from the test inbox or the simulation); a real email counts only real ones.

Attribution is per business: there is one programme email per business per cycle, so a visit or order soon after it is credited to it.

### 8.2 Testing without contacting anyone

- **Test mode (all programmes for now):** every programme email goes to the test inbox, never to the business, exactly like test campaigns (`OUTREACH_STRATEGY.md` §6). Replies, bounces and unsubscribes on test email never touch the real business.
- **Simulation:** with the organisation in simulation and "Send real email to the test inbox" off, the whole programme runs at full volume against the simulated provider, which also simulates opens and clicks. The ramp, batches, cycles and exclusions can be watched end to end.
- **Real email to the test inbox:** when "Send real email to the test inbox" is on, at most **20 programme emails a day** (all programmes of the organisation together) really go to it; the rest are simulated, so the owner's mailbox is not flooded. Each email records the gate's decision (`email_messages.send_mode`).
- **Reputation:** simulated email (provider `simulated`) and test email never count toward a real sending identity's reputation guard, warm-up start or daily cap, and simulated email is not limited by them. Test email that really goes to the test inbox is still paced and domain-limited, because it leaves through the real domain. A simulated identity keeps its own limits, counting all its email, as before.
- **Planner:** the programme page shows, before and during a run, the audience size, the counts skipped by reason, and the projected length of a cycle at the current ramp.

## 9. Legal basis (to decide before go-live)

The Spam Act 2003 requires consent for commercial email. Having a business's address is not consent, and repository rule 8 forbids treating public contact details as consent. The only route at this scale is inferred consent from conspicuous publication: the business published the address itself, the email relates to its business, and it did not say it does not want unsolicited email. Addresses collected by software (such as our website lookups) form a harvested-address list, which may not be used for email sent without consent. The owner chose to build and test first; before any real send, a lawyer must sign off the basis and how it is evidenced per address, and `EMAIL_ENGINE.md` §3 consent checks apply unchanged.

## 10. Go-live gates for programmes

In addition to `OUTREACH_STRATEGY.md` §8:

1. The legal basis in §9 decided and evidenced per address.
2. A sending domain warmed through the ramp in simulation figures and real test-inbox runs; MailerSend plan limits checked for 2,000 a day.
3. Open and click tracking for prospects decided (privacy notice updated).
4. A migration that allows programmes to be created as real (`test_mode` false) and lifts the phase-1 lock for them.

## 11. As built (2026-12-17)

Migration `20261217000100_outreach_programme.sql`; tests `tests/db/outreach-programme.test.ts`, `tests/db/read-models-outreach.test.ts`, `tests/unit/email-programme.test.ts`; scale check `scripts/outreach-scale-check.mts`.

| Part | Where |
| --- | --- |
| Programme | `email_campaigns.kind = 'programme'` (fixed once created), test-only by constraint `email_campaigns_programme_test_only`; `upsert_email_campaign` takes `kind` and a single step `{template_id}` (initial-outreach template with an approved version); default ceiling 2,000; `max_recipients` is not used |
| Approval | the usual `set_email_campaign_status` (a second approver when one exists); the material hash covers the identity, audience, ceiling, budget, window, holidays, the template (not its version), the kind and the ramp levels |
| Cycle state | `current_cycle`, `cycle_started_at`, `cycle_completed_at`, `next_cycle_on`, `queue_appended_on`, `cycle_spent_micros` on the campaign; `outreach_cycles` per cycle |
| Queue | `outreach_queue` (primary key campaign, cycle, business; index `(campaign_id, cycle, status, state, position)`); filled by `private.outreach_start_cycle` from the set-based `private.outreach_classify` (one combined regular expression per field for the exclusions, joins for contacts, suppression, replies, orders and chains); daily `private.outreach_append` |
| Taking | `private.outreach_take`: today's cap (`private.outreach_day_cap`), the hourly batch spread over the minutes left in the hour (`private.outreach_plan`), only states whose window is open (`private.next_send_window_for`), the full check `private.outreach_check_business`, one enrolment (with its cycle) and one message per business per cycle (idempotency key ends `:cycle<n>`) |
| Ramp | `private.outreach_ramp_levels`, `private.outreach_ramp_decision`, `private.outreach_evaluate_ramp`, `outreach_ramp_log`; TypeScript mirror `src/lib/email/ramp.ts` (parity-tested) |
| Scheduler | `private.schedule_email_work(p_now default now())` runs each active programme through `private.schedule_programme` (start or continue the cycle, ramp once a day, take, end the cycle); every internal function takes `p_now` so tests control time |
| Gate | `email_send_begin`: §5.1–5.4, §7 and §8.2 above; no opportunity check for programmes; exclusions re-checked |
| Exclusions | `outreach_exclusion_rules`, seeded by `private.seed_outreach_exclusions` (existing organisations in the migration, new ones through `private.seed_organisation_defaults`); RPCs `list_outreach_exclusion_rules`, `add_outreach_exclusion_rule`, `set_outreach_exclusion_rule_active`; counts by `private.outreach_refresh_rule_counts` |
| Page | `get_outreach_programme` (cycle, queue, today, ramp and log, health, budget, test inbox, funnel, projection); planner `preview_outreach_programme`; UI under Campaigns (kind Sequence / Programme) |
| Simulation | `simulateOutcome` adds opens (35 %) and clicks (6 %, each also an open) for delivered campaign email, as `opened` and `clicked` events; rates `open_rate` and `click_rate` in the `email.simulation` setting |

Scale (PGlite, single-threaded WebAssembly, 440,000 businesses): see `PROGRESS.md` for the measured times of the queue fill, a scheduler run, the daily append, the rule counts and the programme page.
