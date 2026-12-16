# Compliance

The legal and policy obligations the system is designed around, and how each one is enforced (specification §37 and throughout).

> **This is an engineering summary, not legal advice.** It records our understanding so that the controls can be built and reviewed. The service terms, agreement wording, privacy policy, consent policy and marketing practices **must be reviewed by qualified legal and commercial professionals before production launch**. That review is a launch gate (§11).

## 1. Principles

1. **Legitimate, policy-based disputes only.** The service helps businesses dispute reviews that appear to breach Google's published content policies, using Google's official tools. It does not remove, suppress or bury genuine customer feedback.
2. **Fail closed.** When a compliance condition is missing, unknown or cannot be checked, the action is blocked. No automation, AI output, configuration default or staff shortcut overrides a required compliance condition.
3. **Evidence over assumption.** Consent, authority, success and payment each need recorded evidence. A missing review is not a removal. A customer's claim is not a payment. A public email address is not consent.
4. **Least data.** Collect and keep only what is needed and permitted, for as long as it is needed and permitted.

## 2. Spam Act 2003 (Cth): commercial email

Our understanding: commercial electronic messages with an Australian link must (a) be sent with consent, (b) accurately identify the sender and how to contact them, and (c) contain a functional unsubscribe facility. Unsubscribe requests must be honoured within five working days, and the facility must keep working for at least 30 days after the message is sent. Address-harvesting software and harvested-address lists must not be used. The burden of proving consent is on the sender. The regulator is ACMA.

Controls (`EMAIL_ENGINE.md` §3–4):

