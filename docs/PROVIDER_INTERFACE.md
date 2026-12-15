# Provider interface

How the CRM talks to external business-data providers (specification §4, §5, §18), without depending on any one of them.

**Status (Phase 2).** The interface, capability registry, configuration UI, guarded call path, usage and cost tracking, and the deterministic mock provider are **implemented and tested**. **No external provider has been selected and no live adapter exists.** In simulation every configuration, including an HTTP one, is served by the mock provider with synthetic data. In live mode an HTTP configuration fails closed with "No live adapter is installed" (`src/lib/providers/registry.ts`). Reviews and review-status monitoring exist in the interface and the mock only. Nothing stores reviews yet (Phase 3).

| Piece | Where |
| --- | --- |
| Interface and normalised types | `src/lib/providers/types.ts` |
| Capability registry (labels, cost categories) | `src/lib/providers/capabilities.ts`, table `provider_capabilities` |
| Response-mapping interpreter | `src/lib/providers/mapping.ts` |
| Mock provider | `src/lib/providers/mock/` |
| Adapter resolution (simulation vs live) | `src/lib/providers/registry.ts` |
| Guarded call path | `private.provider_call_begin` / `provider_call_finish` (`supabase/migrations/20261211000600_providers.sql`), used by `discovery_begin_page` and `business_refresh_begin` |
| Handler helpers (timeout, error mapping) | `src/lib/jobs/handlers/provider-call.ts` |
| Outbound request guard for future adapters | `src/server/http/safe-fetch.ts` |
| Settings UI | `/admin/integrations` (configs, capabilities, credentials, destinations); `/providers` (health, usage, spend) |

## 1. Rules

1. **No hardcoded provider.** Business logic depends only on `BusinessDataProvider` and the normalised types.
2. **Mock until chosen.** `MockBusinessDataProvider` is the only adapter until the owner selects a provider and supplies credentials. We do not write adapter code for an API whose documentation and terms we have not reviewed.
3. **A licence check comes before any data use.** A subscription does not grant unrestricted rights to collect, store, analyse or reuse Google review content. Each capability declares its permitted uses, storage permission and retention, and `provider_call_begin` refuses a call whose intended use is not listed.
4. **Secrets stay on the server.** Credentials live in Supabase Vault. `credential_secret_id` is excluded from the column grant to `authenticated`, so the browser cannot select it. The UI can write or replace a credential but never read it back, and audit entries record only that it changed.
5. **Only approved destinations.** Base URLs must use a host on the owner-managed `provider_allowed_hosts` list, and a live adapter must send requests through the SSRF guard (§6).
6. **Fail closed.** A disabled capability, an unlisted use, a missing credential, an unapproved configuration, an exhausted budget, an open circuit or a paused switch all mean *do not call*.
7. **A missing review is not a removed review.** `getReviewStatus` reports `returned`, `not_returned` or `unknown`. There is deliberately no "removed" value (`BUSINESS_RULES.md` §4.9).

## 2. The interface

