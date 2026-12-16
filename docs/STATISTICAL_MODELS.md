# Statistical models

Every formula, denominator, assumption, method, uncertainty interval and known limitation used for measurement, estimation and forecasting (specification §24–32).

> **2026-12-16:** the Phase 8 analytics (funnel, cohorts, survival, A/B tests, Monte Carlo forecasts, unit economics, profitability) and the hourly estimate refresh were removed with the move to the simpler order flow (`ORDER_FLOW.md`). Staff now see plain sales figures by day, week and month (`get_sales_stats`). What remains in code from this document: §5 (Wilson, Beta-Binomial, shrinkage) and §6.1–6.2 for opportunity scoring, and §13. The rest is kept as reference.

**Status.**

| Part | Status |
| --- | --- |
| §13 Operational formulas (retry backoff, cost FX conversion, health thresholds, load measurement) | **Implemented and tested** in Phase 1 |
| §5 Wilson, Beta-Binomial, shrinkage; §6.1–6.2 expected value; opportunity score | **Implemented and tested** in Phase 3 (§15) |
| §3–§4 funnel, §7 survival, §8 experiments, §9 forecasting, §10 validation, §6.3 unit economics | **Specified, not implemented.** Phase 8 |

Until an analytic is implemented and validated against the test cases in §14, the UI shows no numbers for it.

---

## 1. Principles