| Obligation | Control |
| --- | --- |
| Consent | Per-address `consent_basis` with evidence. `none` and `unknown` are ineligible. Checked immediately before every commercial message |
| Inferred consent from conspicuous publication | Disabled until an organisation-level policy is approved after legal review. Even then each use needs recorded evidence (conspicuous publication, no "no marketing" statement, relevance to the holder's business role) and human verification. **Public availability alone is never consent** |
| No harvested lists | Contact sources are recorded per address. Sources flagged as harvested are ineligible. Provider contact data is reviewed for this before a provider is approved. Website email lookups are the owner's exception (below): off until an owner turns them on, and their addresses still need consent |
| Sender identification | Approved commercial templates must contain the sender block (validated at approval) |
| Unsubscribe | Signed one-click link and `List-Unsubscribe` headers. Processed immediately. Tokens valid for at least 30 days |
| Proof | Consent evidence, eligibility checks and send records are retained (§9) |

**Implemented in Phase 4** (simulation only; no real email can be sent):
- Consent per address with append-only evidence; `none` or missing is ineligible; inferred consent needs a second person's verification; conspicuous publication needs the owner's policy with a legal-review reference.
- Contact source recorded per address; harvested addresses are never eligible; provider contacts need the licence to permit outreach.
- Every commercial email carries a system footer with the company's legal name, ABN, postal address and contact address, and a signed unsubscribe link plus `List-Unsubscribe` headers (RFC 8058). Unsubscribes are processed immediately and links stay valid for 400 days.
- Suppression across campaigns; removing a recipient's own request needs new express consent recorded afterwards.
- Eligibility is re-checked immediately before every commercial message, in the send transaction.

### Website email lookups (owner decision, 2026-12-15)

**What it is.** Staff can ask the system to read a business's own website for the email addresses it publishes: on the business's page (Contacts, *Find email on website*) or for up to 100 businesses at a time (business list, *Find missing emails*: active businesses with a website, no email address and no lookup in the last 30 days). The owner asked for it because an email address is needed for every prospect and the scraped listings carry none.

**What this departs from.** Until this decision the rules above said that address-harvesting software must not be used. The Spam Act prohibits using address-harvesting software, or lists made with it, in connection with unsolicited commercial email, and an automated website lookup can be seen as such software. The owner chose to build it anyway, behind a switch only an owner can turn on, and chose **not** to require a legal-review reference to turn it on. The decision and its risk are recorded here and, with the owner's reason, in the audit log for every change of the switch (`compliance.website_lookups_changed`). Addresses found this way are not marked harvested; they are treated like any other contact without consent.

**Controls.**
- **Off by default.** Only an owner can turn lookups on (Admin → Compliance → Website lookups), with a reason. Turning them on allows reading business websites and nothing else: email, provider calls and payments stay in simulation. Turning them off stops queued lookups before any site is read (the worker checks again for every business).
- **Test businesses** never cause a request: they get a simulated result on a reserved `.example` address, whether lookups are on or off.
- **Only the business's own site.** The domain on record and its `www.` form, over http or https on the standard ports, through the same guarded fetcher as provider calls (no private or reserved addresses, the checked address pinned for the connection). A redirect to another domain ends the lookup. Social, directory and site-builder domains (Facebook, Yelp, Wix sites and so on) are not read.
- **robots.txt is obeyed** for the `ReputationIQ` token (otherwise `*`). A server error on robots.txt counts as "do not read". The requests identify themselves in the User-Agent.
- **Little is read.** The home page and at most three same-site contact or about pages, each capped in size and time, HTML or plain text only.
- **Only what the site shows.** Addresses are taken from mailto links, visible text and schema.org `email` values. Addresses a site hides from automated readers (scripts, Cloudflare email protection, "name [at] domain") are not decoded.
- **Only the business's addresses.** Kept: the business's own domain, or a common personal mail service (Gmail, BigPond and similar). Addresses on any other domain, such as a web developer's credit, are skipped. At most 10 per business.
- **No consent.** Found addresses are saved as contacts with source `website` and the page they were found on (APP 7: the source can be disclosed on request). Like every contact they are ineligible for commercial email until consent is recorded: express consent, or inferred consent from conspicuous publication under the owner's policy, verified by a second person.
- **"No unsolicited email" notices.** If a page read says the business does not want unsolicited commercial email, its addresses are marked, and inferred consent from publication is refused for them (`private.marketing_eligibility`).

## 3. Privacy Act 1988 (Cth) and the Australian Privacy Principles

The company should confirm whether it is an APP entity (the turnover threshold, and exceptions such as trading in personal information). **We design to the APPs regardless**, because the system processes names, work email addresses, phone numbers and correspondence of individuals (sole traders, employees and reviewers).

| APP | Design response |
| --- | --- |
| APP 1 (open and transparent management) | Privacy policy (to be drafted and reviewed) describing collection, use, overseas recipients and automated decisions |
| APP 3 (collection) | Collect only what the workflows need. Provider data is limited to licensed fields |
| APP 5 (notification) | Notification text in first-contact templates and on the agreement page |
| APP 6 (use and disclosure) | Data is used for the purpose collected. Analytics use operational data only (`STATISTICAL_MODELS.md` §1) |
| APP 7 (direct marketing) | Opt-out on every message. Suppression honoured across campaigns. The source of contact details is recorded so it can be disclosed on request |
| APP 8 (cross-border disclosure) | Overseas processors (AI provider, email provider, possibly the data provider) are disclosed. Data is hosted in Australia where possible (§8) |
| APP 10 and 13 (quality, correction) | Staff can correct contact records. Corrections are audited |
| APP 11 (security, destruction) | RLS, encryption in transit and at rest (platform), secrets in Vault, retention purges (§9) |
| APP 12 (access) | Export of a person's records on verified request (Phase 9) |

- **Notifiable Data Breaches scheme:** an incident response runbook (Phase 9) covers assessment within 30 days and notification to the OAIC and affected individuals for eligible breaches.
- **Privacy and Other Legislation Amendment Act 2024:** our understanding is that it introduced a statutory tort for serious invasions of privacy and transparency obligations about automated decisions that significantly affect individuals, with the latter commencing 10 December 2026. Automated outreach eligibility and negotiation decisions may be in scope. **Legal advisers should confirm applicability**, and the privacy policy should describe these decisions if so.
- **Reviewer personal information:** review text and reviewer display names are used only for assessing a dispute, only where the licence permits storage, and are deleted at `retain_until`.
  - **Exception: the Google Maps scrape (owner decision, 2026-12-15).** It stores reviewers' full names as Google showed them, for 3,650 days, with no licence (`DATA_IMPORTS.md` §9).
  - The names were collected by scraping, and the reviewers were not told (APP 3 and APP 5). The owner accepted this risk for the proof of concept.
  - Legal advisers should review it before the data is used for anything else.

## 4. Australian Consumer Law (Competition and Consumer Act 2010, Sch 2)

| Risk | Control |
| --- | --- |
| Misleading or deceptive conduct; false or misleading representations | No guarantees of removal. No claim that a review is fake, illegal or removable without a human-verified assessment. No deceptive urgency. Enforced by the negotiation validator and template approval (`NEGOTIATION_ENGINE.md` §5) |
| Misleading consumers about a business's reputation (the ACCC's guidance on online reviews warns against suppressing genuine negative reviews) | Only policy-violating reviews are disputed. Requests to remove genuine reviews are escalated and declined |
| Unfair contract terms (standard form contracts with consumers and small businesses; penalties apply since November 2023) | Agreement terms are drafted for review by legal professionals. Versions are immutable and tied to acceptance snapshots |
| Consumer guarantees (may apply to business customers below the monetary threshold) | Terms must not purport to exclude them (legal review) |
| Price presentation | Quotes show the GST-inclusive total prominently (`FINANCIAL_LOGIC.md` §2.1) |

