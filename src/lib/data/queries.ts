import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { ACTOR_TYPES, activityEventSchema } from "@/lib/events/envelope";
import { controlCentreSnapshotSchema, type ControlCentreSnapshot } from "@/lib/control-centre/snapshot";
import { discoveryCriteriaSchema } from "@/lib/discovery/criteria";

/**
 * Read queries shared by Server Components (initial render) and Client
 * Components (polling + realtime refresh). They run with the caller's session,
 * so row-level security decides what is visible; every row is parsed.
 */
export class QueryError extends Error {
  constructor(
    readonly source: string,
    readonly code: string | undefined,
    message: string,
  ) {
    super(message);
    this.name = "QueryError";
  }
}

function check<T>(source: string, result: { data: T | null; error: { code?: string; message: string } | null }): T {
  if (result.error) throw new QueryError(source, result.error.code, result.error.message);
  return result.data as T;
}

/** Column lists, shared with tests/db/read-models.test.ts so contract tests select exactly what the UI selects. */
export const JOB_COLUMNS = "id, handler_key, queue_name, status, attempts, max_attempts, run_after, waiting_reason, last_error, last_error_class, is_synthetic, created_at, completed_at, correlation_id";
export const DEAD_LETTER_COLUMNS = "id, job_id, handler_key, queue_name, attempts, last_error, error_class, failed_at";
export const ACTIVITY_COLUMNS = "id, seq, event_type, entity_type, entity_id, actor_type, actor_id, source, recorded_at, correlation_id, is_synthetic, metadata";
export const EXCEPTION_COLUMNS = "id, category, severity, status, title, detail, entity_type, entity_id, occurrence_count, first_seen_at, last_seen_at, resolution_note";
export const AUDIT_COLUMNS = "id, occurred_at, actor_type, actor_id, action, entity_type, entity_id, reason, before_state, after_state, source";

export const queryKeys = {
  snapshot: (orgId: string) => ["control-centre", orgId, "snapshot"] as const,
  recentJobs: (orgId: string) => ["control-centre", orgId, "jobs"] as const,
  deadLetters: (orgId: string) => ["control-centre", orgId, "dead-letters"] as const,
  activity: (orgId: string) => ["activity", orgId] as const,
  exceptions: (orgId: string, status: string) => ["exceptions", orgId, status] as const,
  health: (orgId: string) => ["system-health", orgId] as const,
};

export async function fetchControlCentreSnapshot(client: SupabaseClient, orgId: string): Promise<ControlCentreSnapshot> {
  const data = check(
    "get_control_centre_snapshot",
    await client.rpc("get_control_centre_snapshot", { p_organisation_id: orgId }),
  );
  return controlCentreSnapshotSchema.parse(data);
}

export const jobRowSchema = z.object({
  id: z.uuid(),
  handler_key: z.string(),
  queue_name: z.string(),
  status: z.string(),
  attempts: z.number().int(),
  max_attempts: z.number().int(),
  run_after: z.string(),
  waiting_reason: z.string().nullable(),
  last_error: z.string().nullable(),
  last_error_class: z.string().nullable(),
  is_synthetic: z.boolean(),
  created_at: z.string(),
  completed_at: z.string().nullable(),
  correlation_id: z.uuid(),
});
export type JobRow = z.infer<typeof jobRowSchema>;

export async function fetchRecentJobs(
  client: SupabaseClient,
  orgId: string,
  limit = 50,
  handlerKeys?: readonly string[],
): Promise<JobRow[]> {
  let query = client.from("background_jobs").select(JOB_COLUMNS).eq("organisation_id", orgId);
  if (handlerKeys) query = query.in("handler_key", [...handlerKeys]);
  const data = check("background_jobs", await query.order("created_at", { ascending: false }).limit(limit));
  return z.array(jobRowSchema).parse(data);
}

export const deadLetterRowSchema = z.object({
  id: z.uuid(),
  job_id: z.uuid(),
  handler_key: z.string(),
  queue_name: z.string(),
  attempts: z.number().int(),
  last_error: z.string().nullable(),
  error_class: z.string().nullable(),
  failed_at: z.string(),
});
export type DeadLetterRow = z.infer<typeof deadLetterRowSchema>;

