/**
 * Template categories, variables and inbound reply categories (spec §9, §11).
 * Mirrors private.email_template_categories(), private.email_template_variables()
 * and private.inbound_categories().
 */
export const TEMPLATE_CATEGORIES = [
  "initial_outreach",
  "follow_up",
  "positive_reply_response",
  "information_request",
  "price_quotation",
  "negotiation",
  "agreement_confirmation",
  "authorisation_request",
  "evidence_request",
  "case_submitted",
  "case_progress_update",
  "successful_outcome",
  "unsuccessful_outcome",
  "payment_request",
  "payment_reminder",
  "payment_confirmation",
  "thank_you",
] as const;
export type TemplateCategory = (typeof TEMPLATE_CATEGORIES)[number];

export const TEMPLATE_CATEGORY_LABELS: Record<TemplateCategory, string> = {
  initial_outreach: "Initial outreach",
  follow_up: "Follow-up",
  positive_reply_response: "Positive reply response",
  information_request: "Information request",
  price_quotation: "Price quotation",
  negotiation: "Negotiation",
  agreement_confirmation: "Agreement confirmation",
  authorisation_request: "Authorisation request",
  evidence_request: "Evidence request",
  case_submitted: "Case submitted",
  case_progress_update: "Case progress update",
  successful_outcome: "Successful outcome",
  unsuccessful_outcome: "Unsuccessful outcome",
  payment_request: "Payment request",
  payment_reminder: "Payment reminder",
  payment_confirmation: "Payment confirmation",
  thank_you: "Thank-you message",
};

/** Categories a campaign sequence can use in Phase 4. */
export const SEQUENCE_CATEGORIES: readonly TemplateCategory[] = ["initial_outreach", "follow_up"];

interface VariableInfo {
  label: string;
  /** Where the value comes from at send time (never AI output or inbound mail). */
  source: string;
  /** Phase from which the value is available; before it, the variable resolves to empty. */
  availableFrom: number;
  sample: string;
}

export const TEMPLATE_VARIABLES = {
  business_name: { label: "Business name", source: "Business record", availableFrom: 4, sample: "Harbourside Plumbing" },
  contact_name: { label: "Contact name", source: "Contact record", availableFrom: 4, sample: "Pat" },
  business_location: { label: "Business location", source: "Business record (suburb and state)", availableFrom: 4, sample: "Newtown NSW" },
  business_category: { label: "Business category", source: "Industry", availableFrom: 4, sample: "Plumbing" },
  verified_review_reference: { label: "Verified review reference", source: "Human-verified assessment", availableFrom: 6, sample: "Review from 3 March" },
  review_assessment: { label: "Review assessment", source: "Human-verified assessment", availableFrom: 6, sample: "appears to breach the policy on conflicts of interest" },
  eligible_review_count: { label: "Eligible review count", source: "Reviews confirmed by a person", availableFrom: 4, sample: "2" },
  quoted_price: { label: "Quoted price", source: "Pricing engine quote", availableFrom: 5, sample: "A$250.00" },
  agreed_price: { label: "Agreed price", source: "Agreement snapshot", availableFrom: 5, sample: "A$250.00" },
  successful_review_count: { label: "Successful review count", source: "Verified outcomes", availableFrom: 6, sample: "1" },
  invoice_number: { label: "Invoice number", source: "Issued invoice", availableFrom: 7, sample: "INV-000123" },
  invoice_amount: { label: "Invoice amount", source: "Issued invoice", availableFrom: 7, sample: "A$275.00" },
  payment_due_date: { label: "Payment due date", source: "Issued invoice", availableFrom: 7, sample: "14 January 2027" },
  bank_name: { label: "Bank name", source: "Approved banking settings (invoice snapshot)", availableFrom: 7, sample: "[bank]" },
  account_name: { label: "Account name", source: "Approved banking settings (invoice snapshot)", availableFrom: 7, sample: "[account name]" },
  bsb: { label: "BSB", source: "Approved banking settings (invoice snapshot)", availableFrom: 7, sample: "[BSB]" },
  account_number: { label: "Account number", source: "Approved banking settings (invoice snapshot)", availableFrom: 7, sample: "[account number]" },
  payment_reference: { label: "Payment reference", source: "Issued invoice", availableFrom: 7, sample: "RIQ123456" },
  company_name: { label: "Company name", source: "Sending identity", availableFrom: 4, sample: "ReputationIQ Pty Ltd" },
  sender_name: { label: "Sender name", source: "Sending identity", availableFrom: 4, sample: "Alex" },
  unsubscribe_url: { label: "Unsubscribe link", source: "Signed per-recipient link", availableFrom: 4, sample: "https://app.example/u/…" },
  order_url: { label: "Order page link", source: "Website order page for the business (when the page is on)", availableFrom: 4, sample: "https://www.example.com.au/order/…" },
} as const satisfies Record<string, VariableInfo>;

export type TemplateVariable = keyof typeof TEMPLATE_VARIABLES;
export const TEMPLATE_VARIABLE_NAMES = Object.keys(TEMPLATE_VARIABLES) as TemplateVariable[];

export function isTemplateVariable(name: string): name is TemplateVariable {
  return Object.hasOwn(TEMPLATE_VARIABLES, name);
}

export const SAMPLE_VARIABLES: Record<TemplateVariable, string> = Object.fromEntries(
  TEMPLATE_VARIABLE_NAMES.map((k) => [k, TEMPLATE_VARIABLES[k].sample]),
) as Record<TemplateVariable, string>;

/** Starting point for a new template. The marker blocks approval until the text is replaced. */
export const SAMPLE_TEMPLATE = {
  subject: "SAMPLE — replace before use: a note about {{business_name}}'s reviews",
  text: [
    "SAMPLE — replace before use.",
    "",
    "Hi {{#if contact_name}}{{contact_name}}{{else}}there{{/if}},",
    "",
    "Write your approved message here. Describe the service accurately; never promise a removal.",
    "",
    "{{sender_name}}",
    "{{company_name}}",
  ].join("\n"),
};

export const INBOUND_CATEGORIES = [
  "interested",
  "asking_for_price",
  "requesting_information",
  "ready_to_proceed",
  "negotiating",
  "counteroffer",
  "not_interested",
  "unsubscribe",
  "complaint",
  "automatic_reply",
  "out_of_office",
  "payment_confirmation",
  "evidence_submission",
  "existing_customer_enquiry",
  "unknown",
  "potential_security_threat",
] as const;
export type InboundCategory = (typeof INBOUND_CATEGORIES)[number];

export const INBOUND_CATEGORY_LABELS: Record<InboundCategory, string> = {
  interested: "Interested",
  asking_for_price: "Asking for price",
  requesting_information: "Requesting information",
  ready_to_proceed: "Ready to proceed",
  negotiating: "Negotiating",
  counteroffer: "Counteroffer",
  not_interested: "Not interested",
  unsubscribe: "Unsubscribe",
  complaint: "Complaint",
  automatic_reply: "Automatic reply",
  out_of_office: "Out of office",
  payment_confirmation: "Payment confirmation",
  evidence_submission: "Evidence submission",
  existing_customer_enquiry: "Existing customer enquiry",
  unknown: "Needs a person",
  potential_security_threat: "Potential security threat",
};