## 5. Google policies

- Reviews are assessed against Google's published policies for user-contributed content on Maps. **A low star rating or negative sentiment is never grounds for a report.**
- Reports are made through Google's official mechanisms (the Business Profile reporting tools and the official appeal path), by or on behalf of the business with its authorisation. We do not assume a public reporting or deletion API exists.
- **Prohibited:** fabricated reports, mass reporting, automated submission through unofficial means, multiple accounts or coordinated reporting to influence moderation, and bypassing any Google protection. The reporting workflow (Phase 6) has a human approval step and manual submission confirmation. It has no bulk-submit function by design.
- If a supported and authorised reporting integration becomes available, it can be added through a provider adapter **only after compliance verification**.
- Google data obtained through third-party providers is subject to those providers' terms and Google's terms. See §6.

**Implemented in Phase 3 (assessment only; nothing is reported):**
- **The classifications:**
  - 14 classifications, with the published policy area each relates to (`src/lib/intelligence/classification.ts`, our reading for legal review).
  - Genuine complaints, negative sentiment, low ratings and "insufficient information" are always `not_eligible`. Potential legal issues are `needs_review`, for legal review or the business's records.
- **The assessor and its records:**
  - The assessor is deterministic and versioned. It records its evidence (character offsets into the review) and reasons.
  - Its output is immutable. A person confirms or corrects it, with a note for corrections, and every decision is audited.
- **Eligibility:**
  - A business is compliance-eligible only when a person has confirmed a potential policy violation. Assessor flags, scores and expected values never make it eligible.
  - The database enforces this with a check constraint and by re-checking at qualification.
- **What staff see:** no review is described as fake, illegal or removable. Staff see "potential violation", the classification, and whether a person has verified it. Customer-facing wording waits for Phase 4–5 templates and legal review.
- **Review text is untrusted data.** The assessor ignores instructions in it (tested), and the interface renders it as text.

## 6. Data provider licences

A provider subscription does not by itself grant rights to collect, store, analyse or reuse Google review content (`PROVIDER_INTERFACE.md` §1, §7):

- Each provider capability declares permitted uses, storage permission and retention. Undeclared means not permitted.
- External data is stored apart from our CRM records, with `retain_until`, and purged when it expires.
- Partial provider samples are never presented as complete review populations.
- **No model training on Google-sourced content** unless the applicable terms explicitly allow it (`STATISTICAL_MODELS.md` §10.5).