export async function fetchOpenDeadLetters(client: SupabaseClient, orgId: string): Promise<DeadLetterRow[]> {
  const data = check(
    "dead_letter_jobs",
    await client
      .from("dead_letter_jobs")
      .select(DEAD_LETTER_COLUMNS)
      .eq("organisation_id", orgId)
      .eq("status", "open")
      .order("failed_at", { ascending: false })
      .limit(100),
  );
  return z.array(deadLetterRowSchema).parse(data);
}

export const ACTIVITY_PAGE_SIZE = 50;
export type ActivityRow = z.infer<typeof activityEventSchema>;

export async function fetchActivity(
  client: SupabaseClient,
  orgId: string,
  beforeSeq?: number,
): Promise<ActivityRow[]> {
  let query = client
    .from("domain_events")
    .select(ACTIVITY_COLUMNS)
    .eq("organisation_id", orgId)
    .order("seq", { ascending: false })
    .limit(ACTIVITY_PAGE_SIZE);
  if (beforeSeq !== undefined) query = query.lt("seq", beforeSeq);
  return z.array(activityEventSchema).parse(check("domain_events", await query));
}

export const exceptionRowSchema = z.object({
  id: z.uuid(),
  category: z.string(),
  severity: z.enum(["info", "warning", "error", "critical"]),
  status: z.enum(["open", "acknowledged", "resolved", "dismissed"]),
  title: z.string(),
  detail: z.string().nullable(),
  entity_type: z.string().nullable(),
  entity_id: z.string().nullable(),
  occurrence_count: z.number().int(),
  first_seen_at: z.string(),
  last_seen_at: z.string(),
  resolution_note: z.string().nullable(),
});
export type ExceptionRow = z.infer<typeof exceptionRowSchema>;

export const EXCEPTION_FILTERS = ["active", "resolved", "all"] as const;
export type ExceptionFilter = (typeof EXCEPTION_FILTERS)[number];

export async function fetchExceptions(
  client: SupabaseClient,
  orgId: string,
  filter: ExceptionFilter,
): Promise<ExceptionRow[]> {
  let query = client
    .from("exception_records")
    .select(EXCEPTION_COLUMNS)
    .eq("organisation_id", orgId)
    .order("last_seen_at", { ascending: false })
    .limit(200);
  if (filter === "active") query = query.in("status", ["open", "acknowledged"]);
  if (filter === "resolved") query = query.in("status", ["resolved", "dismissed"]);
  return z.array(exceptionRowSchema).parse(check("exception_records", await query));
}

export const auditRowSchema = z.object({
  id: z.number().int(),
  occurred_at: z.string(),
  actor_type: z.enum(ACTOR_TYPES),
  actor_id: z.string().nullable(),
  action: z.string(),
  entity_type: z.string(),
  entity_id: z.string().nullable(),
  reason: z.string().nullable(),
  before_state: z.unknown(),
  after_state: z.unknown(),
  source: z.string(),
});
export type AuditRow = z.infer<typeof auditRowSchema>;
export const AUDIT_PAGE_SIZE = 50;

export async function fetchAuditLogs(client: SupabaseClient, orgId: string, beforeId?: number): Promise<AuditRow[]> {
  let query = client
    .from("audit_logs")
    .select(AUDIT_COLUMNS)
    .eq("organisation_id", orgId)
    .order("id", { ascending: false })
    .limit(AUDIT_PAGE_SIZE);
  if (beforeId !== undefined) query = query.lt("id", beforeId);
  return z.array(auditRowSchema).parse(check("audit_logs", await query));
}

export const memberRowSchema = z.object({
  id: z.uuid(),
  role_key: z.string(),
  status: z.enum(["active", "suspended"]),
  created_at: z.string(),
  profile: z.object({ id: z.uuid(), email: z.string().nullable(), full_name: z.string().nullable() }),
});
export type MemberRow = z.infer<typeof memberRowSchema>;

