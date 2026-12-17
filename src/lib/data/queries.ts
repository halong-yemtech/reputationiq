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

export type ActivityRow = z.infer<typeof activityEventSchema>;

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

/** Columns every deployed database has (before the outreach programme migration). */
export const LEGACY_EMAIL_CAMPAIGN_COLUMNS =
  "id, name, description, status, sending_identity_id, audience, daily_send_limit, max_recipients, budget_micros, send_window_start, send_window_end, send_days, skip_public_holidays, test_mode, approval_hash, submitted_by, submitted_at, approved_by, approved_at, activated_at, pause_reason, status_note, is_synthetic, created_by, created_at, updated_at";
/** With the outreach programme (20261217000100): kind, cycle and ramp position. */
export const EMAIL_CAMPAIGN_COLUMNS = `${LEGACY_EMAIL_CAMPAIGN_COLUMNS}, kind, current_cycle, ramp_level`;

/**
 * True when a query failed because the database does not have a column or function yet
 * (a migration not applied to this database): the caller falls back or shows the feature
 * as unavailable instead of failing the page.
 */
export function isMissingSchema(error: unknown): boolean {
  if (!(error instanceof QueryError)) return false;
  return (
    ["42703", "42883", "PGRST202", "PGRST204", "42P01"].includes(error.code ?? "") ||
    /does not exist|could not find the function|schema cache/i.test(error.message)
  );
}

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
  // Outreach programme (20261217000100); defaults when the database predates it.
  kind: z.enum(["sequence", "programme"]).default("sequence"),
  current_cycle: z.number().int().default(0),
  ramp_level: z.number().int().default(1),
});
export type EmailCampaignRow = z.infer<typeof emailCampaignRowSchema>;