**Implemented in Phase 2** (`PROVIDER_INTERFACE.md` §5, §7):
- Every call names its intended use (discovery uses `discovery`, a refresh uses `display`). The database refuses the call if the capability is disabled or the use is not in its declared permitted uses; the refusal is recorded as a `provider.call_rejected` exception.
- Provider fields are kept in `external_business_snapshots`, apart from the CRM record, and only when the capability declares `may_store` with a retention period. Each row carries the permitted uses and `retain_until`, and is deleted by the daily maintenance job when it expires. The CRM record (name, address, identifiers) remains.
- Provider place IDs are stored only when the provider configuration allows it (`store_place_ids`).
- The provider form warns that model training may be ticked only when the provider's terms explicitly allow it. No training pipeline exists.
- No review content is stored in Phase 2. The mock models reviews that a provider stops returning as `not_returned`, never as removed.

**Implemented in Phase 3** (`BUSINESS_RULES.md` §2.10):
- **Licence checks:**
  - Review retrieval uses the intended use `analysis`. A request is refused unless the review capability lists `analysis`, allows storage and sets a retention period.
  - The licence is checked again before every page, so a withdrawn licence stops a retrieval and nothing more is stored.
- **Storage and retention:** reviews are stored in `review_cache`, apart from CRM records, with the permitted uses and `retain_until`. The daily maintenance job deletes expired reviews together with their assessments and observations.
- **Samples:**
  - A retrieval is `complete` only when the provider says so and every page was read; anything less is a `sample`.
  - Sample figures are labelled and never scaled up to the listing's reported review count.
  - A sample says nothing about reviews it did not include.
- **Removals:** a stored review a complete retrieval did not return is recorded as `not_returned`. It is never treated as removed. Removal verification is a Phase 6 process with its own evidence.
- **No training:** the assessor is rules, not a trained model. No review content is used to train anything.

**Implemented in the Perth data POC** (`DATA_IMPORTS.md`, `PROVIDER_INTERFACE.md` §11):
- **Open datasets.**
  - The only sources that add businesses outside a provider are OpenStreetMap (ODbL 1.0) and the ABN Bulk Extract (CC BY 3.0 AU).
  - Each import stores its licence and attribution. The attribution is shown wherever imported data appears: the Data Sources page and the business's identifiers.
  - ODbL's share-alike terms apply if we publicly use a database derived from OpenStreetMap. The legal review (owner, 2026-12-12) cleared internal CRM use, with attribution.
- **No contacts from imports.**
  - OpenStreetMap email addresses are not imported.
  - A business's public phone and website are stored like discovery data. They are not consent (§2), and imports create no contact records.
- **ABN Bulk Extract.**
  - Match only: it adds an ABN to a business already on record with the same postcode and name, and never creates businesses.
  - Only non-individual names (entity and business names) are read. Individuals' names are never read.
  - Cancelled ABNs and records outside the chosen region are dropped before upload. Ambiguous matches are not applied.
- **Google: place IDs only.**
  - Text Search runs with the IDs-only field mask.
  - The address check fetches the candidate's address components and location, compares them in server memory, and stores only our yes/no verdicts and a distance band.
  - What is kept: the place ID, up to five candidate place IDs, and those verdicts. Google's terms allow place IDs to be kept indefinitely, and the legal review (owner, 2026-12-12) confirmed this.
- **Live listing.**
  - Rating, review count and up to five reviews are fetched when a person asks, returned to their browser with Google's attribution, and never stored or logged. Only the request's outcome and cost are recorded.
  - The "policy hints" are computed in the browser for that view, are not saved, and are not assessments. Confirming a potential violation still needs reviews retrieved under a licence that allows analysis (Phase 3).
- **Market map.**
  - It fetches counts only, never listings.
  - A count is stored only when the capability's licence lists `analysis` and `may_store` with a retention period. This is re-checked before each count is stored, and counts are purged at `retain_until`.
  - Google's terms (archived Service Specific Terms, 31 March 2025) allow a Places Aggregate count to be cached for 30 days, only to calculate our own values. Counts are therefore kept at most 30 days whatever the capability's retention (`private.aggregate_retention_days`), and real counts are shown with "Google Maps" attribution. The archived version also limited the API to pre-production testing; the legal review (owner, 2026-12-12) found that the current terms allow production use, so the live capability may have `may_store` (`DATA_IMPORTS.md` §8).