1. **Every rate shows its numerator, denominator, unit of analysis, observation period and as-of date.**
2. **Never mix units.** Business-level, contact-level, message-level, review-case-level and invoice-level counts are never combined in one ratio.
3. **Pending is not failure.** Every stage reports successes, failures and pending separately. Rates on immature cohorts use survival methods (§7) or are withheld.
4. **Compare like with like.** Cohorts are compared at the same age (time since the cohort's anchor event), never cumulative-to-date across cohorts of different ages.
5. **Show uncertainty.** Every proportion has an interval. Small samples are shrunk (§5) and flagged. One success from one trial is never shown as "100%".
6. **Synthetic data is excluded** (`is_synthetic = true`) from every real analytic and is shown only inside simulation views, labelled.
7. **Lawful data only.** Only operational data we are permitted to use. No model is trained on Google-sourced content unless the applicable terms explicitly allow it (§10.5).
8. **Estimates are not guarantees.** Forecasts and expected values are labelled as estimates.
9. **AI confidence is not probability.** Model self-reported confidence is never used as a probability (§10.6).

## 2. Units of analysis

| Unit | Identity | Used for |
| --- | --- | --- |
| Business (prospect) | Canonical business id | Qualification, reply, positive reply, agreement, end-to-end conversion |
| Contact | Contact id | Eligibility, suppression |
| Message | Email message id | Delivery, bounce, complaint |
| Review case | Case id | Submission, decision, success |
| Invoice | Invoice id | Collection, days to pay |
| Customer | Customer (business) with ≥ 1 accepted agreement | Paying customers, revenue per customer |

"Unique responding prospects" counts businesses, not messages and not contacts: two contacts at one business replying count once.

## 3. Stage measures (§24)

For each stage `k` and cohort `C` (units whose anchor event fell in a period), as of time `τ`:

| Measure | Definition |
| --- | --- |
| Population `N_k` | Units that reached the stage's entry event |
| Eligible `E_k` | Units in `N_k` that met the stage's eligibility rules (for example consent for outreach) |
| Attempts `A_k` | Eligible units on which the stage action was performed |
| Successes `S_k` | Attempts with the success outcome by `τ` |
| Failures `F_k` | Attempts with a final non-success outcome by `τ` |
| Pending `P_k` | `A_k − S_k − F_k` (no final outcome yet) |
| Conversion probability | Mature cohort: `S_k / A_k`. Immature cohort: Kaplan–Meier or cumulative incidence at a fixed horizon `h` (§7) |
| Processing duration | Time from entry to outcome. Descriptive statistics over completed units plus Kaplan–Meier including pending (censored) units |
| Average cost | `Σ cost attributed to stage k in C / A_k` |
| Median cost | Median of per-unit attributed cost |
| Revenue | Invoiced revenue excluding GST attributed to units in `C` |
| Expected revenue | §6 |
| Contribution margin | `(collected revenue ex GST − variable costs) / collected revenue ex GST` |
| Uncertainty | Wilson interval (§5.1) and Beta posterior credible interval (§5.2) |

**Why not `S/(S+F)` on immature cohorts:** fast outcomes are not representative of slow ones (for example quick rejections against slow removals), so the rate among resolved units is biased while many are pending. It is shown only next to the pending count and labelled "among resolved".

**Cohort maturity.** A cohort is *mature for horizon `h`* when `τ − anchor ≥ h` for every unit in it. Mature-cohort rates use the full window `h`. Default horizons (configurable, versioned): reply 30 days, agreement 45 days from positive reply, decision 120 days from submission, payment 60 days from issue.

**Segments** (§24): industry, state, city, business size, contact source, data provider, campaign, template, template version, negotiation strategy, pricing tier, acquisition date, review policy category, evidence quality, case age. A segment is a filter on the cohort. Its estimates use shrinkage (§5.3). Segment comparisons follow §8.6 (multiple comparisons) and note Simpson's paradox: a segment difference can reverse after conditioning on mix (for example industry mix by campaign), so the segment explorer shows the mix next to every comparison.

## 4. Conversion funnel (§25)

| Metric | Numerator | Denominator | Unit | Anchor | Notes |
| --- | --- | --- | --- | --- | --- |
| Discovery qualification rate | Qualified opportunities | Businesses evaluated | Business | Evaluation date | "Evaluated" = assessment completed, not merely discovered |
| Delivery rate | Delivered emails | Emails sent | Message | Send date | Messages with no final status within 72 h are pending, not failed |
| Reply rate | Unique responding prospects | Unique delivered prospects | Business | First delivery date | Reply within the horizon (30 d). Automatic replies and out-of-office excluded |
| Positive reply rate | Positive responding prospects | Responding prospects | Business | First reply date | Positive = interested, asking for price, requesting information, ready to proceed, negotiating, counteroffer (mapping versioned) |
| Agreement conversion rate | Businesses with an accepted agreement | Positive responding prospects | Business | First positive reply date | Horizon 45 d |
| Case submission rate | Submitted eligible cases | Eligible cases in accepted agreements | Review case | Agreement acceptance date | |
| Resolved-case success rate | Verified successful cases | Cases with a final decision | Review case | Submission date | Final = `removal_verified` or closed unsuccessful after appeal options end. Report pending separately |
| Payment collection rate | Paid invoices | Issued eligible invoices in mature cohorts | Invoice | Issue date | Mature = issued ≥ terms + 30 d ago. An amount-weighted variant `collected cents / invoiced cents` is shown alongside |
| End-to-end customer conversion | Unique paying customers | Unique businesses discovered | Business | Discovery date (same cohort) | Long horizon (180 d). Shown by cohort age |

Classification error: positive and negative reply categories come from AI classification with human correction. A monthly human-verified sample estimates the misclassification rate. If it exceeds 5%, metrics depending on it are flagged.

## 5. Proportions: intervals and Bayesian estimation (§26)

### 5.1 Wilson score interval (frequentist)

For `x` successes in `n` trials, `p̂ = x/n`, `z = 1.959964` (95%):

```
centre     = (p̂ + z²/(2n)) / (1 + z²/n)
half_width = (z / (1 + z²/n)) × √( p̂(1−p̂)/n + z²/(4n²) )
interval   = [centre − half_width, centre + half_width]
```

Chosen over the Wald interval because Wald collapses to zero width at `x = 0` or `x = n` and has poor coverage for small `n`. `n = 0` → "no data", never 0%.

### 5.2 Beta-Binomial model

Outcomes in a segment are modelled as independent Bernoulli trials with an unknown probability `p`, and `p ~ Beta(α₀, β₀)`.

```
Posterior α = α₀ + s        (s = observed successes)
Posterior β = β₀ + f        (f = observed failures; pending excluded)
Posterior mean   = α / (α + β)
Posterior var    = αβ / ((α + β)² (α + β + 1))
Posterior mode   = (α − 1)/(α + β − 2)      for α, β > 1
95% credible interval (equal-tailed) = [ I⁻¹(0.025; α, β), I⁻¹(0.975; α, β) ]
```

`I⁻¹` is the inverse regularised incomplete beta function. It is computed by evaluating `I_x(α, β)` with the continued-fraction expansion (modified Lentz) and inverting with safeguarded Newton steps falling back to bisection, to an absolute tolerance of 1e-10.

**Default priors (configurable per metric; the prior used is stored with every estimate and shown in the UI):**

- Organisation-level metric with no history: `Beta(1, 1)` (uniform).
- Segment metrics: shrinkage prior (§5.3).

**Display rules.** Show the posterior mean, the 95% credible interval, `n = s + f`, pending and the prior. Flag "low evidence" when `n < 30` or the interval is wider than 0.20. Example: 1 success in 1 trial with a `Beta(1,1)` prior gives `Beta(2,1)`, mean 0.667, 95% interval [0.158, 0.987], shown as "67% (16–99%), n = 1, low evidence", never 100%.

### 5.3 Smoothing small segments (empirical-Bayes shrinkage)

For a segment `g` inside a parent `G` (for example an industry within a state), use a prior centred on the parent's rate **computed without `g`** (leave-one-out, to avoid counting `g`'s data twice):

```
μ = (s_G − s_g + 1) / (n_G − n_g + 2)          (parent rate excluding g, Laplace-smoothed)
α₀ = m × μ,   β₀ = m × (1 − μ)
```

`m` is the prior strength in pseudo-observations, default 20, configurable. With `n_g ≪ m` the estimate stays near the parent. With `n_g ≫ m` the segment's own data dominates.