```ts
interface BusinessDataProvider {
  readonly key: string;
  readonly isSynthetic: boolean;
  searchBusinesses(query: SearchQuery, ctx: CallContext): Promise<ProviderResponse<Page<NormalisedBusiness>>>;
  getBusinessDetails(id: string, ctx: CallContext): Promise<ProviderResponse<BusinessDetails>>;
  getBusinessLocations(id: string, ctx: CallContext): Promise<ProviderResponse<BusinessLocation[]>>;
  getBusinessContacts(id: string, ctx: CallContext): Promise<ProviderResponse<BusinessContact[]>>;
  getBusinessReviews(id: string, pageToken: string | null, ctx: CallContext): Promise<ProviderResponse<Page<ProviderReview>>>;
  getReviewStatus(id: string, reviewId: string, ctx: CallContext): Promise<ProviderResponse<ReviewStatus>>;
  getBusinessRating(id: string, ctx: CallContext): Promise<ProviderResponse<{ rating: number | null }>>;
  getReviewCount(id: string, ctx: CallContext): Promise<ProviderResponse<{ review_count: number }>>;
  refreshBusiness(id: string, ctx: CallContext): Promise<ProviderResponse<BusinessDetails>>;
  getProviderUsage(ctx: CallContext): Promise<ProviderResponse<ProviderUsage>>;
  getProviderHealth(ctx: CallContext): Promise<ProviderResponse<ProviderHealth>>;
  // Perth data POC (§11)
  findPlaceIds(query: PlaceQuery, ctx: CallContext): Promise<ProviderResponse<PlaceCandidates>>;
  checkPlaceMatch(placeId: string, query: PlaceQuery, ctx: CallContext): Promise<ProviderResponse<PlaceMatch>>;
  getLiveListing(placeId: string, ctx: CallContext): Promise<ProviderResponse<LiveListing>>;
  countPlaces(query: AreaCountQuery, ctx: CallContext): Promise<ProviderResponse<PlaceCount>>;
  // Place sweeps and the low-rated finder (§11)
  sweepPlaceIds(query: PlaceSweepQuery, ctx: CallContext): Promise<ProviderResponse<PlaceIdPage>>;
  countPlacesInRect(query: RatedRectQuery, ctx: CallContext): Promise<ProviderResponse<PlaceCount>>;
  listPlacesInRect(query: RatedRectQuery, ctx: CallContext): Promise<ProviderResponse<RatedPlaceList>>;
}

type ProviderResponse<T> =
  | { kind: "ok"; data: T; latencyMs: number }
  | { kind: "not_found"; latencyMs: number }
  | { kind: "pending"; latencyMs: number; retryAfterSeconds: number };

interface Page<T> { items: T[]; next_page_token: string | null; completeness: "complete" | "partial" }
interface CallContext { signal: AbortSignal; attempt: number }
```

Failures are thrown as `ProviderError(kind)` with `kind` one of `unavailable`, `rate_limited`, `timeout`, `unauthorised`, `invalid_request`, `invalid_response` or `not_supported`.

The intended data use is not part of `CallContext`. It is passed to `provider_call_begin`, which checks it against the capability's `permitted_uses` **before** the adapter is invoked. Discovery calls use `discovery` and refreshes use `display`.

### Normalised types

| Type | Key fields | Notes |
| --- | --- | --- |
| `NormalisedBusiness` | `provider_business_id`, `name`, street/suburb/state/postcode, `phone`, `website`, `categories[]`, `abn`, `acn`, `place_id`, `rating`, `review_count`, lat/long, `is_synthetic`, `completeness` | Strict Zod schema; anything outside it is rejected, not coerced |
| `BusinessDetails` | Listing fields plus `legal_name` and `locations[]` | |
| `BusinessContact` | `kind` (`phone`, `email`, `website`, `contact_form`), `value`, `source: "published_listing"`, `consent: "unknown"` | **Consent is always `unknown`.** A published contact point is never consent (§4 compliance) |
| `ProviderReview` | `provider_review_id`, `rating` 1–5, `text`, `published_at`, `author_label`, `is_synthetic` | Not stored in Phase 2 |
| `ReviewStatus` | `provider_review_id`, `observation` (`returned`, `not_returned`, `unknown`), `observed_at` | An observation, never an outcome |

## 3. Capability registry

Table `provider_capabilities`: one row per `(provider_config_id, capability)` for all seventeen capabilities (the eleven of Phase 2 plus the six in §11), seeded from `private.default_provider_capabilities(kind)` when a configuration is created.