- **Place sweeps.**
  - *Every place* uses Text Search with the IDs-only field mask, box by box. Only place IDs are kept (`known_places`).
  - *Low-rated places* uses the Places Aggregate API: a count, then the place IDs when 100 or fewer match. Besides the place ID, it keeps only a flag that the place matched the rating threshold on a date, under the same licence rule as market counts (`analysis`, `may_store` and a retention period, re-checked before storing, purged at `retain_until`).
  - Google's terms do not mention such a flag. Its policies allow caching Google Maps Content only as expressly permitted, and forbid creating content from it. The legal review (owner, 2026-12-12) allowed keeping the flag indefinitely, so, unlike counts, a flag is kept for the licence's full retention period, at most 3,650 days (`DATA_IMPORTS.md` §8).
  - No name, address, rating or review is stored. A person opens a place to see them live, as with a business's live listing.
  - Sweeps never create businesses or contacts, and a place found is not a lead. Reviews must still be retrieved under a licence that allows analysis, and a potential violation confirmed by a person, before anything follows (Phase 3).
  - This is a search through Google's published APIs within their quotas, not scraping.
- **The one exception: the Google Maps scrape (owner decision, 2026-12-15).**
  - The owner chose to store Google Maps listings and reviews collected by scraping (scrape.ly), so the proof of concept runs on real Perth businesses. Google's terms do not permit scraping or storing this content, so it has no licence, and the import records "None (scraped)" with that statement.
  - It is recorded under a provider configuration of kind `file`, which is never called. Its capabilities stay disabled, and it cannot be edited. It allows discovery, display and analysis, but not outreach or ML training, for 3,650 days.
  - Reviewer names are kept (§3). Reviewer IDs, profile links, photos, owner replies and images are not.
  - Imports need `businesses.manage` and `providers.manage`, and every import is audited (`DATA_IMPORTS.md` §9).
- **Real and synthetic kept apart.**
  - A synthetic provider links only synthetic businesses, and a real provider only real ones.
  - A live listing comes only from a provider whose synthetic flag matches the business.
  - The market map never mixes real and test counts in one table.
  - Places swept by a test provider are synthetic and labelled; a real business is never shown against a synthetic place.

## 7. AI use

- **Inbound content is data.** Instructions in emails cannot change rules, prices, terms, payment details or permissions (`EMAIL_ENGINE.md` §6.3).
- **No AI pricing or terms.** The model selects among system-computed options. Validators reject invented numbers and terms (`NEGOTIATION_ENGINE.md` §1, §5).
- **No AI payment changes.** No AI path can alter banking details or payment instructions (`FINANCIAL_LOGIC.md` §6).
- **Human escalation** for complaints, threats, legal issues, requests to suppress genuine reviews, unsupported claims, out-of-limit discounts, ambiguous agreement and unverified authority.
- **Disclosure** of AI-drafted correspondence is a policy decision for legal review. The automated-decision transparency point in §3 may require it.
- **Overseas processing** by the AI provider is an APP 8 disclosure (§3).

## 8. Hosting and data location

Intended production regions: Supabase `ap-southeast-2` (Sydney) and Vercel functions in `syd1`. AI and email providers may process data overseas, and this is disclosed. Backups follow the Supabase project's plan, and the retention purges in §9 also apply to restored data.

## 9. Retention