**Later (§26 "hierarchical or pooled models"):** a full hierarchical Beta-Binomial with hyperpriors on `(μ, m)`, or a logit-normal random-effects model, fitted offline. Introduced only with validation against §10.

### 5.4 Assumptions and limitations

- Trials within a segment are exchangeable and independent. Violations: time trends (seasonality, template fatigue), clustering (several cases per business), and dependence through shared reviewers. Case-level rates with several cases per business understate uncertainty. Business-level bootstrap intervals are reported next to them when the average number of cases per business exceeds 1.5.
- With small `n`, the prior materially affects the estimate, which is why it is always displayed.
- AI-classified outcomes carry misclassification (§4).

## 6. Expected value and unit economics (§27)

### 6.1 Single-case opportunity

Stage probabilities are posterior means (point estimates) or posterior draws (in simulation, §9):

```
P(agreement) = P(delivery) × P(reply | delivery) × P(positive | reply) × P(agreement | positive)

E[collected revenue] = P(agreement) × P(verified success | agreement) × P(payment | verified success)
                       × agreed revenue excluding GST

E[contribution] = E[collected revenue]
                − E[acquisition costs] − E[negotiation costs] − E[service delivery costs]
                − E[monitoring costs]  − E[collection costs]
```

Each cost is weighted by the probability of reaching the stage where it is incurred:

```
E[acquisition]  = c_discovery + c_details + c_contact + E[#messages] × c_email
E[negotiation]  = P(delivery)·P(reply|delivery)·P(positive|reply) × (c_ai_negotiation + minutes_support × labour_rate)
E[delivery]     = P(agreement) × (minutes_assessment + minutes_reporting) × labour_rate
E[monitoring]   = P(agreement) × E[#checks per case] × c_check
E[collection]   = P(agreement) × P(success | agreement) × (c_payment_processing + E[#reminders] × c_email)
```

`E[#messages]` comes from the sequence definition and the probability of the sequence stopping early. `E[#checks]` comes from the monitoring schedule and the decision-time distribution (§7).

### 6.2 Multi-case opportunity

With `J` eligible cases at agreed prices `price_j`:

```
E[collected revenue] = P(agreement) × Σⱼ P(success_j | agreement) × P(payment | success) × price_j
```

Business-level acquisition and negotiation costs are counted **once per business**, not per case. If the billing terms wait for every case to conclude (`FINANCIAL_LOGIC.md` §3), payment timing depends on the slowest case. That is handled in the time-phased forecast (§9.3).

### 6.3 Unit-economics measures

"Cost per X" is **fully loaded**: all costs incurred by the cohort up to and including stage X, including on units that did not convert, divided by the number of units reaching X.

| Measure | Formula |
| --- | --- |
| Cost per discovered business | Discovery costs / businesses discovered |
| Cost per qualified opportunity | (Discovery + assessment costs) / qualified opportunities |
| Cost per delivered email | Costs to date / delivered emails |
| Cost per reply, positive reply, agreement, submitted case, verified successful case, paying customer | Costs to date / count at that stage |
| Average revenue per paying customer | Collected revenue ex GST / paying customers |
| Average contribution per opportunity | Σ contribution / opportunities in the cohort |
| Return on acquisition expenditure | (Collected revenue ex GST − non-acquisition variable costs − acquisition costs) / acquisition costs |

**Revenue is not profit.** Contribution excludes fixed overheads (salaries not attributed by time records, rent, tooling subscriptions). Revenue always excludes GST, which is collected on behalf of the ATO. Costs that cannot be attributed (for example storage) are allocated by a documented rule (pro rata by active entities) or excluded and disclosed. Cost estimates (`is_estimate = true`) are shown as estimates until trued up.

## 7. Time-to-event analysis (§28)

### 7.1 Durations

| Duration | Start | Event | Competing outcomes | Censored when |
| --- | --- | --- | --- | --- |
| Email to reply | First delivery | First reply | Unsubscribe or complaint without reply | No reply yet, or sequence ended |
| Reply to agreement | First positive reply | Agreement accepted | Declined, lost | Still negotiating |
| Agreement to submission | Agreement accepted | Case submitted | Case found ineligible, customer cancelled | Still preparing |
| Submission to decision | Submitted | Official decision (any) | — | No decision yet |
| Verified outcome to invoice | `removal_verified` | Invoice issued | — | Not yet invoiced (for example waiting for other cases) |
| Invoice to payment | Issued | Paid in full | Cancelled, written off | Unpaid and open; disputed (censored at the dispute date) |

### 7.2 Descriptive statistics (completed events only)

Mean, sample standard deviation (`n − 1`), median, and percentiles 25, 75, 90 and 95 using linear interpolation between order statistics (Hyndman–Fan type 7). They are labelled "among completed (n = …)" because they exclude censored units and are biased low while many are pending.

### 7.3 Kaplan–Meier

At distinct event times `t₁ < t₂ < …`, with `nᵢ` at risk and `dᵢ` events:

```
Ŝ(t) = Π_{tᵢ ≤ t} (1 − dᵢ/nᵢ)
Var̂[Ŝ(t)] = Ŝ(t)² × Σ_{tᵢ ≤ t} dᵢ / (nᵢ(nᵢ − dᵢ))                  (Greenwood)
95% CI (log-log):  Ŝ(t)^{exp(± z × σ(t))},  σ(t)² = Σ dᵢ/(nᵢ(nᵢ−dᵢ)) / (ln Ŝ(t))²
```

Ties: events at `t` are processed before censorings at `t`. The median is the smallest `t` with `Ŝ(t) ≤ 0.5`. If the curve never reaches 0.5 it is reported as "not reached". The curve is truncated where fewer than 10 units remain at risk.

### 7.4 Competing risks

Where a unit can end in different ways (an agreement can be accepted or declined; an invoice can be paid or written off), `1 − KM` with other outcomes treated as censored **overestimates** the probability of the event of interest. We use the Aalen–Johansen cumulative incidence function:

```
CIF_k(t) = Σ_{tᵢ ≤ t} Ŝ(tᵢ₋) × d_{k,i} / nᵢ
```

`Ŝ` is the all-cause Kaplan–Meier survivor and `d_{k,i}` the events of type `k` at `tᵢ`. Intervals come from a nonparametric bootstrap over units (B = 1,000, seeded, percentile method).

### 7.5 Derived estimates

| Estimate | Method |
| --- | --- |
| P(agreement within d days) | `CIF_agreement(d)` from first positive reply |
| P(case decision within d days) | `1 − Ŝ_decision(d)` |
| P(payment within 7, 14, 30 days) | `CIF_paid(7)`, `CIF_paid(14)`, `CIF_paid(30)` |
| Expected outstanding workload at horizon `h` | For open units with current age `aᵢ`: `Σᵢ Ŝ(aᵢ + h) / Ŝ(aᵢ)` (conditional survival) |

### 7.6 Assumptions and limitations

- **Non-informative censoring.** Censoring is assumed unrelated to the outcome. This holds for administrative censoring (the analysis date) but not if, for example, staff stop following up on unlikely deals. Withdrawn units are modelled as a competing outcome, not as censored.
- **Stationarity across pooled cohorts.** Curves are stratified by cohort when cohort effects are suspected (log-rank test reported, with the multiplicity caveat in §8.6).
- Sample sizes (at risk at each time) are always displayed.

## 8. A/B testing (§29)

### 8.1 Assignment

- **Unit:** business (canonical id), or a coarser independent unit if the treatment spills over (for example franchise groups).
- **Deterministic hash:** `u = first 52 bits of SHA-256(experiment_id ‖ ":" ‖ unit_id) / 2⁵²`. The arm is the first arm whose cumulative allocation weight exceeds `u`. Stored in `experiment_assignments` (unique per experiment and unit) **before** first exposure. Exposure is logged when the variant is actually used.
- **No conflicting variants:** experiments belong to *layers* (for example "outreach copy", "follow-up timing", "pricing offer"). A unit is in at most one experiment per layer, and experiments in different layers must not touch the same decision.
- **Analysis is intention-to-treat** on assigned units.

### 8.2 Pre-registration (locked when the experiment starts)

Hypothesis, primary metric (one), secondary metrics, guardrail metrics (unsubscribe, complaint, bounce and dispute rates), minimum detectable effect, α (default 0.05, two-sided), power (default 0.80), sample size per arm, start date, end criteria (sample size reached and minimum duration of one full weekly cycle), and the interim analysis plan if any.

### 8.3 Sample size (two proportions)

```
n per arm = ( z_{1−α/2} √(2 p̄(1−p̄)) + z_{1−β} √(p₁(1−p₁) + p₂(1−p₂)) )² / (p₂ − p₁)²,   p̄ = (p₁+p₂)/2
```

Example: p₁ = 0.10, p₂ = 0.15, α = 0.05, power 0.80 → 686 per arm.

### 8.4 Analysis of a binary primary metric

| Quantity | Method |
| --- | --- |
| Absolute lift | `Δ = p̂_B − p̂_A` |
| CI for Δ | Newcombe hybrid score interval from the Wilson limits `(l_A, u_A)` and `(l_B, u_B)`: `[Δ − √((p̂_B − l_B)² + (u_A − p̂_A)²),  Δ + √((u_B − p̂_B)² + (p̂_A − l_A)²)]` |
| Relative lift | `Δ / p̂_A`, with CI from the log risk ratio: `ln RR ± z √(1/x_B − 1/n_B + 1/x_A − 1/n_A)` (requires `x_A, x_B > 0`) |
| Significance | Two-proportion z-test (pooled). Fisher's exact test when any expected cell count is below 5 |
| Bayesian probability of improvement | `P(p_B > p_A) = ∫₀¹ f_B(x) I_x(α_A, β_A) dx` by Gauss–Legendre quadrature on the Beta posteriors (§5.2), checked against the closed-form sum for integer parameters |

### 8.5 Preventing premature winners