| Column | Meaning |
| --- | --- |
| `is_enabled` | Admin toggle. A disabled capability is never called |
| `endpoint_path`, `http_method`, `request_params` | HTTP only. Relative to the approved base URL; validated by `private.valid_endpoint_path` and `validate_request_params` |
| `response_mapping` | HTTP only. Paths such as `$.results[*]` onto the fields of `NormalisedBusiness`. Validated by `private.validate_response_mapping` and interpreted by `applyResponseMapping`, never evaluated as code. Items that fail the schema are reported as rejected, not kept |
| `pagination`, `pagination_params` | `none`, `cursor`, `page_number`, `offset_limit` or `link_header` |
| `cost_micros_per_request` | Integer AUD micros. Used for the budget pre-check (reserved while pending) and the recorded cost |
| `permitted_uses` | Subset of `discovery`, `display`, `analysis`, `monitoring`, `outreach`, `ml_training`. Empty means no use |
| `may_store`, `retention_days` | Storing requires a retention period (enforced in SQL and the form) |
| `freshness_seconds` | How long results stay fresh. Re-sweeping or refreshing inside this window is skipped at no cost unless staff explicitly choose otherwise |
| `is_async` | Whether responses may be `pending` |

The Integration Settings page includes a **mapping tester**. It applies a capability's mapping to a pasted sample response in the browser, using the same interpreter the worker uses. Nothing is sent to the provider or to the server.

## 4. Provider configuration

`/admin/integrations` (permission `providers.manage`: owner and admin) edits `provider_configs` through `upsert_provider_config`, `set_provider_status` and `set_provider_credential`. Each RPC checks permission, validates input, writes `audit_logs` and publishes `provider.config_changed` in one transaction.

| Field | Validation (SQL is authoritative; the form mirrors it) |
| --- | --- |
| Key, name, type (`mock` or `http`; `file` is created only by an import, below) | Key `^[a-z][a-z0-9_]{1,39}$`, unique per organisation. Key and type cannot change after creation |
| Base URL | `https://` with a lowercase host on `provider_allowed_hosts`; no port, user info, query or fragment |
| Authentication | `none`, `api_key_header`, `api_key_query`, `bearer`, `basic` or `oauth2_client_credentials`, plus a header or parameter name |
| Credential | Write-only, 8–4,096 printable characters, stored in Vault. Only `credential_set_at` is shown |
| Timeout | 1,000–**25,000 ms**. The cap keeps a call (plus the 2 s safety margin) inside a 45 s worker run |
| Rate limits | Per minute (1–6,000), per day, and maximum concurrent requests |
| Spending limits | Daily and monthly in AUD micros, both required (monthly ≥ daily). **There is no unlimited setting** |
| Currency and FX rate | Three-letter code; a non-AUD currency needs an FX rate to AUD |
| Status | `draft → approved → suspended → retired` (state machine `provider_config`). Approval requires an approved destination, a credential when authentication is used, and at least one enabled capability with permitted uses. Suspending or retiring needs a reason |

Changing the address, authentication or capabilities of an approved or suspended HTTP configuration returns it to `draft` (`reverted_to_draft`), so a changed integration is re-approved before use. Removing an approved destination suspends every approved configuration that uses it.

**File sources (type `file`).** A third type records where imported data came from without being callable. The only one is the Google Maps scrape (`gmaps_scrape`, owner decision of 2026-12-15, `DATA_IMPORTS.md` §9).
- It is created and approved by its first import, never through the form.
- Every capability is disabled. Triggers refuse enabling a capability or changing one, and refuse any edit to the configuration except its status.
- `providerRuntimeSchema` does not accept the type, so a call to it fails before an adapter is chosen.
- Its capability rows carry the permitted uses and retention for the stored data.
- Approval needs an enabled capability, so a file source cannot be approved again once stopped. The only status action offered is *Retire*.

## 5. Calling a provider (the guarded path)

Provider calls run only in job handlers (`discovery.fetch_page`, `business.refresh`) with `controlKeys: ["all_automation", "provider_calls"]`. The handlers use `dependencyKey: null` because each call's circuit is checked per provider inside `provider_call_begin`, after failover has chosen the provider. In order:

