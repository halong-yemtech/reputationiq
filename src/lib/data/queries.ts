import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { ACTOR_TYPES, activityEventSchema } from "@/lib/events/envelope";
import { controlCentreSnapshotSchema, type ControlCentreSnapshot } from "@/lib/control-centre/snapshot";
import { discoveryCriteriaSchema } from "@/lib/discovery/criteria";
import { DATASET_KEYS } from "@/lib/imports/datasets";
import { PROVIDER_KINDS } from "@/lib/providers/types";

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
  activity: (orgId: string, filters: object = {}) => ["activity", orgId, filters] as const,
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

/** Activity filters; each one maps to an indexed column or the event type's leading domain. */
export interface ActivityFilters {
  domain?: string;
  entity_type?: string;
  actor_type?: string;
  dir?: "asc" | "desc";
}

/** LIKE pattern text with its wildcards escaped, so a filter value only ever matches itself. */
const likeLiteral = (value: string) => value.replace(/[\\%_]/g, "\\$&");

export async function fetchActivity(
  client: SupabaseClient,
  orgId: string,
  cursorSeq?: number,
  filters: ActivityFilters = {},
): Promise<ActivityRow[]> {
  const ascending = filters.dir === "asc";
  let query = client
    .from("domain_events")
    .select(ACTIVITY_COLUMNS)
    .eq("organisation_id", orgId)
    .order("seq", { ascending })
    .limit(ACTIVITY_PAGE_SIZE);
  if (filters.domain) query = query.like("event_type", `${likeLiteral(filters.domain)}.%`);
  if (filters.entity_type) query = query.eq("entity_type", filters.entity_type);
  if (filters.actor_type) query = query.eq("actor_type", filters.actor_type);
  if (cursorSeq !== undefined) query = ascending ? query.gt("seq", cursorSeq) : query.lt("seq", cursorSeq);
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

export interface AuditFilters {
  action?: string;
  entity_type?: string;
  actor_type?: string;
  dir?: "asc" | "desc";
}

export async function fetchAuditLogs(
  client: SupabaseClient,
  orgId: string,
  cursorId?: number,
  filters: AuditFilters = {},
): Promise<AuditRow[]> {
  const ascending = filters.dir === "asc";
  let query = client
    .from("audit_logs")
    .select(AUDIT_COLUMNS)
    .eq("organisation_id", orgId)
    .order("id", { ascending })
    .limit(AUDIT_PAGE_SIZE);
  if (filters.action) query = query.eq("action", filters.action);
  if (filters.entity_type) query = query.eq("entity_type", filters.entity_type);
  if (filters.actor_type) query = query.eq("actor_type", filters.actor_type);
  if (cursorId !== undefined) query = ascending ? query.gt("id", cursorId) : query.lt("id", cursorId);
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

/**
 * Names of everyone the user may see (themselves and their colleagues): a
 * small set, so pages read it beside their list instead of waiting for the
 * list to learn whose names to ask for.
 */
export async function fetchStaffNames(client: SupabaseClient): Promise<Map<string, string>> {
  const data = check("profiles", await client.from("profiles").select("id, email, full_name").limit(2000));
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
  kind: z.enum(PROVIDER_KINDS),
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
  kind: z.enum(PROVIDER_KINDS),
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

/** Keyset position for the active sort: `k` is the sort key as text (a time or a normalised name). */
export const businessCursorSchema = z.object({ k: z.string().min(1), id: z.uuid() });
/** Databases without migration 20261212000100 still answer with {created_at, id}. */
const businessNextCursorSchema = z.union([
  businessCursorSchema,
  z.object({ created_at: z.string().min(1), id: z.uuid() }).transform((c) => ({ k: c.created_at, id: c.id })),
]);
export type BusinessCursor = z.infer<typeof businessCursorSchema>;
/** Lists report an exact total up to a cap (`total_capped` beyond it), never a full count. */
const listTotal = {
  total: z.number().int().nonnegative().nullable().optional(),
  total_capped: z.boolean().optional(),
};

export const businessListSchema = z.object({
  rows: z.array(businessListRowSchema),
  next_cursor: businessNextCursorSchema.nullable(),
  ...listTotal,
});

/** Keyset cursors travel in the URL as "<sort key>|<id>"; the id never contains "|". */
export function encodeBusinessCursor(cursor: BusinessCursor): string {
  return `${cursor.k}|${cursor.id}`;
}

export function decodeBusinessCursor(value: string | undefined): BusinessCursor | undefined {
  if (!value) return undefined;
  const at = value.lastIndexOf("|");
  if (at <= 0) return undefined;
  const parsed = businessCursorSchema.safeParse({ k: value.slice(0, at), id: value.slice(at + 1) });
  return parsed.success ? parsed.data : undefined;
}

export type SortDir = "asc" | "desc";
export const BUSINESS_SORTS = ["created", "name", "first_seen", "rating"] as const;
export type BusinessSort = (typeof BUSINESS_SORTS)[number];

export const BUSINESS_PAGE_SIZE = 50;
export interface BusinessFilters {
  q?: string;
  status?: "active" | "merged" | "archived" | "all";
  synthetic?: "all" | "synthetic" | "real";
  state?: string;
  industry_key?: string;
  sort?: BusinessSort;
  dir?: SortDir;
  cursor?: BusinessCursor;
  /** The rest need list_businesses_page version 2 (migration 20261212000400). */
  rating?: "none" | "low" | "mid" | "good" | "top";
  negative?: "yes" | "no";
  email?: "yes" | "no";
  website?: "yes" | "no";
  site?: "active" | "inactive" | "not_found" | "unknown" | "none";
  stage?: BusinessStage;
}

/** Below this the list marks a business as low rated (private.business_extra_match's "low"). */
export const LOW_RATING = 3.5;

/** Filters and sorts that only list_businesses_page version 2 understands. */
export function usesBusinessListV2(filters: Omit<BusinessFilters, "cursor">): boolean {
  return Boolean(
    filters.rating || filters.negative || filters.email || filters.website || filters.site || filters.stage || filters.sort === "rating",
  );
}

export async function fetchBusinesses(
  client: SupabaseClient,
  orgId: string,
  filters: BusinessFilters,
): Promise<z.infer<typeof businessListSchema>> {
  const data = check(
    "list_businesses",
    await client.rpc("list_businesses", {
      p_organisation_id: orgId,
      // The default order's cursor also travels as created_at, which databases without the sortable list still read.
      p_filters:
        filters.cursor && (!filters.sort || filters.sort === "created")
          ? { ...filters, cursor: { ...filters.cursor, created_at: filters.cursor.k } }
          : filters,
      p_limit: BUSINESS_PAGE_SIZE,
    }),
  );
  return businessListSchema.parse(data);
}

/**
 * How far the business relationship has come, furthest step first wins
 * (private.business_stage in migration 20261212000200).
 */
export const BUSINESS_STAGES = [
  "none",
  "contacted",
  "replied",
  "agreed",
  "documents",
  "submitted",
  "processing",
  "invoiced",
  "paid",
  "client",
] as const;
export type BusinessStage = (typeof BUSINESS_STAGES)[number];

export const BUSINESS_PAGE_SIZES = [25, 50, 100, 200] as const;
/** Lists stop counting at this many rows; pages end there too. */
export const BUSINESS_LIST_CAP = 10_000;

const reviewIndicatorSchema = z.object({
  dataset: z.enum(["complete", "sample", "none"]),
  retrieved: numeric,
  /** 1–2 star reviews retrieved (version 2). */
  negative: numeric.optional(),
  /** Potential policy violations awaiting a person (version 2). */
  flagged: numeric.optional(),
});

export const websiteCheckSchema = z.object({
  domain_status: z.enum(["exists", "not_found", "unknown"]),
  site_status: z.enum(["active", "inactive", "unknown"]),
  http_status: z.number().int().nullable(),
  detail: z.string().nullable(),
  /** A stand-in result for a synthetic record; real sites are only checked once live checks are approved. */
  simulated: z.boolean(),
  checked_at: z.string().nullable(),
});
export type WebsiteCheck = z.infer<typeof websiteCheckSchema>;

export const businessPageRowSchema = businessListRowSchema.extend({
  street: z.string().nullable(),
  source: z.string().nullable(),
  abn: z.string().nullable(),
  emails: z.array(z.string()).nullable(),
  phones: z.array(z.string()).nullable(),
  /** Absent without review access; null when none were retrieved. */
  reviews: reviewIndicatorSchema.nullable().optional(),
  stage: z.enum(BUSINESS_STAGES),
  /** Whether the domain resolves and the site responds; null without a website (version 2). */
  website_check: websiteCheckSchema.nullable().optional(),
});
export type BusinessPageRow = z.infer<typeof businessPageRowSchema>;

export const businessPageSchema = z.object({
  /** 2 from migration 20261212000400 (rating sort and the presence filters); absent before. */
  version: z.number().int().optional(),
  rows: z.array(businessPageRowSchema),
  page: z.number().int().positive(),
  page_size: z.number().int().positive(),
  ...listTotal,
});
export type BusinessPage = z.infer<typeof businessPageSchema>;

/**
 * One numbered page of businesses with every column the list shows, in one
 * call. Returns null when the database predates `list_businesses_page`
 * (migration 20261212000200), so callers can fall back to `fetchBusinesses`.
 */
export async function fetchBusinessPage(
  client: SupabaseClient,
  orgId: string,
  filters: Omit<BusinessFilters, "cursor">,
  page: number,
  pageSize: number,
): Promise<BusinessPage | null> {
  const result = await client.rpc("list_businesses_page", {
    p_organisation_id: orgId,
    p_filters: filters,
    p_page: page,
    p_page_size: pageSize,
  });
  if (result.error?.code === "PGRST202") return null;
  return businessPageSchema.parse(check("list_businesses_page", result));
}

/** Columns the businesses table shows beyond `list_businesses`, read for one page of ids. */
export const BUSINESS_LIST_EXTRA_COLUMNS = "id, street, source, legal_entities(abn)";
export const BUSINESS_LIST_CONTACT_COLUMNS = "business_id, kind, value";
export const BUSINESS_LIST_INDICATOR_COLUMNS = "business_id, dataset, retrieved_count, negative_count, flagged_count";

const businessListExtraRowSchema = z.object({
  id: z.uuid(),
  street: z.string().nullable(),
  source: z.string(),
  legal_entities: z.object({ abn: z.string() }).nullable(),
});
const businessListContactSchema = z.object({ business_id: z.uuid(), kind: z.enum(["email", "phone"]), value: z.string() });
const businessListIndicatorSchema = z.object({
  business_id: z.uuid(),
  dataset: z.enum(["complete", "sample", "none"]),
  retrieved_count: numeric,
  negative_count: numeric,
  flagged_count: numeric,
});

export interface BusinessListExtra {
  street: string | null;
  /** How the record was created: discovery, manual or import. */
  source: string | null;
  abn: string | null;
  /** Active email addresses; null when the person may not read contacts. */
  emails: string[] | null;
  /** Active phone contacts other than the business's main number; null without contacts access. */
  phones: string[] | null;
  /** Reviews retrieved for the business; null when none were, undefined without review access. */
  reviews?: { dataset: "complete" | "sample" | "none"; retrieved: number; negative?: number; flagged?: number } | null;
}

/**
 * The rest of a businesses page: street, ABN, contacts and retrieved reviews,
 * for the ids `list_businesses` returned. Each read runs under the person's own
 * row-level security, so contacts and reviews come back only with that access.
 */
export async function fetchBusinessListExtras(
  client: SupabaseClient,
  orgId: string,
  rows: { id: string; phone_e164: string | null }[],
  access: { contacts: boolean; reviews: boolean },
): Promise<Map<string, BusinessListExtra>> {
  const ids = rows.map((r) => r.id);
  const extras = new Map<string, BusinessListExtra>();
  if (ids.length === 0) return extras;

  const [base, contacts, indicators] = await Promise.all([
    client.from("businesses").select(BUSINESS_LIST_EXTRA_COLUMNS).eq("organisation_id", orgId).in("id", ids),
    access.contacts
      ? client
          .from("business_contacts")
          .select(BUSINESS_LIST_CONTACT_COLUMNS)
          .eq("organisation_id", orgId)
          .eq("status", "active")
          .in("business_id", ids)
          .order("created_at", { ascending: true })
          .limit(1000)
      : null,
    access.reviews
      ? client.from("business_review_indicators").select(BUSINESS_LIST_INDICATOR_COLUMNS).eq("organisation_id", orgId).in("business_id", ids)
      : null,
  ]);

  const mainPhone = new Map(rows.map((r) => [r.id, r.phone_e164]));
  for (const row of z.array(businessListExtraRowSchema).parse(check("businesses", base))) {
    extras.set(row.id, {
      street: row.street,
      source: row.source,
      abn: row.legal_entities?.abn ?? null,
      emails: access.contacts ? [] : null,
      phones: access.contacts ? [] : null,
      reviews: access.reviews ? null : undefined,
    });
  }
  if (contacts) {
    for (const c of z.array(businessListContactSchema).parse(check("business_contacts", contacts))) {
      const extra = extras.get(c.business_id);
      if (!extra) continue;
      if (c.kind === "email") extra.emails?.push(c.value);
      else if (c.value !== mainPhone.get(c.business_id)) extra.phones?.push(c.value);
    }
  }
  if (indicators) {
    for (const i of z.array(businessListIndicatorSchema).parse(check("business_review_indicators", indicators))) {
      const extra = extras.get(i.business_id);
      if (extra) extra.reviews = { dataset: i.dataset, retrieved: i.retrieved_count, negative: i.negative_count, flagged: i.flagged_count };
    }
  }
  return extras;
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

/* -------------------------------------------------------------------------- */
/* Review intelligence (Phase 3)                                               */
/* -------------------------------------------------------------------------- */

const evidenceSpanRowSchema = z.object({ rule: z.string(), label: z.string(), start: z.number().int(), end: z.number().int() });

/** private.assessment_json(): an assessor result plus its human verification. */
export const assessmentSchema = z.object({
  id: z.uuid(),
  classification: z.string(),
  secondary_classifications: z.array(z.string()),
  sentiment: z.string(),
  complaint_category: z.string(),
  potential_violation: z.boolean(),
  eligibility: z.string(),
  evidence_availability: z.string(),
  evidence: z.array(evidenceSpanRowSchema),
  confidence: z.string(),
  required_verification: z.string(),
  review_age_days: z.number().int(),
  reasons: z.array(z.string()),
  assessor_key: z.string(),
  assessor_version: z.string(),
  assessed_at: z.string(),
  verification_status: z.string(),
  verified_classification: z.string().nullable(),
  verified_eligibility: z.string().nullable(),
  verified_by: z.uuid().nullable(),
  verified_at: z.string().nullable(),
  verification_note: z.string().nullable(),
  effective_classification: z.string(),
  effective_eligibility: z.string(),
});
export type Assessment = z.infer<typeof assessmentSchema>;

export const reviewIndicatorsSchema = z
  .object({
    business_id: z.uuid(),
    reported_rating: nullableNumeric,
    reported_review_count: z.number().int().nullable(),
    reported_provider_key: z.string().nullable(),
    retrieved_count: z.number().int(),
    dataset: z.enum(["complete", "sample", "none"]),
    star_1: z.number().int(),
    star_2: z.number().int(),
    star_3: z.number().int(),
    star_4: z.number().int(),
    star_5: z.number().int(),
    negative_count: z.number().int(),
    negative_share: nullableNumeric,
    recent_negative_count: z.number().int(),
    latest_review_at: z.string().nullable(),
    median_review_age_days: z.number().int().nullable(),
    assessed_count: z.number().int(),
    flagged_count: z.number().int(),
    confirmed_count: z.number().int(),
    needs_review_count: z.number().int(),
    last_retrieved_at: z.string().nullable(),
    last_assessed_at: z.string().nullable(),
    is_synthetic: z.boolean(),
    computed_at: z.string(),
  })
  .loose();
export type ReviewIndicators = z.infer<typeof reviewIndicatorsSchema>;

export const REVIEW_INDICATOR_COLUMNS =
  "business_id, reported_rating, reported_review_count, reported_provider_key, retrieved_count, dataset, star_1, star_2, star_3, star_4, star_5, negative_count, negative_share, recent_negative_count, latest_review_at, median_review_age_days, assessed_count, flagged_count, confirmed_count, needs_review_count, last_retrieved_at, last_assessed_at, is_synthetic, computed_at";

/** One business's review indicators (star counts, listed rating), or null before any retrieval. */
export async function fetchReviewIndicators(client: SupabaseClient, businessId: string): Promise<ReviewIndicators | null> {
  const data = check(
    "business_review_indicators",
    await client.from("business_review_indicators").select(REVIEW_INDICATOR_COLUMNS).eq("business_id", businessId).maybeSingle(),
  );
  return data ? reviewIndicatorsSchema.parse(data) : null;
}

/** Reviews a popover or panel lists at most; the newest first. */
export const BUSINESS_REVIEWS_LIMIT = 1000;

export const businessReviewSchema = z.object({
  id: z.uuid(),
  provider_key: z.string(),
  rating: z.number().int().min(1).max(5),
  review_text: z.string().nullable(),
  author_label: z.string().nullable(),
  published_at: z.string(),
  /** The latest retrieval's observation; "not_returned" never means removed. */
  last_observation: z.enum(["returned", "not_returned"]),
  is_synthetic: z.boolean(),
  /** The current assessment, if any; the person's decision wins over the assessor's. */
  assessment: z
    .object({
      classification: z.string(),
      eligibility: z.string(),
      verified_classification: z.string().nullable(),
      verified_eligibility: z.string().nullable(),
      verification_status: z.string(),
    })
    .nullable(),
});
export type BusinessReview = z.infer<typeof businessReviewSchema>;

/**
 * A business's stored reviews that are still within their retention period,
 * newest first, with the current assessment. Row-level security limits them
 * to people with reviews.read in the business's company.
 */
export async function fetchBusinessReviews(
  client: SupabaseClient,
  businessId: string,
  limit = BUSINESS_REVIEWS_LIMIT,
): Promise<BusinessReview[]> {
  const data = check(
    "review_cache",
    await client
      .from("review_cache")
      .select(
        "id, provider_key, rating, review_text, author_label, published_at, last_observation, is_synthetic, assessment:review_assessments!review_cache_current_assessment_fk(classification, eligibility, verified_classification, verified_eligibility, verification_status)",
      )
      .eq("business_id", businessId)
      .gt("retain_until", new Date().toISOString())
      .order("published_at", { ascending: false })
      .order("id", { ascending: true })
      .limit(limit),
  );
  return z.array(businessReviewSchema).parse(data ?? []);
}

export const retrievalRowSchema = z.object({
  id: z.uuid(),
  provider_key: z.string(),
  status: z.string(),
  trigger: z.string(),
  pages_fetched: z.number().int(),
  max_pages: z.number().int(),
  reviews_returned: z.number().int(),
  reviews_new: z.number().int(),
  reviews_changed: z.number().int(),
  reported_review_count: z.number().int().nullable(),
  completeness: z.string().nullable(),
  waiting_reason: z.string().nullable(),
  error: z.string().nullable(),
  cost_micros: numeric,
  is_synthetic: z.boolean(),
  created_at: z.string(),
  finished_at: z.string().nullable(),
});
export type RetrievalRow = z.infer<typeof retrievalRowSchema>;

export const businessReviewIntelligenceSchema = z.object({
  indicators: reviewIndicatorsSchema.nullable(),
  retrievals: z.array(retrievalRowSchema),
  reviews: z.array(
    z.object({
      id: z.uuid(),
      provider_key: z.string(),
      rating: z.number().int(),
      text: z.string().nullable(),
      author_label: z.string().nullable(),
      published_at: z.string(),
      last_observation: z.enum(["returned", "not_returned"]),
      last_observed_at: z.string(),
      content_changed_at: z.string().nullable(),
      retain_until: z.string(),
      is_synthetic: z.boolean(),
      assessment: assessmentSchema.nullable(),
    }),
  ),
});
export type BusinessReviewIntelligence = z.infer<typeof businessReviewIntelligenceSchema>;

export async function fetchBusinessReviewIntelligence(client: SupabaseClient, businessId: string): Promise<BusinessReviewIntelligence> {
  const data = check(
    "get_business_review_intelligence",
    await client.rpc("get_business_review_intelligence", { p_business_id: businessId }),
  );
  return businessReviewIntelligenceSchema.parse(data);
}

export const assessmentListRowSchema = assessmentSchema.extend({
  review_id: z.uuid(),
  rating: z.number().int(),
  text: z.string().nullable(),
  published_at: z.string(),
  author_label: z.string().nullable(),
  provider_key: z.string(),
  is_synthetic: z.boolean(),
  business: businessSummarySchema,
});
export type AssessmentListRow = z.infer<typeof assessmentListRowSchema>;

export const assessmentCursorSchema = z.object({ assessed_at: z.string(), id: z.uuid() });
export type AssessmentCursor = z.infer<typeof assessmentCursorSchema>;
export const assessmentListSchema = z.object({
  rows: z.array(assessmentListRowSchema),
  next_cursor: assessmentCursorSchema.nullable(),
  ...listTotal,
});

export function encodeAssessmentCursor(cursor: AssessmentCursor): string {
  return `${cursor.assessed_at}|${cursor.id}`;
}

export function decodeAssessmentCursor(value: string | undefined): AssessmentCursor | undefined {
  if (!value) return undefined;
  const at = value.lastIndexOf("|");
  const parsed = assessmentCursorSchema.safeParse({ assessed_at: value.slice(0, at), id: value.slice(at + 1) });
  return at > 0 && parsed.success && !Number.isNaN(Date.parse(parsed.data.assessed_at)) ? parsed.data : undefined;
}

export const ASSESSMENT_PAGE_SIZE = 50;
export interface AssessmentFilters {
  queue?: "all" | "verification";
  classification?: string;
  eligibility?: string;
  verification?: "all" | "unverified" | "confirmed" | "corrected";
  synthetic?: "all" | "synthetic" | "real";
  business_id?: string;
  dir?: SortDir;
  cursor?: AssessmentCursor;
}

export async function fetchAssessments(
  client: SupabaseClient,
  orgId: string,
  filters: AssessmentFilters,
  limit = ASSESSMENT_PAGE_SIZE,
): Promise<z.infer<typeof assessmentListSchema>> {
  const data = check(
    "list_review_assessments",
    await client.rpc("list_review_assessments", { p_organisation_id: orgId, p_filters: filters, p_limit: limit }),
  );
  return assessmentListSchema.parse(data);
}

export const RETRIEVAL_COLUMNS =
  "id, business_id, provider_key, status, trigger, pages_fetched, max_pages, reviews_returned, reviews_new, reviews_changed, reported_review_count, completeness, waiting_reason, error, cost_micros, is_synthetic, created_at, finished_at";
export const retrievalListRowSchema = retrievalRowSchema.extend({
  business_id: z.uuid(),
  business: z.object({ display_name: z.string() }).nullable(),
});
export type RetrievalListRow = z.infer<typeof retrievalListRowSchema>;

export async function fetchRecentRetrievals(client: SupabaseClient, orgId: string, limit = 50): Promise<RetrievalListRow[]> {
  const data = check(
    "review_retrievals",
    await client
      .from("review_retrievals")
      .select(`${RETRIEVAL_COLUMNS}, business:businesses(display_name)`)
      .eq("organisation_id", orgId)
      .order("created_at", { ascending: false })
      .limit(limit),
  );
  return z.array(retrievalListRowSchema).parse(data);
}

/* -------------------------------------------------------------------------- */
/* Opportunities, leads, scoring models, probability estimates (Phase 3)       */
/* -------------------------------------------------------------------------- */

export const opportunityListRowSchema = z.object({
  id: z.uuid(),
  status: z.enum(["identified", "assessed", "qualified", "disqualified"]),
  compliance_status: z.enum(["eligible", "needs_review", "ineligible"]),
  compliance_reasons: z.array(z.string()),
  score: z.number().int().nullable(),
  expected_value_micros: z.number().int().nullable(),
  expected_revenue_micros: z.number().int().nullable(),
  expected_cases: nullableNumeric,
  score_flags: z.array(z.string()),
  scored_at: z.string().nullable(),
  owner_id: z.uuid().nullable(),
  next_action: z.string().nullable(),
  next_action_due_at: z.string().nullable(),
  qualified_at: z.string().nullable(),
  disqualification_code: z.string().nullable(),
  is_synthetic: z.boolean(),
  created_at: z.string(),
  business: businessSummarySchema,
  industry_key: z.string().nullable(),
  state: z.string().nullable(),
  flagged_count: z.number().int(),
  confirmed_count: z.number().int(),
  dataset: z.string(),
});
export type OpportunityListRow = z.infer<typeof opportunityListRowSchema>;

export const opportunityCursorSchema = z.object({ k: numeric, id: z.uuid() });
export type OpportunityCursor = z.infer<typeof opportunityCursorSchema>;
export const opportunityListSchema = z.object({
  rows: z.array(opportunityListRowSchema),
  next_cursor: opportunityCursorSchema.nullable(),
});

export function encodeOpportunityCursor(cursor: OpportunityCursor): string {
  return `${cursor.k}|${cursor.id}`;
}

export function decodeOpportunityCursor(value: string | undefined): OpportunityCursor | undefined {
  if (!value) return undefined;
  const at = value.lastIndexOf("|");
  const k = value.slice(0, at);
  if (at <= 0 || !/^-?\d+(\.\d+)?$/.test(k)) return undefined;
  const parsed = opportunityCursorSchema.safeParse({ k, id: value.slice(at + 1) });
  return parsed.success ? parsed.data : undefined;
}

export const OPPORTUNITY_PAGE_SIZE = 50;
export interface OpportunityFilters {
  view?: "opportunities" | "leads";
  status?: "open" | "all" | "identified" | "assessed" | "qualified" | "disqualified";
  compliance?: "all" | "eligible" | "needs_review" | "ineligible";
  sort?: "score" | "value" | "recent" | "due";
  state?: string;
  industry_key?: string;
  owner?: string;
  synthetic?: "all" | "synthetic" | "real";
  cursor?: OpportunityCursor;
}

export async function fetchOpportunities(
  client: SupabaseClient,
  orgId: string,
  filters: OpportunityFilters,
): Promise<z.infer<typeof opportunityListSchema>> {
  const data = check(
    "list_opportunities",
    await client.rpc("list_opportunities", { p_organisation_id: orgId, p_filters: filters, p_limit: OPPORTUNITY_PAGE_SIZE }),
  );
  return opportunityListSchema.parse(data);
}

const stageEstimateUsedSchema = z.object({
  mean: z.number(),
  n: z.number(),
  low_evidence: z.boolean(),
  segment_type: z.string(),
});

export const opportunityScoreSchema = z.object({
  id: numeric,
  score: z.number().int(),
  components: z.record(z.string(), z.number()),
  probabilities: z.record(z.string(), z.union([stageEstimateUsedSchema, z.number()])),
  inputs: z.record(z.string(), z.unknown()),
  expected_cases: numeric,
  expected_revenue_micros: z.number().int(),
  expected_costs: z.record(z.string(), z.number()),
  expected_contribution_micros: z.number().int(),
  flags: z.array(z.string()),
  compliance_status: z.string(),
  model_version_id: z.uuid(),
  scorer_version: z.string(),
  scored_at: z.string(),
});
export type OpportunityScore = z.infer<typeof opportunityScoreSchema>;

export const opportunityDetailSchema = z.object({
  opportunity: z
    .object({
      id: z.uuid(),
      business_id: z.uuid(),
      status: z.enum(["identified", "assessed", "qualified", "disqualified"]),
      compliance_status: z.enum(["eligible", "needs_review", "ineligible"]),
      compliance_reasons: z.array(z.string()),
      compliance_checked_at: z.string(),
      score: z.number().int().nullable(),
      expected_value_micros: z.number().int().nullable(),
      expected_revenue_micros: z.number().int().nullable(),
      expected_cases: nullableNumeric,
      score_flags: z.array(z.string()),
      model_version_id: z.uuid().nullable(),
      scored_at: z.string().nullable(),
      owner_id: z.uuid().nullable(),
      next_action: z.string().nullable(),
      next_action_due_at: z.string().nullable(),
      qualified_by: z.uuid().nullable(),
      qualified_at: z.string().nullable(),
      qualification_note: z.string().nullable(),
      disqualification_code: z.string().nullable(),
      disqualification_reason: z.string().nullable(),
      disqualified_by: z.uuid().nullable(),
      disqualified_at: z.string().nullable(),
      is_synthetic: z.boolean(),
      created_at: z.string(),
    })
    .loose(),
  business: businessSummarySchema,
  indicators: reviewIndicatorsSchema.nullable(),
  model: z.object({ id: z.uuid(), version: z.number().int(), name: z.string(), status: z.string() }).nullable(),
  scores: z.array(opportunityScoreSchema),
  notes: z.array(z.object({ id: z.uuid(), author_id: z.uuid().nullable(), body: z.string(), created_at: z.string() })),
  cases: z.array(
    assessmentSchema.extend({
      review_id: z.uuid(),
      rating: z.number().int(),
      text: z.string().nullable(),
      published_at: z.string(),
      author_label: z.string().nullable(),
    }),
  ),
});
export type OpportunityDetail = z.infer<typeof opportunityDetailSchema>;

export async function fetchOpportunityDetail(client: SupabaseClient, id: string): Promise<OpportunityDetail> {
  const data = check("get_opportunity_detail", await client.rpc("get_opportunity_detail", { p_opportunity_id: id }));
  return opportunityDetailSchema.parse(data);
}

/** The opportunity for a business, if scoring has identified one (RLS: opportunities.read). */
export async function fetchOpportunityIdForBusiness(client: SupabaseClient, businessId: string): Promise<string | null> {
  const data = check(
    "opportunities",
    await client.from("opportunities").select("id").eq("business_id", businessId).maybeSingle(),
  );
  return z.object({ id: z.uuid() }).nullable().parse(data)?.id ?? null;
}

export const SCORING_MODEL_COLUMNS =
  "id, version, name, description, status, config, created_by, activated_by, activated_at, retired_at, created_at, updated_at";
export const scoringModelRowSchema = z.object({
  id: z.uuid(),
  version: z.number().int(),
  name: z.string(),
  description: z.string().nullable(),
  status: z.enum(["draft", "active", "retired"]),
  config: z.record(z.string(), z.unknown()),
  created_by: z.uuid().nullable(),
  activated_by: z.uuid().nullable(),
  activated_at: z.string().nullable(),
  retired_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type ScoringModelRow = z.infer<typeof scoringModelRowSchema>;

export async function fetchScoringModels(client: SupabaseClient, orgId: string): Promise<ScoringModelRow[]> {
  const data = check(
    "scoring_model_versions",
    await client
      .from("scoring_model_versions")
      .select(SCORING_MODEL_COLUMNS)
      .eq("organisation_id", orgId)
      .order("version", { ascending: false })
      .limit(100),
  );
  return z.array(scoringModelRowSchema).parse(data);
}

export const PROBABILITY_ESTIMATE_COLUMNS =
  "id, model_version_id, stage, segment_type, segment_key, prior_alpha, prior_beta, prior_source, successes, failures, pending, posterior_alpha, posterior_beta, posterior_mean, ci_low, ci_high, low_evidence, data_status, is_synthetic, computed_at";
export const probabilityEstimateRowSchema = z.object({
  id: numeric,
  model_version_id: z.uuid(),
  stage: z.string(),
  segment_type: z.enum(["organisation", "industry", "state"]),
  segment_key: z.string(),
  prior_alpha: numeric,
  prior_beta: numeric,
  prior_source: z.enum(["configured", "shrinkage"]),
  successes: z.number().int(),
  failures: z.number().int(),
  pending: z.number().int(),
  posterior_alpha: numeric,
  posterior_beta: numeric,
  posterior_mean: numeric,
  ci_low: numeric,
  ci_high: numeric,
  low_evidence: z.boolean(),
  data_status: z.enum(["observed", "no_data_source"]),
  is_synthetic: z.boolean(),
  computed_at: z.string(),
});
export type ProbabilityEstimateRow = z.infer<typeof probabilityEstimateRowSchema>;

export async function fetchProbabilityEstimates(
  client: SupabaseClient,
  orgId: string,
  modelVersionId: string,
): Promise<ProbabilityEstimateRow[]> {
  const data = check(
    "probability_estimates",
    await client
      .from("probability_estimates")
      .select(PROBABILITY_ESTIMATE_COLUMNS)
      .eq("organisation_id", orgId)
      .eq("model_version_id", modelVersionId)
      .order("stage")
      .order("segment_type")
      .order("segment_key")
      .limit(2000),
  );
  return z.array(probabilityEstimateRowSchema).parse(data);
}

/* -------------------------------------------------------------------------- */
/* Contacts, consent and suppression (Phase 4)                                 */
/* -------------------------------------------------------------------------- */

export const eligibilitySchema = z.object({
  status: z.enum(["eligible", "needs_review", "ineligible", "suppressed"]),
  basis: z.string().nullable(),
  consent_id: z.uuid().nullable(),
  reasons: z.array(z.string()),
}).loose();
export type Eligibility = z.infer<typeof eligibilitySchema>;

export const consentRecordSchema = z.object({
  id: z.uuid(),
  basis: z.string(),
  evidence: z.record(z.string(), z.unknown()),
  recorded_by: z.uuid().nullable(),
  recorded_at: z.string(),
  verified_by: z.uuid().nullable(),
  verified_at: z.string().nullable(),
  verification_note: z.string().nullable(),
  withdrawn_at: z.string().nullable(),
  withdrawal_reason: z.string().nullable(),
});
export type ConsentRecord = z.infer<typeof consentRecordSchema>;

export const contactSchema = z.object({
  id: z.uuid(),
  business_id: z.uuid(),
  kind: z.enum(["email", "phone"]),
  value: z.string(),
  display_name: z.string().nullable(),
  role_title: z.string().nullable(),
  source: z.string(),
  source_detail: z.string().nullable(),
  provider_key: z.string().nullable(),
  permitted_uses: z.array(z.string()),
  is_harvested: z.boolean(),
  // Website lookups (20261215000300); defaults keep older databases readable.
  no_marketing_notice: z.boolean().default(false),
  last_fetched_at: z.string().nullable().default(null),
  status: z.string(),
  status_reason: z.string().nullable(),
  is_synthetic: z.boolean(),
  created_at: z.string(),
  eligibility: eligibilitySchema,
  consents: z.array(consentRecordSchema),
});
export type Contact = z.infer<typeof contactSchema>;

export async function fetchBusinessContacts(client: SupabaseClient, businessId: string): Promise<Contact[]> {
  const data = check("list_business_contacts", await client.rpc("list_business_contacts", { p_business_id: businessId }));
  return z.array(contactSchema).parse(data);
}

export const suppressionRowSchema = z.object({
  id: z.uuid(),
  kind: z.enum(["address", "domain"]),
  value: z.string(),
  reason: z.string(),
  contact_id: z.uuid().nullable(),
  note: z.string().nullable(),
  created_by: z.uuid().nullable(),
  created_at: z.string(),
  removed_at: z.string().nullable(),
  removed_by: z.uuid().nullable(),
  removal_reason: z.string().nullable(),
  is_synthetic: z.boolean(),
}).loose();
export type SuppressionRow = z.infer<typeof suppressionRowSchema>;

export async function fetchSuppressions(
  client: SupabaseClient,
  orgId: string,
  filters: { status?: "active" | "removed" | "all"; q?: string } = {},
): Promise<SuppressionRow[]> {
  const data = check(
    "list_suppression_entries",
    await client.rpc("list_suppression_entries", { p_organisation_id: orgId, p_filters: filters, p_limit: 200 }),
  );
  return z.array(suppressionRowSchema).parse(data);
}

export const outreachPolicySchema = z.object({
  allow_conspicuous_publication: z.boolean(),
  legal_review_reference: z.string().nullable(),
  changed_by: z.uuid().nullable(),
  changed_at: z.string().nullable(),
  // Website email lookups (20261215000300); off when the database predates them.
  allow_website_lookups: z.boolean().default(false),
  website_lookups_changed_by: z.uuid().nullable().default(null),
  website_lookups_changed_at: z.string().nullable().default(null),
  // Outreach phase 1 test inbox (20261216000700).
  test_inbox_address: z.string().nullable().default(null),
  test_inbox_live: z.boolean().default(false),
  test_inbox_changed_by: z.uuid().nullable().default(null),
  test_inbox_changed_at: z.string().nullable().default(null),
});
export type OutreachPolicy = z.infer<typeof outreachPolicySchema>;

export async function fetchOutreachPolicy(client: SupabaseClient, orgId: string): Promise<OutreachPolicy> {
  const data = check("get_outreach_policy", await client.rpc("get_outreach_policy", { p_organisation_id: orgId }));
  return outreachPolicySchema.parse(data);
}

export const EMAIL_LOOKUP_COLUMNS =
  "business_id, status, domain, pages_checked, emails_found, emails_added, no_marketing_notice, detail, is_simulated, requested_at, checked_at";
export const emailLookupSchema = z.object({
  business_id: z.uuid(),
  status: z.enum([
    "requested",
    "found",
    "none_found",
    "robots_blocked",
    "unreachable",
    "redirected_elsewhere",
    "not_own_site",
    "no_website",
    "lookups_off",
  ]),
  domain: z.string().nullable(),
  pages_checked: z.number().int(),
  emails_found: z.number().int(),
  emails_added: z.number().int(),
  no_marketing_notice: z.boolean(),
  detail: z.string().nullable(),
  is_simulated: z.boolean(),
  requested_at: z.string(),
  checked_at: z.string().nullable(),
});
export type EmailLookup = z.infer<typeof emailLookupSchema>;

/** The latest website email lookup for a business (RLS: contacts.read); null when none, or before the migration. */
export async function fetchEmailLookup(client: SupabaseClient, businessId: string): Promise<EmailLookup | null> {
  const result = await client.from("website_email_lookups").select(EMAIL_LOOKUP_COLUMNS).eq("business_id", businessId).maybeSingle();
  if (result.error && (result.error.code === "PGRST205" || result.error.code === "42P01")) return null;
  const data = check("website_email_lookups", result);
  return data ? emailLookupSchema.parse(data) : null;
}

/* -------------------------------------------------------------------------- */
/* Sending identities, templates, campaigns, queue (Phase 4)                   */
/* -------------------------------------------------------------------------- */

export const SENDING_IDENTITY_COLUMNS =
  "id, label, from_name, from_address, reply_domain, provider_key, company_name, company_abn, postal_address, daily_limit, per_minute_limit, cost_micros_per_email, spf_verified, dkim_verified, dmarc_verified, track_opens, track_clicks, status, status_reason, is_synthetic, created_at";
export const sendingIdentityRowSchema = z.object({
  id: z.uuid(),
  label: z.string(),
  from_name: z.string(),
  from_address: z.string(),
  reply_domain: z.string(),
  provider_key: z.string(),
  company_name: z.string(),
  company_abn: z.string().nullable(),
  postal_address: z.string(),
  daily_limit: z.number().int(),
  per_minute_limit: z.number().int(),
  cost_micros_per_email: numeric,
  spf_verified: z.boolean(),
  dkim_verified: z.boolean(),
  dmarc_verified: z.boolean(),
  track_opens: z.boolean(),
  track_clicks: z.boolean(),
  status: z.enum(["pending_verification", "approved", "suspended", "retired"]),
  status_reason: z.string().nullable(),
  is_synthetic: z.boolean(),
  created_at: z.string(),
});
export type SendingIdentityRow = z.infer<typeof sendingIdentityRowSchema>;

export async function fetchSendingIdentities(client: SupabaseClient, orgId: string): Promise<SendingIdentityRow[]> {
  const data = check(
    "sending_identities",
    await client.from("sending_identities").select(SENDING_IDENTITY_COLUMNS).eq("organisation_id", orgId).order("created_at"),
  );
  return z.array(sendingIdentityRowSchema).parse(data);
}

export const EMAIL_TEMPLATE_COLUMNS = "id, category, name, description, is_commercial, created_at, updated_at";
export const emailTemplateRowSchema = z.object({
  id: z.uuid(),
  category: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  is_commercial: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type EmailTemplateRow = z.infer<typeof emailTemplateRowSchema>;

export const TEMPLATE_VERSION_COLUMNS =
  "id, template_id, version, status, subject, text_body, html_body, variables, locked_claims, content_sha256, review_note, created_by, submitted_by, submitted_at, approved_by, approved_at, retired_at, created_at, updated_at";
export const templateVersionRowSchema = z.object({
  id: z.uuid(),
  template_id: z.uuid(),
  version: z.number().int(),
  status: z.enum(["draft", "in_review", "approved", "retired"]),
  subject: z.string(),
  text_body: z.string(),
  html_body: z.string().nullable(),
  variables: z.array(z.object({ name: z.string(), required: z.boolean() })),
  locked_claims: z.array(z.string()),
  content_sha256: z.string(),
  review_note: z.string().nullable(),
  created_by: z.uuid().nullable(),
  submitted_by: z.uuid().nullable(),
  submitted_at: z.string().nullable(),
  approved_by: z.uuid().nullable(),
  approved_at: z.string().nullable(),
  retired_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type TemplateVersionRow = z.infer<typeof templateVersionRowSchema>;

export async function fetchEmailTemplates(
  client: SupabaseClient,
  orgId: string,
): Promise<(EmailTemplateRow & { versions: Pick<TemplateVersionRow, "id" | "version" | "status">[] })[]> {
  const data = check(
    "email_templates",
    await client
      .from("email_templates")
      .select(`${EMAIL_TEMPLATE_COLUMNS}, versions:email_template_versions(id, version, status)`)
      .eq("organisation_id", orgId)
      .order("category")
      .order("name"),
  );
  return z
    .array(emailTemplateRowSchema.extend({ versions: z.array(templateVersionRowSchema.pick({ id: true, version: true, status: true })) }))
    .parse(data);
}

export async function fetchEmailTemplate(
  client: SupabaseClient,
  orgId: string,
  id: string,
): Promise<{ template: EmailTemplateRow; versions: TemplateVersionRow[] } | null> {
  const t = check(
    "email_templates",
    await client.from("email_templates").select(EMAIL_TEMPLATE_COLUMNS).eq("organisation_id", orgId).eq("id", id).maybeSingle(),
  );
  if (!t) return null;
  const v = check(
    "email_template_versions",
    await client.from("email_template_versions").select(TEMPLATE_VERSION_COLUMNS).eq("template_id", id).order("version", { ascending: false }),
  );
  return { template: emailTemplateRowSchema.parse(t), versions: z.array(templateVersionRowSchema).parse(v) };
}

/** Approved versions usable as campaign steps (initial outreach and follow-up). */
export async function fetchApprovedSequenceVersions(client: SupabaseClient, orgId: string) {
  const data = check(
    "email_template_versions",
    await client
      .from("email_template_versions")
      .select("id, version, subject, template:email_templates!inner(id, name, category)")
      .eq("organisation_id", orgId)
      .eq("status", "approved")
      .order("created_at", { ascending: false }),
  );
  return z
    .array(
      z.object({
        id: z.uuid(),
        version: z.number().int(),
        subject: z.string(),
        template: z.object({ id: z.uuid(), name: z.string(), category: z.string() }),
      }),
    )
    .parse(data)
    .filter((v) => v.template.category === "initial_outreach" || v.template.category === "follow_up");
}

export const EMAIL_CAMPAIGN_COLUMNS =
  "id, name, description, status, sending_identity_id, audience, daily_send_limit, max_recipients, budget_micros, send_window_start, send_window_end, send_days, skip_public_holidays, test_mode, approval_hash, submitted_by, submitted_at, approved_by, approved_at, activated_at, pause_reason, status_note, is_synthetic, created_by, created_at, updated_at";
export const emailCampaignRowSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z.string().nullable(),
  status: z.enum(["draft", "pending_approval", "approved", "active", "paused", "completed", "cancelled"]),
  sending_identity_id: z.uuid().nullable(),
  audience: z.object({
    states: z.array(z.string()).optional(),
    industry_keys: z.array(z.string()).optional(),
    min_score: z.number().nullable().optional(),
  }),
  daily_send_limit: z.number().int(),
  max_recipients: z.number().int(),
  budget_micros: numeric,
  send_window_start: z.number().int(),
  send_window_end: z.number().int(),
  send_days: z.array(z.number().int()),
  skip_public_holidays: z.boolean(),
  test_mode: z.boolean(),
  approval_hash: z.string().nullable(),
  submitted_by: z.uuid().nullable(),
  submitted_at: z.string().nullable(),
  approved_by: z.uuid().nullable(),
  approved_at: z.string().nullable(),
  activated_at: z.string().nullable(),
  pause_reason: z.string().nullable(),
  status_note: z.string().nullable(),
  is_synthetic: z.boolean(),
  created_by: z.uuid().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type EmailCampaignRow = z.infer<typeof emailCampaignRowSchema>;

export async function fetchEmailCampaigns(client: SupabaseClient, orgId: string): Promise<EmailCampaignRow[]> {
  const data = check(
    "email_campaigns",
    await client.from("email_campaigns").select(EMAIL_CAMPAIGN_COLUMNS).eq("organisation_id", orgId).order("created_at", { ascending: false }),
  );
  return z.array(emailCampaignRowSchema).parse(data);
}

export const sequenceStepRowSchema = z.object({
  id: z.uuid(),
  step_number: z.number().int(),
  template_version_id: z.uuid(),
  delay_days: z.number().int(),
  version: z.object({ version: z.number().int(), status: z.string(), subject: z.string(), template: z.object({ name: z.string() }) }),
});
export const enrolmentRowSchema = z.object({
  id: z.uuid(),
  business_id: z.uuid(),
  conversation_id: z.uuid(),
  status: z.string(),
  stop_reason: z.string().nullable(),
  current_step: z.number().int(),
  paused_until: z.string().nullable(),
  enrolled_at: z.string(),
  finished_at: z.string().nullable(),
  business: z.object({ display_name: z.string() }).nullable(),
});
export type EnrolmentRow = z.infer<typeof enrolmentRowSchema>;

export async function fetchEmailCampaign(client: SupabaseClient, orgId: string, id: string) {
  const c = check(
    "email_campaigns",
    await client.from("email_campaigns").select(EMAIL_CAMPAIGN_COLUMNS).eq("organisation_id", orgId).eq("id", id).maybeSingle(),
  );
  if (!c) return null;
  const [steps, enrolments] = await Promise.all([
    client
      .from("email_sequence_steps")
      .select("id, step_number, template_version_id, delay_days, version:email_template_versions!inner(version, status, subject, template:email_templates!inner(name))")
      .eq("campaign_id", id)
      .order("step_number"),
    client
      .from("campaign_enrolments")
      .select("id, business_id, conversation_id, status, stop_reason, current_step, paused_until, enrolled_at, finished_at, business:businesses(display_name)")
      .eq("campaign_id", id)
      .order("enrolled_at", { ascending: false })
      .limit(200),
  ]);
  return {
    campaign: emailCampaignRowSchema.parse(c),
    steps: z.array(sequenceStepRowSchema).parse(check("email_sequence_steps", steps)),
    enrolments: z.array(enrolmentRowSchema).parse(check("campaign_enrolments", enrolments)),
  };
}

export const audiencePreviewSchema = z.object({
  matching_leads: z.number().int(),
  with_eligible_contact: z.number().int(),
  already_in_a_sequence: z.number().int(),
});

export async function fetchAudiencePreview(client: SupabaseClient, campaignId: string) {
  const data = check("preview_campaign_audience", await client.rpc("preview_campaign_audience", { p_campaign_id: campaignId }));
  return audiencePreviewSchema.parse(data);
}

export const emailMessageRowSchema = z.object({
  id: z.uuid(),
  kind: z.enum(["campaign", "reply", "test"]),
  status: z.string(),
  campaign_id: z.uuid().nullable(),
  campaign_name: z.string().nullable(),
  step_number: z.number().int().nullable(),
  business_id: z.uuid().nullable(),
  business_name: z.string().nullable(),
  conversation_id: z.uuid().nullable(),
  to_address: z.string(),
  subject: z.string().nullable(),
  send_after: z.string(),
  waiting_reason: z.string().nullable(),
  block_reason: z.string().nullable(),
  block_detail: z.string().nullable(),
  sent_at: z.string().nullable(),
  delivered_at: z.string().nullable(),
  bounce_type: z.string().nullable(),
  complained_at: z.string().nullable(),
  cancelled_reason: z.string().nullable(),
  cost_micros: numeric,
  is_synthetic: z.boolean(),
  created_at: z.string(),
  // Outreach phase 1 (20261216000700).
  is_test: z.boolean().default(false),
  test_inbox_address: z.string().nullable().default(null),
  open_count: numeric.default(0),
  first_opened_at: z.string().nullable().default(null),
  click_count: numeric.default(0),
  first_clicked_at: z.string().nullable().default(null),
});
export type EmailMessageRow = z.infer<typeof emailMessageRowSchema>;
export const timeCursorSchema = z.object({ created_at: z.string(), id: z.uuid() });
export type TimeCursor = z.infer<typeof timeCursorSchema>;

export function encodeTimeCursor(c: { at: string; id: string }): string {
  return `${c.at}|${c.id}`;
}
export function decodeTimeCursor(value: string | undefined): { at: string; id: string } | undefined {
  if (!value) return undefined;
  const i = value.lastIndexOf("|");
  const at = value.slice(0, i);
  const id = value.slice(i + 1);
  return i > 0 && z.uuid().safeParse(id).success && !Number.isNaN(Date.parse(at)) ? { at, id } : undefined;
}

export async function fetchEmailMessages(
  client: SupabaseClient,
  orgId: string,
  filters: { status?: string; campaign_id?: string; dir?: SortDir; cursor?: { at: string; id: string } },
) {
  const data = check(
    "list_email_messages",
    await client.rpc("list_email_messages", {
      p_organisation_id: orgId,
      p_filters: {
        status: filters.status,
        campaign_id: filters.campaign_id,
        dir: filters.dir,
        cursor: filters.cursor ? { created_at: filters.cursor.at, id: filters.cursor.id } : undefined,
      },
      p_limit: 50,
    }),
  );
  return z.object({ rows: z.array(emailMessageRowSchema), next_cursor: timeCursorSchema.nullable(), ...listTotal }).parse(data);
}

/* -------------------------------------------------------------------------- */
/* Email preview (EMAIL_ENGINE.md §2.5): read by Server Actions on demand.    */
/* -------------------------------------------------------------------------- */

const previewValues = z.record(z.string(), z.string().nullable());

const previewIdentitySchema = z.object({
  id: z.uuid(),
  label: z.string(),
  status: z.string(),
  provider_key: z.string(),
  from_name: z.string(),
  from_address: z.string(),
  reply_domain: z.string(),
  company_name: z.string(),
  company_abn: z.string().nullable(),
  postal_address: z.string(),
  is_synthetic: z.boolean(),
});

/** get_email_preview_context: a business's template values, the contact a campaign would email, and the identity. */
export const emailPreviewContextSchema = z.object({
  business: z.object({
    id: z.uuid(),
    name: z.string(),
    location: z.string().nullable(),
    status: z.string(),
    is_synthetic: z.boolean(),
  }),
  contact: z
    .object({
      id: z.uuid(),
      address: z.string(),
      name: z.string().nullable(),
      status: z.string(),
      reasons: z.array(z.string()).catch([]),
    })
    .nullable(),
  identity: previewIdentitySchema.nullable(),
  variables: previewValues,
});
export type EmailPreviewContext = z.infer<typeof emailPreviewContextSchema>;

/** get_email_message_preview: what the pre-send gate would hand to the composer for one message. */
export const emailMessagePreviewSchema = z.object({
  message: z.object({
    id: z.uuid(),
    kind: z.enum(["campaign", "reply", "test"]),
    status: z.string(),
    to_address: z.string(),
    to_name: z.string().nullable(),
    staff_body: z.string().nullable(),
    conversation_subject: z.string().nullable(),
    is_synthetic: z.boolean(),
    sent_at: z.string().nullable(),
  }),
  identity: previewIdentitySchema,
  has_reply_address: z.boolean(),
  template: z
    .object({
      version_id: z.uuid(),
      version: z.number().int(),
      template_id: z.uuid(),
      template_name: z.string(),
      status: z.string(),
      subject: z.string(),
      text_body: z.string(),
      html_body: z.string().nullable(),
      variables: z.array(z.object({ name: z.string(), required: z.boolean() })),
      is_commercial: z.boolean(),
    })
    .nullable(),
  variables: previewValues.nullable(),
  is_commercial: z.boolean().nullable(),
});
export type EmailMessagePreview = z.infer<typeof emailMessagePreviewSchema>;

/** Businesses offered by the preview's business picker. */
export const previewBusinessOptionSchema = z.object({
  id: z.uuid(),
  display_name: z.string(),
  suburb: z.string().nullable(),
  state: z.string().nullable(),
  is_synthetic: z.boolean(),
});
export type PreviewBusinessOption = z.infer<typeof previewBusinessOptionSchema>;

const deliveryCounts = {
  sent: numeric,
  delivered: numeric,
  bounced_hard: numeric,
  complained: numeric,
  // Only from identities with open or click tracking on.
  opened: numeric.default(0),
  clicked: numeric.default(0),
  is_synthetic: z.boolean(),
};
export const deliveryStatsSchema = z.object({
  days: z.number().int(),
  by_identity: z.array(
    z.object({
      identity_id: z.uuid(),
      label: z.string(),
      status: z.string(),
      bounced_soft: numeric,
      track_opens: z.boolean().default(false),
      track_clicks: z.boolean().default(false),
      ...deliveryCounts,
    }),
  ),
  by_campaign: z.array(
    z.object({
      campaign_id: z.uuid(),
      name: z.string(),
      status: z.string(),
      enrolled: numeric,
      active: numeric,
      blocked: numeric,
      replied: numeric,
      unsubscribed: numeric,
      spent_micros: numeric,
      budget_micros: numeric,
      test_mode: z.boolean().default(false),
      ...deliveryCounts,
    }),
  ),
});
export type DeliveryStats = z.infer<typeof deliveryStatsSchema>;

export async function fetchDeliveryStats(client: SupabaseClient, orgId: string, days = 30): Promise<DeliveryStats> {
  const data = check("get_email_delivery_stats", await client.rpc("get_email_delivery_stats", { p_organisation_id: orgId, p_days: days }));
  return deliveryStatsSchema.parse(data);
}

/** Public holidays that sending windows skip: seeded national and state days plus the organisation's own. */
export const PUBLIC_HOLIDAY_COLUMNS = "id, organisation_id, holiday_date, state, name";
export const publicHolidayRowSchema = z.object({
  id: z.uuid(),
  organisation_id: z.uuid().nullable(),
  holiday_date: z.string(),
  state: z.string().nullable(),
  name: z.string(),
});
export type PublicHolidayRow = z.infer<typeof publicHolidayRowSchema>;

export async function fetchPublicHolidays(client: SupabaseClient, orgId: string, fromDate: string): Promise<PublicHolidayRow[]> {
  const org = z.uuid().parse(orgId);
  const data = check(
    "public_holidays",
    await client
      .from("public_holidays")
      .select(PUBLIC_HOLIDAY_COLUMNS)
      .or(`organisation_id.is.null,organisation_id.eq.${org}`)
      .gte("holiday_date", fromDate)
      .order("holiday_date")
      .order("state", { nullsFirst: true })
      .limit(200),
  );
  return z.array(publicHolidayRowSchema).parse(data);
}

/* -------------------------------------------------------------------------- */
/* Deliverability: warm-up, pacing, reputation, DNS                           */
/* -------------------------------------------------------------------------- */

const reputationSchema = z.object({
  sent: z.number().int(),
  delivered: z.number().int(),
  hard_bounced: z.number().int(),
  soft_bounced: z.number().int(),
  complained: z.number().int(),
});
export type IdentityReputation = z.infer<typeof reputationSchema>;

export const dnsCheckResultSchema = z.object({
  key: z.enum(["spf", "dkim", "dmarc", "mx", "return_path"]),
  status: z.enum(["pass", "warn", "fail"]),
  host: z.string(),
  expected: z.string(),
  found: z.array(z.string()),
  detail: z.string(),
});

export const deliverabilityIdentitySchema = z.object({
  id: z.uuid(),
  label: z.string(),
  provider_key: z.string(),
  status: z.enum(["pending_verification", "approved", "suspended", "retired"]),
  status_reason: z.string().nullable(),
  is_synthetic: z.boolean(),
  from_address: z.string(),
  from_domain: z.string(),
  reply_domain: z.string(),
  daily_limit: z.number().int(),
  per_minute_limit: z.number().int(),
  min_gap_seconds: z.number().int(),
  per_domain_hourly_limit: z.number().int(),
  warmup_enabled: z.boolean(),
  warmup_started_on: z.string().nullable(),
  warmup_day: z.number().int().nullable(),
  today_cap: z.number().int(),
  sent_today: z.number().int(),
  queued: z.number().int(),
  last_sent_at: z.string().nullable(),
  week: reputationSchema,
  month: reputationSchema,
  spf_verified: z.boolean(),
  dkim_verified: z.boolean(),
  dmarc_verified: z.boolean(),
  mx_verified: z.boolean(),
  return_path_verified: z.boolean(),
  spf_include: z.string(),
  dkim_records: z.array(z.string()),
  return_path_host: z.string(),
  inbound_mx_host: z.string(),
  dns_checked_at: z.string().nullable(),
  // Stored by the DNS job; an unreadable value shows as "not checked".
  dns_results: z.array(dnsCheckResultSchema).nullable().catch(null),
});
export type DeliverabilityIdentity = z.infer<typeof deliverabilityIdentitySchema>;

export const deliverabilitySchema = z.object({
  today: z.string(),
  thresholds: z.object({ bounce_suspend_bp: z.number().int(), complaint_suspend_bp: z.number().int(), min_sample: z.number().int() }),
  identities: z.array(deliverabilityIdentitySchema),
  suppressions_30d: z.record(z.string(), z.number().int()),
});
export type Deliverability = z.infer<typeof deliverabilitySchema>;

export async function fetchDeliverability(client: SupabaseClient, orgId: string): Promise<Deliverability> {
  const data = check("get_deliverability", await client.rpc("get_deliverability", { p_organisation_id: orgId }));
  return deliverabilitySchema.parse(data);
}

/* -------------------------------------------------------------------------- */
/* Unified inbox (Phase 4)                                                     */
/* -------------------------------------------------------------------------- */

export const INBOX_VIEWS = ["all", "unread", "needs_attention", "awaiting_us", "awaiting_customer", "taken_over", "closed"] as const;
export type InboxView = (typeof INBOX_VIEWS)[number];

export const conversationListRowSchema = z.object({
  id: z.uuid(),
  status: z.enum(["open", "needs_attention", "closed"]),
  subject: z.string().nullable(),
  contact_address: z.string(),
  unread_count: z.number().int(),
  awaiting: z.string().nullable(),
  automation_paused: z.boolean(),
  last_category: z.string().nullable(),
  last_message_at: z.string().nullable(),
  last_inbound_at: z.string().nullable(),
  is_synthetic: z.boolean(),
  business: businessSummarySchema,
});
export type ConversationListRow = z.infer<typeof conversationListRowSchema>;

export async function fetchConversations(
  client: SupabaseClient,
  orgId: string,
  filters: { view?: InboxView; q?: string; dir?: SortDir; cursor?: { at: string; id: string } },
) {
  const data = check(
    "list_conversations",
    await client.rpc("list_conversations", { p_organisation_id: orgId, p_filters: filters, p_limit: 50 }),
  );
  return z
    .object({
      rows: z.array(conversationListRowSchema),
      next_cursor: z.object({ at: z.string(), id: z.uuid() }).nullable(),
      ...listTotal,
    })
    .parse(data);
}

export const timelineItemSchema = z.discriminatedUnion("direction", [
  z.object({
    direction: z.literal("outbound"),
    id: z.uuid(),
    kind: z.string(),
    status: z.string(),
    subject: z.string().nullable(),
    text: z.string().nullable(),
    at: z.string(),
    to_address: z.string(),
    step_number: z.number().int().nullable(),
    block_reason: z.string().nullable(),
    waiting_reason: z.string().nullable(),
    send_after: z.string(),
    created_by: z.uuid().nullable(),
  }),
  z.object({
    direction: z.literal("inbound"),
    id: z.uuid(),
    subject: z.string().nullable(),
    text: z.string().nullable(),
    at: z.string(),
    from_address: z.string(),
    from_name: z.string().nullable(),
    category: z.string().nullable(),
    reasons: z.array(z.string()).nullable(),
    attachments: z.array(z.object({ filename: z.string().nullable(), content_type: z.string().nullable(), size: z.number().nullable() })),
    auto_submitted: z.boolean(),
  }),
]);
export type TimelineItem = z.infer<typeof timelineItemSchema>;

export const conversationDetailSchema = z.object({
  conversation: z
    .object({
      id: z.uuid(),
      business_id: z.uuid(),
      contact_id: z.uuid().nullable(),
      contact_address: z.string(),
      subject: z.string().nullable(),
      status: z.enum(["open", "needs_attention", "closed"]),
      automation_paused: z.boolean(),
      paused_by: z.uuid().nullable(),
      paused_at: z.string().nullable(),
      pause_reason: z.string().nullable(),
      awaiting: z.string().nullable(),
      unread_count: z.number().int(),
      last_category: z.string().nullable(),
      is_synthetic: z.boolean(),
    })
    .loose(),
  business: businessSummarySchema,
  contact: contactSchema.nullable(),
  opportunity: z
    .object({
      id: z.uuid(),
      status: z.string(),
      compliance_status: z.string(),
      score: z.number().int().nullable(),
      expected_value_micros: z.number().int().nullable(),
      owner_id: z.uuid().nullable(),
      next_action: z.string().nullable(),
    })
    .nullable(),
  indicators: z
    .object({
      confirmed_count: z.number().int(),
      flagged_count: z.number().int(),
      dataset: z.string(),
      retrieved_count: z.number().int(),
      reported_rating: nullableNumeric,
    })
    .nullable(),
  enrolments: z.array(
    z.object({
      id: z.uuid(),
      campaign_id: z.uuid(),
      campaign_name: z.string(),
      status: z.string(),
      stop_reason: z.string().nullable(),
      current_step: z.number().int(),
      paused_until: z.string().nullable(),
      enrolled_at: z.string(),
      finished_at: z.string().nullable(),
    }),
  ),
  timeline: z.array(timelineItemSchema),
});
export type ConversationDetail = z.infer<typeof conversationDetailSchema>;

export async function fetchConversation(client: SupabaseClient, id: string): Promise<ConversationDetail> {
  const data = check("get_conversation", await client.rpc("get_conversation", { p_conversation_id: id }));
  return conversationDetailSchema.parse(data);
}

export const unmatchedInboundSchema = z.object({
  id: z.uuid(),
  from_address: z.string(),
  from_name: z.string().nullable(),
  subject: z.string().nullable(),
  text: z.string().nullable(),
  match_status: z.string(),
  category: z.string().nullable(),
  received_at: z.string(),
  is_synthetic: z.boolean(),
});

export async function fetchUnmatchedInbound(client: SupabaseClient, orgId: string) {
  const data = check("list_unmatched_inbound", await client.rpc("list_unmatched_inbound", { p_organisation_id: orgId, p_limit: 50 }));
  return z.array(unmatchedInboundSchema).parse(data);
}

// -----------------------------------------------------------------------------
// Phase 5: pricing, terms, AI settings, negotiations, quotations, agreements, clients
// -----------------------------------------------------------------------------
const cents = z.coerce.number().int();
const nullableCents = z.coerce.number().int().nullable();

export const PRICING_VERSION_COLUMNS =
  "id, version, name, status, standard_unit_price_cents, minimum_unit_price_cents, max_auto_discount_bps, min_contribution_margin_bps, minimum_order_cents, quote_validity_days, payment_terms_days, industry_overrides, volume_tiers, packages, gst_registered, gst_rate_bps, notes, created_by, activated_by, activated_at, created_at, updated_at";

export const pricingVersionRowSchema = z.object({
  id: z.uuid(),
  version: z.number().int(),
  name: z.string(),
  status: z.enum(["draft", "active", "retired"]),
  standard_unit_price_cents: cents,
  minimum_unit_price_cents: cents,
  max_auto_discount_bps: z.number().int(),
  min_contribution_margin_bps: z.number().int(),
  minimum_order_cents: cents,
  quote_validity_days: z.number().int(),
  payment_terms_days: z.number().int(),
  industry_overrides: z.record(z.string(), cents),
  volume_tiers: z.array(z.object({ min_qty: z.number().int(), discount_bps: z.number().int() })),
  packages: z.array(z.object({ key: z.string(), name: z.string(), qty: z.number().int(), price_cents: cents })),
  gst_registered: z.boolean(),
  gst_rate_bps: z.number().int(),
  notes: z.string().nullable(),
  created_by: z.uuid().nullable(),
  activated_by: z.uuid().nullable(),
  activated_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type PricingVersionRow = z.infer<typeof pricingVersionRowSchema>;

export async function fetchPricingVersions(client: SupabaseClient, orgId: string): Promise<PricingVersionRow[]> {
  const data = check(
    "pricing_versions",
    await client.from("pricing_versions").select(PRICING_VERSION_COLUMNS).eq("organisation_id", orgId).order("version", { ascending: false }),
  );
  return z.array(pricingVersionRowSchema).parse(data);
}

export const TERMS_VERSION_COLUMNS =
  "id, version, title, body, status, legal_review_reference, content_sha256, created_by, approved_by, approved_at, created_at";

export const termsVersionRowSchema = z.object({
  id: z.uuid(),
  version: z.number().int(),
  title: z.string(),
  body: z.string(),
  status: z.enum(["draft", "approved", "retired"]),
  legal_review_reference: z.string().nullable(),
  content_sha256: z.string(),
  created_by: z.uuid().nullable(),
  approved_by: z.uuid().nullable(),
  approved_at: z.string().nullable(),
  created_at: z.string(),
});
export type TermsVersionRow = z.infer<typeof termsVersionRowSchema>;

export async function fetchTermsVersions(client: SupabaseClient, orgId: string): Promise<TermsVersionRow[]> {
  const data = check(
    "terms_versions",
    await client.from("terms_versions").select(TERMS_VERSION_COLUMNS).eq("organisation_id", orgId).order("version", { ascending: false }),
  );
  return z.array(termsVersionRowSchema).parse(data);
}

export const AI_SETTINGS_COLUMNS = "organisation_id, autonomy_mode, unattended_intents, confidence_threshold, model, effort, changed_by, changed_at";
export const aiSettingsRowSchema = z.object({
  organisation_id: z.uuid(),
  autonomy_mode: z.enum(["manual", "supervised", "controlled"]),
  unattended_intents: z.array(z.string()),
  confidence_threshold: numeric,
  model: z.string(),
  effort: z.enum(["low", "medium", "high", "xhigh", "max"]),
  changed_by: z.uuid().nullable(),
  changed_at: z.string(),
});
export type AiSettingsRow = z.infer<typeof aiSettingsRowSchema>;

export const SERVICE_FACT_COLUMNS = "id, key, title, body, status, created_at, retired_at";
export const serviceFactRowSchema = z.object({
  id: z.uuid(),
  key: z.string(),
  title: z.string(),
  body: z.string(),
  status: z.enum(["active", "retired"]),
  created_at: z.string(),
  retired_at: z.string().nullable(),
});
export type ServiceFactRow = z.infer<typeof serviceFactRowSchema>;

export async function fetchAiSettings(client: SupabaseClient, orgId: string) {
  const [settings, facts] = await Promise.all([
    client.from("ai_settings").select(AI_SETTINGS_COLUMNS).eq("organisation_id", orgId).maybeSingle(),
    client.from("service_facts").select(SERVICE_FACT_COLUMNS).eq("organisation_id", orgId).order("status").order("key"),
  ]);
  return {
    settings: aiSettingsRowSchema.nullable().parse(check("ai_settings", settings)),
    facts: z.array(serviceFactRowSchema).parse(check("service_facts", facts)),
  };
}

export const priceOptionSchema = z
  .object({
    id: z.string(),
    label: z.string(),
    quantity: z.number().int(),
    base_unit_price_cents: cents,
    discount_bps: z.number().int(),
    unit_price_cents: cents,
    subtotal_cents: cents,
    gst_cents: cents,
    gst_rate_bps: z.number().int(),
    total_cents: cents,
    below_floor: z.boolean(),
    above_auto_discount: z.boolean(),
    below_minimum_order: z.boolean(),
    pricing_version_id: z.uuid(),
  })
  .loose();
export type PriceOptionRow = z.infer<typeof priceOptionSchema>;

export const QUOTATION_COLUMNS =
  "id, quote_number, negotiation_id, business_id, pricing_version_id, option_id, quantity, unit_price_cents, discount_bps, subtotal_cents, gst_rate_bps, gst_cents, total_cents, case_references, valid_until, status, source, special_price, special_reason, special_approved_by, ai_decision_id, message_id, created_by, is_synthetic, created_at";
export const quotationRowSchema = z.object({
  id: z.uuid(),
  quote_number: z.number().int(),
  negotiation_id: z.uuid(),
  business_id: z.uuid(),
  pricing_version_id: z.uuid(),
  option_id: z.string(),
  quantity: z.number().int(),
  unit_price_cents: cents,
  discount_bps: z.number().int(),
  subtotal_cents: cents,
  gst_rate_bps: z.number().int(),
  gst_cents: cents,
  total_cents: cents,
  case_references: z.array(z.object({ assessment_id: z.string().nullable(), review_id: z.string().nullable() }).loose()),
  valid_until: z.string(),
  status: z.enum(["draft", "sent", "accepted", "declined", "expired", "superseded"]),
  source: z.enum(["ai", "staff"]),
  special_price: z.boolean(),
  special_reason: z.string().nullable(),
  special_approved_by: z.uuid().nullable(),
  ai_decision_id: z.uuid().nullable(),
  message_id: z.uuid().nullable(),
  created_by: z.uuid().nullable(),
  is_synthetic: z.boolean(),
  created_at: z.string(),
});
export type QuotationRow = z.infer<typeof quotationRowSchema>;

/** Embedded business name (many-to-one), fetched in the same request as the row. */
const BUSINESS_EMBED = "business:businesses(display_name)";
const businessEmbedSchema = z.object({ business: z.object({ display_name: z.string() }).nullable() });
const withBusinessName = <T extends z.infer<typeof businessEmbedSchema>>({ business, ...rest }: T) => ({
  ...rest,
  business_name: business?.display_name ?? "Unknown business",
});

/** Embedded case number and business name, fetched in the same request as the row. */
const CASE_EMBED = "case:review_cases(case_number, business:businesses(display_name))";
const caseEmbedSchema = z.object({
  case: z.object({ case_number: z.number().int(), business: z.object({ display_name: z.string() }).nullable() }).nullable(),
});
const withCaseLabel = <T extends z.infer<typeof caseEmbedSchema>>({ case: c, ...rest }: T) => ({
  ...rest,
  case_number: c?.case_number ?? null,
  business_name: c?.business?.display_name ?? "Unknown business",
});

export async function fetchQuotations(client: SupabaseClient, orgId: string, status?: string) {
  let q = client
    .from("quotations")
    .select(`${QUOTATION_COLUMNS}, ${BUSINESS_EMBED}`)
    .eq("organisation_id", orgId)
    .order("created_at", { ascending: false })
    .limit(200);
  if (status) q = q.eq("status", status);
  return z.array(quotationRowSchema.extend(businessEmbedSchema.shape)).parse(check("quotations", await q)).map(withBusinessName);
}

export const AGREEMENT_LIST_COLUMNS =
  "id, agreement_number, negotiation_id, quotation_id, business_id, status, authority_status, token_expires_at, accepted_at, accepted_name, is_synthetic, created_at, updated_at";
export const agreementListRowSchema = z.object({
  id: z.uuid(),
  agreement_number: z.number().int(),
  negotiation_id: z.uuid(),
  quotation_id: z.uuid(),
  business_id: z.uuid(),
  status: z.enum(["draft", "sent", "accepted", "active", "completed", "terminated", "expired", "declined"]),
  authority_status: z.enum(["pending", "verified", "rejected"]),
  token_expires_at: z.string().nullable(),
  accepted_at: z.string().nullable(),
  accepted_name: z.string().nullable(),
  is_synthetic: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
});

export async function fetchAgreements(client: SupabaseClient, orgId: string, status?: string) {
  let q = client
    .from("agreements")
    .select(`${AGREEMENT_LIST_COLUMNS}, ${BUSINESS_EMBED}`)
    .eq("organisation_id", orgId)
    .order("created_at", { ascending: false })
    .limit(200);
  if (status) q = q.eq("status", status);
  return z.array(agreementListRowSchema.extend(businessEmbedSchema.shape)).parse(check("agreements", await q)).map(withBusinessName);
}

export const CLIENT_COLUMNS = "id, business_id, first_agreement_id, status, is_synthetic, created_at";
export const clientRowSchema = z.object({
  id: z.uuid(),
  business_id: z.uuid(),
  first_agreement_id: z.uuid().nullable(),
  status: z.enum(["active", "inactive"]),
  is_synthetic: z.boolean(),
  created_at: z.string(),
});

export async function fetchClients(client: SupabaseClient, orgId: string) {
  const data = check(
    "clients",
    await client
      .from("clients")
      .select(`${CLIENT_COLUMNS}, ${BUSINESS_EMBED}`)
      .eq("organisation_id", orgId)
      .order("created_at", { ascending: false })
      .limit(500),
  );
  return z.array(clientRowSchema.extend(businessEmbedSchema.shape)).parse(data).map(withBusinessName);
}

export const NEGOTIATION_VIEWS = ["open", "escalated", "closed", "all"] as const;
export type NegotiationView = (typeof NEGOTIATION_VIEWS)[number];
const negotiationStatus = z.enum(["active", "quote_sent", "counter_offer", "accepted", "declined", "expired", "escalated"]);

export const negotiationListRowSchema = z.object({
  id: z.uuid(),
  status: negotiationStatus,
  escalation_reason: z.string().nullable(),
  business: businessSummarySchema,
  conversation_id: z.uuid(),
  pending_drafts: z.number().int(),
  latest_quote_total_cents: nullableCents,
  is_synthetic: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type NegotiationListRow = z.infer<typeof negotiationListRowSchema>;

export async function fetchNegotiations(client: SupabaseClient, orgId: string, view: NegotiationView) {
  const data = check("list_negotiations", await client.rpc("list_negotiations", { p_organisation_id: orgId, p_view: view, p_limit: 200 }));
  return z.array(negotiationListRowSchema).parse(data);
}

export const AI_DECISION_STATUSES = ["recorded", "draft", "pending_approval", "sent", "rejected", "escalated", "blocked"] as const;
export const aiDecisionListRowSchema = z.object({
  id: z.uuid(),
  kind: z.enum(["classification", "reply"]),
  status: z.enum(AI_DECISION_STATUSES),
  model_key: z.string(),
  intent: z.string().nullable(),
  confidence: nullableNumeric,
  escalation_reason: z.string().nullable(),
  failures: z.array(z.string()).nullable(),
  negotiation_id: z.uuid().nullable(),
  conversation_id: z.uuid().nullable(),
  business: businessSummarySchema.nullable(),
  is_synthetic: z.boolean(),
  created_at: z.string(),
});
export type AiDecisionListRow = z.infer<typeof aiDecisionListRowSchema>;

export async function fetchAiDecisions(client: SupabaseClient, orgId: string, view: "needs_action" | "all") {
  const data = check("list_ai_decisions", await client.rpc("list_ai_decisions", { p_organisation_id: orgId, p_view: view, p_limit: 200 }));
  return z.array(aiDecisionListRowSchema).parse(data);
}

export const negotiationDetailSchema = z.object({
  negotiation: z
    .object({
      id: z.uuid(),
      business_id: z.uuid(),
      opportunity_id: z.uuid().nullable(),
      conversation_id: z.uuid(),
      status: negotiationStatus,
      escalation_reason: z.string().nullable(),
      started_by: z.uuid().nullable(),
      closed_reason: z.string().nullable(),
      is_synthetic: z.boolean(),
      created_at: z.string(),
      updated_at: z.string(),
    })
    .loose(),
  business: businessSummarySchema,
  conversation: z
    .object({
      id: z.uuid(),
      contact_address: z.string(),
      contact_id: z.uuid().nullable(),
      automation_paused: z.boolean(),
      status: z.string(),
    })
    .nullable(),
  cases: z.array(
    z.object({
      assessment_id: z.uuid(),
      review_id: z.uuid(),
      provider_review_id: z.string().nullable(),
      classification: z.string().nullable(),
      rating: z.number().nullable(),
      published_at: z.string().nullable(),
    }),
  ),
  ladder: z.array(priceOptionSchema),
  quotes: z.array(quotationRowSchema.loose()),
  decisions: z.array(
    z.object({
      id: z.uuid(),
      kind: z.enum(["classification", "reply"]),
      status: z.enum(AI_DECISION_STATUSES),
      model_key: z.string(),
      model_name: z.string(),
      output: z.record(z.string(), z.unknown()),
      validation: z
        .object({ ok: z.boolean().optional(), failures: z.array(z.string()).optional(), note: z.string().optional() })
        .loose(),
      proposed_option: priceOptionSchema.nullable(),
      decided_by: z.uuid().nullable(),
      decided_at: z.string().nullable(),
      decision_note: z.string().nullable(),
      created_at: z.string(),
      message_id: z.uuid().nullable(),
    }),
  ),
  agreements: z.array(
    z.object({
      id: z.uuid(),
      number: z.number().int(),
      status: z.string(),
      authority_status: z.string(),
      quotation_id: z.uuid(),
      created_at: z.string(),
      accepted_at: z.string().nullable(),
    }),
  ),
  contacts: z.array(z.object({ id: z.uuid(), value: z.string(), display_name: z.string().nullable() })),
});
export type NegotiationDetail = z.infer<typeof negotiationDetailSchema>;

export async function fetchNegotiation(client: SupabaseClient, id: string): Promise<NegotiationDetail> {
  const data = check("get_negotiation", await client.rpc("get_negotiation", { p_negotiation_id: id }));
  return negotiationDetailSchema.parse(data);
}

export async function fetchNegotiationForConversation(client: SupabaseClient, conversationId: string) {
  const data = check(
    "negotiations",
    await client.from("negotiations").select("id, status").eq("conversation_id", conversationId).order("created_at", { ascending: false }).limit(1),
  );
  return z.array(z.object({ id: z.uuid(), status: negotiationStatus })).parse(data)[0] ?? null;
}

export const agreementContentSchema = z
  .object({
    customer: z.object({ business_name: z.string(), legal_name: z.string().nullable(), abn: z.string().nullable(), address: z.string() }),
    representative: z.object({ name: z.string().nullable(), email: z.string(), role: z.string().nullable() }),
    locations: z.array(z.string()),
    reviews: z.array(z.object({ rating: z.number().nullable().optional(), classification: z.string().nullable().optional() }).loose()),
    scope: z.string(),
    unit_price_cents: cents,
    quantity: z.number().int(),
    estimated_subtotal_cents: cents,
    gst_rate_bps: z.number().int(),
    estimated_gst_cents: cents,
    estimated_total_cents: cents,
    billing_conditions: z.string(),
    success_criteria: z.string(),
    payment_terms_days: z.number().int(),
    payment_deadline: z.string(),
    terms: z.object({ version_id: z.uuid(), version: z.number().int(), title: z.string(), content_sha256: z.string() }),
    quotation: z.object({ id: z.uuid(), number: z.number().int(), pricing_version_id: z.uuid() }),
  })
  .loose();
export type AgreementContent = z.infer<typeof agreementContentSchema>;

export const agreementDetailSchema = z.object({
  agreement: z
    .object({
      id: z.uuid(),
      agreement_number: z.number().int(),
      negotiation_id: z.uuid(),
      quotation_id: z.uuid(),
      business_id: z.uuid(),
      contact_id: z.uuid().nullable(),
      terms_version_id: z.uuid(),
      status: agreementListRowSchema.shape.status,
      content: agreementContentSchema,
      content_sha256: z.string(),
      token_expires_at: z.string().nullable(),
      accepted_at: z.string().nullable(),
      accepted_name: z.string().nullable(),
      accepted_ip: z.string().nullable(),
      accepted_user_agent: z.string().nullable(),
      accepted_snapshot: z.record(z.string(), z.unknown()).nullable(),
      accepted_snapshot_sha256: z.string().nullable(),
      authority_status: z.enum(["pending", "verified", "rejected"]),
      authority_note: z.string().nullable(),
      authority_verified_by: z.uuid().nullable(),
      authority_verified_at: z.string().nullable(),
      status_reason: z.string().nullable(),
      sent_message_id: z.uuid().nullable(),
      created_by: z.uuid().nullable(),
      is_synthetic: z.boolean(),
      created_at: z.string(),
    })
    .loose(),
  business: businessSummarySchema,
  items: z.array(
    z.object({
      id: z.uuid(),
      assessment_id: z.uuid().nullable(),
      review_id: z.uuid().nullable(),
      provider_review_id: z.string().nullable(),
      description: z.string(),
      unit_price_cents: cents,
    }).loose(),
  ),
  terms: z
    .object({ id: z.uuid(), version: z.number().int(), title: z.string(), status: z.string(), legal_review_reference: z.string().nullable() })
    .nullable(),
});
export type AgreementDetail = z.infer<typeof agreementDetailSchema>;

export async function fetchAgreement(client: SupabaseClient, id: string): Promise<AgreementDetail> {
  const data = check("get_agreement", await client.rpc("get_agreement", { p_agreement_id: id }));
  return agreementDetailSchema.parse(data);
}

export const salesPipelineSchema = z.object({
  qualified_leads: z.number().int(),
  in_sequence: z.number().int(),
  negotiations: z.record(z.string(), z.number().int()),
  agreements: z.record(z.string(), z.number().int()),
  clients: z.number().int(),
  open_quote_value_cents: cents,
});
export type SalesPipeline = z.infer<typeof salesPipelineSchema>;

export async function fetchSalesPipeline(client: SupabaseClient, orgId: string): Promise<SalesPipeline> {
  const data = check("get_sales_pipeline", await client.rpc("get_sales_pipeline", { p_organisation_id: orgId }));
  return salesPipelineSchema.parse(data);
}

// ---------------------------------------------------------------------------
// Deal journey: first email to paid invoice, one row per business
// ---------------------------------------------------------------------------

const journeyTime = z.string().nullable();
export const dealJourneySchema = z.object({
  business_id: z.uuid(),
  business_name: z.string(),
  suburb: z.string().nullable(),
  state: z.string().nullable(),
  is_synthetic: z.boolean(),
  emailed_at: journeyTime,
  delivered_at: journeyTime,
  emails_sent: z.number().int(),
  bounced: z.boolean(),
  suppressed: z.boolean(),
  replied_at: journeyTime,
  last_inbound_at: journeyTime,
  conversation_id: z.uuid().nullable(),
  conversation_status: z.string().nullable(),
  negotiation_id: z.uuid().nullable(),
  negotiation_status: z.string().nullable(),
  negotiating_at: journeyTime,
  agreement_id: z.uuid().nullable(),
  agreement_status: z.string().nullable(),
  agreement_sent_at: journeyTime,
  agreed_at: journeyTime,
  cases_total: z.number().int(),
  cases_submitted: z.number().int(),
  submitted_at: journeyTime,
  cases_unsuccessful: z.number().int(),
  removals_verified: z.number().int(),
  verified_at: journeyTime,
  uninvoiced_cents: numeric,
  invoice_id: z.uuid().nullable(),
  invoice_status: z.string().nullable(),
  invoiced_at: journeyTime,
  invoiced_cents: numeric,
  paid_cents: numeric,
  paid_at: journeyTime,
  overdue: z.boolean(),
  last_activity_at: journeyTime,
});
export type DealJourney = z.infer<typeof dealJourneySchema>;

export async function fetchDealJourneys(client: SupabaseClient, orgId: string): Promise<DealJourney[]> {
  const data = check("get_deal_journeys", await client.rpc("get_deal_journeys", { p_organisation_id: orgId }));
  return z.array(dealJourneySchema).parse(data);
}

export async function fetchDealJourney(client: SupabaseClient, businessId: string): Promise<DealJourney | null> {
  const data = check("get_deal_journey", await client.rpc("get_deal_journey", { p_business_id: businessId }));
  return dealJourneySchema.nullable().parse(data);
}

// ---------------------------------------------------------------------------
// Phase 6: review cases, evidence, submissions, status checks, outcomes
// ---------------------------------------------------------------------------
export const CASE_VIEWS = ["open", "preparation", "reporting", "monitoring", "appeals", "successful", "closed", "all"] as const;
export type CaseView = (typeof CASE_VIEWS)[number];

export const EVIDENCE_KINDS = ["review_snapshot", "policy_reference", "screenshot", "customer_statement", "official_decision", "other"] as const;
export const SUBMISSION_CHANNELS = ["google_business_profile", "google_maps", "google_support_form"] as const;

export const caseListRowSchema = z.object({
  id: z.uuid(),
  case_number: z.number().int(),
  status: z.string(),
  status_reason: z.string().nullable(),
  business: businessSummarySchema,
  agreement_id: z.uuid().nullable(),
  client_id: z.uuid().nullable(),
  policy_key: z.string().nullable(),
  unit_price_cents: cents,
  submitted_at: z.string().nullable(),
  last_check_at: z.string().nullable(),
  last_check_status: z.string().nullable(),
  next_check_at: z.string().nullable(),
  appeal_status: z.enum(["none", "eligible", "submitted", "resolved"]),
  billing_eligible: z.boolean(),
  is_synthetic: z.boolean(),
  pending_evidence: z.number().int(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type CaseListRow = z.infer<typeof caseListRowSchema>;

export async function fetchReviewCases(client: SupabaseClient, orgId: string, view: CaseView = "open"): Promise<CaseListRow[]> {
  const data = check("list_review_cases", await client.rpc("list_review_cases", { p_organisation_id: orgId, p_view: view, p_limit: 200 }));
  return z.array(caseListRowSchema).parse(data);
}

const caseEvidenceSchema = z.object({
  id: z.uuid(),
  case_id: z.uuid(),
  kind: z.enum(EVIDENCE_KINDS),
  description: z.string(),
  reference: z.string().nullable(),
  content: z.record(z.string(), z.unknown()).nullable(),
  content_sha256: z.string().nullable(),
  status: z.enum(["pending", "verified", "rejected"]),
  added_by: z.uuid().nullable(),
  verified_by: z.uuid().nullable(),
  verified_at: z.string().nullable(),
  verification_note: z.string().nullable(),
  is_synthetic: z.boolean(),
  created_at: z.string(),
});
export type CaseEvidence = z.infer<typeof caseEvidenceSchema>;

export const caseDetailSchema = z.object({
  case: z.object({
    id: z.uuid(),
    case_number: z.number().int(),
    status: z.string(),
    status_reason: z.string().nullable(),
    business_id: z.uuid(),
    client_id: z.uuid().nullable(),
    agreement_id: z.uuid().nullable(),
    review_id: z.uuid().nullable(),
    provider_key: z.string().nullable(),
    provider_review_id: z.string().nullable(),
    assessment_id: z.uuid().nullable(),
    policy_key: z.string().nullable(),
    justification: z.string().nullable(),
    justification_by: z.uuid().nullable(),
    unit_price_cents: cents,
    gst_rate_bps: z.number().int(),
    prepared_by: z.uuid().nullable(),
    approved_by: z.uuid().nullable(),
    approved_at: z.string().nullable(),
    submitted_by: z.uuid().nullable(),
    submitted_at: z.string().nullable(),
    official_decision: z.enum(["removed", "rejected"]).nullable(),
    official_decision_at: z.string().nullable(),
    appeal_status: z.enum(["none", "eligible", "submitted", "resolved"]),
    last_check_at: z.string().nullable(),
    last_check_status: z.string().nullable(),
    next_check_at: z.string().nullable(),
    absent_since: z.string().nullable(),
    absent_checks: z.number().int(),
    outcome: z.enum(["removed", "not_removed"]).nullable(),
    outcome_method: z.enum(["official_decision", "agreed_verification"]).nullable(),
    outcome_verified_by: z.uuid().nullable(),
    outcome_verified_at: z.string().nullable(),
    billing_eligible: z.boolean(),
    invoice_id: z.uuid().nullable(),
    is_synthetic: z.boolean(),
    created_at: z.string(),
    updated_at: z.string(),
  }),
  business: businessSummarySchema,
  agreement: z
    .object({ id: z.uuid(), number: z.number().int(), status: z.string(), authority_status: z.enum(["pending", "verified", "rejected"]) })
    .nullable(),
  evidence: z.array(caseEvidenceSchema),
  submissions: z.array(
    z.object({
      id: z.uuid(),
      kind: z.enum(["report", "appeal"]),
      channel: z.string(),
      official_link: z.string().nullable(),
      external_reference: z.string().nullable(),
      confirmed_by: z.uuid().nullable(),
      confirmed_at: z.string(),
    }),
  ),
  checks: z.array(
    z.object({
      id: z.uuid(),
      checked_at: z.string(),
      provider_key: z.string().nullable(),
      returned_status: z.string(),
      completeness: z.enum(["complete", "partial", "unknown"]).nullable(),
      verification_source: z.string(),
      pages_fetched: z.number().int(),
      cost_micros: z.coerce.number().int(),
      next_check_at: z.string().nullable(),
      detail: z.string().nullable(),
    }),
  ),
  outcome: z
    .object({
      id: z.uuid(),
      method: z.enum(["official_decision", "agreed_verification"]),
      verified_at: z.string(),
      unit_price_cents: cents,
      gst_cents: cents,
      total_cents: cents,
      status: z.enum(["chargeable", "invoiced", "void"]),
      reappeared_at: z.string().nullable(),
    })
    .nullable(),
  official_reporting_url: z.string().nullable(),
  verification_days: z.number().int(),
});
export type CaseDetail = z.infer<typeof caseDetailSchema>;

export async function fetchReviewCase(client: SupabaseClient, id: string): Promise<CaseDetail> {
  const data = check("get_review_case", await client.rpc("get_review_case", { p_case_id: id }));
  return caseDetailSchema.parse(data);
}

export const CASE_EVIDENCE_COLUMNS =
  "id, case_id, kind, description, reference, content, content_sha256, status, added_by, verified_by, verified_at, verification_note, is_synthetic, created_at";

/** Evidence across cases (Evidence Management), newest first, with each case's number and business. */
export async function fetchCaseEvidence(client: SupabaseClient, orgId: string, status: "pending" | "verified" | "rejected" = "pending") {
  const data = check(
    "case_evidence",
    await client
      .from("case_evidence")
      .select(`${CASE_EVIDENCE_COLUMNS}, ${CASE_EMBED}`)
      .eq("organisation_id", orgId)
      .eq("status", status)
      .order("created_at", { ascending: false })
      .limit(200),
  );
  return z.array(caseEvidenceSchema.extend(caseEmbedSchema.shape)).parse(data).map(withCaseLabel);
}

export const CASE_OUTCOME_COLUMNS =
  "id, case_id, agreement_id, business_id, client_id, method, verified_by, verified_at, unit_price_cents, gst_cents, total_cents, status, void_reason, reappeared_at, is_synthetic";

export const caseOutcomeRowSchema = z.object({
  id: z.uuid(),
  case_id: z.uuid(),
  agreement_id: z.uuid().nullable(),
  business_id: z.uuid(),
  client_id: z.uuid().nullable(),
  method: z.enum(["official_decision", "agreed_verification"]),
  verified_by: z.uuid().nullable(),
  verified_at: z.string(),
  unit_price_cents: cents,
  gst_cents: cents,
  total_cents: cents,
  status: z.enum(["chargeable", "invoiced", "void"]),
  void_reason: z.string().nullable(),
  reappeared_at: z.string().nullable(),
  is_synthetic: z.boolean(),
});

/** Successful (chargeable) outcomes, newest first. */
export async function fetchCaseOutcomes(client: SupabaseClient, orgId: string) {
  const data = check(
    "case_outcomes",
    await client
      .from("case_outcomes")
      .select(`${CASE_OUTCOME_COLUMNS}, ${CASE_EMBED}`)
      .eq("organisation_id", orgId)
      .order("verified_at", { ascending: false })
      .limit(200),
  );
  return z.array(caseOutcomeRowSchema.extend(caseEmbedSchema.shape)).parse(data).map(withCaseLabel);
}

// ---------------------------------------------------------------------------
// Phase 7: banking, invoices, payments, receivables, expenses
// ---------------------------------------------------------------------------
export const INVOICE_STATUSES = ["draft", "issued", "sent", "partially_paid", "paid", "overdue", "disputed", "cancelled", "written_off"] as const;
export const OPEN_INVOICE_STATUSES = ["issued", "sent", "partially_paid", "overdue", "disputed"] as const;

export const INVOICE_LIST_COLUMNS =
  "id, invoice_number, number_label, agreement_id, business_id, status, title, issue_date, due_date, customer, subtotal_cents, gst_cents, total_cents, paid_cents, payment_reference, reminders_paused, payment_arrangement, is_synthetic, created_at";

const customerSchema = z.object({ business_name: z.string().optional(), legal_name: z.string().nullable().optional(), abn: z.string().nullable().optional(), address: z.string().optional() }).loose();

export const invoiceListRowSchema = z.object({
  id: z.uuid(),
  invoice_number: z.number().int().nullable(),
  number_label: z.string().nullable(),
  agreement_id: z.uuid().nullable(),
  business_id: z.uuid(),
  status: z.enum(INVOICE_STATUSES),
  title: z.string(),
  issue_date: z.string().nullable(),
  due_date: z.string().nullable(),
  customer: customerSchema,
  subtotal_cents: cents,
  gst_cents: cents,
  total_cents: cents,
  paid_cents: cents,
  payment_reference: z.string().nullable(),
  reminders_paused: z.boolean(),
  payment_arrangement: z.string().nullable(),
  is_synthetic: z.boolean(),
  created_at: z.string(),
});
export type InvoiceListRow = z.infer<typeof invoiceListRowSchema>;

export async function fetchInvoices(client: SupabaseClient, orgId: string, statuses?: readonly string[]) {
  let q = client
    .from("invoices")
    .select(`${INVOICE_LIST_COLUMNS}, ${BUSINESS_EMBED}`)
    .eq("organisation_id", orgId)
    .order("created_at", { ascending: false })
    .limit(300);
  if (statuses && statuses.length > 0) q = q.in("status", [...statuses]);
  return z.array(invoiceListRowSchema.extend(businessEmbedSchema.shape)).parse(check("invoices", await q)).map(withBusinessName);
}

export async function fetchAgreementInvoices(client: SupabaseClient, agreementId: string) {
  const q = client.from("invoices").select(INVOICE_LIST_COLUMNS).eq("agreement_id", agreementId).order("created_at", { ascending: false }).limit(50);
  return z.array(invoiceListRowSchema).parse(check("invoices", await q));
}

const bankSnapshotSchema = z.object({
  bank_name: z.string(),
  account_name: z.string(),
  bsb: z.string(),
  account_number: z.string(),
  payment_instructions: z.string().nullable().optional(),
  business_name: z.string(),
  abn: z.string(),
  business_address: z.string().nullable().optional(),
});
export type BankSnapshot = z.infer<typeof bankSnapshotSchema>;

export const invoiceDetailSchema = z.object({
  invoice: invoiceListRowSchema.extend({
    client_id: z.uuid().nullable(),
    payment_terms_days: z.number().int(),
    service_description: z.string(),
    gst_rate_bps: z.number().int(),
    bank_details: bankSnapshotSchema.nullable(),
    sent_at: z.string().nullable(),
    reminders_paused_reason: z.string().nullable(),
    status_reason: z.string().nullable(),
    updated_at: z.string(),
  }),
  business: businessSummarySchema,
  agreement_number: z.number().int().nullable(),
  lines: z.array(
    z.object({
      id: z.uuid(),
      case_id: z.uuid(),
      case_number: z.number().int(),
      description: z.string(),
      quantity: z.number().int(),
      unit_price_cents: cents,
      line_amount_cents: cents,
      released: z.boolean(),
      reappeared_at: z.string().nullable(),
    }),
  ),
  payments: z.array(
    z.object({
      id: z.uuid(),
      amount_cents: cents,
      method: z.string(),
      created_at: z.string(),
      transaction_id: z.uuid(),
      transaction_date: z.string(),
      source: z.string(),
      reference: z.string().nullable(),
      evidence_reference: z.string().nullable(),
    }),
  ),
  reminders: z.array(z.object({ kind: z.string(), status: z.string(), detail: z.string().nullable(), created_at: z.string() })),
  messages: z.array(
    z.object({ id: z.uuid(), status: z.string(), reminder_kind: z.string().nullable(), to_address: z.string(), created_at: z.string(), sent_at: z.string().nullable() }),
  ),
});
export type InvoiceDetail = z.infer<typeof invoiceDetailSchema>;

export async function fetchInvoice(client: SupabaseClient, id: string): Promise<InvoiceDetail> {
  const data = check("get_invoice", await client.rpc("get_invoice", { p_invoice_id: id }));
  return invoiceDetailSchema.parse(data);
}

export const receivablesSchema = z.object({
  as_of: z.string(),
  outstanding_cents: cents,
  buckets: z.object({ not_due: cents, days_1_30: cents, days_31_60: cents, days_61_90: cents, days_90_plus: cents }),
  disputed_cents: cents,
  invoices: z.number().int(),
  by_client: z.array(
    z.object({ business_id: z.uuid(), business_name: z.string(), outstanding_cents: cents, invoices: z.number().int(), oldest_due_date: z.string() }),
  ),
});
export type Receivables = z.infer<typeof receivablesSchema>;

export async function fetchReceivables(client: SupabaseClient, orgId: string): Promise<Receivables> {
  const data = check("get_receivables", await client.rpc("get_receivables", { p_organisation_id: orgId }));
  return receivablesSchema.parse(data);
}

export const BANK_TRANSACTION_STATUSES = ["imported", "matched", "unmatched", "exception", "reconciled", "dismissed"] as const;
export const BANK_TRANSACTION_COLUMNS =
  "id, import_id, source, transaction_date, amount_cents, description, reference, payer_name, status, match_method, proposed_invoice_id, allocated_cents, note, evidence_reference, is_synthetic, created_at";

export const bankTransactionRowSchema = z.object({
  id: z.uuid(),
  import_id: z.uuid().nullable(),
  source: z.enum(["csv", "api", "accounting", "manual"]),
  transaction_date: z.string(),
  amount_cents: cents,
  description: z.string().nullable(),
  reference: z.string().nullable(),
  payer_name: z.string().nullable(),
  status: z.enum(BANK_TRANSACTION_STATUSES),
  match_method: z.string().nullable(),
  proposed_invoice_id: z.uuid().nullable(),
  allocated_cents: cents,
  note: z.string().nullable(),
  evidence_reference: z.string().nullable(),
  is_synthetic: z.boolean(),
  created_at: z.string(),
});
export type BankTransactionRow = z.infer<typeof bankTransactionRowSchema>;

export async function fetchBankTransactions(client: SupabaseClient, orgId: string, statuses?: readonly string[]) {
  let q = client
    .from("bank_transactions")
    .select(BANK_TRANSACTION_COLUMNS)
    .eq("organisation_id", orgId)
    .order("transaction_date", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(300);
  if (statuses && statuses.length > 0) q = q.in("status", [...statuses]);
  return z.array(bankTransactionRowSchema).parse(check("bank_transactions", await q));
}

export const BANK_IMPORT_COLUMNS = "id, source, file_name, row_count, imported_count, duplicate_count, imported_by, created_at";
export async function fetchBankImports(client: SupabaseClient, orgId: string) {
  const data = check(
    "bank_imports",
    await client.from("bank_imports").select(BANK_IMPORT_COLUMNS).eq("organisation_id", orgId).order("created_at", { ascending: false }).limit(20),
  );
  return z
    .array(
      z.object({
        id: z.uuid(),
        source: z.string(),
        file_name: z.string().nullable(),
        row_count: z.number().int(),
        imported_count: z.number().int(),
        duplicate_count: z.number().int(),
        imported_by: z.uuid().nullable(),
        created_at: z.string(),
      }),
    )
    .parse(data);
}

/** Open invoices for allocation choices (number, client, outstanding). */
export async function fetchOpenInvoiceChoices(client: SupabaseClient, orgId: string) {
  const rows = await fetchInvoices(client, orgId, ["issued", "sent", "partially_paid", "overdue", "paid"]);
  return rows
    .filter((r) => r.number_label)
    .map((r) => ({ id: r.id, label: `${r.number_label} · ${r.business_name}`, outstanding_cents: r.total_cents - r.paid_cents, status: r.status }));
}

export const bankingVersionSchema = z.object({
  id: z.uuid(),
  version: z.number().int(),
  status: z.enum(["proposed", "approved", "active", "superseded", "rejected", "cancelled"]),
  bank_name: z.string(),
  account_name: z.string(),
  bsb: z.string(),
  account_number: z.string(),
  payment_instructions: z.string().nullable(),
  business_name: z.string(),
  abn: z.string(),
  business_address: z.string().nullable(),
  default_payment_terms_days: z.number().int(),
  reason: z.string(),
  proposed_by: z.uuid().nullable(),
  proposed_at: z.string(),
  decided_by: z.uuid().nullable(),
  decided_at: z.string().nullable(),
  decision_note: z.string().nullable(),
  effective_at: z.string().nullable(),
  activated_at: z.string().nullable(),
});
export type BankingVersion = z.infer<typeof bankingVersionSchema>;

export const bankingSettingsSchema = z.object({
  versions: z.array(bankingVersionSchema),
  delay_hours: z.number().int(),
  session_aal: z.string(),
});

export async function fetchBankingSettings(client: SupabaseClient, orgId: string) {
  const data = check("get_banking_settings", await client.rpc("get_banking_settings", { p_organisation_id: orgId }));
  return bankingSettingsSchema.parse(data);
}

export const expensesSchema = z.object({
  days: z.number().int(),
  total_micros: z.coerce.number().int(),
  synthetic_micros: z.coerce.number().int(),
  by_category: z.array(
    z.object({
      category_key: z.string(),
      name: z.string(),
      amount_micros: z.coerce.number().int(),
      estimated_micros: z.coerce.number().int().nullable(),
      events: z.number().int(),
      synthetic: z.boolean(),
    }),
  ),
  by_provider: z.array(z.object({ provider_key: z.string(), amount_micros: z.coerce.number().int(), events: z.number().int() })),
  by_day: z.array(z.object({ day: z.string(), amount_micros: z.coerce.number().int() })),
});
export type Expenses = z.infer<typeof expensesSchema>;

export async function fetchExpenses(client: SupabaseClient, orgId: string, days = 30): Promise<Expenses> {
  const data = check("get_expenses", await client.rpc("get_expenses", { p_organisation_id: orgId, p_days: days }));
  return expensesSchema.parse(data);
}

// -----------------------------------------------------------------------------
// Phase 8: quantitative analytics (STATISTICAL_MODELS.md)
// -----------------------------------------------------------------------------
const count = z.coerce.number().int();

export const FUNNEL_METRICS = [
  "qualification", "delivery", "reply", "positive_reply", "agreement", "case_submission", "dispute_success", "payment", "end_to_end",
] as const;
export type FunnelMetric = (typeof FUNNEL_METRICS)[number];

const segmentCountsSchema = z.object({ key: z.string(), successes: count, failures: count, pending: count });

export const funnelSchema = z.object({
  from: z.string(),
  to: z.string(),
  as_of: z.string(),
  segment: z.enum(["none", "industry", "state"]),
  is_synthetic: z.boolean(),
  metrics: z.array(
    z.object({
      metric: z.enum(FUNNEL_METRICS),
      horizon_days: count,
      successes: count,
      failures: count,
      pending: count,
      amount_cents: count,
      paid_cents: count,
      segments: z.array(segmentCountsSchema),
    }),
  ),
});
export type Funnel = z.infer<typeof funnelSchema>;

export async function fetchFunnel(
  client: SupabaseClient,
  orgId: string,
  options: { from?: string | null; to?: string | null; segment?: "none" | "industry" | "state" } = {},
): Promise<Funnel> {
  const data = check(
    "get_funnel",
    await client.rpc("get_funnel", {
      p_organisation_id: orgId,
      p_from: options.from ?? null,
      p_to: options.to ?? null,
      p_segment: options.segment ?? "none",
    }),
  );
  return funnelSchema.parse(data);
}

export const cohortsSchema = z.object({
  metric: z.enum(FUNNEL_METRICS),
  horizon_days: count,
  as_of: z.string(),
  is_synthetic: z.boolean(),
  cohorts: z.array(
    z.object({
      cohort: z.string(),
      units: count,
      successes_within_horizon: count,
      successes: count,
      failures: count,
      pending: count,
      mature: z.boolean(),
    }),
  ),
});
export type Cohorts = z.infer<typeof cohortsSchema>;

export async function fetchCohorts(client: SupabaseClient, orgId: string, metric: FunnelMetric, months = 12): Promise<Cohorts> {
  const data = check("get_cohorts", await client.rpc("get_cohorts", { p_organisation_id: orgId, p_metric: metric, p_months: months }));
  return cohortsSchema.parse(data);
}

export const DURATION_KINDS = [
  "email_to_reply", "reply_to_agreement", "agreement_to_submission", "submission_to_decision", "verified_to_invoice", "invoice_to_payment",
] as const;
export type DurationKind = (typeof DURATION_KINDS)[number];

export const durationsSchema = z.object({
  kind: z.enum(DURATION_KINDS),
  as_of: z.string(),
  is_synthetic: z.boolean(),
  /** [days, outcome]; a null outcome is censored (still open). */
  rows: z.array(z.tuple([z.coerce.number().nonnegative(), z.string().nullable()])),
});
export type Durations = z.infer<typeof durationsSchema>;

export async function fetchDurations(client: SupabaseClient, orgId: string, kind: DurationKind): Promise<Durations> {
  const data = check("get_durations", await client.rpc("get_durations", { p_organisation_id: orgId, p_kind: kind }));
  return durationsSchema.parse(data);
}

export const executiveSummarySchema = z.object({
  as_of: z.string(),
  is_live: z.boolean(),
  businesses_today: count,
  businesses_month: count,
  qualified_opportunities: count,
  emails_queued: count,
  emails_sent_today: count,
  emails_delivered_today: count,
  replies_today: count,
  positive_replies_today: count,
  active_negotiations: count,
  agreements_month: count,
  active_cases: count,
  cases_submitted_month: count,
  cases_awaiting_verification: count,
  cases_verified_month: count,
  cases_rejected_month: count,
  invoices_issued_month: count,
  invoiced_ex_gst_cents_month: count,
  collected_cents_month: count,
  receivables_cents: count,
  expected_revenue_micros: count,
  costs_micros_month: count,
  api_cost_micros_month: count,
  api_requests_today: count,
  jobs_succeeded_24h: count,
  jobs_failed_24h: count,
  open_exceptions: count,
});
export type ExecutiveSummary = z.infer<typeof executiveSummarySchema>;

export async function fetchExecutiveSummary(client: SupabaseClient, orgId: string): Promise<ExecutiveSummary> {
  const data = check("get_executive_summary", await client.rpc("get_executive_summary", { p_organisation_id: orgId }));
  return executiveSummarySchema.parse(data);
}

export const profitabilitySchema = z.object({
  as_of: z.string(),
  months: z.array(
    z.object({
      month: z.string(),
      invoiced_ex_gst_cents: count,
      gst_cents: count,
      collected_cents: count,
      collected_ex_gst_cents: count,
      costs_micros: count,
      acquisition_micros: count,
      ai_micros: count,
      labour_micros: count,
    }),
  ),
});
export type Profitability = z.infer<typeof profitabilitySchema>;

export async function fetchProfitability(client: SupabaseClient, orgId: string, months = 12): Promise<Profitability> {
  const data = check("get_profitability", await client.rpc("get_profitability", { p_organisation_id: orgId, p_months: months }));
  return profitabilitySchema.parse(data);
}

export const unitEconomicsSchema = z.object({
  days: count,
  as_of: z.string(),
  is_synthetic: z.boolean(),
  counts: z.object({
    discovered: count,
    qualified: count,
    delivered_emails: count,
    replies: count,
    positive_replies: count,
    agreements: count,
    submitted_cases: count,
    verified_cases: count,
    paying_customers: count,
  }),
  costs_micros: z.record(z.string(), count),
  invoiced_ex_gst_cents: count,
  collected_ex_gst_cents: count,
});
export type UnitEconomics = z.infer<typeof unitEconomicsSchema>;

export async function fetchUnitEconomics(client: SupabaseClient, orgId: string, days = 90): Promise<UnitEconomics> {
  const data = check("get_unit_economics", await client.rpc("get_unit_economics", { p_organisation_id: orgId, p_days: days }));
  return unitEconomicsSchema.parse(data);
}

export const EXPERIMENT_METRICS = ["reply", "positive_reply", "agreement"] as const;
export type ExperimentMetric = (typeof EXPERIMENT_METRICS)[number];

const experimentArmSchema = z.object({
  key: z.string(),
  label: z.string(),
  weight: z.coerce.number(),
  template_version_id: z.string().uuid(),
});

export const EXPERIMENT_COLUMNS =
  "id, name, layer, campaign_id, hypothesis, primary_metric, secondary_metrics, baseline_rate, minimum_detectable_effect, alpha, power, sample_size_per_arm, min_duration_days, arms, status, status_reason, started_at, ended_at, is_synthetic, created_at";

export const experimentRowSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  layer: z.string(),
  campaign_id: z.string().uuid(),
  hypothesis: z.string(),
  primary_metric: z.enum(EXPERIMENT_METRICS),
  secondary_metrics: z.array(z.enum(EXPERIMENT_METRICS)),
  baseline_rate: z.coerce.number(),
  minimum_detectable_effect: z.coerce.number(),
  alpha: z.coerce.number(),
  power: z.coerce.number(),
  sample_size_per_arm: count,
  min_duration_days: count,
  arms: z.array(experimentArmSchema),
  status: z.enum(["draft", "running", "completed", "stopped", "cancelled"]),
  status_reason: z.string().nullable(),
  started_at: z.string().nullable(),
  ended_at: z.string().nullable(),
  is_synthetic: z.boolean(),
  created_at: z.string(),
});
export type ExperimentRow = z.infer<typeof experimentRowSchema>;

export async function fetchExperiments(client: SupabaseClient, orgId: string): Promise<(ExperimentRow & { campaign_name: string | null })[]> {
  const data = check(
    "experiments",
    await client
      .from("experiments")
      .select(`${EXPERIMENT_COLUMNS}, campaign:email_campaigns(name)`)
      .eq("organisation_id", orgId)
      .order("created_at", { ascending: false })
      .limit(200),
  );
  return z
    .array(experimentRowSchema.extend({ campaign: z.object({ name: z.string() }).nullable() }))
    .parse(data)
    .map(({ campaign, ...row }) => ({ ...row, campaign_name: campaign?.name ?? null }));
}

export const experimentResultsSchema = z.object({
  experiment: experimentRowSchema.passthrough(),
  campaign_name: z.string().nullable(),
  arms: z.array(
    experimentArmSchema.extend({
      assigned: count,
      exposed: count,
      reply: count,
      positive_reply: count,
      agreement: count,
      unsubscribe: count,
      complaint: count,
      bounce: count,
    }),
  ),
  prior_tests_same_metric: count,
  guardrails: z.object({
    complaint: z.coerce.number(),
    unsubscribe: z.coerce.number(),
    bounce: z.coerce.number(),
    probability: z.coerce.number(),
  }),
  as_of: z.string(),
});
export type ExperimentResults = z.infer<typeof experimentResultsSchema>;

export async function fetchExperimentResults(client: SupabaseClient, experimentId: string): Promise<ExperimentResults | null> {
  const result = await client.rpc("get_experiment_results", { p_experiment_id: experimentId });
  if (result.error?.code === "P0002" || result.error?.code === "22P02") return null;
  return experimentResultsSchema.parse(check("get_experiment_results", result));
}

/** Campaigns an experiment can attach to, with the control (step 1) template version. */
export async function fetchExperimentChoices(client: SupabaseClient, orgId: string) {
  const [campaigns, versions] = await Promise.all([
    client
      .from("email_campaigns")
      .select("id, name, status, steps:email_sequence_steps(step_number, template_version_id)")
      .eq("organisation_id", orgId)
      .not("status", "in", "(completed,cancelled)")
      .order("name"),
    client
      .from("email_template_versions")
      .select("id, version, subject, template:email_templates!inner(name, organisation_id, category)")
      .eq("status", "approved")
      .eq("template.organisation_id", orgId)
      .order("created_at", { ascending: false })
      .limit(200),
  ]);
  const campaignRows = z
    .array(
      z.object({
        id: z.string().uuid(),
        name: z.string(),
        status: z.string(),
        steps: z.array(z.object({ step_number: count, template_version_id: z.string().uuid() })),
      }),
    )
    .parse(check("email_campaigns", campaigns));
  const versionRows = z
    .array(
      z.object({
        id: z.string().uuid(),
        version: count,
        subject: z.string(),
        template: z.object({ name: z.string(), category: z.string() }),
      }),
    )
    .parse(check("email_template_versions", versions));
  return {
    campaigns: campaignRows
      .map((c) => ({ id: c.id, name: c.name, status: c.status, control_version_id: c.steps.find((s) => s.step_number === 1)?.template_version_id ?? null }))
      .filter((c) => c.control_version_id !== null),
    versions: versionRows.map((v) => ({ id: v.id, label: `${v.template.name} v${v.version}: ${v.subject}`, category: v.template.category })),
  };
}
export type ExperimentChoices = Awaited<ReturnType<typeof fetchExperimentChoices>>;

export const FORECAST_RUN_COLUMNS =
  "id, name, scenario, iterations, seed, status, error, model_version, is_synthetic, created_at, started_at, completed_at";

export const forecastRunRowSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  scenario: z.enum(["baseline", "conservative", "optimistic"]),
  iterations: count,
  seed: z.coerce.number().int(),
  status: z.enum(["queued", "running", "completed", "failed"]),
  error: z.string().nullable(),
  model_version: z.string(),
  is_synthetic: z.boolean(),
  created_at: z.string(),
  started_at: z.string().nullable(),
  completed_at: z.string().nullable(),
});
export type ForecastRunRow = z.infer<typeof forecastRunRowSchema>;

export async function fetchForecastRuns(client: SupabaseClient, orgId: string): Promise<ForecastRunRow[]> {
  const data = check(
    "forecast_runs",
    await client.from("forecast_runs").select(FORECAST_RUN_COLUMNS).eq("organisation_id", orgId).order("created_at", { ascending: false }).limit(100),
  );
  return z.array(forecastRunRowSchema).parse(data);
}

/** One run with its inputs snapshot and results; both are parsed by the caller with the Monte Carlo schemas. */
export async function fetchForecastRun(client: SupabaseClient, orgId: string, id: string) {
  const data = check(
    "forecast_runs",
    await client.from("forecast_runs").select(`${FORECAST_RUN_COLUMNS}, inputs, results`).eq("organisation_id", orgId).eq("id", id).maybeSingle(),
  );
  if (!data) return null;
  return forecastRunRowSchema.extend({ inputs: z.unknown(), results: z.unknown() }).parse(data);
}

/** The inputs a forecast would snapshot now: measured rates, prices and unit costs, plus labelled assumptions. */
export async function fetchForecastInputs(client: SupabaseClient, orgId: string, discovered: number): Promise<unknown> {
  return check("get_forecast_inputs", await client.rpc("get_forecast_inputs", { p_organisation_id: orgId, p_discovered: discovered }));
}

// -----------------------------------------------------------------------------
// Phase 9: go-live readiness (specification §41)
// -----------------------------------------------------------------------------

export const READINESS_STATUSES = ["pass", "warn", "fail"] as const;

export const readinessSchema = z.object({
  checked_at: z.string(),
  execution_mode: z.enum(["simulation", "live"]),
  checks: z.array(
    z.object({
      key: z.string(),
      area: z.string(),
      label: z.string(),
      status: z.enum(READINESS_STATUSES),
      detail: z.string(),
    }),
  ),
});
export type Readiness = z.infer<typeof readinessSchema>;
export type ReadinessCheck = Readiness["checks"][number];

export async function fetchReadiness(client: SupabaseClient, orgId: string): Promise<Readiness> {
  return readinessSchema.parse(check("get_readiness_checks", await client.rpc("get_readiness_checks", { p_organisation_id: orgId })));
}

// ---------------------------------------------------------------------------
// Dashboard trends and global search
// ---------------------------------------------------------------------------
const trendCount = z.coerce.number().int().nonnegative();
const trendMoney = z.coerce.number().int();

export const dashboardTrendsSchema = z.object({
  from: z.string(),
  to: z.string(),
  series: z.array(
    z.object({
      date: z.string(),
      businesses: trendCount,
      assessments: trendCount,
      flagged: trendCount,
      emails_sent: trendCount,
      replies: trendCount,
      cases_submitted: trendCount,
      removals: trendCount,
      invoiced_cents: trendMoney,
      collected_cents: trendMoney,
      cost_micros: trendMoney,
    }),
  ),
  cases_by_status: z.array(z.object({ status: z.string(), count: trendCount })),
  opportunities_by_status: z.array(z.object({ status: z.string(), count: trendCount })),
  invoices_by_status: z.array(z.object({ status: z.string(), count: trendCount, cents: trendMoney })),
  assessments_by_eligibility: z.array(z.object({ eligibility: z.string(), count: trendCount })),
});
export type DashboardTrends = z.infer<typeof dashboardTrendsSchema>;

export const TREND_WINDOWS = [7, 30, 90] as const;

export async function fetchDashboardTrends(client: SupabaseClient, orgId: string, days = 30): Promise<DashboardTrends> {
  const data = check("get_dashboard_trends", await client.rpc("get_dashboard_trends", { p_organisation_id: orgId, p_days: days }));
  return dashboardTrendsSchema.parse(data);
}

export const searchResultsSchema = z.object({
  businesses: z.array(
    z.object({
      id: z.uuid(),
      display_name: z.string(),
      suburb: z.string().nullable(),
      state: z.string().nullable(),
      industry_key: z.string().nullable(),
      status: z.string(),
    }),
  ),
  cases: z.array(z.object({ id: z.uuid(), case_number: z.number().int(), status: z.string(), business_name: z.string() })),
  invoices: z.array(
    z.object({
      id: z.uuid(),
      number_label: z.string(),
      status: z.string(),
      total_cents: z.coerce.number().int(),
      business_name: z.string().nullable(),
    }),
  ),
});
export type SearchResults = z.infer<typeof searchResultsSchema>;

/* -------------------------------------------------------------------------- */
/* List statistics (one round trip per list page, streamed beside the table)   */
/* -------------------------------------------------------------------------- */

export const STAT_LISTS = ["businesses", "assessments", "opportunities", "email_messages", "conversations", "activity", "audit"] as const;
export type StatList = (typeof STAT_LISTS)[number];

export const statBucketSchema = z.object({ key: z.string(), count: numeric });
export type StatBucket = z.infer<typeof statBucketSchema>;
export const statDaySchema = z.object({ day: z.string(), count: numeric });
export type StatDay = z.infer<typeof statDaySchema>;

/**
 * Statistics for the rows a list's filters select: an exact count up to a cap
 * (`sampled` beyond it, when breakdowns describe the newest rows only), plus
 * named breakdowns ([{key, count}]), daily series ([{day, count}]) and
 * figures. Read the named parts with statBuckets / statDays / statFigure.
 */
export const listStatisticsSchema = z
  .object({
    count: numeric,
    sampled: z.boolean(),
    rating: z
      .object({
        rated: numeric,
        rating_sampled: z.boolean(),
        mean: nullableNumeric,
        median: nullableNumeric,
        review_count_total: numeric,
        bands: z.array(statBucketSchema),
      })
      .optional(),
  })
  .catchall(z.unknown());
export type ListStatistics = z.infer<typeof listStatisticsSchema>;

export function statBuckets(stats: ListStatistics, key: string): StatBucket[] {
  const parsed = z.array(statBucketSchema).safeParse(stats[key]);
  return parsed.success ? parsed.data : [];
}

export function statDays(stats: ListStatistics, key: string): StatDay[] {
  const parsed = z.array(statDaySchema).safeParse(stats[key]);
  return parsed.success ? parsed.data : [];
}

export function statFigure(stats: ListStatistics, key: string): number | null {
  const parsed = nullableNumeric.safeParse(stats[key] ?? null);
  return parsed.success ? parsed.data : null;
}

export async function fetchListStatistics(
  client: SupabaseClient,
  orgId: string,
  list: StatList,
  filters: Record<string, unknown>,
): Promise<ListStatistics> {
  const data = check(
    "get_list_statistics",
    await client.rpc("get_list_statistics", { p_organisation_id: orgId, p_list: list, p_filters: filters }),
  );
  return listStatisticsSchema.parse(data);
}

// ---------------------------------------------------------------------------
// Perth data POC: open-data imports, Google place links, market map
// ---------------------------------------------------------------------------
export const BUSINESS_IMPORT_COLUMNS =
  "id, dataset, status, file_name, region_label, licence, attribution, batches_received, items_received, businesses_created, businesses_matched, businesses_enriched, candidates_created, items_unmatched, items_ambiguous, items_invalid, reviews_received, reviews_stored, reviews_skipped, failure_reason, is_synthetic, started_at, finished_at";

const businessImportSchema = z.object({
  id: z.uuid(),
  dataset: z.enum(DATASET_KEYS),
  status: z.enum(["running", "completed", "failed", "cancelled"]),
  file_name: z.string().nullable(),
  region_label: z.string(),
  licence: z.string(),
  attribution: z.string(),
  batches_received: z.number().int(),
  items_received: z.number().int(),
  businesses_created: z.number().int(),
  businesses_matched: z.number().int(),
  businesses_enriched: z.number().int(),
  candidates_created: z.number().int(),
  items_unmatched: z.number().int(),
  items_ambiguous: z.number().int(),
  items_invalid: z.number().int(),
  reviews_received: z.number().int(),
  reviews_stored: z.number().int(),
  reviews_skipped: z.number().int(),
  failure_reason: z.string().nullable(),
  is_synthetic: z.boolean(),
  started_at: z.string(),
  finished_at: z.string().nullable(),
});
export type BusinessImportRow = z.infer<typeof businessImportSchema>;

export async function fetchBusinessImports(client: SupabaseClient, orgId: string, limit = 20): Promise<BusinessImportRow[]> {
  const data = check(
    "business_imports",
    await client
      .from("business_imports")
      .select(BUSINESS_IMPORT_COLUMNS)
      .eq("organisation_id", orgId)
      .order("started_at", { ascending: false })
      .limit(limit),
  );
  return z.array(businessImportSchema).parse(data);
}

export const PLACE_LINK_STATUSES = ["queued", "linked", "uncertain", "no_match", "failed", "rejected"] as const;
export type PlaceLinkStatus = (typeof PLACE_LINK_STATUSES)[number];

export const PLACE_LINK_COLUMNS =
  "business_id, status, provider_key, place_id, candidate_place_ids, candidates_checked, match_checks, note, run_count, is_synthetic, checked_at, resolved_at, updated_at";

const placeLinkSchema = z.object({
  business_id: z.uuid(),
  status: z.enum(PLACE_LINK_STATUSES),
  provider_key: z.string().nullable(),
  place_id: z.string().nullable(),
  candidate_place_ids: z.array(z.string()),
  candidates_checked: z.number().int(),
  match_checks: z
    .object({
      verdict: z.string().optional(),
      candidate: z.number().optional(),
      same_postcode: z.boolean().optional(),
      same_street_number: z.boolean().optional(),
      same_street: z.boolean().optional(),
      distance_band: z.string().optional(),
    })
    .loose()
    .nullable(),
  note: z.string().nullable(),
  run_count: z.number().int(),
  is_synthetic: z.boolean(),
  checked_at: z.string().nullable(),
  resolved_at: z.string().nullable(),
  updated_at: z.string(),
});
export type PlaceLinkRow = z.infer<typeof placeLinkSchema>;

export async function fetchPlaceLink(client: SupabaseClient, businessId: string): Promise<PlaceLinkRow | null> {
  const data = check(
    "business_place_links",
    await client.from("business_place_links").select(PLACE_LINK_COLUMNS).eq("business_id", businessId).maybeSingle(),
  );
  return data ? placeLinkSchema.parse(data) : null;
}

/** Link counts by status (synthetic and real together) for the summary tiles. */
export async function fetchPlaceLinkCounts(client: SupabaseClient, orgId: string): Promise<Record<PlaceLinkStatus, number>> {
  const counts = Object.fromEntries(PLACE_LINK_STATUSES.map((s) => [s, 0])) as Record<PlaceLinkStatus, number>;
  await Promise.all(
    PLACE_LINK_STATUSES.map(async (status) => {
      const res = await client
        .from("business_place_links")
        .select("business_id", { count: "exact", head: true })
        .eq("organisation_id", orgId)
        .eq("status", status);
      if (res.error) throw new QueryError("business_place_links", res.error.code, res.error.message);
      counts[status] = res.count ?? 0;
    }),
  );
  return counts;
}

const placeLinkWithBusinessSchema = placeLinkSchema.extend({
  businesses: z.object({ display_name: z.string(), suburb: z.string().nullable(), postcode: z.string().nullable(), street: z.string().nullable() }),
});
export type PlaceLinkReviewRow = z.infer<typeof placeLinkWithBusinessSchema>;

/** Links waiting for a person (uncertain), or recently failed, with the business they belong to. */
export async function fetchPlaceLinksByStatus(
  client: SupabaseClient,
  orgId: string,
  status: PlaceLinkStatus,
  limit = 50,
): Promise<PlaceLinkReviewRow[]> {
  const data = check(
    "business_place_links",
    await client
      .from("business_place_links")
      .select(`${PLACE_LINK_COLUMNS}, businesses!inner(display_name, suburb, postcode, street)`)
      .eq("organisation_id", orgId)
      .eq("status", status)
      .order("updated_at", { ascending: false })
      .limit(limit),
  );
  return z.array(placeLinkWithBusinessSchema).parse(data);
}

const marketAreaSchema = z.object({
  key: z.string(),
  name: z.string(),
  state: z.string(),
  latitude: z.coerce.number(),
  longitude: z.coerce.number(),
  radius_m: z.number().int(),
  population_estimate: z.number().int().nullable(),
});
export type MarketArea = z.infer<typeof marketAreaSchema>;

export async function fetchMarketAreas(client: SupabaseClient): Promise<MarketArea[]> {
  const data = check(
    "market_areas",
    await client.from("market_areas").select("key, name, state, latitude, longitude, radius_m, population_estimate").order("sort_order"),
  );
  return z.array(marketAreaSchema).parse(data);
}

const marketCountSchema = z.object({
  provider_key: z.string(),
  area_key: z.string(),
  industry_key: z.string(),
  band: z.number().int().min(0).max(4),
  place_count: z.number().int(),
  observed_at: z.string(),
  retain_until: z.string(),
  is_synthetic: z.boolean(),
});
export type MarketCountRow = z.infer<typeof marketCountSchema>;

export async function fetchMarketCounts(client: SupabaseClient, orgId: string, areaKey: string): Promise<MarketCountRow[]> {
  const data = check(
    "market_counts",
    await client
      .from("market_counts")
      .select("provider_key, area_key, industry_key, band, place_count, observed_at, retain_until, is_synthetic")
      .eq("organisation_id", orgId)
      .eq("area_key", areaKey)
      .gt("retain_until", new Date().toISOString())
      .limit(2000),
  );
  return z.array(marketCountSchema).parse(data);
}

export const MARKET_RUN_COLUMNS =
  "id, provider_key, status, area_keys, industry_keys, recount, cells_total, cells_done, cells_fresh, cells_failed, budget_micros, cost_micros, failure_reason, is_synthetic, created_at, started_at, finished_at";

const marketRunSchema = z.object({
  id: z.uuid(),
  provider_key: z.string(),
  status: z.enum(["queued", "running", "completed", "failed", "cancelled"]),
  area_keys: z.array(z.string()),
  industry_keys: z.array(z.string()),
  recount: z.boolean(),
  cells_total: z.number().int(),
  cells_done: z.number().int(),
  cells_fresh: z.number().int(),
  cells_failed: z.number().int(),
  budget_micros: z.coerce.number(),
  cost_micros: z.coerce.number(),
  failure_reason: z.string().nullable(),
  is_synthetic: z.boolean(),
  created_at: z.string(),
  started_at: z.string().nullable(),
  finished_at: z.string().nullable(),
});
export type MarketRunRow = z.infer<typeof marketRunSchema>;

export async function fetchMarketMapRuns(client: SupabaseClient, orgId: string, limit = 20): Promise<MarketRunRow[]> {
  const data = check(
    "market_map_runs",
    await client
      .from("market_map_runs")
      .select(MARKET_RUN_COLUMNS)
      .eq("organisation_id", orgId)
      .order("created_at", { ascending: false })
      .limit(limit),
  );
  return z.array(marketRunSchema).parse(data);
}

const marketProviderSchema = z.object({
  id: z.uuid(),
  key: z.string(),
  name: z.string(),
  kind: z.enum(PROVIDER_KINDS),
  is_synthetic: z.boolean(),
  fx_rate_to_aud: z.coerce.number(),
  provider_capabilities: z.array(
    z.object({
      capability: z.string(),
      is_enabled: z.boolean(),
      cost_micros_per_request: z.coerce.number(),
      permitted_uses: z.array(z.string()),
      may_store: z.boolean(),
      retention_days: z.number().int().nullable(),
    }),
  ),
});

export interface MarketProvider {
  id: string;
  key: string;
  name: string;
  isSynthetic: boolean;
  /** AUD micros per count. */
  priceMicros: number;
  /** Why it cannot run a market map, or null when it can. */
  blocked: string | null;
}

/** Approved providers offering count_places, with whether their licence allows a run. */
export async function fetchMarketMapProviders(client: SupabaseClient, orgId: string): Promise<MarketProvider[]> {
  const data = check(
    "provider_configs",
    await client
      .from("provider_configs")
      .select(
        "id, key, name, kind, is_synthetic, fx_rate_to_aud, provider_capabilities(capability, is_enabled, cost_micros_per_request, permitted_uses, may_store, retention_days)",
      )
      .eq("organisation_id", orgId)
      .eq("status", "approved")
      .eq("provider_capabilities.capability", "count_places")
      .order("priority"),
  );
  return z
    .array(marketProviderSchema)
    .parse(data)
    .flatMap((p) => {
      const cap = p.provider_capabilities[0];
      if (!cap || !cap.is_enabled) return [];
      const blocked = !cap.permitted_uses.includes("analysis")
        ? "Its licence does not permit analysis."
        : !cap.may_store || cap.retention_days === null
          ? "Its licence does not permit storing counts."
          : null;
      return [
        {
          id: p.id,
          key: p.key,
          name: p.name,
          isSynthetic: p.is_synthetic,
          priceMicros: Math.round(cap.cost_micros_per_request * p.fx_rate_to_aud),
          blocked,
        },
      ];
    });
}

// ---------------------------------------------------------------------------
// Place sweeps and the low-rated finder
// ---------------------------------------------------------------------------

export const PLACE_SWEEP_RUN_COLUMNS =
  "id, provider_key, kind, status, area_key, industry_keys, min_rating, max_rating, max_depth, cells_total, cells_done, cells_split, cells_capped, cells_failed, places_found, places_flagged, budget_micros, cost_micros, failure_reason, is_synthetic, created_at, started_at, finished_at";

const placeSweepRunSchema = z.object({
  id: z.uuid(),
  provider_key: z.string(),
  kind: z.enum(["ids", "rated"]),
  status: z.enum(["queued", "running", "completed", "failed", "cancelled"]),
  area_key: z.string(),
  industry_keys: z.array(z.string()),
  min_rating: z.coerce.number().nullable(),
  max_rating: z.coerce.number().nullable(),
  max_depth: z.number().int(),
  cells_total: z.number().int(),
  cells_done: z.number().int(),
  cells_split: z.number().int(),
  cells_capped: z.number().int(),
  cells_failed: z.number().int(),
  places_found: z.number().int(),
  places_flagged: z.number().int(),
  budget_micros: z.coerce.number(),
  cost_micros: z.coerce.number(),
  failure_reason: z.string().nullable(),
  is_synthetic: z.boolean(),
  created_at: z.string(),
  started_at: z.string().nullable(),
  finished_at: z.string().nullable(),
});
export type PlaceSweepRunRow = z.infer<typeof placeSweepRunSchema>;

export async function fetchPlaceSweepRuns(client: SupabaseClient, orgId: string, limit = 20): Promise<PlaceSweepRunRow[]> {
  const data = check(
    "place_sweep_runs",
    await client
      .from("place_sweep_runs")
      .select(PLACE_SWEEP_RUN_COLUMNS)
      .eq("organisation_id", orgId)
      .order("created_at", { ascending: false })
      .limit(limit),
  );
  return z.array(placeSweepRunSchema).parse(data);
}

const sweepProviderSchema = z.object({
  id: z.uuid(),
  key: z.string(),
  name: z.string(),
  kind: z.enum(PROVIDER_KINDS),
  is_synthetic: z.boolean(),
  store_place_ids: z.boolean(),
  fx_rate_to_aud: z.coerce.number(),
  provider_capabilities: z.array(
    z.object({
      capability: z.string(),
      is_enabled: z.boolean(),
      cost_micros_per_request: z.coerce.number(),
      permitted_uses: z.array(z.string()),
      may_store: z.boolean(),
      retention_days: z.number().int().nullable(),
    }),
  ),
});

export interface SweepProviderOption {
  /** AUD micros per call; null when the provider does not offer this kind. */
  priceMicros: number | null;
  /** Why this kind cannot run on the provider, or null when it can. */
  blocked: string | null;
}

export interface SweepProvider {
  id: string;
  key: string;
  name: string;
  isSynthetic: boolean;
  ids: SweepProviderOption;
  rated: SweepProviderOption;
}

/** Approved providers offering either sweep, with whether their licence allows each. */
export async function fetchPlaceSweepProviders(client: SupabaseClient, orgId: string): Promise<SweepProvider[]> {
  const data = check(
    "provider_configs",
    await client
      .from("provider_configs")
      .select(
        "id, key, name, kind, is_synthetic, store_place_ids, fx_rate_to_aud, provider_capabilities(capability, is_enabled, cost_micros_per_request, permitted_uses, may_store, retention_days)",
      )
      .eq("organisation_id", orgId)
      .eq("status", "approved")
      .in("provider_capabilities.capability", ["sweep_place_ids", "find_rated_places"])
      .order("priority"),
  );
  return z
    .array(sweepProviderSchema)
    .parse(data)
    .flatMap((p) => {
      const option = (capability: string, use: "discovery" | "analysis"): SweepProviderOption => {
        const cap = p.provider_capabilities.find((c) => c.capability === capability);
        if (!cap || !cap.is_enabled) return { priceMicros: null, blocked: "The provider does not offer this search." };
        const priceMicros = Math.round(cap.cost_micros_per_request * p.fx_rate_to_aud);
        if (!p.store_place_ids) return { priceMicros, blocked: "Its licence does not allow storing place IDs." };
        if (!cap.permitted_uses.includes(use)) return { priceMicros, blocked: `Its licence does not permit ${use}.` };
        if (use === "analysis" && (!cap.may_store || cap.retention_days === null)) {
          return { priceMicros, blocked: "Its licence does not permit storing results." };
        }
        return { priceMicros, blocked: null };
      };
      const ids = option("sweep_place_ids", "discovery");
      const rated = option("find_rated_places", "analysis");
      if (ids.priceMicros === null && rated.priceMicros === null) return [];
      return [{ id: p.id, key: p.key, name: p.name, isSynthetic: p.is_synthetic, ids, rated }];
    });
}

const lowRatedPlaceSchema = z.object({
  provider_key: z.string(),
  place_id: z.string(),
  industry_key: z.string(),
  max_rating: z.coerce.number(),
  observed_at: z.string(),
  retain_until: z.string(),
  is_synthetic: z.boolean(),
  known_places: z.object({
    business_id: z.uuid().nullable(),
    businesses: z.object({ id: z.uuid(), display_name: z.string(), suburb: z.string().nullable() }).nullable(),
  }),
});
export type LowRatedPlaceRow = z.infer<typeof lowRatedPlaceSchema>;

/** Unexpired low-rated flags, newest first, with the CRM business when the place is linked. */
export async function fetchLowRatedPlaces(client: SupabaseClient, orgId: string, limit = 500): Promise<LowRatedPlaceRow[]> {
  const data = check(
    "place_rating_flags",
    await client
      .from("place_rating_flags")
      .select(
        "provider_key, place_id, industry_key, max_rating, observed_at, retain_until, is_synthetic, known_places!inner(business_id, businesses(id, display_name, suburb))",
      )
      .eq("organisation_id", orgId)
      .gt("retain_until", new Date().toISOString())
      .order("observed_at", { ascending: false })
      .limit(limit),
  );
  return z.array(lowRatedPlaceSchema).parse(data);
}

const placeSweepSummarySchema = z.object({
  places: z.number().int(),
  linked: z.number().int(),
  flagged: z.number().int(),
  by_industry: z.array(
    z.object({
      industry_key: z.string(),
      is_synthetic: z.boolean(),
      places: z.number().int(),
      linked: z.number().int(),
      flagged: z.number().int(),
    }),
  ),
});
export type PlaceSweepSummary = z.infer<typeof placeSweepSummarySchema>;

export async function fetchPlaceSweepSummary(client: SupabaseClient, orgId: string): Promise<PlaceSweepSummary> {
  const data = check("get_place_sweep_summary", await client.rpc("get_place_sweep_summary", { p_organisation_id: orgId }));
  return placeSweepSummarySchema.parse(data);
}

/* -------------------------------------------------------------------------- */
/* Website orders (owner decision of 2026-12-16)                               */
/* -------------------------------------------------------------------------- */

export const orderPageSettingsSchema = z.object({
  enabled: z.boolean(),
  base_url: z.string().nullable(),
  changed_at: z.string(),
});
export type OrderPageSettings = z.infer<typeof orderPageSettingsSchema>;

export async function fetchOrderPageSettings(client: SupabaseClient, orgId: string): Promise<OrderPageSettings | null> {
  const data = check(
    "order_page_settings",
    await client.from("order_page_settings").select("enabled, base_url, changed_at").eq("organisation_id", orgId).maybeSingle(),
  );
  return data ? orderPageSettingsSchema.parse(data) : null;
}

export const ORDER_STATUSES = ["received", "in_review", "accepted", "declined", "cancelled"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const REVIEW_ORDER_COLUMNS =
  "id, order_number, business_id, status, contact_name, contact_email, contact_phone, contact_role, message, contact_id, " +
  "unit_price_cents, gst_rate_bps, item_count, is_test, is_synthetic, decision_reason, decided_by, decided_at, " +
  "client_ip, client_user_agent, created_at, updated_at";
export const reviewOrderRowSchema = z.object({
  id: z.uuid(),
  order_number: z.number().int(),
  business_id: z.uuid(),
  status: z.enum(ORDER_STATUSES),
  contact_name: z.string(),
  contact_email: z.string(),
  contact_phone: z.string().nullable(),
  contact_role: z.string().nullable(),
  message: z.string().nullable(),
  contact_id: z.uuid().nullable(),
  unit_price_cents: z.number().int(),
  gst_rate_bps: z.number().int(),
  item_count: z.number().int(),
  is_test: z.boolean(),
  is_synthetic: z.boolean(),
  decision_reason: z.string().nullable(),
  decided_by: z.uuid().nullable(),
  decided_at: z.string().nullable(),
  client_ip: z.string().nullable(),
  client_user_agent: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type ReviewOrderRow = z.infer<typeof reviewOrderRowSchema>;

const ORDER_DECISIONS = ["pending", "accepted", "declined"] as const;
const orderItemDecisionsSchema = z.object({
  items: z.array(z.object({ decision: z.enum(ORDER_DECISIONS), flagged: z.boolean() })),
});

export async function fetchReviewOrders(client: SupabaseClient, orgId: string, status?: OrderStatus) {
  let q = client
    .from("review_orders")
    .select(`${REVIEW_ORDER_COLUMNS}, ${BUSINESS_EMBED}, items:review_order_items(decision, flagged)`)
    .eq("organisation_id", orgId)
    .order("created_at", { ascending: false })
    .limit(200);
  if (status) q = q.eq("status", status);
  return z
    .array(reviewOrderRowSchema.extend(businessEmbedSchema.shape).extend(orderItemDecisionsSchema.shape))
    .parse(check("review_orders", await q))
    .map(({ items, ...row }) => ({
      ...withBusinessName(row),
      accepted_count: items.filter((i) => i.decision === "accepted").length,
      declined_count: items.filter((i) => i.decision === "declined").length,
      pending_count: items.filter((i) => i.decision === "pending").length,
      flagged_count: items.filter((i) => i.flagged).length,
    }));
}
export type ReviewOrderListRow = Awaited<ReturnType<typeof fetchReviewOrders>>[number];

export const reviewOrderItemSchema = z.object({
  id: z.uuid(),
  review_id: z.uuid().nullable(),
  provider_review_id: z.string(),
  rating: z.number().int(),
  published_at: z.string(),
  author_label: z.string().nullable(),
  assessment_id: z.uuid().nullable(),
  flagged: z.boolean(),
  decision: z.enum(ORDER_DECISIONS),
  decision_reason: z.string().nullable(),
  decided_by: z.uuid().nullable(),
  decided_at: z.string().nullable(),
  review: z.object({ review_text: z.string().nullable(), current_assessment_id: z.uuid().nullable() }).nullable(),
});

export const orderAssessmentSchema = z.object({
  id: z.uuid(),
  classification: z.string(),
  eligibility: z.string(),
  verification_status: z.enum(["unverified", "confirmed", "corrected"]),
  verified_classification: z.string().nullable(),
  verified_eligibility: z.string().nullable(),
  reasons: z.array(z.string()),
  evidence: z.array(z.object({ rule: z.string(), label: z.string(), start: z.number().int(), end: z.number().int() })),
});

export interface ReviewOrderDetail {
  order: ReviewOrderRow;
  business: { id: string; display_name: string; suburb: string | null; state: string | null; is_synthetic: boolean };
  items: (z.infer<typeof reviewOrderItemSchema> & {
    assessment: z.infer<typeof orderAssessmentSchema> | null;
    /** A person verified the review as a potential policy breach: it may be accepted. */
    acceptable: boolean;
  })[];
  opportunity: { id: string; status: string } | null;
  negotiation: { id: string; status: string } | null;
  conversation: { id: string } | null;
}

export async function fetchReviewOrder(client: SupabaseClient, orderId: string): Promise<ReviewOrderDetail | null> {
  const id = z.uuid().parse(orderId);
  const row = check(
    "review_orders",
    await client
      .from("review_orders")
      .select(`${REVIEW_ORDER_COLUMNS}, business:businesses(id, display_name, suburb, state, is_synthetic)`)
      .eq("id", id)
      .maybeSingle(),
  );
  if (!row) return null;
  const parsed = reviewOrderRowSchema
    .extend({
      business: z.object({
        id: z.uuid(),
        display_name: z.string(),
        suburb: z.string().nullable(),
        state: z.string().nullable(),
        is_synthetic: z.boolean(),
      }),
    })
    .parse(row);
  const { business, ...order } = parsed;
  const items = z.array(reviewOrderItemSchema).parse(
    check(
      "review_order_items",
      await client
        .from("review_order_items")
        .select(
          "id, review_id, provider_review_id, rating, published_at, author_label, assessment_id, flagged, decision, decision_reason, " +
            "decided_by, decided_at, review:review_cache(review_text, current_assessment_id)",
        )
        .eq("order_id", id)
        .order("published_at", { ascending: false }),
    ),
  );
  const assessmentIds = [...new Set(items.map((i) => i.review?.current_assessment_id).filter((x): x is string => Boolean(x)))];
  const [assessments, opportunity, negotiation, conversation] = await Promise.all([
    assessmentIds.length
      ? client
          .from("review_assessments")
          .select("id, classification, eligibility, verification_status, verified_classification, verified_eligibility, reasons, evidence")
          .in("id", assessmentIds)
          .then((r) => z.array(orderAssessmentSchema).parse(check("review_assessments", r)))
      : Promise.resolve([]),
    client
      .from("opportunities")
      .select("id, status")
      .eq("business_id", business.id)
      .maybeSingle()
      .then((r) => z.object({ id: z.uuid(), status: z.string() }).nullable().parse(check("opportunities", r))),
    client
      .from("negotiations")
      .select("id, status")
      .eq("business_id", business.id)
      .order("created_at", { ascending: false })
      .limit(1)
      .then((r) => z.array(z.object({ id: z.uuid(), status: z.string() })).parse(check("negotiations", r))[0] ?? null),
    client
      .from("conversations")
      .select("id")
      .eq("business_id", business.id)
      .order("created_at", { ascending: false })
      .limit(1)
      .then((r) => z.array(z.object({ id: z.uuid() })).parse(check("conversations", r))[0] ?? null),
  ]);
  const byId = new Map(assessments.map((a) => [a.id, a]));
  return {
    order,
    business,
    items: items.map((i) => {
      const assessment = (i.review?.current_assessment_id && byId.get(i.review.current_assessment_id)) || null;
      return {
        ...i,
        assessment,
        acceptable: Boolean(
          i.review_id && assessment && assessment.verification_status !== "unverified" && assessment.verified_eligibility === "potentially_eligible",
        ),
      };
    }),
    opportunity,
    negotiation,
    conversation,
  };
}