- **Fixed horizon by default.** The primary metric's result is hidden ("in progress") until the pre-registered sample size and minimum duration are reached.
- **Interim looks** only if pre-registered, using a Lan–DeMets O'Brien–Fleming-type alpha-spending function `α(t) = 2 − 2Φ(z_{1−α/2} / √t)` at information fraction `t`.
- **Guardrails can stop an arm at any time** (harm, not winning). For example, if an arm's complaint rate exceeds the configured threshold with posterior probability > 0.95, the arm is paused and an exception is raised.
- **Sample ratio mismatch:** a chi-square test of assigned counts against allocation weights. `p < 0.001` marks the experiment invalid.
- **Cluster correction:** for message-level metrics with several messages per business, either aggregate to business level or use a cluster-robust (delta-method) variance.

### 8.6 Multiple comparisons and repeated testing

- More than two arms, or several primary metrics: Holm–Bonferroni across the family.
- Secondary metrics: Benjamini–Hochberg q-values, labelled exploratory.
- The registry counts how many experiments have tested the same metric and layer, and the report shows it so readers can judge repeated-testing risk.

### 8.7 Ethical limits

Only approved templates are tested. Pricing tests stay within authorised limits. No variant may contain misleading claims, deceptive urgency or promises of removal. Experiments cannot target segments to exploit vulnerability.

## 9. Forecasting and Monte Carlo (§30)

### 9.1 Model

Each iteration draws **parameters** and then simulates **outcomes**, so both parameter (epistemic) and process (sampling) uncertainty are represented:

```
Parameters (per iteration):
  q, d, r, π, a, s, c ~ Beta posteriors (§5)           qualification, delivery, reply, positive,
                                                        agreement, case success, payment collection
  cases per agreement   ~ empirical bootstrap (or NegBin fitted by method of moments)
  unit price            ~ empirical distribution of agreed prices (cents); until one is agreed,
                          the active pricing version's standard unit price (stated as an assumption)
  unit costs            ~ empirical or log-normal fitted to the cost ledger
  lags                  ~ Kaplan–Meier / CIF distributions (§7)

Outcomes (per iteration):
  D  = businesses discovered (input, or Poisson around a plan)
  Q  ~ Bin(D, q);  Sent from the sequence plan;  Del ~ Bin(Sent, d) at message level,
  R  ~ Bin(delivered prospects, r);  Pos ~ Bin(R, π);  A ~ Bin(Pos, a)
  K  = Σ_{j=1..A} cases_j;  V ~ Bin(K, s);  billed = V × price;  paid ~ Bin(invoices, c)
  costs = Σ stage counts × unit costs;  contribution = collected ex GST − costs
  AR = invoiced − collected at the horizon;  workload = cases × minutes per case
```

### 9.2 Correlation and shared uncertainty

- **Shared segment uncertainty.** One parameter draw per segment per iteration is applied to every unit in the segment. This induces the correlation that independent per-unit draws would miss.
- **Cross-parameter correlation** (for example reply and agreement rates moving together by industry): a Gaussian copula on the logit scale with a configurable correlation matrix. The default is independence, which is disclosed in the forecast and revised once data supports an estimate.

### 9.3 Time phasing

Counts are distributed over monthly buckets using the lag distributions, which gives cash timing (collected cash per month) and outstanding receivables per month.

### 9.4 Reproducibility

- Generator: xoshiro256** seeded through SplitMix64 from a 64-bit seed.
- Runs are split into chunks (default 1,000 iterations). Chunk `i` uses the seed `SplitMix64(seed, i)`, so results do not depend on how chunks are distributed across workers or in what order they finish.
- The same seed, inputs snapshot and model version give **bit-identical** outputs (tested).
- Iterations are configurable (default 10,000, bounded). Runs execute as background jobs, never inside a single web request.

### 9.5 Outputs

P10, P50, P90 (type 7 quantiles), mean (with Monte Carlo standard error `sd/√N`), histogram or density chart, `P(loss) = share of iterations with contribution < 0`, and `P(target) = share with metric ≥ target`.

### 9.6 Scenarios

Baseline uses the full posteriors. Conservative and optimistic are named input sets: by default each rate is fixed at its 25th (conservative) or 75th (optimistic) posterior percentile, and each unit cost at its 75th or 25th. **Combining pessimistic values for every input gives a joint scenario much less likely than 25%.** The UI says so. Every forecast is labelled "Estimate — not a guarantee" and stored with its inputs snapshot, seed, iteration count and model version.

### 9.7 Validation

Backtests compare forecasts made at past dates with realised outcomes. The P10–P90 interval should contain the realised value about 80% of the time. Coverage is reported and the model is revised if it drifts.

## 10. Predictive models and validation (§31)

### 10.1 Approach

Start with interpretable baselines: logistic regression, then Bayesian logistic regression. Gradient-boosted trees, survival regression (Cox or accelerated failure time), payment collection and customer conversion models come only once they beat the baselines out of sample.

### 10.2 Splits and leakage