1. **Kill switches.** The worker skips the job while `all_automation` or `provider_calls` is paused.
2. **`provider_call_begin`** (one transaction, serialised per provider by locking its configuration row):
   1. configuration exists and is `approved`; credential present if needed;
   2. capability enabled; **intended use in `permitted_uses`** (otherwise reject with an exception record);
   3. idempotency: the key includes the job's lease token, so a retried or deferred attempt gets a new request while a replay of the same attempt reuses it;
   4. requests in the last 60 s < per-minute limit; today's requests < daily limit; pending requests < concurrency → otherwise **defer** (the job is rescheduled without using an attempt);
   5. today's and this month's spend (finished plus reserved) + estimate ≤ limit → otherwise **defer** to the next window and raise an exception. **Limits are never raised automatically**;
   6. circuit breaker `provider:<key>` last, so a deferral above never uses up a half-open probe;
   7. insert a `pending` `provider_requests` row that reserves the estimated cost.
3. **Execution mode and adapter.** `resolveExecutionMode(org.execution_mode, LIVE_SIDE_EFFECTS_ENABLED)` then `resolveBusinessDataProvider`. Simulation always gets the mock. Live with an HTTP configuration currently throws `not_supported`.
4. **Call** with `AbortSignal.any([job signal, timeout])` capped at 25 s.
5. **`provider_call_finish`**: outcome, HTTP status, latency, actual cost recorded through `record_cost_event` (AUD micros, `is_synthetic` carried through) and the circuit result. The request row keeps no payloads or personal data. Errors are stored truncated and sanitised.

### Error mapping (`failProviderCall`)

| Adapter error | Request outcome | Worker behaviour |
| --- | --- | --- |
| `rate_limited` (429) | `rate_limited` | `DeferJob(retryAfter)`: no attempt used |
| `unavailable` (5xx, network) | `error` | `RetryableError`: backoff, counts toward the circuit |
| `timeout` | `timeout` | `RetryableError` |
| `unauthorised` | `auth_failed` | `PermanentError`: dead letter plus exception |
| `invalid_response` | `invalid_response` | `RetryableError` (an API change shows up as repeated failures and an open circuit) |
| `invalid_request`, `not_supported` | `not_sent` | `PermanentError` |
| `not_found` result | `not_found` | Normal outcome (for refresh: "not found at provider", never "closed" or "removed") |

On a discovery page's final attempt the handler marks the run failed with a reason, so a run never stays "running" behind a dead-lettered job.

## 6. SSRF protection

Custom base URLs come from an admin form and are treated as untrusted:

1. **Allowlist (implemented, database).** The host must exactly match an entry in `provider_allowed_hosts`. Only an owner can add or remove entries (`set_provider_allowed_host`, rank check plus audit). Wildcards, IP literals, ports, paths and reserved names (`localhost`, `.local`, `.internal`, `.test`, `.example` and others) are rejected.
2. **Request guard (implemented, `src/server/http/safe-fetch.ts`, not yet used because no live adapter exists).** `safeFetchJson`:
   - `https:` on port 443 only, with no credentials in the URL and no IP-literal hosts;
   - resolves DNS itself and refuses the host if **any** answer is loopback, private, link-local (including `169.254.169.254`), CGNAT, multicast, documentation, benchmarking or reserved, or an IPv4-mapped, NAT64, 6to4 or Teredo form of one;
   - pins the checked address into the socket's `lookup`, so there is no DNS rebinding window. TLS still verifies the hostname;
   - follows at most 3 redirects, each re-validated, and only to the same host;
   - requires a JSON content type and caps the response (default 5 MB) and the total time;
   - refuses `Host`, cookie, hop-by-hop and forwarding headers and header injection.
3. **No direct network calls in provider code.** `tests/unit/safe-fetch.test.ts` fails if any file under `src/lib/providers`, `src/lib/jobs` or `src/server/providers` uses `fetch`, `http(s)`, axios, undici, XHR or WebSocket directly.