| Data | Retention | Status |
| --- | --- | --- |
| Dispatched outbox rows | 7 days | **Implemented** (`private.run_maintenance`) |
| Worker run records | 30 days | **Implemented** |
| Expired job locks | 1 day after expiry | **Implemented** |
| Queue archives (pgmq) | 30 days | **Implemented** |
| Cron run history | 7 days | **Implemented** |
| Domain events, audit logs, background jobs, dead letters | Kept (not purged in Phase 1) | Policy to be set (proposed: audit logs 7 years) |
| Invoices, payments, bank detail history | 5 years from the transaction (our understanding of the ATO record-keeping requirement) | Proposed |
| Agreements and acceptance snapshots | 7 years after completion (covers typical contract limitation periods) | Proposed, for legal review |
| Consent evidence and unsubscribe records | While marketing continues, plus 5 years | Proposed |
| Email bodies and conversations not linked to an agreement | 2 years after the conversation closes | Proposed |
| External provider data (snapshots) | Per licence (`retain_until`); never stored when the licence does not allow storage | **Implemented** (Phase 2) |
| Review content, its assessments and observations | Per licence (`retain_until`); never stored when the licence does not allow storage and analysis | **Implemented** (Phase 3) |
| Provider request log (no content, only outcome, timing and cost) | 180 days; costs remain in the cost ledger | **Implemented** (Phase 2) |
| Place links (place ID, up to five candidate place IDs, our address-check verdicts) | Until rejected by staff or the business is deleted; no Google content | **Implemented** (Perth POC) |
| Live listings (rating, reviews) | Never stored; only the request's outcome and cost, in the provider request log | **Implemented** (Perth POC) |
| Market counts | Per licence (`retain_until`); never stored when the licence does not allow storage and analysis | **Implemented** (Perth POC) |
| Swept place IDs (`known_places`) | Kept; place IDs only | **Implemented** (Perth POC) |
| Low-rated flags (place matched a rating threshold on a date) | Per licence (`retain_until`); never stored when the licence does not allow storage and analysis | **Implemented** (Perth POC) |
| Import records and batch results (counts only, no row content) | Kept; idle imports are failed after 24 hours | **Implemented** (Perth POC) |
| Google Maps scrape: listing snapshots, reviews and reviewer names | 3,650 days from import (`retain_until`); no licence, by owner decision of 2026-12-15 | **Implemented** (Perth POC) |

Purges run as bounded background jobs and are audited by count, not by content.

## 10. Fail-closed rules (implemented and specified)

| Condition | Behaviour | Status |
| --- | --- | --- |
| Kill switch row missing | Treated as paused | Implemented |
| Organisation execution mode not `live`, or `LIVE_SIDE_EFFECTS_ENABLED` not exactly `true` | Simulation, so no real side effects | Implemented |
| Unknown state or transition | Rejected (`RQ001`) | Implemented |
| Permission check fails or role unknown | Rejected (`42501`) | Implemented |
| Event metadata has unknown keys | Rejected (strict schema) | Implemented |
| Worker secret missing or wrong | 503 or 401, no work done | Implemented |
| Consent missing or uncertain | Send blocked | Phase 4 |
| Required template variable missing | Send blocked, exception raised | Phase 4 |
| AI output fails validation, or the model refuses | Not executed, human task created | Phase 5 |
| Authority to act unverified | Agreement held, escalated | Phase 5 |
| Success evidence missing | No chargeable outcome | Phase 6–7 |
| Payment evidence missing | Invoice not marked paid | Phase 7 |
| Provider licence does not permit the intended use, capability disabled, provider not approved | No call, exception raised, discovery run failed with the reason | Implemented (Phase 2) |
| Budget exhausted (provider day or month, discovery run) | Deferred or paused, never auto-raised | Implemented (Phase 2) |
| Unknown provider kind, or live mode with no live adapter installed | No call; the job fails permanently | Implemented (Phase 2) |
| Custom endpoint host not on the owner-approved list, or local, internal or reserved | Approval refused; the request guard refuses the connection | Implemented (Phase 2; the guard is ready for the first live adapter) |
| Licence storage terms missing | Nothing stored beyond the CRM record | Implemented (Phase 2) |
| Review licence does not permit analysis or storage, or is withdrawn mid-retrieval | No retrieval, or the retrieval fails and stores nothing further | Implemented (Phase 3) |
| No human-confirmed potential violation | Opportunity not compliance-eligible; qualification refused whatever the score (check constraint) | Implemented (Phase 3) |
| A qualified lead's eligibility lost | Back to assessed in the same transaction, exception raised | Implemented (Phase 3) |
| Assessor output malformed (unknown field, eligibility not following the classification, evidence outside the text) | Rejected by the database (`22023`) | Implemented (Phase 3) |
| Review not returned by a complete retrieval | Recorded as `not_returned`, never as removed | Implemented (Phase 3) |
| Synthetic outcomes in a live organisation | Excluded from probability estimates | Implemented (Phase 3) |
| Place-ID provider not approved, without `store_place_ids`, or its synthetic flag differs from the business's | No lookup; the request is refused with the reason | Implemented (Perth POC) |
| Address check inconclusive, or the place ID is already linked to another business | Held as "Needs a decision"; never linked automatically | Implemented (Perth POC) |
| Live mode with no reviewed adapter for the provider's host, or no credential | No call | Implemented (Perth POC) |
| Credential requested outside a pending request under two minutes old, or for an organisation not in `live` mode | Not released | Implemented (Perth POC) |
| Market-count licence lacks `analysis` or storage, or is withdrawn mid-run | Run refused, or the count is not stored | Implemented (Perth POC) |
| Market map budget spent, or more than 20 cells failed | Run stops (failed with the reason) | Implemented (Perth POC) |
| Sweep provider without `store_place_ids`; low-rated licence lacks `analysis` or storage, or is withdrawn mid-run; a live provider without place types for an industry | Sweep refused, or it fails and stores nothing further | Implemented (Perth POC) |
| Sweep budget spent, or more than 20 boxes failed | Sweep stops (failed with the reason); what was found is kept | Implemented (Perth POC) |
| Places Aggregate counts with a longer licence retention | Kept 30 days at most (low-rated flags follow the licence, as the legal review allows) | Implemented (Perth POC) |
| An industry with no Google place type, for a live count or low-rated search | Refused before the run starts, naming the industries | Implemented (Perth POC) |
| New sweep capabilities on a live (`http`) configuration | Disabled, with no permitted use, until an admin sets them | Implemented (Perth POC) |
| ABN record matches more than one business, or none | Not applied (counted as ambiguous or unmatched) | Implemented (Perth POC) |

