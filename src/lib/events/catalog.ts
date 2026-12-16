import { z } from "zod";

/**
 * Domain event catalogue: the only event types the system may emit.
 *
 * Each entry fixes the event's entity type, current version and the exact
 * shape of its permitted metadata (strict: unknown keys are rejected, so
 * personal or restricted data cannot leak into the event log by accident).
 *
 * The database holds the same catalogue in public.event_types. Parity and
 * contract tests (tests/db/parity.test.ts, tests/db/event-contracts.test.ts)
 * fail if they diverge or if SQL emits metadata these schemas reject.
 *
 * Business events from the specification (email.sent, payment.reconciled,
 * ...) are added with the phase that implements them; see
 * docs/AUTOMATION_RULES.md for the planned catalogue.
 */
const uuid = z.uuid();

export const EVENT_CATALOG = {
  "organisation.created": {
    version: 1,
    entityType: "organisation",
    description: "An organisation (tenant) was created.",
    metadata: z.strictObject({ slug: z.string() }),
  },
  "membership.created": {
    version: 1,
    entityType: "membership",
    description: "A staff member was added to an organisation.",
    metadata: z.strictObject({ role_key: z.string() }),
  },
  "membership.updated": {
    version: 1,
    entityType: "membership",
    description: "A membership role or status changed.",
    metadata: z.strictObject({
      role_key: z.string(),
      status: z.enum(["active", "suspended"]),
      previous_role_key: z.string(),
      previous_status: z.enum(["active", "suspended"]),
    }),
  },
  "automation.control_changed": {
    version: 1,
    entityType: "organisation",
    description: "An automation kill switch was paused or resumed.",
    metadata: z.strictObject({ control_key: z.string(), is_paused: z.boolean() }),
  },
  "system.self_test_requested": {
    version: 1,
    entityType: "workflow_execution",
    description: "An operator requested an end-to-end pipeline self-test.",
    metadata: z.strictObject({ simulated_failures: z.number().int().min(0).max(5) }),
  },
  "system.self_test_completed": {
    version: 1,
    entityType: "workflow_execution",
    description: "A pipeline self-test finished.",
    metadata: z.strictObject({
      outcome: z.literal("succeeded"),
      attempts: z.number().int().min(1),
      duration_ms: z.number().int().nonnegative().nullable(),
    }),
  },
  "job.dead_lettered": {
    version: 1,
    entityType: "background_job",
    description: "A job exhausted its retries or failed permanently.",
    metadata: z.strictObject({
      handler_key: z.string(),
      attempts: z.number().int().nonnegative(),
      error_class: z.enum(["retryable", "permanent", "dependency", "timeout", "exhausted"]),
      dead_letter_id: uuid,
    }),
  },
  "job.replayed": {
    version: 1,
    entityType: "background_job",
    description: "An operator replayed a dead-lettered job.",
    metadata: z.strictObject({ handler_key: z.string(), dead_letter_id: uuid }),
  },
  "exception.raised": {
    version: 1,
    entityType: "exception_record",
    description: "A new exception requiring attention was recorded.",
    metadata: z.strictObject({
      category: z.string(),
      severity: z.enum(["info", "warning", "error", "critical"]),
    }),
  },
  "exception.status_changed": {
    version: 1,
    entityType: "exception_record",
    description: "An exception was acknowledged, resolved, dismissed or reopened.",
    metadata: z.strictObject({
      from: z.enum(["open", "acknowledged", "resolved", "dismissed"]),
      to: z.enum(["open", "acknowledged", "resolved", "dismissed"]),
    }),
  },
  "circuit.opened": {
    version: 1,
    entityType: "circuit_breaker",
    description: "A dependency circuit breaker opened after repeated failures.",
    metadata: z.strictObject({ dependency_key: z.string(), consecutive_failures: z.number().int().min(1) }),
  },
  "circuit.closed": {
    version: 1,
    entityType: "circuit_breaker",
    description: "A dependency circuit breaker closed again.",
    metadata: z.strictObject({ dependency_key: z.string(), manual_reset: z.boolean().optional() }),
  },
  "provider.config_changed": {
    version: 1,
    entityType: "provider_config",
    description: "A data provider configuration was created, changed, approved, suspended or retired, or its credential was set.",
    metadata: z.strictObject({
      provider_key: z.string(),
      change: z.enum(["created", "updated", "reverted_to_draft", "approved", "suspended", "retired", "draft", "credential_set"]),
      status: z.enum(["draft", "approved", "suspended", "retired"]),
    }),
  },
  "provider.allowed_host_changed": {
    version: 1,
    entityType: "organisation",
    description: "An owner approved or removed a destination host for custom provider endpoints.",
    metadata: z.strictObject({ host: z.string(), allowed: z.boolean() }),
  },
  "business.discovered": {
    version: 1,
    entityType: "business",
    description: "A new canonical business was created from provider data.",
    metadata: z.strictObject({
      provider_key: z.string(),
      discovery_run_id: uuid.nullable(),
      source: z.enum(["discovery", "import"]),
    }),
  },
  "business.match_suggested": {
    version: 1,
    entityType: "business",
    description: "A possible duplicate was queued for human review.",
    metadata: z.strictObject({ candidate_id: uuid, candidate_business_id: uuid, score: z.number().min(0).max(1) }),
  },
  "business.match_resolved": {
    version: 1,
    entityType: "business",
    description: "A person decided that a suggested pair are different businesses.",
    metadata: z.strictObject({ candidate_id: uuid, candidate_business_id: uuid, decision: z.literal("distinct") }),
  },
  "business.merged": {
    version: 1,
    entityType: "business",
    description: "A duplicate business record was merged into the kept record.",
    metadata: z.strictObject({
      merged_business_id: uuid,
      method: z.enum(["manual", "candidate"]),
      candidate_id: uuid.nullable(),
      score: z.number().min(0).max(1).nullable(),
    }),
  },
  "business.refresh_requested": {
    version: 1,
    entityType: "business",
    description: "Staff asked for a business to be refreshed from a provider.",
    metadata: z.strictObject({ provider_key: z.string() }),
  },
  "business.refreshed": {
    version: 1,
    entityType: "business",
    description: "A business refresh finished (refreshed, still fresh, or not found at the provider).",
    metadata: z.strictObject({
      provider_key: z.string(),
      outcome: z.enum(["refreshed", "fresh", "not_found"]),
      changed_fields: z.number().int().nonnegative(),
    }),
  },
  "business.import_started": {
    version: 1,
    entityType: "business_import",
    description: "Staff started importing businesses from an open dataset file.",
    metadata: z.strictObject({ dataset: z.enum(["osm", "abr", "gmaps_scrape"]), region_label: z.string() }),
  },
  "business.import_finished": {
    version: 1,
    entityType: "business_import",
    description: "An open-data import completed, failed or was cancelled.",
    metadata: z.strictObject({
      dataset: z.enum(["osm", "abr", "gmaps_scrape"]),
      status: z.enum(["completed", "failed", "cancelled"]),
      items_received: z.number().int().nonnegative(),
      businesses_created: z.number().int().nonnegative(),
      businesses_matched: z.number().int().nonnegative(),
      businesses_enriched: z.number().int().nonnegative(),
      items_invalid: z.number().int().nonnegative(),
    }),
  },
  "business.place_links_requested": {
    version: 1,
    entityType: "organisation",
    description: "Staff asked for businesses to be linked to their Google place IDs.",
    metadata: z.strictObject({
      provider_key: z.string(),
      queued: z.number().int().nonnegative(),
      considered: z.number().int().nonnegative(),
    }),
  },
  "business.place_link_finished": {
    version: 1,
    entityType: "business",
    description: "A place-ID lookup for a business finished (linked, uncertain, no match or failed).",
    metadata: z.strictObject({
      status: z.enum(["linked", "uncertain", "no_match", "failed"]),
      provider_key: z.string().nullable(),
      candidates: z.number().int().nonnegative(),
    }),
  },
  "business.place_link_resolved": {
    version: 1,
    entityType: "business",
    description: "A person confirmed or rejected a business's Google place link.",
    metadata: z.strictObject({ decision: z.enum(["confirm", "reject"]) }),
  },
  "market_map.run_started": {
    version: 1,
    entityType: "market_map_run",
    description: "Staff started a market-map counting run.",
    metadata: z.strictObject({
      provider_key: z.string(),
      cells_total: z.number().int().nonnegative(),
      cells_fresh: z.number().int().nonnegative(),
      recount: z.boolean(),
    }),
  },
  "market_map.run_finished": {
    version: 1,
    entityType: "market_map_run",
    description: "A market-map run completed, failed or was cancelled.",
    metadata: z.strictObject({
      status: z.enum(["completed", "failed", "cancelled"]),
      cells_done: z.number().int().nonnegative(),
      cells_fresh: z.number().int().nonnegative(),
      cells_failed: z.number().int().nonnegative(),
      cost_micros: z.number().int().nonnegative(),
      reason: z.string().nullable(),
    }),
  },
  "place_sweep.run_started": {
    version: 1,
    entityType: "place_sweep_run",
    description: "Staff started a place-ID sweep or a low-rated search.",
    metadata: z.strictObject({
      kind: z.enum(["ids", "rated"]),
      provider_key: z.string(),
      area_key: z.string(),
      industries: z.number().int().positive(),
      max_rating: z.number().min(1).max(5).nullable(),
      budget_micros: z.number().int().positive(),
    }),
  },
  "place_sweep.run_finished": {
    version: 1,
    entityType: "place_sweep_run",
    description: "A place sweep completed, failed or was cancelled.",
    metadata: z.strictObject({
      status: z.enum(["completed", "failed", "cancelled"]),
      kind: z.enum(["ids", "rated"]),
      cells_done: z.number().int().nonnegative(),
      cells_split: z.number().int().nonnegative(),
      cells_capped: z.number().int().nonnegative(),
      cells_failed: z.number().int().nonnegative(),
      places_found: z.number().int().nonnegative(),
      places_flagged: z.number().int().nonnegative(),
      cost_micros: z.number().int().nonnegative(),
      reason: z.string().nullable(),
    }),
  },
  "discovery.campaign_changed": {
    version: 1,
    entityType: "discovery_campaign",
    description: "A discovery campaign was created, changed, activated, paused or archived.",
    metadata: z.strictObject({
      change: z.enum(["created", "updated", "activated", "paused", "archived"]),
      status: z.enum(["draft", "active", "paused", "archived"]),
    }),
  },
  "discovery.run_started": {
    version: 1,
    entityType: "discovery_run",
    description: "A discovery run was queued.",
    metadata: z.strictObject({
      campaign_id: uuid,
      trigger: z.enum(["on_demand", "scheduled", "continuous"]),
      provider_key: z.string(),
      segments: z.number().int().min(1),
    }),
  },
  "discovery.run_paused": {
    version: 1,
    entityType: "discovery_run",
    description: "A discovery run paused (by staff or because its budget ran out).",
    metadata: z.strictObject({ reason: z.enum(["staff", "budget_exhausted"]) }),
  },
  "discovery.run_resumed": {
    version: 1,
    entityType: "discovery_run",
    description: "A paused or failed discovery run resumed from its checkpoint.",
    metadata: z.strictObject({
      resume_count: z.number().int().min(1),
      added_budget_micros: z.number().int().nonnegative(),
    }),
  },
  "discovery.run_finished": {
    version: 1,
    entityType: "discovery_run",
    description: "A discovery run completed, failed or was cancelled.",
    metadata: z.strictObject({
      status: z.enum(["completed", "failed", "cancelled"]),
      pages: z.number().int().nonnegative(),
      businesses_new: z.number().int().nonnegative(),
      businesses_matched: z.number().int().nonnegative(),
      cost_micros: z.number().int().nonnegative(),
    }),
  },
  "discovery.provider_failover": {
    version: 1,
    entityType: "discovery_run",
    description: "A discovery run switched to its fallback provider because the primary was failing.",
    metadata: z.strictObject({
      from_provider_key: z.string(),
      to_provider_key: z.string(),
      segment_index: z.number().int().nonnegative(),
    }),
  },
  "review.analysis_requested": {
    version: 1,
    entityType: "review_retrieval",
    description:
      "Review retrieval and analysis was requested for a business (by staff, in bulk, or automatically after discovery).",
    metadata: z.strictObject({
      business_id: uuid,
      provider_key: z.string(),
      trigger: z.enum(["staff", "bulk", "discovery"]),
    }),
  },
  "review.retrieval_finished": {
    version: 1,
    entityType: "review_retrieval",
    description: "A review retrieval completed, failed or was cancelled.",
    metadata: z.strictObject({
      business_id: uuid,
      provider_key: z.string(),
      outcome: z.enum(["completed", "failed", "cancelled"]),
      completeness: z.enum(["complete", "sample"]).nullable(),
      pages: z.number().int().nonnegative(),
      reviews_returned: z.number().int().nonnegative(),
      reviews_new: z.number().int().nonnegative(),
      reviews_changed: z.number().int().nonnegative(),
    }),
  },
  "review.assessment_completed": {
    version: 1,
    entityType: "business",
    description: "A business's retrieved reviews were assessed.",
    metadata: z.strictObject({
      assessor_key: z.string(),
      assessor_version: z.string(),
      assessed: z.number().int().nonnegative(),
      flagged: z.number().int().nonnegative(),
      confirmed: z.number().int().nonnegative(),
      needs_review: z.number().int().nonnegative(),
    }),
  },
  "review.assessment_verified": {
    version: 1,
    entityType: "review_assessment",
    description: "A person confirmed or corrected a review assessment.",
    metadata: z.strictObject({
      business_id: uuid,
      decision: z.enum(["confirm", "correct"]),
      classification: z.string(),
      eligibility: z.enum(["potentially_eligible", "needs_review", "not_eligible"]),
      previous_classification: z.string(),
    }),
  },
  "opportunity.identified": {
    version: 1,
    entityType: "opportunity",
    description: "A business with potential review cases became a potential opportunity.",
    metadata: z.strictObject({
      business_id: uuid,
      compliance_status: z.enum(["eligible", "needs_review", "ineligible"]),
    }),
  },
  "opportunity.scored": {
    version: 1,
    entityType: "opportunity",
    description: "An opportunity was scored with the active scoring model.",
    metadata: z.strictObject({
      business_id: uuid,
      score: z.number().int().min(0).max(100),
      expected_contribution_micros: z.number().int(),
      model_version_id: uuid,
      flags: z.array(z.string()),
    }),
  },
  "opportunity.status_changed": {
    version: 1,
    entityType: "opportunity",
    description: "An opportunity was qualified, disqualified, reopened, or lost eligibility.",
    metadata: z.strictObject({
      business_id: uuid,
      from: z.enum(["identified", "assessed", "qualified", "disqualified"]),
      to: z.enum(["identified", "assessed", "qualified", "disqualified"]),
      reason_code: z.string().nullable(),
    }),
  },
  "opportunity.lead_updated": {
    version: 1,
    entityType: "opportunity",
    description: "A lead's owner or next action changed.",
    metadata: z.strictObject({
      business_id: uuid,
      changed: z.array(z.enum(["owner_id", "next_action", "next_action_due_at"])).min(1),
    }),
  },
  "scoring.model_changed": {
    version: 1,
    entityType: "scoring_model_version",
    description: "A scoring model version was activated.",
    metadata: z.strictObject({ version: z.number().int().min(1), previous_model_version_id: uuid.nullable() }),
  },
  "statistics.refresh_requested": {
    version: 1,
    entityType: "organisation",
    description: "Probability estimates were due for a refresh (schedule or staff).",
    metadata: z.strictObject({ trigger: z.enum(["schedule", "staff"]) }),
  },
  "statistics.estimates_refreshed": {
    version: 1,
    entityType: "organisation",
    description: "Probability estimates were recomputed from outcome data.",
    metadata: z.strictObject({
      model_version_id: uuid,
      estimates: z.number().int().nonnegative(),
      material_change: z.boolean(),
    }),
  },
  "contact.created": {
    version: 1,
    entityType: "business_contact",
    description: "A contact was added to a business, by staff or from a provider.",
    metadata: z.strictObject({
      business_id: uuid,
      kind: z.enum(["email", "phone"]),
      source: z.enum(["provider", "staff_entry", "customer_supplied", "inbound_email", "website"]),
    }),
  },
  "contact.changed": {
    version: 1,
    entityType: "business_contact",
    description: "A contact was corrected, or consent evidence was recorded, verified or withdrawn.",
    metadata: z.strictObject({
      business_id: uuid,
      change: z.enum(["updated", "consent_recorded", "consent_verified", "consent_withdrawn"]),
      eligibility: z.enum(["eligible", "needs_review", "ineligible", "suppressed"]),
    }),
  },
  "contact.suppressed": {
    version: 1,
    entityType: "suppression_entry",
    description: "An address or domain was added to, or removed from, the suppression list.",
    metadata: z.strictObject({
      kind: z.enum(["address", "domain"]),
      reason: z.enum(["unsubscribe", "hard_bounce", "complaint", "declined", "soft_bounce_limit", "staff", "legal_request"]),
      contact_id: uuid.nullable(),
      action: z.enum(["added", "removed"]),
    }),
  },
  "contact.unsubscribed": {
    version: 1,
    entityType: "business_contact",
    description: "A recipient unsubscribed (link, one-click, reply or the email provider).",
    metadata: z.strictObject({
      business_id: uuid,
      channel: z.enum(["link", "one_click", "reply", "provider"]),
      message_id: uuid.nullable(),
    }),
  },
  "business.contacts_requested": {
    version: 1,
    entityType: "business",
    description: "Staff asked to fetch a business's published contacts from a provider.",
    metadata: z.strictObject({ provider_key: z.string() }),
  },
  "business.email_lookup_requested": {
    version: 1,
    entityType: "business",
    description: "Staff asked to look for email addresses on a business's own website.",
    metadata: z.strictObject({ domain: z.string().min(1).max(253) }),
  },
  "business.email_lookup_finished": {
    version: 1,
    entityType: "business",
    description: "A website email lookup finished (found, none found, blocked or unreachable).",
    metadata: z.strictObject({
      outcome: z.enum(["found", "none_found", "robots_blocked", "unreachable", "redirected_elsewhere", "not_own_site"]),
      pages: z.number().int().min(0).max(20),
      found: z.number().int().nonnegative(),
      added: z.number().int().nonnegative(),
      simulated: z.boolean(),
    }),
  },
  "business.contacts_fetched": {
    version: 1,
    entityType: "business",
    description: "Published contacts were fetched from a provider (or were still fresh).",
    metadata: z.strictObject({
      provider_key: z.string(),
      outcome: z.enum(["fetched", "fresh", "not_found", "not_stored"]),
      added: z.number().int().nonnegative(),
    }),
  },
  "email.dns_check_requested": {
    version: 1,
    entityType: "sending_identity",
    description: "Staff asked for a sending identity's DNS records to be checked.",
    metadata: z.strictObject({ domain: z.string().min(1).max(253) }),
  },
  "email.dns_checked": {
    version: 1,
    entityType: "sending_identity",
    description: "A sending identity's SPF, DKIM, DMARC, MX and return-path records were checked.",
    metadata: z.strictObject({
      spf: z.boolean(),
      dkim: z.boolean(),
      dmarc: z.boolean(),
      mx: z.boolean(),
      return_path: z.boolean(),
    }),
  },
  "email.identity_changed": {
    version: 1,
    entityType: "sending_identity",
    description: "A sending identity was created, changed, approved, suspended or retired.",
    metadata: z.strictObject({
      change: z.enum(["created", "updated", "approved", "suspended", "retired"]),
      status: z.enum(["pending_verification", "approved", "suspended", "retired"]),
    }),
  },
  "email.holidays_changed": {
    version: 1,
    entityType: "organisation",
    description: "Staff added or removed a public holiday that sending windows skip.",
    metadata: z.strictObject({
      change: z.enum(["added", "removed"]),
      holiday_date: z.string(),
      state: z.string().nullable(),
    }),
  },
  "email.template_changed": {
    version: 1,
    entityType: "email_template_version",
    description: "A template version was created, edited, submitted, approved, sent back or retired.",
    metadata: z.strictObject({
      template_id: uuid,
      change: z.enum(["created", "edited", "submitted", "approved", "sent_back", "retired"]),
      status: z.enum(["draft", "in_review", "approved", "retired"]),
    }),
  },
  "campaign.changed": {
    version: 1,
    entityType: "email_campaign",
    description: "A campaign was created, edited, submitted, approved, activated, paused, resumed, completed or cancelled.",
    metadata: z.strictObject({
      change: z.enum(["created", "updated", "submitted", "approved", "sent_back", "activated", "paused", "resumed", "completed", "cancelled"]),
      status: z.enum(["draft", "pending_approval", "approved", "active", "paused", "completed", "cancelled"]),
      reason: z.enum(["staff", "budget_exhausted", "identity_unavailable"]).nullable(),
    }),
  },
  "campaign.enrolment_stopped": {
    version: 1,
    entityType: "campaign_enrolment",
    description: "A business's sequence stopped or finished.",
    metadata: z.strictObject({
      campaign_id: uuid,
      business_id: uuid,
      reason: z.enum([
        "replied", "unsubscribed", "hard_bounce", "complaint", "declined", "negotiation_started", "sequence_complete",
        "ineligible", "opportunity_closed", "campaign_cancelled", "staff", "template_unavailable",
      ]),
    }),
  },
  "email.sent": {
    version: 1,
    entityType: "email_message",
    description: "An email was handed to the email provider.",
    metadata: z.strictObject({
      kind: z.enum(["campaign", "reply", "test"]),
      campaign_id: uuid.nullable(),
      business_id: uuid.nullable(),
      step_number: z.number().int().min(1).max(5).nullable(),
      provider_key: z.string(),
    }),
  },
  "email.blocked": {
    version: 1,
    entityType: "email_message",
    description: "An email was blocked before sending and needs a person.",
    metadata: z.strictObject({
      campaign_id: uuid.nullable(),
      kind: z.enum(["campaign", "reply", "test"]),
      reason: z.enum([
        "render_failed", "ineligible", "suppressed", "identity_unavailable", "unsubscribe_unavailable",
        "provider_unavailable", "template_unavailable", "live_synthetic_mismatch", "staff",
      ]),
    }),
  },
  "email.delivered": {
    version: 1,
    entityType: "email_message",
    description: "The provider reported an email delivered.",
    metadata: z.strictObject({ campaign_id: uuid.nullable() }),
  },
  "email.bounced": {
    version: 1,
    entityType: "email_message",
    description: "The provider reported a bounce.",
    metadata: z.strictObject({ campaign_id: uuid.nullable(), bounce_type: z.enum(["hard", "soft"]) }),
  },
  "email.complained": {
    version: 1,
    entityType: "email_message",
    description: "A recipient marked an email as spam.",
    metadata: z.strictObject({ campaign_id: uuid.nullable() }),
  },
  "email.received": {
    version: 1,
    entityType: "inbound_email",
    description: "An inbound email was received and stored.",
    metadata: z.strictObject({
      provider_key: z.string(),
      match_status: z.enum(["matched", "unmatched", "ambiguous"]),
      conversation_id: uuid.nullable(),
    }),
  },
  "email.replied": {
    version: 1,
    entityType: "inbound_email",
    description: "A matched reply was processed (sequences stopped, category recorded).",
    metadata: z.strictObject({ conversation_id: uuid, business_id: uuid, category: z.string() }),
  },
  "conversation.changed": {
    version: 1,
    entityType: "conversation",
    description: "A conversation was taken over, resumed, replied to, closed or reopened.",
    metadata: z.strictObject({
      business_id: uuid,
      change: z.enum(["taken_over", "resumed", "replied", "closed", "reopened", "needs_attention"]),
      status: z.enum(["open", "needs_attention", "closed"]),
      automation_paused: z.boolean(),
    }),
  },
  "compliance.policy_changed": {
    version: 1,
    entityType: "organisation",
    description: "The outreach consent policy changed.",
    metadata: z.strictObject({ allow_conspicuous_publication: z.boolean() }),
  },
  "compliance.website_lookups_changed": {
    version: 1,
    entityType: "organisation",
    description: "An owner turned website email lookups on or off.",
    metadata: z.strictObject({ enabled: z.boolean() }),
  },
  "order.received": {
    version: 1,
    entityType: "review_order",
    description: "A client ordered disputes of selected reviews on the website order page.",
    metadata: z.strictObject({
      business_id: uuid,
      order_number: z.number().int().min(1),
      item_count: z.number().int().min(1).max(50),
      flagged_count: z.number().int().min(0).max(50),
      is_test: z.boolean(),
    }),
  },
  "order.status_changed": {
    version: 1,
    entityType: "review_order",
    description: "A website order moved to review, or was accepted, declined or cancelled.",
    metadata: z.strictObject({
      business_id: uuid,
      order_number: z.number().int().min(1),
      from: z.enum(["received", "in_review", "accepted", "declined", "cancelled"]),
      to: z.enum(["received", "in_review", "accepted", "declined", "cancelled"]),
    }),
  },
  "order.item_decided": {
    version: 1,
    entityType: "review_order",
    description: "Staff accepted or declined one review of a website order.",
    metadata: z.strictObject({ business_id: uuid, item_id: uuid, decision: z.enum(["pending", "accepted", "declined"]) }),
  },
  "order.page_changed": {
    version: 1,
    entityType: "organisation",
    description: "An owner turned the website order page on or off, or changed its address.",
    metadata: z.strictObject({ enabled: z.boolean(), base_url_set: z.boolean() }),
  },
  "compliance.test_inbox_changed": {
    version: 1,
    entityType: "organisation",
    description: "An owner set the test inbox or turned real email to it on or off.",
    metadata: z.strictObject({ live: z.boolean(), address_set: z.boolean() }),
  },
  "pricing.version_changed": {
    version: 1,
    entityType: "pricing_version",
    description: "A pricing version was created, changed or activated.",
    metadata: z.strictObject({ change: z.enum(["created", "updated", "activated"]), status: z.enum(["draft", "active", "retired"]) }),
  },
  "terms.version_changed": {
    version: 1,
    entityType: "terms_version",
    description: "A terms version was created, approved or retired.",
    metadata: z.strictObject({
      change: z.enum(["created", "updated", "approved", "retired"]),
      status: z.enum(["draft", "approved", "retired"]),
    }),
  },
  "ai.settings_changed": {
    version: 1,
    entityType: "organisation",
    description: "The AI autonomy mode or service facts changed.",
    metadata: z.strictObject({ change: z.enum(["autonomy", "facts"]), autonomy_mode: z.enum(["manual", "supervised", "controlled"]) }),
  },
  "negotiation.started": {
    version: 1,
    entityType: "negotiation",
    description: "A negotiation started; marketing sequences for the business stopped.",
    metadata: z.strictObject({ business_id: uuid, conversation_id: uuid }),
  },
  "negotiation.changed": {
    version: 1,
    entityType: "negotiation",
    description: "A negotiation changed status (quote sent, counter-offer, escalated, accepted, declined, expired).",
    metadata: z.strictObject({ business_id: uuid, from: z.string(), to: z.string(), reason: z.string().nullable() }),
  },
  "negotiation.reply_requested": {
    version: 1,
    entityType: "negotiation",
    description: "A customer message in a negotiation needs a reply (AI draft requested).",
    metadata: z.strictObject({ business_id: uuid }),
  },
  "ai.decision_recorded": {
    version: 1,
    entityType: "ai_decision",
    description: "An AI classification or reply proposal was recorded with its validation result.",
    metadata: z.strictObject({
      kind: z.enum(["classification", "reply"]),
      status: z.enum(["recorded", "draft", "pending_approval", "sent", "rejected", "escalated", "blocked"]),
      model_key: z.enum(["simulated", "anthropic"]),
      conversation_id: uuid,
    }),
  },
  "quote.generated": {
    version: 1,
    entityType: "quotation",
    description: "A quotation was generated and sent.",
    metadata: z.strictObject({
      negotiation_id: uuid,
      business_id: uuid,
      pricing_version_id: uuid,
      option_id: z.string(),
      quantity: z.number().int(),
      total_cents: z.number().int(),
      source: z.enum(["ai", "staff"]),
      special_price: z.boolean(),
    }),
  },
  "agreement.sent": {
    version: 1,
    entityType: "agreement",
    description: "An agreement link was sent for acceptance.",
    metadata: z.strictObject({ business_id: uuid, negotiation_id: uuid.nullable() }),
  },
  "agreement.confirmed": {
    version: 1,
    entityType: "agreement",
    description: "A customer accepted an agreement through the secure link.",
    metadata: z.strictObject({ business_id: uuid, authority_status: z.enum(["verified", "pending"]) }),
  },
  "authorisation.verified": {
    version: 1,
    entityType: "agreement",
    description: "A customer's authority to act for the business was verified or rejected.",
    metadata: z.strictObject({ business_id: uuid, decision: z.enum(["verified", "rejected"]), automatic: z.boolean() }),
  },
  "client.created": {
    version: 1,
    entityType: "client",
    description: "A business became a client (accepted agreement with verified authority).",
    metadata: z.strictObject({ business_id: uuid, agreement_id: uuid }),
  },
  "case.created": {
    version: 1,
    entityType: "review_case",
    description: "A review case was opened for an agreed review.",
    metadata: z.strictObject({ business_id: uuid, agreement_id: uuid }),
  },
  "case.status_changed": {
    version: 1,
    entityType: "review_case",
    description: "A review case changed status.",
    metadata: z.strictObject({ business_id: uuid, from: z.string(), to: z.string(), reason: z.string().max(200).nullable() }),
  },
  "case.evidence_changed": {
    version: 1,
    entityType: "review_case",
    description: "Evidence was added to a case, or verified or rejected.",
    metadata: z.strictObject({
      change: z.enum(["added", "verified", "rejected"]),
      kind: z.enum(["review_snapshot", "policy_reference", "screenshot", "customer_statement", "official_decision", "other"]),
    }),
  },
  "case.approved": {
    version: 1,
    entityType: "review_case",
    description: "A case was approved for reporting by a person.",
    metadata: z.strictObject({ business_id: uuid }),
  },
  "case.submitted": {
    version: 1,
    entityType: "review_case",
    description: "Staff confirmed a manual report or appeal submission through an official channel.",
    metadata: z.strictObject({
      business_id: uuid,
      kind: z.enum(["report", "appeal"]),
      channel: z.enum(["google_business_profile", "google_maps", "google_support_form"]),
    }),
  },
  "review.status_checked": {
    version: 1,
    entityType: "review_case",
    description: "A permitted status check of a reported review finished.",
    metadata: z.strictObject({
      status: z.enum([
        "present", "unavailable", "provider_unavailable", "partial_results", "request_failed", "listing_unavailable",
        "official_removal_confirmed", "official_rejection_confirmed", "unknown",
      ]),
      completeness: z.enum(["complete", "partial", "unknown"]),
      case_status: z.string(),
    }),
  },
  "case.removal_verified": {
    version: 1,
    entityType: "review_case",
    description: "A removal was verified (official decision or agreed method); a chargeable outcome was recorded.",
    metadata: z.strictObject({
      business_id: uuid,
      agreement_id: uuid.nullable(),
      method: z.enum(["official_decision", "agreed_verification"]),
      total_cents: z.number().int().nonnegative(),
    }),
  },
  "case.rejected": {
    version: 1,
    entityType: "review_case",
    description: "Google declined to remove the review (report or appeal).",
    metadata: z.strictObject({ business_id: uuid, stage: z.enum(["report", "appeal"]) }),
  },
  "case.reappeared": {
    version: 1,
    entityType: "review_case",
    description: "A review verified as removed was returned again by a status check.",
    metadata: z.strictObject({ business_id: uuid }),
  },
  "invoice.created": {
    version: 1,
    entityType: "invoice",
    description: "An invoice was drafted for verified removals.",
    metadata: z.strictObject({ business_id: uuid, agreement_id: uuid, lines: z.number().int().positive(), total_cents: z.number().int().nonnegative() }),
  },
  "invoice.status_changed": {
    version: 1,
    entityType: "invoice",
    description: "An invoice changed status (issued, paid, overdue, disputed, cancelled, written off).",
    metadata: z.strictObject({ business_id: uuid, from: z.string(), to: z.string() }),
  },
  "invoice.sent": {
    version: 1,
    entityType: "invoice",
    description: "An invoice email was sent to the client.",
    metadata: z.strictObject({ business_id: uuid, message_id: uuid }),
  },
  "invoice.reminder_sent": {
    version: 1,
    entityType: "invoice",
    description: "A payment reminder email was sent to the client.",
    metadata: z.strictObject({ business_id: uuid, kind: z.enum(["before_due", "overdue_1", "overdue_2"]) }),
  },
  "payment.received": {
    version: 1,
    entityType: "bank_transaction",
    description: "A bank transaction was recorded (imported or confirmed with evidence).",
    metadata: z.strictObject({ amount_cents: z.number().int().positive(), source: z.enum(["csv", "api", "accounting", "manual"]) }),
  },
  "payment.reconciled": {
    version: 1,
    entityType: "bank_transaction",
    description: "A bank transaction was allocated to an invoice.",
    metadata: z.strictObject({
      invoice_id: uuid,
      amount_cents: z.number().int(),
      method: z.enum(["reference", "payer_and_amount", "staff", "manual", "refund"]),
    }),
  },
  "payment.statement_imported": {
    version: 1,
    entityType: "bank_import",
    description: "A bank statement was imported.",
    metadata: z.strictObject({ rows: z.number().int(), imported: z.number().int(), duplicates: z.number().int() }),
  },
  "transaction.closed": {
    version: 1,
    entityType: "agreement",
    description: "Every case of an agreement is final and every invoice is settled.",
    metadata: z.strictObject({ business_id: uuid, invoices: z.number().int(), paid_cents: z.number().int() }),
  },
  "banking.details_changed": {
    version: 1,
    entityType: "banking_details",
    description: "Bank details were proposed, approved, rejected, cancelled or activated.",
    metadata: z.strictObject({
      change: z.enum(["proposed", "approved", "rejected", "cancelled", "activated"]),
      version: z.number().int().positive(),
    }),
  },
  "experiment.status_changed": {
    version: 1,
    entityType: "experiment",
    description: "An experiment started, completed, was stopped (by staff or a guardrail) or cancelled.",
    metadata: z.strictObject({
      from: z.enum(["draft", "running"]),
      to: z.enum(["running", "completed", "stopped", "cancelled"]),
    }),
  },
  "forecast.requested": {
    version: 1,
    entityType: "forecast_run",
    description: "A Monte Carlo forecast was requested.",
    metadata: z.strictObject({
      scenario: z.enum(["baseline", "conservative", "optimistic"]),
      iterations: z.number().int().min(100).max(50000),
    }),
  },
  "forecast.completed": {
    version: 1,
    entityType: "forecast_run",
    description: "A Monte Carlo forecast finished or failed.",
    metadata: z.strictObject({ status: z.enum(["completed", "failed"]) }),
  },
} as const satisfies Record<
  string,
  { version: number; entityType: string; description: string; metadata: z.ZodType }