export async function fetchMembers(client: SupabaseClient, orgId: string): Promise<MemberRow[]> {
  const data = check(
    "memberships",
    await client
      .from("memberships")
      .select("id, role_key, status, created_at, profile:profiles!inner(id, email, full_name)")
      .eq("organisation_id", orgId)
      .order("created_at", { ascending: true }),
  );
  return z.array(memberRowSchema).parse(data);
}

/** Display names for actor ids (profiles visible to the caller through RLS). */
export async function fetchProfileNames(client: SupabaseClient, ids: readonly string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)].filter((id) => z.uuid().safeParse(id).success);
  if (unique.length === 0) return new Map();
  const data = check("profiles", await client.from("profiles").select("id, email, full_name").in("id", unique));
  const rows = z.array(z.object({ id: z.string(), email: z.string().nullable(), full_name: z.string().nullable() })).parse(data);
  return new Map(rows.map((r) => [r.id, r.full_name || r.email || r.id]));
}

export const systemHealthSchema = z.object({
  database_time: z.string(),
  cron_jobs: z.array(
    z.object({
      name: z.string(),
      schedule: z.string(),
      active: z.boolean(),
      last_status: z.string().nullable(),
      last_started_at: z.string().nullable(),
      last_finished_at: z.string().nullable(),
    }),
  ),
  worker_runs: z.array(
    z.object({
      started_at: z.string(),
      finished_at: z.string().nullable(),
      status: z.string(),
      trigger: z.string(),
      duration_ms: z.number().nullable(),
    }),
  ),
  worker_trigger_configured: z.boolean(),
});
export type SystemHealth = z.infer<typeof systemHealthSchema>;

export async function fetchSystemHealth(client: SupabaseClient, orgId: string): Promise<SystemHealth> {
  const data = check("get_system_health", await client.rpc("get_system_health", { p_organisation_id: orgId }));
  return systemHealthSchema.parse(data);
}

export const rolePermissionMatrixSchema = z.object({
  roles: z.array(z.object({ key: z.string(), name: z.string(), description: z.string(), rank: z.number() })),
  permissions: z.array(
    z.object({ key: z.string(), category: z.string(), description: z.string(), is_sensitive: z.boolean() }),
  ),
  grants: z.array(z.object({ role_key: z.string(), permission_key: z.string() })),
});
export type RolePermissionMatrix = z.infer<typeof rolePermissionMatrixSchema>;

export async function fetchRolePermissionMatrix(client: SupabaseClient): Promise<RolePermissionMatrix> {
  const [roles, permissions, grants] = await Promise.all([
    client.from("roles").select("key, name, description, rank").order("rank", { ascending: false }),
    client.from("permissions").select("key, category, description, is_sensitive").order("key"),
    client.from("role_permissions").select("role_key, permission_key"),
  ]);
  return rolePermissionMatrixSchema.parse({
    roles: check("roles", roles),
    permissions: check("permissions", permissions),
    grants: check("role_permissions", grants),
  });
}

// =============================================================================
// Phase 2: providers, discovery and businesses
// =============================================================================

const numeric = z.coerce.number();
const nullableNumeric = z.coerce.number().nullable();

export const PROVIDER_CONFIG_COLUMNS =
  "id, key, name, kind, status, priority, base_url, auth_type, auth_param_name, credential_set_at, timeout_ms, rate_limit_per_minute, rate_limit_per_day, max_concurrency, currency, fx_rate_to_aud, daily_limit_micros, monthly_limit_micros, store_place_ids, mock_settings, is_synthetic, notes, approved_at, created_at, updated_at";

