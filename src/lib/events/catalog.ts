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
      source: z.literal("discovery"),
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
  const cap = domain.charAt(0).toUpperCase() + domain.slice(1).replace(/_/g, " ");
  return action ? `${cap} · ${action.replace(/_/g, " ")}` : cap;
}