- **Temporal splits only:** train before `T₁`, validate `[T₁, T₂)`, test from `T₂` onward. Rolling-origin evaluation for stability.
- **As-of features:** each feature is computed from data available at prediction time (point-in-time joins on event timestamps). Status fields updated after the outcome, outcome-derived aggregates, and identifiers that encode the outcome are banned.
- **Labels** only from mature cohorts (§3).

### 10.3 Metrics

| Metric | Formula |
| --- | --- |
| Precision | `TP / (TP + FP)` |
| Recall | `TP / (TP + FN)` |
| F1 | `2 × precision × recall / (precision + recall)` |
| ROC-AUC | Probability that a random positive scores above a random negative (Mann–Whitney; ties count ½) |
| PR-AUC | Average precision `Σₙ (Rₙ − Rₙ₋₁) Pₙ`, reported with the base rate |
| Brier score | `(1/N) Σ (pᵢ − yᵢ)²` |
| Calibration | Reliability diagram (10 equal-frequency bins), calibration intercept and slope (logistic recalibration), ECE `Σ_b (n_b/N) |ȳ_b − p̄_b|` |

Thresholded metrics (precision, recall, F1) are reported at a threshold chosen on validation data, never on test data.

### 10.4 Drift

Population stability index per feature: `PSI = Σᵢ (aᵢ − eᵢ) ln(aᵢ/eᵢ)` over fixed bins (thresholds: < 0.10 stable, 0.10–0.25 monitor, > 0.25 investigate). Performance and calibration are recomputed monthly on newly matured labels.

### 10.5 Registry

`model_versions`: algorithm, features, training window, **training-data permission attestation** (sources and licence scopes; Google-sourced content excluded unless the terms permit training), evaluation results, approver and deployment dates.

### 10.6 AI confidence

LLM confidence (for example in reply classification or negotiation) is never treated as a probability. Where a probability is needed, it comes from a calibrated model validated as above.

## 11. Cost optimisation (§32)

- **Budgets** per day, month, campaign, data provider, industry, geographic segment and opportunity: `spent + reserved + estimate ≤ limit` before spending (`FINANCIAL_LOGIC.md` §7).
- **Marginal expected value** of continuing a campaign = `E[contribution]` of the next batch (§6, computed with current posteriors) minus its expected cost. If the lower 10% posterior bound of marginal value is negative for a configured number of consecutive batches, or a spending threshold is breached, the campaign is paused and an exception raised.
- **Spending never increases automatically.** Raising a limit is an administrator action with audit.

## 12. Known limitations (summary)

- Early on, sample sizes are small. Most segment estimates will be dominated by priors and are flagged.
- Funnel metrics depend on AI classification, and errors propagate (§4).
- Rates are assumed stationary within a cohort window. Seasonality is not modelled until there is at least a year of data.
- Independence across businesses is assumed. Franchise groups and shared ownership violate it.
- Costs for human time depend on time recording, so unrecorded effort understates cost.
- Provider data may be partial samples (`PROVIDER_INTERFACE.md` §2). Review-population statistics are computed only from complete datasets, or labelled as sample statistics.

## 13. Operational formulas (implemented, Phase 1)

| Formula | Definition | Location |
| --- | --- | --- |
| Retry backoff (equal jitter) | `cap = min(max, base × 2^(max(attempt,1) − 1))`; `delay = max(1, ⌈cap/2 + U × cap/2⌉)`, `U ~ Uniform[0,1)`, so `delay ∈ [cap/2, cap]` | `private.backoff_seconds` |
| Retry-after hint | When a handler supplies `retryAfterSeconds`, it **replaces** the backoff, clamped to `[1, 86400]` s | `public.fail_job` |
| Cost conversion | `amount_micros = round(original_amount_micros × rate)`, `rate` rounded to 8 dp; AUD has rate 1. `round` on numeric is half away from zero | `public.record_cost_event`, check constraints on `cost_events` |
| Health thresholds | Outbox lag > `monitoring.outbox_lag_warning_seconds` (60) → warning; oldest ready job > `queue_age_warning_seconds` (300) → warning; ready work and no worker run for > `worker_silence_warning_seconds` (120) → critical | `src/lib/control-centre/health.ts` |
| Measured throughput | `jobs/s = workflows / processing seconds`. Measured on PGlite (WASM, single connection), so it is **not representative of Supabase** | `tests/db/load.test.ts` |

## 14. Known test cases (required before any analytic ships)

