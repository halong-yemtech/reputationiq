# Data imports and Google links (Perth data POC)

How to build the business list for a region from open data, link it to Google, and size the market. Perth is the first region. The rules behind this are in `COMPLIANCE.md` §6, `BUSINESS_RULES.md` §2.15–2.18, `PROVIDER_INTERFACE.md` §11 and `AUTOMATION_RULES.md` §12.

## 1. What comes from where

| Need | Source | Stored? |
| --- | --- | --- |
| Businesses: name, address, phone, website, category, location | OpenStreetMap (ODbL 1.0), exported by us | Yes, with attribution |
| ABN and ACN | ABN Bulk Extract (CC BY 3.0 AU), matched to businesses already on record | Yes, with attribution |
| Which Google listing a business is | Google Places Text Search (IDs only) and an address check | The place ID only |
| Google rating and reviews | Google Place Details, fetched when a person asks | Never |
| Google listings and reviews from one Perth scrape (owner decision, 2026-12-15) | scrape.ly export of Google Maps, imported from files (§9) | Yes, for 3,650 days, with no licence |
| How many businesses, by rating band | Google Places Aggregate API counts | Counts only, per licence |
| Every Google place of an industry in an area (place sweep) | Google Places Text Search (IDs only), box by box | The place ID only |
| Which places are rated at or below a threshold (low-rated finder) | Google Places Aggregate API: a count, then the place list when 100 or fewer match | The place ID, plus a dated "matched the threshold" flag, only while the licence allows |

Apart from the one Google Maps scrape the owner chose to store (§9), there is no scraping, and no vendor that resells Google reviews. Imports never create contacts: OpenStreetMap emails are not imported, and a public phone number or website is not consent (`COMPLIANCE.md` §2).

## 2. Order of work

1. **Import OpenStreetMap** for the region (§3). This creates the businesses.
2. **Import the ABN Bulk Extract** (§4). This only adds ABNs to businesses from step 1.
3. **Link to Google:** Data Sources → *Link businesses to Google*. Decide the "Needs a decision" list.
4. **Market map:** Market Map → *Count listings*.
5. **Place sweeps** (§6): Place Sweeps → *Start sweep*. Finds Google places the open data missed, and which places are low-rated.
6. Staff open a business, or a swept place, and press *Show live listing* to see its Google rating and reviews.

Steps 3–6 use the test provider in simulation. Real Google calls need the owner gates in §7.

## 3. OpenStreetMap export

The import panel takes an Overpass API JSON export, converts it in the browser and uploads only the mapped rows.

**Export with Overpass Turbo** (overpass-turbo.eu): run the query once for each tag key, `amenity`, `shop`, `craft`, `office`, `healthcare`, `tourism` and `leisure`, and export each result as raw JSON:

```
[out:json][timeout:300];
nwr["shop"]["name"](around:50000,-31.9523,115.8613);
out center tags;
```

- Replace `shop` with each key in turn. `around:50000` is 50 km from the Perth CBD, the same area the market map counts.
- `out center` gives ways and relations a centre point. The converter needs one for the 50 km filter.
- The converter (`src/lib/imports/osm.ts`) keeps:
  - every named element its rules map to one of the 20 industries;
  - other shops, as retail;
  - other offices and crafts, without an industry, except government, religious and community offices;
  - lodging.
- Benches, schools, parks and the like are skipped and counted.
- Keep to Overpass's fair-use policy: seven queries, run once, are well within it.

**Import:** Data Sources → *Import open data*.
1. Choose *OpenStreetMap*, region "Perth" and state WA (used when a row has no `addr:state`), and keep *Only within 50 km of the Perth CBD* ticked.
2. Choose the file. The panel shows how many rows are ready and why others were skipped. Nothing is sent until *Import*.
3. Upload runs in batches of 250. A failed batch is retried once; a repeated batch is recognised and not applied twice.

Each business is matched against those already on record, exactly like discovery results. Probable duplicates go to the review queue on All Businesses, not into a second record.

## 4. ABN Bulk Extract

1. Download both parts of the ABN Bulk Extract from data.gov.au (dataset "ABN Bulk Extract"). Each part is a zip of XML files, several GB unzipped.
2. Convert them to NDJSON for the region. This streams the XML, so memory stays small:

   ```bash
   pnpm exec tsx --tsconfig tsconfig.json scripts/data/abr-to-ndjson.mts \
     --out perth-abr.ndjson --state WA --from 6000 --to 6199 /path/to/extract/*.xml
   ```

   - The converter keeps active ABNs with a non-individual name (entity name or business name) whose business address is in the state and postcode range.
   - It drops cancelled ABNs, individuals' own names, and records outside the area, and prints the counts.
   - 6000–6199 covers the Perth metropolitan postcodes.