export async function fetchEmailCampaigns(client: SupabaseClient, orgId: string): Promise<EmailCampaignRow[]> {
  const run = async (columns: string) =>
    check(
      "email_campaigns",
      await client.from("email_campaigns").select(columns).eq("organisation_id", orgId).order("created_at", { ascending: false }),
    );
  let data: unknown;
  try {
    data = await run(EMAIL_CAMPAIGN_COLUMNS);
  } catch (error) {
    if (!isMissingSchema(error)) throw error;
    data = await run(LEGACY_EMAIL_CAMPAIGN_COLUMNS);
  }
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
export async function fetchEmailCampaign(client: SupabaseClient, orgId: string, id: string) {
  const one = async (columns: string) =>
    check("email_campaigns", await client.from("email_campaigns").select(columns).eq("organisation_id", orgId).eq("id", id).maybeSingle());
  let c: unknown;
  try {
    c = await one(EMAIL_CAMPAIGN_COLUMNS);
  } catch (error) {
    if (!isMissingSchema(error)) throw error;
    c = await one(LEGACY_EMAIL_CAMPAIGN_COLUMNS);
  }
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

/* -------------------------------------------------------------------------- */
/* Outreach programme (docs/OUTREACH_PROGRAMME.md; 20261217000100).           */
/* -------------------------------------------------------------------------- */

const count = z.number().int();
const funnelCounts = {
  enrolled: count,
  sent: count,
  delivered: count,
  bounced: count,
  complained: count,
  opened: count,
  clicked: count,
  visited: count,
  replied: count,
  ordered: count,
};

export const rampLogRowSchema = z.object({
  day: z.string(),
  previous_level: count,
  level: count,
  level_cap: count,
  day_cap: count,
  limited_by: z.string(),
  sent: count,
  delivered: count,
  hard_bounced: count,
  complained: count,
  bounce_bp: count,
  complaint_bp: count,
  decision: z.enum(["start", "up", "down", "hold"]),
  reason: z.string(),
});
export type RampLogRow = z.infer<typeof rampLogRowSchema>;

export const outreachProgrammeSchema = z.object({
  campaign_id: z.uuid(),
  status: z.string(),
  test_mode: z.boolean(),
  cycle: z.object({
    current: count,
    started_at: z.string().nullable(),
    completed_at: z.string().nullable(),
    next_cycle_on: z.string().nullable(),
  }),
  template: z.object({
    template_id: z.uuid().nullable(),
    name: z.string().nullable(),
    latest_version_id: z.uuid().nullable(),
    latest_version: count.nullable(),
  }),
  queue: z.object({
    total: count,
    pending: count,
    enrolled: count,
    skipped: count,
    by_reason: z.array(z.object({ reason: z.string(), count })),
  }),
  today: z.object({
    date: z.string(),
    is_business_day: z.boolean(),
    level: count,
    level_cap: count,
    ceiling: count,
    identity_cap: count.nullable(),
    cap: count,
    limited_by: z.string(),
    hourly_batch: count,
    enrolled: count,
    enrolled_this_hour: count,
    sent: count,
  }),
  ramp: z.object({
    level: count,
    levels: z.array(count),
    level_since: z.string().nullable(),
    evaluated_today: z.boolean(),
    next_evaluation_on: z.string(),
    log: z.array(rampLogRowSchema),
  }),
  health: z.object({
    sent: count,
    delivered: count,
    hard_bounced: count,
    complained: count,
    bounce_bp: count,
    complaint_bp: count,
  }),
  budget: z.object({ budget_micros: numeric, cycle_spent_micros: numeric }),
  test_inbox: z.object({ live: z.boolean(), live_today: count, live_cap: count }),
  funnel: z.object({
    by_cycle: z.array(z.object({ cycle: count, queued: count, skipped: count, ...funnelCounts })),
    by_version: z.array(z.object({ template_version_id: z.uuid(), version: count, status: z.string(), ...funnelCounts })),
  }),
  projection: z.object({ remaining: count, business_days: count }),
});
export type OutreachProgramme = z.infer<typeof outreachProgrammeSchema>;

/** The programme page's data, or `null` when this database does not have the programme migration yet. */
export async function fetchOutreachProgramme(client: SupabaseClient, campaignId: string): Promise<OutreachProgramme | null> {
  try {
    const data = check("get_outreach_programme", await client.rpc("get_outreach_programme", { p_campaign_id: campaignId }));
    return outreachProgrammeSchema.parse(data);
  } catch (error) {
    if (isMissingSchema(error)) return null;
    throw error;
  }
}

export const exclusionRuleRowSchema = z.object({
  id: z.uuid(),
  kind: z.enum(["industry", "name_keyword", "domain", "domain_suffix", "chain"]),
  value: z.string(),
  reason_key: z.string(),
  label: z.string(),
  active: z.boolean(),
  match_count: count.nullable(),
  counted_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type ExclusionRuleRow = z.infer<typeof exclusionRuleRowSchema>;

/** The organisation's exclusion rules, or `null` when this database does not have them yet. */
export async function fetchOutreachExclusionRules(client: SupabaseClient, orgId: string): Promise<ExclusionRuleRow[] | null> {
  try {
    const data = check("list_outreach_exclusion_rules", await client.rpc("list_outreach_exclusion_rules", { p_organisation_id: orgId }));
    return z.array(exclusionRuleRowSchema).parse(data);
  } catch (error) {
    if (isMissingSchema(error)) return null;
    throw error;
  }
}

export const programmePreviewSchema = z.object({
  audience: count,
  eligible: count,
  skipped: z.array(z.object({ reason: z.string(), count })),
  ceiling: count,
  identity_cap: count.nullable(),
  first_day_cap: count,
  projected_business_days: count,
});
export type ProgrammePreview = z.infer<typeof programmePreviewSchema>;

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
export const timeCursorSchema = z.object({ created_at: z.string(), id: z.uuid() });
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
      .limit(500),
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
// Shared helpers for money and the embedded business name
// -----------------------------------------------------------------------------
const cents = z.coerce.number().int();
/** Embedded business name (many-to-one), fetched in the same request as the row. */
const BUSINESS_EMBED = "business:businesses(display_name)";
const businessEmbedSchema = z.object({ business: z.object({ display_name: z.string() }).nullable() });
const withBusinessName = <T extends z.infer<typeof businessEmbedSchema>>({ business, ...rest }: T) => ({
  ...rest,
  business_name: business?.display_name ?? "Unknown business",
});

// ---------------------------------------------------------------------------
// Phase 7: banking, invoices and payments
// ---------------------------------------------------------------------------
export const INVOICE_STATUSES = ["draft", "issued", "sent", "partially_paid", "paid", "overdue", "disputed", "cancelled", "written_off"] as const;
export const OPEN_INVOICE_STATUSES = ["issued", "sent", "partially_paid", "overdue", "disputed"] as const;

export const INVOICE_LIST_COLUMNS =
  "id, invoice_number, number_label, order_id, business_id, status, title, issue_date, due_date, customer, subtotal_cents, gst_cents, total_cents, paid_cents, payment_reference, reminders_paused, payment_arrangement, is_synthetic, created_at";

const customerSchema = z.object({ business_name: z.string().optional(), legal_name: z.string().nullable().optional(), abn: z.string().nullable().optional(), address: z.string().optional() }).loose();

export const invoiceListRowSchema = z.object({
  id: z.uuid(),
  invoice_number: z.number().int().nullable(),
  number_label: z.string().nullable(),
  order_id: z.uuid().nullable(),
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
export const invoiceDetailSchema = z.object({
  invoice: invoiceListRowSchema.extend({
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
  order_label: z.string().nullable(),
  lines: z.array(
    z.object({
      id: z.uuid(),
      order_item_id: z.uuid(),
      description: z.string(),
      quantity: z.number().int(),
      unit_price_cents: cents,
      line_amount_cents: cents,
      released: z.boolean(),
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

// -----------------------------------------------------------------------------
// Global search: businesses, orders and invoices
// -----------------------------------------------------------------------------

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
  orders: z.array(
    z.object({
      id: z.uuid(),
      label: z.string(),
      business_id: z.uuid(),
      business_name: z.string(),
      contact_name: z.string().nullable(),
      status: z.string(),
      is_test: z.boolean(),
    }),
  ),
  invoices: z.array(
    z.object({
      id: z.uuid(),
      label: z.string().nullable(),
      business_id: z.uuid().nullable(),
      business_name: z.string().nullable(),
      order_id: z.uuid().nullable(),
      status: z.string(),
      total_cents: z.coerce.number().int(),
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
// Perth data POC: open-data imports and Google place links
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