| Method | Case | Expected |
| --- | --- | --- |
| Wilson | 0/10 | [0.0000, 0.2775] |
| Wilson | 45/100 | [0.3561, 0.5476] |
| Beta quantile | `Beta(1,1)` | 2.5% = 0.025, 97.5% = 0.975 |
| Beta quantile | `Beta(a,1)` | `q^(1/a)`; for `Beta(2,1)`: [0.1581, 0.9874] |
| Beta quantile | `Beta(1,b)` | `1 − (1−q)^(1/b)` |
| Posterior | prior `Beta(1,1)`, 1/1 | `Beta(2,1)`, mean 0.6667 |
| Kaplan–Meier | Freireich 6-MP arm (n = 21): 6,6,6,6+,7,9+,10,10+,11+,13,16,17+,19+,20+,22,23,25+,32+,32+,34+,35+ | Ŝ(6)=0.8571, Ŝ(7)=0.8067, Ŝ(10)=0.7529, Ŝ(13)=0.6902, Ŝ(16)=0.6275, Ŝ(22)=0.5378, Ŝ(23)=0.4482; Greenwood SE at 6 = 0.0764, at 23 = 0.1346 |
| Newcombe | A = 48/80, B = 56/70 | Δ = 0.2000, CI [0.0524, 0.3339] |
| Sample size | p₁ 0.10, p₂ 0.15, α 0.05, power 0.8 | 686 per arm |
| Monte Carlo | Same seed and inputs, run twice and in different chunk orders | Bit-identical results |
| Assignment | Fixed experiment and unit ids | Stable arm; allocation within ±1% over 100,000 synthetic ids; no unit in two experiments of one layer |

## 15. Implemented in Phase 3

Code: `src/lib/statistics/beta.ts` (methods), `src/lib/intelligence/stages.ts` (stages), `estimates.ts` (per-stage estimates), `scoring.ts` (score and expected value). The database stores the results and checks them (`supabase/migrations/20261211001000_opportunities.sql`).

### 15.1 Methods

- **Wilson interval** (§5.1), **Beta CDF** (continued fraction, modified Lentz), **Beta quantile** (safeguarded Newton with bisection, tolerance 1e-10), **posterior** (§5.2) and **shrinkage prior** (§5.3).
- **Known-answer tests:** the Wilson, Beta quantile and Posterior rows of §14 pass, plus closed-form and binomial-sum oracles (`tests/unit/statistics.test.ts`).
- **Low evidence:** `n < 30` or a 95% interval wider than 0.20.
- **Display:** `formatEstimate` gives "67% (16–99%), n = 1, low evidence". A single success is never shown as 100%.

### 15.2 Separated stage probabilities (spec §8)

Each stage is a conditional probability with its own unit. None is combined with another except along the documented chain in §6.1.

| Stage | Condition | Unit | Outcome data from |
| --- | --- | --- | --- |
| `suitable_prospect` | Qualified, among assessed opportunities a person decided on | Business | **Phase 3** |
| `email_delivery` | Delivered, given sent | Message | Phase 4 |
| `reply` | Replied, given delivered | Business | Phase 4 |
| `positive_reply` | Positive, given a reply | Business | Phase 4 |
| `agreement` | Agreement, given a positive reply | Business | Phase 5 |
| `dispute_success` | Removal verified, given a submitted eligible case | Review case | Phase 6 |
| `payment` | Paid, given a verified success | Invoice | Phase 7 |
| `flag_confirmation` | A person confirmed a potential violation the assessor flagged | Review assessment | **Phase 3** |

**Phase 3 outcomes** (`statistics_outcome_counts`):
- `suitable_prospect`:
  - success: qualified;
  - failure: disqualified by a person, except as a duplicate;
  - pending: identified or assessed.
- `flag_confirmation`, over assessments the assessor flagged as potentially eligible:
  - success: a person confirmed a potential violation;
  - failure: corrected to anything else;
  - pending: not yet verified.

Stages without a data source yet are stored with `data_status = 'no_data_source'` and zero counts. Their estimate is the configured prior, and the UI labels it as an assumption.

**Synthetic data:**
- A live organisation's estimates never count synthetic outcomes.
- In simulation every outcome is synthetic, so the estimates are computed from them and labelled synthetic.

### 15.3 Estimates per segment

- **Segments:** the organisation, each industry and each state, for every stage of the active scoring model version.
- **Organisation prior:** the stage's configured `Beta(α₀, β₀)`.
- **Segment prior:** the shrinkage prior of §5.3, with the stage's configured prior in place of Laplace's `+1/+2`:

```
μ  = (α₀ + s_G − s_g) / (α₀ + β₀ + n_G − n_g)        (organisation rate without g)
α  = m μ,   β = m (1 − μ),   m = shrinkage_strength (default 20)
```

With `Beta(1, 1)` this is exactly §5.3.

**Stored values:**
- Each row holds the prior, its source (`configured` or `shrinkage`), successes, failures, pending, the posterior, the 95% interval and the low-evidence flag, all to 6 decimal places.
- The database rejects any row whose posterior does not follow from its prior and counts (`α = α₀ + s`, `β = β₀ + f`, mean `= α/(α+β)`, tolerance 1e-5).

**When estimates are recomputed:**
- every hour;
- when staff ask;
- when a model version is activated.

A material change (any posterior mean moving by more than 0.005, or the set of rows changing) queues a rescore of every open opportunity, in batches of 200.

### 15.4 Opportunity score and expected value

**Estimates used:** per stage, the business's industry estimate if one exists, otherwise the organisation's, otherwise the prior (flag `prior_only`).