## 7. Data handling and licences

- **Two storage tiers.** Canonical CRM records (`businesses`, `business_identifiers`, `business_locations`, `legal_entities`) are kept apart from provider data (`external_business_snapshots`), which carries `provider_key`, `capability`, `permitted_uses`, `fetched_at` and `retain_until`. Snapshots are written only when the capability's `may_store` is true, and are hidden from reads once `retain_until` passes. `run_maintenance` deletes expired snapshots in bounded batches.
- **Place IDs** are stored as identifiers only when the configuration's `store_place_ids` is true.
- **No training on Google-sourced content** unless the provider's terms explicitly permit it. `ml_training` is never a default permitted use, and the form warns when it is ticked.
- **Usage log retention:** `provider_requests` rows are deleted after 180 days.
- **Reviews (Phase 3).** `get_business_reviews` is called with the intended use `analysis`. Before a retrieval starts and again before every page, the database requires that the capability lists `analysis`, has `may_store` and has a retention period.
  - Reviews go to `review_cache`, apart from CRM records, with `permitted_uses` and `retain_until` from the capability, and are purged with their assessments when retention ends.
  - A page's `completeness` must be `complete` or `partial`. A retrieval is `complete` only if every page said `complete` and the last page had no next token. Otherwise it is a `sample` and is labelled as one.
  - Reviews a complete retrieval did not return are recorded as `not_returned`, never as removed.

## 8. Health, usage and cost monitoring

`get_provider_overview` (shown on `/providers`) reports for each configuration: status, circuit state, requests today and this month, requests in the last minute against the per-minute limit, pending requests, spend today and this month against the limits, 24-hour failures, p50/p95 latency of successful calls, and the last request time. Recent requests are listed with outcome, latency, cost (an estimate while pending) and what they were for.

Not yet built: reconciling a provider's self-reported usage (`getProviderUsage`) against our counts, which waits for a real provider.

## 9. Mock provider

`MockBusinessDataProvider` (`src/lib/providers/mock/`) is deterministic and labelled synthetic:

- **Seeded world.** The same seed, key and query always return the same businesses. They are built from real Australian suburbs and postcodes with fictitious names, `.example` domains, phone numbers from ACMA's fictitious ranges, and ABNs and ACNs that pass the checksum but are marked synthetic. Every item has `is_synthetic = true`, every review text starts with "[Synthetic review]", and the UI shows a "Synthetic" badge.
- **Realistic quirks.** Paging with opaque tokens bound to the search, an occasional repeated result at a page boundary, duplicate listings across pages (formatting variants that match deterministically, and near-duplicates that go to the review queue), detail drift between calls, and reviews that are temporarily not returned.
- **Fault injection (per provider configuration):** failure rate, rate-limit rate (429 with `Retry-After` 30 s), latency, and a downtime switch. Faults are deterministic per attempt, so retries can succeed.
- **Contacts** always carry `consent: "unknown"`.
- **Reviews.**
  - Up to 40 per listing (`MOCK_REVIEW_CAP`), 10 per page. A listing with more is returned as `partial`, so the sample path is exercised.
  - Texts come from scenario templates, one or more per classification (`src/lib/providers/mock/reviews.ts`), so the assessor can be tested against known answers.
  - Rating-only reviews are included.
  - `missing_review_rate` (default 0.02) makes reviews temporarily not returned.

## 10. Adding a real provider (checklist)