3. Import `perth-abr.ndjson` with dataset *ABN Bulk Extract*. Each row adds its ABN to the one business with the same postcode and a matching name. Rows with no match or more than one match change nothing and are counted.

## 5. Test data

Synthetic samples are in `tests/fixtures/imports/`:
- `perth-sample.overpass.json`: invented Perth businesses, plus rows that should be skipped.
- `abr-sample.xml`: ABR records in the extract's layout, with invented names and checksum-valid synthetic ABNs.

Convert the ABR sample with the command in §4 (path `tests/fixtures/imports/abr-sample.xml`), then import both files with *Test data* ticked. Every business created is marked synthetic, so the test provider can link it and the market map labels its counts.

## 6. Place sweeps and the low-rated finder

Place Sweeps (navigation: Business Intelligence → Place Sweeps) has two searches. Both search the area box by box and keep only place IDs (`known_places`). Names, ratings and reviews are never stored; a person opens a place to see them live.

**Every place (place IDs only).**
- For each industry, Text Search (IDs only) runs over a box once for each of the industry's searches (below). Places found by more than one search are kept once.
- Google returns at most 60 results (three pages of 20) for one search. A box that fills all 60 may hold more, so it is split into four and each quarter is searched.
- Boxes split down to depth 8, about 400 m across for Perth. A box still full at that depth is marked *at the depth limit*.
- Text Search Essentials (IDs Only) is free and unlimited. A Perth sweep of 20 industries (57 searches) is several thousand calls.

**Low-rated places.**
- For each industry and box, the Aggregate API counts places rated from 1.0 up to the threshold (default 3.9).
- If the count is 0, the box is done. If it is 100 or fewer, a second call lists their place IDs; Google returns IDs only up to 100. If it is more than 100, the box is split.
- Each place listed gets a flag in `place_rating_flags`: that it matched the threshold, and on which day. The flag is deleted when the licence's retention period ends (at most 3,650 days, like every licence; §8). A place with no rating is never included.
- About two calls per box. Perth, 20 industries: a few hundred calls, within the 5,000 free each month.

**What the page shows.** Low-rated places, newest first, marked *In CRM* (linked to a business through a place link) or *Not in CRM*; coverage by industry; and recent sweeps. *Live* opens a place's live listing in a side panel.

**Searches and place types per industry.** Built in, so nothing needs entering. Types are from Google's Table A (Places API (New) place types, checked 2026-12-12); the Aggregate API also counts each type's subtypes.

| Industry | Searches (every-place sweep) | Place types (low-rated finder and market map) |
| --- | --- | --- |
| Automotive | mechanic, smash repair, car dealer, tyre shop, car detailing | `car_repair`, `car_dealer`, `car_wash`, `tire_shop`, `auto_parts_store`, `truck_dealer` |
| Restaurants | restaurant, takeaway | `restaurant`, `meal_takeaway`, `fast_food_restaurant` |
| Cafes | cafe, bakery | `cafe`, `coffee_shop`, `bakery` |
| Accommodation | hotel, motel, bed and breakfast, holiday park | `lodging`, `hotel`, `motel`, `bed_and_breakfast`, `guest_house`, `hostel`, `campground`, `rv_park` |
| Real estate | real estate agency | `real_estate_agency` |
| Electrical contractors | electrician, solar installer | `electrician` |
| Plumbing | plumber, gas fitter | `plumber` |
| Building and construction | builder, renovations, carpenter | none |
| Cleaning | cleaning service, commercial cleaning | none |
| Dental | dentist, orthodontist | `dentist`, `dental_clinic` |
| Medical | medical centre, general practitioner, specialist clinic | `doctor`, `medical_clinic`, `medical_center` |
| Allied health | physiotherapist, chiropractor, podiatrist, psychologist | `physiotherapist`, `chiropractor`, `foot_care` |
| Hair and beauty | hair salon, barber, beauty salon, nail salon | `hair_salon`, `barber_shop`, `beauty_salon`, `nail_salon`, `hair_care`, `beautician` |
| Fitness | gym, personal trainer, yoga studio, pilates studio | `gym`, `fitness_center`, `yoga_studio` |
| Legal | lawyer, conveyancer, migration agent | `lawyer` |
| Accounting | accountant, bookkeeper, tax agent | `accounting` |
| Veterinary | vet, dog groomer, pet care | `veterinary_care`, `pet_care` |
| Retail | shop | `store` |
| Removalists | removalist, storage, courier | `moving_company`, `storage`, `courier_service` |
| Landscaping | landscaper, gardener, arborist, pool service | none |

