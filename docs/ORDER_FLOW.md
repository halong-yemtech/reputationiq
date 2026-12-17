# Order flow

How a lead becomes a paying customer, from the client demo (2026-12-16). This replaced the earlier quote, negotiation, agreement and case modules, which were removed with migration `20261216001100_remove_unused_modules`; the order flow itself is migration `20261216001200_order_flow`.

## 1. The flow

| Step | Who | Where | What the database records |
| --- | --- | --- | --- |
| Find leads | Staff | Sales → Find leads, Imports, Leads | Businesses, reviews, assessments, opportunities (unchanged) |
| Offer email | Automation, from an approved campaign | Sales → Campaigns | `email_messages` (kind `campaign`), with the personal order link `{{order_url}}` |
| Visit | The business, on the website | `/order/{business id}` | `order_page_visits`: one row per browser, its source (offer email, free check, direct) and the furthest stage (viewed, selected, details, ordered) |
| Order | The business | Website checkout | `review_orders` (`ORD2026-105`) and `review_order_items` (1–3★ reviews only); name, email, phone, billing address, optional ABN, authority and terms ticks; order confirmation email with the status link |
| Approve | Staff (`orders.manage`) | Customer file | Each review approved under the Google policy it breaches, or declined with a reason. The first approval accepts the order; declining every review declines it |
| Report by hand | Staff (`cases.manage`) | Customer file → Reports to Google | `google_reports`: one row per part, with the channel and Google's reference. Staff report each review themselves in Google's own forms |
| Google's decision | Staff (`cases.verify`) | Customer file, Cases → Reported | Per review: removed (Google's decision or the customer's confirmation) or stays online, with a note of what was seen |
| Invoice | Automation or staff (`invoices.manage`) | Finance → Invoices | `invoices` with one line per removed review at the order's price, drafted 7 days after the first removal and due 7 days after issue |
| Payment | Staff (`payments.import`) | Finance → Bank payments | Bank statement upload, matched by payment reference |
| Reminders | Automation | Finance | Reminder, past-due notice, final notice; then Follow-up calls and the Collection export |

The customer follows the same steps on the website's status page (`/status/{token}`), reached from the confirmation email or by order number and email.

## 2. Rules

- **No charge without a removal.** Only reviews with `status = 'removed'` are invoiced. A review missing from the listing is never taken as removed: a removal needs Google's decision or the customer's confirmation (`outcome_basis`), and a note.
- **No automated or mass reporting.** The CRM records reports a person made through Google's own forms; it never submits them.
- **Approval needs a policy.** A review is approved only under a classification that can breach a Google policy (`private.classification_eligibility = 'potentially_eligible'`). A low rating alone is never grounds.
- **Flat price.** AUD 19 per removed review from the active pricing version, no discounts, not registered for GST (owner decisions of 2026-12-15).
- **Public contact details are not consent.** Offer emails go only to compliance-eligible, qualified leads through approved campaigns; calls are logged in the customer file.
- **Test orders** (any order while the company is not live, on a synthetic business, or from the test inbox's address) are kept apart: never invoiced once the company is live, and left out of the figures then.

## 3. Order and review states

Order (`review_order` state machine): `received` → `accepted` → `completed`, with `declined` and `cancelled` as ends. `completed` goes back to `accepted` if new work appears. An order is completed when Google decided every approved review and every invoice is settled; it can be cancelled only while nothing is reported.

Review (`review_order_items.status`): `pending` → `approved` or `declined` → `reported` → `removed` or `stays_online`. Approval can be undone until the review is reported.

## 4. Staff pages

| Section | Menu items, with their tabs |
| --- | --- |
| Today | Today (today's figures against the same weekday last week, and what needs doing), Analytics (figures by day, week and month, `get_sales_stats`) |
| Search | Search (name, email, phone, order and invoice numbers, payment and Google references), All businesses; the customer file opens from both |
| Cases | Cases (To do, Reported, To invoice, Closed, All), Google authorisations (each order's authority and terms acceptance, with the printable authorisation on the website) |
| Call list | Visitors who did not order: To call, Callbacks, Done, All; priority by stage |
| Finance | Invoices (invoices, Follow-up calls, Collection export); Payments (Bank payments, Match payments) |
| Sales | Find leads (discovery, Imports, Data providers); Leads (leads, New reviews, Order link); Campaigns (campaigns, Offers, Templates, Email queue); Replies |
| Settings | Staff (staff, Audit logs); Email (email settings, Deliverability, Compliance); Banking; Automation (control centre, System health, Exceptions) |

The sidebar shows only these sections and items, always open; an item's tabs are shown above its pages.

The customer file (`/businesses/{id}`) holds the order selector, the order's progress, the reviews ordered, the reports to Google, the documents, the contact and marketing details, invoices and payment, and the history of calls, notes and emails.

## 5. Website functions (anonymous)

`get_order_page`, `track_order_page`, `submit_review_order`, `search_order_businesses`, `get_order_status` and `find_order_status`. Each validates its input and limits its rate itself; the status lookup fails closed after 100 misses an hour. The contract the website follows is kept with the website's code.

## 6. Left out on purpose

Referral discounts (flat price), postcards, automated reporting, email verification codes, an attorney approval step, GST, and any claim of affiliation with Google.