>;

export type EventType = keyof typeof EVENT_CATALOG;
export type EventMetadata<T extends EventType> = z.infer<(typeof EVENT_CATALOG)[T]["metadata"]>;

export const EVENT_TYPES = Object.keys(EVENT_CATALOG) as EventType[];

export function isEventType(value: string): value is EventType {
  return Object.hasOwn(EVENT_CATALOG, value);
}

/** Validates metadata for an event type; throws a ZodError on mismatch. */
export function parseEventMetadata<T extends EventType>(type: T, metadata: unknown): EventMetadata<T> {
  return EVENT_CATALOG[type].metadata.parse(metadata) as EventMetadata<T>;
}

/** Human-readable label for activity feeds: "system.self_test_requested" -> "System · self test requested". */
export function describeEventType(type: string): string {
  const [domain = type, action = ""] = type.split(".");
  // Single-company wording: the internal "organisation" domain reads as "Company".
  const cap = domain === "organisation" ? "Company" : domain.charAt(0).toUpperCase() + domain.slice(1).replace(/_/g, " ");
  return action ? `${cap} · ${action.replace(/_/g, " ")}` : cap;
}

/** Leading domains of the catalogue's event types ("email", "payment", ...), for filters. */
export const EVENT_DOMAINS: string[] = [...new Set(EVENT_TYPES.map((t) => t.split(".")[0]!))].sort();

/** Entity types the catalogue's events are about, for filters. */
export const EVENT_ENTITY_TYPES: string[] = [...new Set(Object.values(EVENT_CATALOG).map((e) => e.entityType as string))].sort();

/** "organisation" reads as "Company" in the single-company app; other domains are humanised. */
export function describeDomain(domain: string): string {
  if (domain === "organisation") return "Company";
  return domain.charAt(0).toUpperCase() + domain.slice(1).replace(/_/g, " ");
}