- **No Google type** exists for builders, cleaners or landscapers (Google's `general_contractor` is response-only and cannot be filtered on). The every-place sweep still covers them by search text. The low-rated finder and the market map refuse them for a live provider and name them, rather than count the wrong places.
- Some industries are only partly covered by types. Allied health has no type for psychologists, and the finder cannot see conveyancers or migration agents apart from lawyers.

**Overrides** (Integration Settings → the provider → the capability → *Request parameters (JSON)*):

| Capability | Parameter | Use |
| --- | --- | --- |
| `sweep_place_ids` | `query.<industry>` | Replaces the searches: up to five, separated by `\|`, e.g. `"query.dental": "dentist\|orthodontist\|emergency dentist"`. |
| `sweep_place_ids` | `type.<industry>` | Optional: one Table A type that results must have (strict filtering), applied to all of the industry's searches. |
| `find_rated_places`, `count_places` | `types.<industry>` | Replaces the place types: comma-separated Table A types, e.g. `"types.building": "roofing_contractor,painter"`. |

An invalid override is ignored and the default used. A capability takes at most 30 parameters.

**Test data.** The test provider ignores the search text: every search of an industry returns the same synthetic places, so a test sweep shows the mechanics and the deduplication, not real coverage.

**Limits.** One sweep runs at a time per organisation. A run stops when its budget is spent or after more than 20 failed boxes; at 20,000 boxes it stops splitting. Cancelling keeps what was found.

## 7. Google costs (checked 2026-12-12; confirm on Google's pricing page before going live)

| Call | When | Google SKU | Free each month |
| --- | --- | --- | --- |
| Text Search, IDs only | Once per business linked | Text Search Essentials (IDs Only) | Unlimited |
| Address check (`addressComponents`, `location`) | Up to two per business | Place Details Essentials | 10,000 |
| Live listing (rating, reviews) | Each time a person asks | Place Details Enterprise + Atmosphere | 1,000 |
| Market map count | One per area × industry × band (Perth, 20 industries: 100) | Places Aggregate API, `INSIGHT_COUNT` (US$10 per 1,000) | 5,000 |
| Place sweep page | Up to three per box | Text Search Essentials (IDs Only) | Unlimited |
| Low-rated count and list | One count per box, plus one list when 100 or fewer match | Places Aggregate API, `INSIGHT_COUNT` and `INSIGHT_PLACES` (US$10 per 1,000) | 5,000, shared with the market map |

- Configure each live capability's cost per request in Integration Settings so budgets and the cost ledger are right.
- Provider spending limits cap each day and month; there is no unlimited setting.

## 8. Before anything real (owner gates)

These are separate, explicit owner decisions (`COMPLIANCE.md` §11):

1. **Legal review: done (owner, 2026-12-12).** It covered the OpenStreetMap and ABR licences, the Google Maps Platform terms and the privacy notice. The outcome is below.
2. A Google Cloud project with billing alerts. Then an API key restricted to the Places API (New) and the Places Aggregate API, entered by the owner in Integration Settings (never in chat or files).
3. Approved hosts `places.googleapis.com` and `areainsights.googleapis.com`.
4. Two `http` provider configurations:
   - **Places:** `find_place_ids`, `check_place_match` and `sweep_place_ids` for `discovery`, `get_live_listing` for `display`, and `store_place_ids` on.
   - **Aggregate:** `count_places` and `find_rated_places` for `analysis`, with `may_store` on (the legal review allows it), a retention period, and `store_place_ids` on. The database keeps counts at most 30 days whatever the retention; low-rated flags are kept for the full retention, so set it to how long flags should be kept. The built-in place types apply unless overridden.
5. A probe call, the organisation set to `live`, `LIVE_SIDE_EFFECTS_ENABLED=true`, and the `provider_calls` switch resumed.
6. Approval for the first real import, and separately for the first live Google call.

**Google's terms: what we found (2026-12-12).** Read from Google's policy pages and an archived copy of the Service Specific Terms (last modified 31 March 2025). The current Service Specific Terms page did not load for us; read it in a browser before going live.
- **Place IDs** may be stored indefinitely (Places API and Places Aggregate API policies). This covers `known_places` and place links.
- **Aggregate API counts** ("POI Count") may be cached for 30 consecutive days, only to calculate the customer's own values, and must then be deleted. Counts are therefore never kept longer than 30 days, whatever retention a capability allows.
- **Attribution:** Aggregate API results used as a standalone metric, or as an input to our values, must be attributed to Google Maps. The Market Map and Place Sweeps pages show "Google Maps" for real data.
- **The low-rated flag** is not mentioned. The policies allow caching Google Maps Content "only as expressly permitted", and the terms forbid creating content from it. A flag recording that a place's rating was at or below a threshold may fall under that, so it went to the legal review, which allowed it (below).
- **Pre-GA limit:** the March 2025 terms list the Places Aggregate API as a Pre-GA offering for "a pre-production environment for testing purposes only". The legal review found that the current terms allow production use (below).
- **Other limits** in the same section: Aggregate results must not drive decisions about individuals on housing, employment, credit or insurance, and our values must not stand in for, or allow reverse engineering of, the counts. Neither applies to how we use them.

**Legal review outcome (owner, 2026-12-12).**
- **Places Aggregate API:** the current Service Specific Terms allow production use, so the market map and the low-rated finder may use it for real work once the other gates are passed.
- **Place IDs** may be kept indefinitely (`known_places`, place links).
- **Low-rated flags** may be kept indefinitely. Since migration `20261212001000`, a flag is kept for the full retention period of the `find_rated_places` licence (at most 3,650 days, like every licence). Market counts keep the 30-day limit.
- **OpenStreetMap (ODbL) and ABR (CC BY 3.0 AU)** data may be used internally in the CRM, with attribution.
- **The privacy notice** for business contact data from these sources is cleared.

## 9. The Google Maps scrape (owner decision, 2026-12-15)

**What it is.** The owner collected Google Maps listings and reviews for Perth with scrape.ly (free credits) and decided to store them, so the proof of concept runs on real businesses instead of mock data. The first files held 1,136 listings (search "business Perth, Australia") and 2,143 reviews of 100 of them.

**What this departs from.** Google's terms do not permit scraping Google Maps or storing its content, and the 2026-12-12 plan stored nothing from Google but place IDs. The owner chose to store this data anyway, knowing that. The data has no licence. The licence "None (scraped)" and that statement are recorded with every import, on the source configuration and in the audit log. It is real data, never marked synthetic.

**What is kept.**
- Listings: name, address, phone, website, Google categories, location, rating, review count and place ID. Opening hours, images, owner updates and review distributions are dropped.
- Reviews: rating, text, date and the reviewer's name as Google showed it (the owner chose the full name). Reviewer IDs, profile links, photos, owner replies and review images are dropped.
- Everything is kept for 3,650 days (the owner's choice and the system maximum), then removed by the normal retention jobs.
- Permitted uses: discovery, display and analysis. Not outreach, and not ML training.

**How it is stored.**
- A provider configuration of kind `file`, key `gmaps_scrape`, named "Google Maps scrape (scrape.ly)", is created on the first import and approved at once. A file source is never called: all its capabilities are disabled, a trigger refuses enabling any or changing them, and the adapter runtime does not accept the kind. It cannot be edited, and the only way to stop it is to retire it (approval needs an enabled capability, so it cannot be approved again).
- Listings go through the same ingest and matching as discovery (`import_scraped_listings`), so a scraped business that is already on record (from OpenStreetMap, say) is matched, not duplicated.
- Reviews go to the review cache under one review retrieval per business (`import_scraped_reviews`). When the import finishes, each retrieval is completed:
  - **complete** if the file held at least as many reviews as the listing reported;
  - a **sample** otherwise.

  The rules assessor then assesses the reviews as after any retrieval. A business that already has a retrieval running is skipped.
- It needs `businesses.manage` and `providers.manage`; reviews also need `reviews.analyse`.

**How to import.**
1. Apply the migration to the database (`supabase db push`).
2. Data Sources → *Import the Google Maps scrape*.
3. Choose the listings export, then the reviews export.
4. Tick the acknowledgement and press *Import*. Listings are sent first, in batches of 50, then reviews, in batches of 100, so each request stays under the hosted database's 8-second limit. A batch sent twice is applied once.
5. After the import, delete the export files from the machine; the CRM holds what it needs.

**Businesses without reviews removed (2026-12-15).** The free credits covered reviews for only 100 of the 1,130 businesses imported. At the owner's request, the other 1,030 are removed by `scripts/data/remove-scraped-listings-without-reviews.sql`, which the owner runs once by hand in the Supabase SQL editor: 731 whose Google reviews were not collected and 299 with no Google reviews. It is not a migration, so it never runs on its own against later imports. It removes only real businesses from this source that have no cached review and no CRM work (opportunity, client, contact, conversation, email, quotation, agreement, invoice, case and so on) and no merge history; anything else is kept. Their identifiers, snapshots and website checks go with them. One audit entry (`business.removed_without_reviews`) lists the removed place IDs. Importing the same listings export again would add them back, so import only listings whose reviews are in the reviews export.

**Reversing it.** Retire the source to stop further imports. Removing the stored data needs a deletion of its `review_cache` rows, `external_business_snapshots` rows and the businesses it created; there is no button for this yet.