**Expected cases:**
```
E[cases] = confirmed + flagged_unverified × P(flag_confirmation)
```
- Only retrieved, assessed reviews count.
- A provider's sample is never scaled up to the listing's review count (spec §7).

**Expected value** (§6.1, §6.2). Every amount is in integer micros, rounded once per term:
```
P(agreement)  = P(delivery) × P(reply) × P(positive) × P(agreement)
E[revenue]    = P(agreement) × E[cases] × P(dispute_success) × P(payment) × price_per_case_cents × 10 000
E[acquisition]= costs to date for this business + E[#messages] × c_email + c_contact
E[negotiation]= P(delivery)·P(reply)·P(positive) × (c_ai + support_minutes × labour_rate/60)
E[delivery]   = P(agreement) × E[cases] × (assessment + reporting minutes) × labour_rate/60
E[monitoring] = P(agreement) × E[cases] × checks_per_case × c_check
E[collection] = P(agreement) × (1 − (1 − P(success))^E[cases]) × (c_processing + reminders × c_email)
E[contribution] = E[revenue] − Σ costs
```

**Collection** is charged once per business: one invoice, raised when at least one case succeeds. `P(suitable_prospect)` is never multiplied into the value; it feeds the "historical conversion" component only.

**Score** (0–100): the weighted mean of ten components, each clamped to 0–100. Weights are configurable per model version.

| Component | Formula |
| --- | --- |
| Industry suitability | Configured per industry, else the default |
| Business size | `100 × ln(1 + reviews) / ln(1 + size_reviews)` |
| Contact details on record | 50 for a phone, 50 for a website (not consent) |
| Reputation indicators | `70 × min(1, negative_share / 0.3) + 30 × min(1, recent_negative / 3)` |
| Potential legitimate cases | `100 × E[cases] / full_cases` |
| Expected service revenue | `100 × E[revenue] / full_revenue` |
| Acquisition cost | `100 − 100 × E[acquisition] / zero_acquisition` |
| Operational cost | `100 − 100 × (other costs) / zero_operational` |
| Historical conversion | `100 × P(suitable_prospect)` |
| Expected contribution | `100 × E[contribution] / full_contribution`, 0 if not positive |

**Flags:**
- `sample_only`: the reviews are a provider sample;
- `no_reviews`;
- `prior_only`: some stage has no observations;
- `low_evidence`;
- `unverified_cases`: flags a person has not verified.

**What the database checks:**
- `expected_contribution = expected_revenue − Σ costs` exactly;
- components and score are whole numbers from 0 to 100;
- flags are known values.

Every score is stored with its model version and scorer version (`1.0.0`).

**Compliance is not part of the score.** A business is eligible only when a person has confirmed a potential violation, and the database refuses to qualify an ineligible one whatever its score (`BUSINESS_RULES.md` §2.11).

### 15.5 Limitations

- Until Phases 4–7 record outcomes, six of the eight stages are assumptions. Expected values are planning estimates for ranking, not forecasts.
- `P(flag_confirmation)` treats flags as exchangeable across classifications. A per-classification rate waits for enough verified data.
- The planning price is an assumption stored in the model version. It is never a quoted price or term; prices are set in Phase 5 by pricing rules, never by scoring or AI.


## 16. Implemented in Phase 8

Code: `src/lib/statistics/{random,survival,abtest,montecarlo,validation}.ts`; SQL in `supabase/migrations/20261211001800_analytics.sql`; pages under `src/app/(app)/analytics/`, `/dashboard` and `/profitability`.

| Section | Implemented | Not yet |
| --- | --- | --- |
| §4 Funnel | Per-stage units with horizons (`private.funnel_units`), Wilson intervals, pending excluded, segments by industry and state | Segment shrinkage on the funnel page (shown on Probability Models) |
| §5 Proportions | All stages observed from records (`statistics_outcome_counts` now has a data source for every stage) | — |
| §6 Unit economics | Period ratios: costs by group, cost per unit, contribution | Cohort attribution of costs to revenue |
| §7 Time to event | Kaplan–Meier with Greenwood and log-log intervals, Aalen–Johansen CIF, seeded percentile bootstrap, "among completed" statistics, sparse-tail flag (< 10 at risk) | Cox or parametric models |
| §8 A/B tests | Pre-registration and lock, sample size, hash assignment with layer exclusivity, exposure logging, results withheld until sample and duration are met, Newcombe, Fisher/z with Holm, P(better), SRM, posterior guardrails | Sequential (group-sequential) monitoring in the UI; arms beyond the first email |
| §9 Monte Carlo | `mc-1`: Beta parameter draws shared per iteration, binomial process draws, empirical prices and cases per agreement, scenarios at posterior quartiles, MCSE, P(loss), P(target), reproducible seeds | Cost distributions, correlation (copula) between stages, time phasing |
| §10 Validation | Metrics library (AUC, AP, Brier, calibration/ECE, PSI) | Model registry, scheduled drift checks |

The §14 known answers for Kaplan–Meier, Newcombe, sample size and Monte Carlo reproducibility were checked by script; they are not yet in the automated test suite.