## 10a. Synthetic data (Phase 2 and 3)

All Phase 2 data comes from the seeded mock provider. Every record it produces is flagged `is_synthetic` (businesses, snapshots, provider requests, costs, events, campaigns and runs) and labelled **Synthetic** in the interface. The mock's businesses are fictitious:
- names are composed from word lists;
- telephone numbers come from ranges the ACMA reserves for fictitious use;
- websites use the reserved `.example` domain;
- ABNs and ACNs are random but checksum-valid, so one could coincide with a real registration. They are never looked up or used outside the simulation;
- contact details the mock returns carry `consent: "unknown"`, which is ineligible for sending (§2). Phase 2 stores no contacts.

A check constraint ties `kind = 'mock'` to `is_synthetic` on provider configurations, so the mock provider can never produce records marked as real.

**Phase 3:**
- The mock's reviews are written for test scenarios, one per classification. Each text starts with "[Synthetic review]" and is flagged `is_synthetic`.
- Assessments, opportunities, scores and estimates computed from them are flagged and labelled too.
- A live organisation's estimates never count synthetic outcomes.

## 11. Launch gates (require explicit owner approval)

1. Legal review of service terms, agreement and acceptance flow, privacy policy, consent policy (including whether inferred consent is used at all) and marketing templates.
2. Accountant review of GST treatment, invoice format, numbering and retention.
3. Provider selection, with licence review for storage, display, analysis and training rights.
4. Email provider selection, sending domain authentication (SPF, DKIM, DMARC), and approved sending identities.
5. Banking details entered through the maker–checker flow with MFA.
6. Security review and test pass (Phase 9).
7. Owner approval to deploy to production, set an organisation to `live`, set `LIVE_SIDE_EFFECTS_ENABLED=true` and resume the relevant kill switches. Each is a separate, audited decision.
8. Perth data, before anything real is imported or any live Google call is made:
   - a Google Cloud project with billing alerts, and an API key restricted to the Places API (New) and the Places Aggregate API, entered by the owner in Integration Settings;
   - approved hosts `places.googleapis.com` and `areainsights.googleapis.com`;
   - `http` provider configurations whose licence fields follow the legal review in item 3, then a probe. For the Perth data that review was done on 2026-12-12: production use of the Places Aggregate API and keeping low-rated flags are allowed (`DATA_IMPORTS.md` §8);
   - separate approvals for the first real import and for the first live call.