1. The owner selects the provider and confirms the commercial terms. Its **terms of service and data licence are reviewed** for storage, retention, display, analysis and training rights.
2. An owner adds its host under Integration Settings → Approved destinations.
3. Implement the adapter in `src/server/providers/<key>.ts` (server-only) using `safeFetchJson`, against recorded fixtures (no live calls in tests). It must pass the same tests as the mock: normalisation, pagination, error mapping, completeness. Register it with `registerLiveAdapter(host, factory)` in `src/server/providers/index.ts`; it is used in live mode only, for configurations whose base URL has that host.
4. Create the configuration as a draft with its capabilities, permitted uses and retention; set the credential; use the mapping tester on documented sample responses.
5. An admin approves the configuration. Live calls additionally need the organisation in `live` mode, `LIVE_SIDE_EFFECTS_ENABLED=true` and the `provider_calls` switch resumed. These are separate decisions by the owner.

## 11. Place IDs, live listings and counts (Perth data POC)

Six capabilities let the CRM use Google without storing Google content. Only place IDs are stored, as Google's terms allow; everything else is compared in memory, shown and discarded, or reduced to a count.

| Capability | Method | Intended use | What is kept | Mock cost |
| --- | --- | --- | --- | --- |
| `find_place_ids` | `findPlaceIds(query)` | `discovery` | Up to five candidate place IDs | 0 (Google's IDs-only Text Search is free) |
| `check_place_match` | `checkPlaceMatch(placeId, query)` | `discovery` | Our verdict (`match`, `unsure` or `mismatch`), yes/no for postcode, street number and street, and a distance band | A$0.005 |
| `get_live_listing` | `getLiveListing(placeId)` | `display` | Nothing (outcome and cost only) | A$0.04 |
| `count_places` | `countPlaces({area, industry, band})` | `analysis` | The count, per licence (`may_store`, `retain_until`) | A$0.015 |
| `sweep_place_ids` | `sweepPlaceIds({area, rect, industry, text_query, included_type, page_token})` | `discovery` | Place IDs (`known_places`) | 0 (IDs-only Text Search is free) |
| `find_rated_places` | `countPlacesInRect(query)`, then `listPlacesInRect(query)` | `analysis` | Place IDs, and a dated "matched the threshold" flag per licence (`place_rating_flags.retain_until`) | A$0.015 per call |

**Types** (`src/lib/providers/types.ts`):
- `PlaceQuery`: the business's own name and address.
- `PlaceCandidates`: `{ place_ids }`. Each ID must match `^[A-Za-z0-9_-]{1,300}$`.
- `PlaceMatch`: the verdict and checks above. It is computed by `comparePlace` (`src/lib/places/match.ts`) inside the adapter, so the provider's address never leaves the worker.
- `LiveListing`: `place_id`, `name`, `rating`, `review_count`, `maps_url`, at most five `reviews`, and `attributions`, which must be shown.
- `PlaceCount`: `{ count }`.
- `GeoRect`: `{ south, west, north, east }`, a box in degrees.
- `PlaceIdPage`: `{ place_ids (≤ 20), next_page_token }`.
- `RatedRectQuery`: area, box, industry, `min_rating`, `max_rating` and the provider's `included_types`.
- `RatedPlaceList`: `{ place_ids (≤ 100) }` (`RATED_PLACES_LIST_MAX`). Google lists IDs only when 100 or fewer match, so the finder counts first.

**Flows:**
- **Linking.** One `place.link_business` job per business (`AUTOMATION_RULES.md` §12): find, then check the best candidates, then link, leave for a decision, or record no match.
  - The provider is chosen by `private.place_link_provider`: approved, `store_place_ids`, both capabilities enabled for `discovery`, and the same synthetic flag as the business.
- **Live listing.** The `loadLiveListing` server action:
  1. `live_listing_begin` checks `reviews.read`, a linked place ID and a matching provider, and opens a pending request.
  2. The adapter is called with a 12-second cap.
  3. `live_listing_finish` records the outcome and cost. The listing is returned to the browser only.
- **Market map.** One `market.count_cell` job per area × industry × band (`AUTOMATION_RULES.md` §12).
  - Band 0 is every rated listing, and bands 1–4 partition it: under 3.0, 3.0–3.9, 4.0–4.4, and 4.5 and above.
  - HTTP configurations use the built-in place types for each industry, or the request parameter `types.<industry_key>` (a comma-separated list of Table A types, for example `types.cafes` = `cafe,coffee_shop`). An industry with neither is refused when the run starts (fail closed).
- **Place sweeps.** One `place.sweep_cell` job per box (`AUTOMATION_RULES.md` §12; how to run it: `DATA_IMPORTS.md` §6).
  - *Every place:* up to three `sweepPlaceIds` pages per box. The page token stays in the worker's memory. 60 results means the box may hold more, so it is split into four.
  - *Low-rated:* `countPlacesInRect` with a 1.0 to threshold rating filter. 0 closes the box, more than 100 splits it, otherwise `listPlacesInRect` returns the IDs.
  - `start_place_sweep` requires `store_place_ids`, and for the finder `analysis`, `may_store` and a retention period.
  - Searches and place types per industry are built in (`private.default_place_queries`, `private.default_place_types`; table in `DATA_IMPORTS.md` §6). Request parameters `query.<industry>` (up to five searches separated by `|`), `type.<industry>` and `types.<industry>` override them. An ID sweep starts one box per industry and search.
  - For an HTTP configuration, an industry with no place type (builders, cleaners, landscapers) is refused before a low-rated sweep or market map starts.
  - Places Aggregate counts are kept 30 days at most (`private.aggregate_retention_days`), as Google's terms allow. Low-rated flags are kept for the licence's retention period, as the owner's legal review allows (`20261212001000`).
  - `place_live_begin` opens a live listing for a swept place (it need not be in the CRM); `live_listing_finish` records it.

**Live adapters** (`src/server/providers/google-places.ts`, server-only, registered in `src/server/providers/index.ts`):

| Host | Adapter | Calls |
| --- | --- | --- |
| `places.googleapis.com` | `GooglePlacesAdapter` | `POST /v1/places:searchText` with field mask `places.id`, region AU, page size 5 and a location bias; `GET /v1/places/{id}` with `addressComponents,location` for the check; the same with `id,displayName,rating,userRatingCount,googleMapsUri,reviews` for a live listing |
| `places.googleapis.com` (sweeps) | `GooglePlacesAdapter.sweepPlaceIds` | `POST /v1/places:searchText` with field mask `places.id,nextPageToken`, page size 20, region AU, a `locationRestriction` rectangle, and `includedType` with strict filtering when set |
| `areainsights.googleapis.com` | `GoogleAggregateAdapter` | `POST /v1:computeInsights` with `INSIGHT_COUNT`, a circle, a type filter and a rating filter; for the finder, the same over a box (`customArea` polygon, counter-clockwise and closed) with `INSIGHT_COUNT`, then `INSIGHT_PLACES` |

- Every other method throws `not_supported`.
- The API key is read just in time. `provider_live_credential` releases it only for a pending request under two minutes old, in a `live` organisation, for an approved `http` configuration.
- HTTP status mapping: 429 → `rate_limited`, 401 and 403 → `unauthorised`, 400 → `invalid_request`, 5xx → `unavailable`.
- No live call has been made. The adapters follow Google's published API reference and have not been exercised against the real service.

**Mock.**
- Place IDs look like `synplace_<8 hex>_<rank>`. About 8% of businesses have no candidates, and the chance that a candidate matches falls with its rank.
- Live listings reuse the synthetic review templates.
- Counts come from per-100,000-resident rates by industry, scaled by the area's population and split across the bands so they add up.
- Mock place IDs never produce a Google Maps link.
- Sweeps search a synthetic world per area and industry: places scattered over the area's circle (`synsweep_<tag>_<n>_<hex>`), as many as the market map's per-100,000 rate implies, about 6% unrated, with ratings drawn so the bands match the market map. The 60-result cap and page tokens behave like Google's. A swept place's live listing uses the same rating.