export const providerConfigRowSchema = z.object({
  id: z.uuid(),
  key: z.string(),
  name: z.string(),
  kind: z.enum(["mock", "http"]),
  status: z.enum(["draft", "approved", "suspended", "retired"]),
  priority: z.number().int(),
  base_url: z.string().nullable(),
  auth_type: z.string(),
  auth_param_name: z.string().nullable(),
  credential_set_at: z.string().nullable(),
  timeout_ms: z.number().int(),
  rate_limit_per_minute: z.number().int(),
  rate_limit_per_day: z.number().int(),
  max_concurrency: z.number().int(),
  currency: z.string(),
  fx_rate_to_aud: numeric,
  daily_limit_micros: numeric,
  monthly_limit_micros: numeric,
  store_place_ids: z.boolean(),
  mock_settings: z.record(z.string(), z.unknown()),
  is_synthetic: z.boolean(),
  notes: z.string().nullable(),
  approved_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type ProviderConfigRow = z.infer<typeof providerConfigRowSchema>;

export async function fetchProviderConfigs(client: SupabaseClient, orgId: string): Promise<ProviderConfigRow[]> {
  const data = check(
    "provider_configs",
    await client
      .from("provider_configs")
      .select(PROVIDER_CONFIG_COLUMNS)
      .eq("organisation_id", orgId)
      .order("priority")
      .order("key"),
  );
  return z.array(providerConfigRowSchema).parse(data);
}

export async function fetchProviderConfig(client: SupabaseClient, orgId: string, id: string): Promise<ProviderConfigRow | null> {
  const data = check(
    "provider_configs",
    await client.from("provider_configs").select(PROVIDER_CONFIG_COLUMNS).eq("organisation_id", orgId).eq("id", id).maybeSingle(),
  );
  return data ? providerConfigRowSchema.parse(data) : null;
}

export const CAPABILITY_COLUMNS =
  "provider_config_id, capability, is_enabled, endpoint_path, http_method, request_params, response_mapping, pagination, pagination_params, cost_micros_per_request, permitted_uses, may_store, retention_days, freshness_seconds, is_async";

export const capabilityRowSchema = z.object({
  provider_config_id: z.uuid(),
  capability: z.string(),
  is_enabled: z.boolean(),
  endpoint_path: z.string().nullable(),
  http_method: z.string(),
  request_params: z.record(z.string(), z.unknown()),
  response_mapping: z.record(z.string(), z.string()),
  pagination: z.string(),
  pagination_params: z.record(z.string(), z.unknown()),
  cost_micros_per_request: numeric,
  permitted_uses: z.array(z.string()),
  may_store: z.boolean(),
  retention_days: z.number().int().nullable(),
  freshness_seconds: z.number().int(),
  is_async: z.boolean(),
});
export type CapabilityRow = z.infer<typeof capabilityRowSchema>;

export async function fetchProviderCapabilities(client: SupabaseClient, providerConfigId: string): Promise<CapabilityRow[]> {
  const data = check(
    "provider_capabilities",
    await client.from("provider_capabilities").select(CAPABILITY_COLUMNS).eq("provider_config_id", providerConfigId),
  );
  return z.array(capabilityRowSchema).parse(data);
}

export const ALLOWED_HOST_COLUMNS = "host, note, created_at";
export const allowedHostRowSchema = z.object({ host: z.string(), note: z.string().nullable(), created_at: z.string() });
export type AllowedHostRow = z.infer<typeof allowedHostRowSchema>;

export async function fetchAllowedHosts(client: SupabaseClient, orgId: string): Promise<AllowedHostRow[]> {
  const data = check(
    "provider_allowed_hosts",
    await client.from("provider_allowed_hosts").select(ALLOWED_HOST_COLUMNS).eq("organisation_id", orgId).order("host"),
  );
  return z.array(allowedHostRowSchema).parse(data);
}

export const providerOverviewRowSchema = z.object({
  id: z.uuid(),
  key: z.string(),
  name: z.string(),
  kind: z.enum(["mock", "http"]),
  status: z.string(),
  priority: z.number().int(),
  is_synthetic: z.boolean(),
  daily_limit_micros: numeric,
  monthly_limit_micros: numeric,
  rate_limit_per_minute: z.number().int(),
  rate_limit_per_day: z.number().int(),
  requests_today: numeric,
  errors_today: numeric,
  spend_today_micros: numeric,
  requests_month: numeric,
  spend_month_micros: numeric,
  requests_last_minute: numeric,
  pending_requests: numeric,
  requests_24h: numeric,
  failures_24h: numeric,
  latency_p50_ms: nullableNumeric,
  latency_p95_ms: nullableNumeric,
  last_request_at: z.string().nullable(),
  circuit_status: z.string(),
  circuit_failures: numeric,
  capabilities_enabled: numeric,
});
export type ProviderOverviewRow = z.infer<typeof providerOverviewRowSchema>;

export async function fetchProviderOverview(client: SupabaseClient, orgId: string): Promise<ProviderOverviewRow[]> {
  const data = check("get_provider_overview", await client.rpc("get_provider_overview", { p_organisation_id: orgId }));
  return z.array(providerOverviewRowSchema).parse(data);
}

export const PROVIDER_REQUEST_COLUMNS =
  "id, provider_key, capability, intended_use, status, http_status, latency_ms, estimated_cost_micros, cost_micros, items_returned, completeness, error, requested_at, discovery_run_id, business_id, is_synthetic";

export const providerRequestRowSchema = z.object({
  id: numeric,
  provider_key: z.string(),
  capability: z.string(),
  intended_use: z.string(),
  status: z.string(),
  http_status: z.number().int().nullable(),
  latency_ms: z.number().int().nullable(),
  estimated_cost_micros: numeric,
  cost_micros: nullableNumeric,
  items_returned: z.number().int().nullable(),
  completeness: z.string().nullable(),
  error: z.string().nullable(),
  requested_at: z.string(),
  discovery_run_id: z.uuid().nullable(),
  business_id: z.uuid().nullable(),
  is_synthetic: z.boolean(),
});
export type ProviderRequestRow = z.infer<typeof providerRequestRowSchema>;

export async function fetchProviderRequests(
  client: SupabaseClient,
  orgId: string,
  options: { providerConfigId?: string; discoveryRunId?: string; limit?: number } = {},
): Promise<ProviderRequestRow[]> {
  let query = client.from("provider_requests").select(PROVIDER_REQUEST_COLUMNS).eq("organisation_id", orgId);
  if (options.providerConfigId) query = query.eq("provider_config_id", options.providerConfigId);
  if (options.discoveryRunId) query = query.eq("discovery_run_id", options.discoveryRunId);
  const data = check("provider_requests", await query.order("requested_at", { ascending: false }).limit(options.limit ?? 50));
  return z.array(providerRequestRowSchema).parse(data);
}

export const CAMPAIGN_COLUMNS =
  "id, name, description, status, provider_config_id, fallback_provider_config_id, criteria, states, industry_keys, schedule_mode, schedule_interval_minutes, next_run_at, page_size, max_pages_per_segment, run_budget_micros, incremental, is_synthetic, last_run_at, created_at, updated_at";

export const campaignRowSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z.string().nullable(),
  status: z.enum(["draft", "active", "paused", "archived"]),
  provider_config_id: z.uuid(),
  fallback_provider_config_id: z.uuid().nullable(),
  criteria: discoveryCriteriaSchema,
  states: z.array(z.string()),
  industry_keys: z.array(z.string()),
  schedule_mode: z.enum(["on_demand", "scheduled", "continuous"]),
  schedule_interval_minutes: z.number().int().nullable(),
  next_run_at: z.string().nullable(),
  page_size: z.number().int(),
  max_pages_per_segment: z.number().int(),
  run_budget_micros: numeric,
  incremental: z.boolean(),
  is_synthetic: z.boolean(),
  last_run_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type CampaignRow = z.infer<typeof campaignRowSchema>;

export async function fetchCampaigns(client: SupabaseClient, orgId: string): Promise<CampaignRow[]> {
  const data = check(
    "discovery_campaigns",
    await client
      .from("discovery_campaigns")
      .select(CAMPAIGN_COLUMNS)
      .eq("organisation_id", orgId)
      .neq("status", "archived")
      .order("created_at", { ascending: false }),
  );
  return z.array(campaignRowSchema).parse(data);
}

export async function fetchCampaign(client: SupabaseClient, orgId: string, id: string): Promise<CampaignRow | null> {
  const data = check(
    "discovery_campaigns",
    await client.from("discovery_campaigns").select(CAMPAIGN_COLUMNS).eq("organisation_id", orgId).eq("id", id).maybeSingle(),
  );
  return data ? campaignRowSchema.parse(data) : null;
}

export const RUN_COLUMNS =
  "id, campaign_id, run_number, status, trigger, provider_config_id, budget_micros, cost_micros, segments_total, segments_completed, pages_fetched, businesses_seen, businesses_new, businesses_matched, businesses_filtered, candidates_created, failover_count, resume_count, waiting_reason, pause_reason, failure_reason, is_synthetic, queued_at, started_at, finished_at";

export const RUN_STATUSES = ["queued", "running", "paused", "completed", "failed", "cancelled"] as const;
export const runRowSchema = z.object({
  id: z.uuid(),
  campaign_id: z.uuid(),
  run_number: z.number().int(),
  status: z.enum(RUN_STATUSES),
  trigger: z.string(),
  provider_config_id: z.uuid(),
  budget_micros: numeric,
  cost_micros: numeric,
  segments_total: z.number().int(),
  segments_completed: z.number().int(),
  pages_fetched: z.number().int(),
  businesses_seen: z.number().int(),
  businesses_new: z.number().int(),
  businesses_matched: z.number().int(),
  businesses_filtered: z.number().int(),
  candidates_created: z.number().int(),
  failover_count: z.number().int(),
  resume_count: z.number().int(),
  waiting_reason: z.string().nullable(),
  pause_reason: z.string().nullable(),
  failure_reason: z.string().nullable(),
  is_synthetic: z.boolean(),
  queued_at: z.string(),
  started_at: z.string().nullable(),
  finished_at: z.string().nullable(),
});
export type RunRow = z.infer<typeof runRowSchema>;
export type RunStatus = (typeof RUN_STATUSES)[number];

export async function fetchRuns(
  client: SupabaseClient,
  orgId: string,
  options: { campaignId?: string; statuses?: readonly RunStatus[]; limit?: number } = {},
): Promise<RunRow[]> {
  let query = client.from("discovery_runs").select(RUN_COLUMNS).eq("organisation_id", orgId);
  if (options.campaignId) query = query.eq("campaign_id", options.campaignId);
  if (options.statuses) query = query.in("status", [...options.statuses]);
  const data = check("discovery_runs", await query.order("queued_at", { ascending: false }).limit(options.limit ?? 25));
  return z.array(runRowSchema).parse(data);
}

export async function fetchRun(client: SupabaseClient, orgId: string, id: string): Promise<RunRow | null> {
  const data = check(
    "discovery_runs",
    await client.from("discovery_runs").select(RUN_COLUMNS).eq("organisation_id", orgId).eq("id", id).maybeSingle(),
  );
  return data ? runRowSchema.parse(data) : null;
}

export const SEGMENT_COLUMNS =
  "run_id, segment_index, state, industry_key, status, pages_fetched, businesses_new, businesses_matched, businesses_filtered, stop_reason, resumed_from_checkpoint, completed_at";

export const segmentRowSchema = z.object({
  run_id: z.uuid(),
  segment_index: z.number().int(),
  state: z.string(),
  industry_key: z.string(),
  status: z.string(),
  pages_fetched: z.number().int(),
  businesses_new: z.number().int(),
  businesses_matched: z.number().int(),
  businesses_filtered: z.number().int(),
  stop_reason: z.string().nullable(),
  resumed_from_checkpoint: z.boolean(),
  completed_at: z.string().nullable(),
});
export type SegmentRow = z.infer<typeof segmentRowSchema>;

export async function fetchRunSegments(client: SupabaseClient, runId: string): Promise<SegmentRow[]> {
  const data = check(
    "discovery_run_segments",
    await client.from("discovery_run_segments").select(SEGMENT_COLUMNS).eq("run_id", runId).order("segment_index"),
  );
  return z.array(segmentRowSchema).parse(data);
}

export const coverageSchema = z.object({
  cells: z.array(
    z.object({
      state: z.string(),
      industry_key: z.string(),
      businesses: numeric,
      synthetic_businesses: numeric,
      sweeps: numeric,
      last_swept_at: z.string().nullable(),
      last_stop_reason: z.string().nullable(),
    }),
  ),
  unassigned: numeric,
});
export type Coverage = z.infer<typeof coverageSchema>;

export async function fetchCoverage(client: SupabaseClient, orgId: string): Promise<Coverage> {
  const data = check("get_discovery_coverage", await client.rpc("get_discovery_coverage", { p_organisation_id: orgId }));
  return coverageSchema.parse(data);
}

const businessSummarySchema = z.object({
  id: z.uuid(),
  display_name: z.string(),
  status: z.string(),
  industry_key: z.string().nullable(),
  street: z.string().nullable(),
  suburb: z.string().nullable(),
  state: z.string().nullable(),
  postcode: z.string().nullable(),
  phone_e164: z.string().nullable(),
  website_domain: z.string().nullable(),
  abn: z.string().nullable(),
  is_synthetic: z.boolean(),
  first_seen_at: z.string(),
});
export type BusinessSummary = z.infer<typeof businessSummarySchema>;

export const businessListRowSchema = z.object({
  id: z.uuid(),
  display_name: z.string(),
  industry_key: z.string().nullable(),
  suburb: z.string().nullable(),
  state: z.string().nullable(),
  postcode: z.string().nullable(),
  phone_e164: z.string().nullable(),
  website_domain: z.string().nullable(),
  status: z.string(),
  structure: z.string(),
  merged_into_id: z.uuid().nullable(),
  is_synthetic: z.boolean(),
  first_seen_at: z.string(),
  last_seen_at: z.string(),
  created_at: z.string(),
  rating: nullableNumeric,
  review_count: nullableNumeric,
  snapshot_provider_key: z.string().nullable(),
  snapshot_fetched_at: z.string().nullable(),
  snapshot_completeness: z.string().nullable(),
  pending_candidates: numeric,
});
export type BusinessListRow = z.infer<typeof businessListRowSchema>;

export const businessCursorSchema = z.object({ created_at: z.string(), id: z.uuid() });
export type BusinessCursor = z.infer<typeof businessCursorSchema>;
export const businessListSchema = z.object({
  rows: z.array(businessListRowSchema),
  next_cursor: businessCursorSchema.nullable(),
});

/** Keyset cursors travel in the URL as "<created_at>|<id>". */
export function encodeBusinessCursor(cursor: BusinessCursor): string {
  return `${cursor.created_at}|${cursor.id}`;
}

export function decodeBusinessCursor(value: string | undefined): BusinessCursor | undefined {
  if (!value) return undefined;
  const at = value.lastIndexOf("|");
  const parsed = businessCursorSchema.safeParse({ created_at: value.slice(0, at), id: value.slice(at + 1) });
  return at > 0 && parsed.success && !Number.isNaN(Date.parse(parsed.data.created_at)) ? parsed.data : undefined;
}

export const BUSINESS_PAGE_SIZE = 50;
export interface BusinessFilters {
  q?: string;
  status?: "active" | "merged" | "archived" | "all";
  synthetic?: "all" | "synthetic" | "real";
  state?: string;
  industry_key?: string;
  cursor?: BusinessCursor;
}

export async function fetchBusinesses(
  client: SupabaseClient,
  orgId: string,
  filters: BusinessFilters,
): Promise<z.infer<typeof businessListSchema>> {
  const data = check(
    "list_businesses",
    await client.rpc("list_businesses", { p_organisation_id: orgId, p_filters: filters, p_limit: BUSINESS_PAGE_SIZE }),
  );
  return businessListSchema.parse(data);
}

const signalsSchema = z
  .object({
    name_similarity: numeric,
    same_phone: z.boolean(),
    same_domain: z.boolean(),
    same_abn: z.boolean(),
    same_postcode: z.boolean(),
    same_street: z.boolean(),
  })
  .partial();

export const businessDetailSchema = z.object({
  business: z
    .object({
      id: z.uuid(),
      display_name: z.string(),
      normalised_name: z.string(),
      legal_entity_id: z.uuid().nullable(),
      parent_business_id: z.uuid().nullable(),
      structure: z.string(),
      industry_key: z.string().nullable(),
      categories: z.array(z.string()),
      website_domain: z.string().nullable(),
      phone_e164: z.string().nullable(),
      street: z.string().nullable(),
      suburb: z.string().nullable(),
      state: z.string().nullable(),
      postcode: z.string().nullable(),
      status: z.string(),
      merged_into_id: z.uuid().nullable(),
      source: z.string(),
      is_synthetic: z.boolean(),
      first_seen_at: z.string(),
      last_seen_at: z.string(),
      last_refreshed_at: z.string().nullable(),
    })
    .loose(),
  legal_entity: z
    .object({ abn: z.string(), acn: z.string().nullable(), legal_name: z.string().nullable(), is_synthetic: z.boolean() })
    .loose()
    .nullable(),
  parent: businessSummarySchema.nullable(),
  merged_into: businessSummarySchema.nullable(),
  children: z.array(businessSummarySchema),
  identifiers: z.array(
    z.object({
      kind: z.string(),
      namespace: z.string(),
      value: z.string(),
      source: z.string(),
      match_rule: z.string().nullable(),
      match_confidence: nullableNumeric,
      created_at: z.string(),
    }),
  ),
  locations: z.array(
    z.object({
      id: z.uuid(),
      street: z.string().nullable(),
      suburb: z.string().nullable(),
      state: z.string().nullable(),
      postcode: z.string().nullable(),
      latitude: nullableNumeric,
      longitude: nullableNumeric,
      is_primary: z.boolean(),
      provider_key: z.string().nullable(),
      created_at: z.string(),
    }),
  ),
  snapshots: z.array(
    z.object({
      provider_key: z.string(),
      capability: z.string(),
      rating: nullableNumeric,
      review_count: nullableNumeric,
      categories: z.array(z.string()),
      completeness: z.string(),
      permitted_uses: z.array(z.string()),
      fetched_at: z.string(),
      retain_until: z.string(),
      is_synthetic: z.boolean(),
    }),
  ),
  candidates: z.array(
    z.object({
      id: z.uuid(),
      score: numeric,
      signals: signalsSchema,
      status: z.string(),
      created_at: z.string(),
      /** True when a merge keeps the other record and folds this one into it. */
      keeps_other: z.boolean(),
      other: businessSummarySchema,
    }),
  ),
  merge_history: z.array(
    z.object({
      id: z.uuid(),
      kept_business_id: z.uuid(),
      merged_business_id: z.uuid(),
      merged_name: z.string().nullable(),
      method: z.string(),
      score: nullableNumeric,
      reason: z.string().nullable(),
      moved: z.record(z.string(), z.unknown()),
      decided_by: z.uuid().nullable(),
      created_at: z.string(),
    }),
  ),
});
export type BusinessDetail = z.infer<typeof businessDetailSchema>;

export async function fetchBusinessDetail(client: SupabaseClient, id: string): Promise<BusinessDetail> {
  const data = check("get_business_detail", await client.rpc("get_business_detail", { p_business_id: id }));
  return businessDetailSchema.parse(data);
}

export const matchCandidateRowSchema = z.object({
  id: z.uuid(),
  score: numeric,
  signals: signalsSchema,
  status: z.string(),
  created_at: z.string(),
  decided_at: z.string().nullable(),
  decision_note: z.string().nullable(),
  business: businessSummarySchema,
  candidate: businessSummarySchema,
});
export type MatchCandidateRow = z.infer<typeof matchCandidateRowSchema>;

export async function fetchMatchCandidates(
  client: SupabaseClient,
  orgId: string,
  status: "pending" | "merged" | "distinct" | "superseded" = "pending",
): Promise<MatchCandidateRow[]> {
  const data = check(
    "list_match_candidates",
    await client.rpc("list_match_candidates", { p_organisation_id: orgId, p_status: status, p_limit: 100 }),
  );
  return z.array(matchCandidateRowSchema).parse(data);
}
