import { z } from "zod";
import { ROLE_KEYS } from "@/lib/auth/permissions";
import { AUTOMATION_CONTROL_KEYS } from "@/lib/jobs/types";
import { INDUSTRY_KEYS, STATE_CODES } from "@/lib/discovery/reference";
import { DATASET_KEYS } from "@/lib/imports/datasets";
import { ACTOR_TYPES } from "@/lib/events/envelope";
import { CLASSIFICATIONS } from "@/lib/intelligence/classification";
import { scoringConfigSchema } from "@/lib/intelligence/scoring";
import { audToCents, audToMicros } from "@/lib/money";
import { isValidAbn } from "@/lib/identity/abn";
import type { PricingConfig } from "@/lib/commercial/pricing";

/**
 * Input schemas shared by forms (React Hook Form + zodResolver) and Server
 * Actions. The database re-validates everything; these give fast, friendly
 * feedback and reject malformed input before any network call.
 */
export const REASON_MIN = 5;
export const REASON_MAX = 500;

const reason = z
  .string()
  .trim()
  .min(REASON_MIN, `Please give a reason of at least ${REASON_MIN} characters.`)
  .max(REASON_MAX, `Keep it under ${REASON_MAX} characters.`);
const optionalNote = z.string().trim().max(REASON_MAX).optional();

export const signInSchema = z.object({
  email: z.email("Enter a valid email address.").trim().toLowerCase(),
  password: z.string().min(1, "Enter your password."),
  next: z.string().optional(),
});

export const setAutomationControlSchema = z
  .object({
    organisationId: z.uuid(),
    controlKey: z.enum(AUTOMATION_CONTROL_KEYS),
    paused: z.boolean(),
    reason: optionalNote,
  })
  .refine((v) => v.paused || (v.reason?.length ?? 0) >= REASON_MIN, {
    path: ["reason"],
    message: `Explain why it is safe to resume (at least ${REASON_MIN} characters).`,
  });

export const requestSelfTestSchema = z.object({
  organisationId: z.uuid(),
  simulatedFailures: z.coerce.number().int().min(0).max(5),
});

export const retryDeadLetterSchema = z.object({ deadLetterId: z.uuid(), note: optionalNote });
export const discardDeadLetterSchema = z.object({ deadLetterId: z.uuid(), note: reason });

export const resetCircuitBreakerSchema = z.object({
  organisationId: z.uuid(),
  dependencyKey: z.string().regex(/^[a-z][a-z0-9_]*:[a-z0-9_.-]+$/),
  note: reason,
});

export const EXCEPTION_STATUSES = ["open", "acknowledged", "resolved", "dismissed"] as const;

export const updateExceptionStatusSchema = z
  .object({ exceptionId: z.uuid(), status: z.enum(EXCEPTION_STATUSES), note: optionalNote })
  .refine((v) => !["resolved", "dismissed"].includes(v.status) || (v.note?.length ?? 0) >= 1, {
    path: ["note"],
    message: "Add a note explaining the resolution.",
  });

export const addMemberSchema = z.object({
  organisationId: z.uuid(),
  email: z.email("Enter a valid email address.").trim().toLowerCase(),
  roleKey: z.enum(ROLE_KEYS),
});

export const updateMembershipSchema = z.object({
  membershipId: z.uuid(),
  roleKey: z.enum(ROLE_KEYS),
  status: z.enum(["active", "suspended"]),
});

/** Allows only same-origin relative paths (prevents open redirects after sign-in). */
export function safeNextPath(value: string | null | undefined, fallback = "/"): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return fallback;
  try {
    const url = new URL(value, "http://localhost");
    if (url.origin !== "http://localhost") return fallback;
    return `${url.pathname}${url.search}`;
  } catch {
    return fallback;
  }
}

export function fieldErrors(error: z.ZodError): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const key = issue.path.map(String).join(".") || "form";
    (out[key] ??= []).push(issue.message);
  }
  return out;
}

// =============================================================================
// Phase 2: discovery, businesses and providers
// =============================================================================

/** Optional whole number entered as text ("" -> undefined). */
const optionalInt = (label: string, min: number, max: number) =>
  z
    .string()
    .trim()
    .refine((v) => v === "" || (/^\d+$/.test(v) && Number(v) >= min && Number(v) <= max), {
      message: `${label} must be a whole number from ${min} to ${max}.`,
    });
const requiredInt = (label: string, min: number, max: number) =>
  z
    .string()
    .trim()
    .refine((v) => /^\d+$/.test(v) && Number(v) >= min && Number(v) <= max, {
      message: `${label} must be a whole number from ${min} to ${max}.`,
    });
const optionalDecimal = (label: string, min: number, max: number) =>
  z
    .string()
    .trim()
    .refine((v) => v === "" || (/^\d+(\.\d+)?$/.test(v) && Number(v) >= min && Number(v) <= max), {
      message: `${label} must be a number from ${min} to ${max}.`,
    });
const audAmount = (label: string, { min = 0, required = true } = {}) =>
  z
    .string()
    .trim()
    .refine((v) => (!required && v === "") || (audToMicros(v) !== null && audToMicros(v)! >= min), {
      message: `${label} must be an amount in dollars, such as 25 or 0.032.`,
    });

/** "2000, 2150 2750" -> ["2000", "2150", "2750"] (commas or whitespace). */
export function splitList(value: string | undefined): string[] {
  return (value ?? "").split(/[\s,]+/).filter(Boolean);
}

export const SCHEDULE_MODES = ["on_demand", "scheduled", "continuous"] as const;

export const campaignFormSchema = z
  .object({
    organisationId: z.uuid(),
    campaignId: z.uuid().optional(),
    name: z.string().trim().min(3, "At least 3 characters.").max(120),
    description: z.string().trim().max(1000),
    providerConfigId: z.uuid("Choose a data provider."),
    fallbackProviderConfigId: z.string(),
    states: z.array(z.string()).min(1, "Choose at least one state or territory."),
    industryKeys: z.array(z.string()).min(1, "Choose at least one industry."),
    city: z.string().trim().max(80),
    suburb: z.string().trim().max(80),
    postcodes: z.string().trim().max(400),
    keyword: z.string().trim().max(80),
    categories: z.string().trim().max(800),
    minRating: optionalDecimal("Minimum rating", 1, 5),
    maxRating: optionalDecimal("Maximum rating", 1, 5),
    minReviews: optionalInt("Minimum reviews", 0, 1_000_000),
    maxReviews: optionalInt("Maximum reviews", 0, 1_000_000),
    scheduleMode: z.enum(SCHEDULE_MODES),
    scheduleIntervalMinutes: optionalInt("Interval", 15, 43_200),
    pageSize: requiredInt("Results per page", 1, 50),
    maxPagesPerSegment: requiredInt("Pages per segment", 1, 100),
    runBudgetAud: audAmount("Budget per run", { min: 1 }),
    incremental: z.boolean(),
  })
  .superRefine((v, ctx) => {
    if (v.fallbackProviderConfigId && v.fallbackProviderConfigId === v.providerConfigId) {
      ctx.addIssue({ code: "custom", path: ["fallbackProviderConfigId"], message: "Choose a different provider as the fallback." });
    }
    if (v.scheduleMode !== "on_demand") {
      const minimum = v.scheduleMode === "scheduled" ? 60 : 15;
      if (v.scheduleIntervalMinutes === "" || Number(v.scheduleIntervalMinutes) < minimum) {
        ctx.addIssue({
          code: "custom",
          path: ["scheduleIntervalMinutes"],
          message: `Set an interval of at least ${minimum} minutes.`,
        });
      }
    }
  });
export type CampaignFormValues = z.infer<typeof campaignFormSchema>;

/** Form values -> criteria object for upsert_discovery_campaign (validated again there). */
export function campaignCriteria(v: CampaignFormValues): Record<string, unknown> {
  const criteria: Record<string, unknown> = { country: "AU", states: v.states, industry_keys: v.industryKeys };
  if (v.city) criteria.city = v.city;
  if (v.suburb) criteria.suburb = v.suburb;
  const postcodes = splitList(v.postcodes);
  if (postcodes.length) criteria.postcodes = postcodes;
  if (v.keyword) criteria.keyword = v.keyword;
  const categories = v.categories.split(",").map((c) => c.trim()).filter(Boolean);
  if (categories.length) criteria.categories = categories;
  if (v.minRating) criteria.min_rating = Number(v.minRating);
  if (v.maxRating) criteria.max_rating = Number(v.maxRating);
  if (v.minReviews) criteria.min_reviews = Number(v.minReviews);
  if (v.maxReviews) criteria.max_reviews = Number(v.maxReviews);
  return criteria;
}

export const setCampaignStatusSchema = z
  .object({ campaignId: z.uuid(), status: z.enum(["active", "paused", "archived"]), reason: optionalNote })
  .refine((v) => v.status !== "archived" || (v.reason?.length ?? 0) >= REASON_MIN, {
    path: ["reason"],
    message: `Say why the campaign is being archived (at least ${REASON_MIN} characters).`,
  });

export const startDiscoveryRunSchema = z.object({ campaignId: z.uuid(), ignoreFreshness: z.boolean() });

export const controlDiscoveryRunSchema = z
  .object({
    runId: z.uuid(),
    action: z.enum(["pause", "resume", "cancel"]),
    reason: optionalNote,
    additionalBudgetAud: z.string().trim().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.action === "cancel" && (v.reason?.length ?? 0) < REASON_MIN) {
      ctx.addIssue({ code: "custom", path: ["reason"], message: `Give a reason of at least ${REASON_MIN} characters.` });
    }
    if (v.additionalBudgetAud && audToMicros(v.additionalBudgetAud) === null) {
      ctx.addIssue({ code: "custom", path: ["additionalBudgetAud"], message: "Enter an amount in dollars, such as 2.50." });
    }
  });

export const mergeBusinessesSchema = z.object({ keepBusinessId: z.uuid(), mergeBusinessId: z.uuid(), reason });
export const resolveMatchCandidateSchema = z
  .object({ candidateId: z.uuid(), decision: z.enum(["merge", "distinct"]), note: optionalNote })
  .refine((v) => v.decision === "merge" || (v.note?.length ?? 0) >= REASON_MIN, {
    path: ["note"],
    message: `Say why they are different businesses (at least ${REASON_MIN} characters).`,
  });
export const requestBusinessRefreshSchema = z.object({
  businessId: z.uuid(),
  providerKey: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/).optional(),
});

export const BUSINESS_STATUSES = ["active", "merged", "archived", "all"] as const;
/** List order direction from the URL; anything else means the list's default. */
export const sortDirSchema = z.enum(["asc", "desc"]).optional().catch(undefined);

const filterKey = z.string().max(60).regex(/^[a-z][a-z0-9_]*$/).optional().catch(undefined);

/** Live activity: the event type's domain, the record type and who acted. */
export const activityFiltersSchema = z.object({
  domain: filterKey,
  entity_type: filterKey,
  actor_type: z.enum(ACTOR_TYPES).optional().catch(undefined),
  dir: sortDirSchema,
});

/** Audit logs: the exact action, the record type and who acted. */
export const auditFiltersSchema = z.object({
  action: z.string().max(120).regex(/^[a-z][a-z0-9_.:-]*$/).optional().catch(undefined),
  entity_type: filterKey,
  actor_type: z.enum(ACTOR_TYPES).optional().catch(undefined),
  dir: sortDirSchema,
});

export const businessFiltersSchema = z.object({
  q: z.string().trim().max(120).optional().catch(undefined),
  sort: z.enum(["created", "name", "first_seen", "rating"]).optional().catch(undefined),
  dir: sortDirSchema,
  status: z.enum(BUSINESS_STATUSES).optional().catch(undefined),
  rating: z.enum(["none", "low", "mid", "good", "top"]).optional().catch(undefined),
  negative: z.enum(["yes", "no"]).optional().catch(undefined),
  email: z.enum(["yes", "no"]).optional().catch(undefined),
  website: z.enum(["yes", "no"]).optional().catch(undefined),
  site: z.enum(["active", "inactive", "not_found", "unknown", "none"]).optional().catch(undefined),
  stage: z
    .enum(["none", "contacted", "replied", "agreed", "documents", "submitted", "processing", "invoiced", "paid", "client"])
    .optional()
    .catch(undefined),
  synthetic: z.enum(["all", "synthetic", "real"]).optional().catch(undefined),
  state: z.string().regex(/^[A-Z]{2,3}$/).optional().catch(undefined),
  industry_key: z.string().regex(/^[a-z_]+$/).optional().catch(undefined),
  cursor: z.string().max(200).optional().catch(undefined),
});

// Providers -------------------------------------------------------------------

export const AUTH_TYPES = ["none", "api_key_header", "api_key_query", "bearer", "basic", "oauth2_client_credentials"] as const;
export const PAGINATION_METHODS = ["none", "cursor", "page_number", "offset_limit", "link_header"] as const;

export const capabilityFormSchema = z.object({
  capability: z.string(),
  isEnabled: z.boolean(),
  endpointPath: z.string().trim().max(300),
  httpMethod: z.enum(["GET", "POST"]),
  pagination: z.enum(PAGINATION_METHODS),
  costPerRequest: audAmount("Cost per request", { required: false }),
  permittedUses: z.array(z.string()),
  mayStore: z.boolean(),
  retentionDays: optionalInt("Retention", 1, 3650),
  freshnessHours: optionalDecimal("Freshness", 0, 8760),
  responseMapping: z.string().trim().max(8000),
  /** HTTP only: name/value pairs sent with each request, e.g. types.<industry> (validated again in SQL). */
  requestParams: z.string().trim().max(8000).default(""),
  /** Not edited in the form; carried through so saving keeps them. */
  paginationParams: z.string().max(8000).default(""),
});
export type CapabilityFormValues = z.infer<typeof capabilityFormSchema>;

export const providerFormSchema = z
  .object({
    organisationId: z.uuid(),
    providerConfigId: z.uuid().optional(),
    key: z.string().trim().toLowerCase().regex(/^[a-z][a-z0-9_]{1,39}$/, "Lowercase letters, digits and underscores; start with a letter."),
    kind: z.enum(["mock", "http"]),
    name: z.string().trim().min(2, "At least 2 characters.").max(120),
    priority: requiredInt("Priority", 0, 1000),
    baseUrl: z.string().trim().max(300),
    authType: z.enum(AUTH_TYPES),
    authParamName: z.string().trim().max(64),
    timeoutMs: requiredInt("Timeout", 1000, 25_000),
    rateLimitPerMinute: requiredInt("Requests per minute", 1, 6000),
    rateLimitPerDay: requiredInt("Requests per day", 1, 1_000_000),
    maxConcurrency: requiredInt("Concurrent requests", 1, 50),
    currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "Use a three-letter currency code."),
    fxRateToAud: optionalDecimal("Exchange rate", 0.0001, 10_000),
    dailyLimitAud: audAmount("Daily limit", { min: 1 }),
    monthlyLimitAud: audAmount("Monthly limit", { min: 1 }),
    storePlaceIds: z.boolean(),
    notes: z.string().trim().max(2000),
    mock: z.object({
      seed: requiredInt("Seed", 0, 2_147_483_647),
      businessesPerSegment: requiredInt("Businesses per segment", 1, 500),
      failureRate: optionalDecimal("Failure rate", 0, 1),
      rateLimitRate: optionalDecimal("Rate-limit rate", 0, 1),
      latencyMs: requiredInt("Latency", 0, 10_000),
      duplicateRate: optionalDecimal("Duplicate rate", 0, 1),
      missingReviewRate: optionalDecimal("Missing review rate", 0, 1),
      downtime: z.boolean(),
    }),
    capabilities: z.array(capabilityFormSchema),
  })
  .superRefine((v, ctx) => {
    if (v.kind === "http" && !/^https:\/\//.test(v.baseUrl)) {
      ctx.addIssue({ code: "custom", path: ["baseUrl"], message: "Use an https:// address." });
    }
    if (v.currency !== "AUD" && !v.fxRateToAud) {
      ctx.addIssue({ code: "custom", path: ["fxRateToAud"], message: "Set the exchange rate to AUD." });
    }
    const daily = audToMicros(v.dailyLimitAud);
    const monthly = audToMicros(v.monthlyLimitAud);
    if (daily !== null && monthly !== null && monthly < daily) {
      ctx.addIssue({ code: "custom", path: ["monthlyLimitAud"], message: "The monthly limit must be at least the daily limit." });
    }
    v.capabilities.forEach((c, i) => {
      if (c.mayStore && !c.retentionDays) {
        ctx.addIssue({ code: "custom", path: ["capabilities", i, "retentionDays"], message: "Set how long data may be kept." });
      }
      if (c.responseMapping) {
        try {
          const parsed: unknown = JSON.parse(c.responseMapping);
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
        } catch {
          ctx.addIssue({ code: "custom", path: ["capabilities", i, "responseMapping"], message: "Enter a JSON object of field paths." });
        }
      }
      if (c.requestParams) {
        try {
          const parsed: unknown = JSON.parse(c.requestParams);
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
          if (Object.keys(parsed).length > 30) throw new Error("too many");
          for (const value of Object.values(parsed)) {
            if (!["string", "number", "boolean"].includes(typeof value) || String(value).length > 200) throw new Error("bad value");
          }
        } catch {
          ctx.addIssue({
            code: "custom",
            path: ["capabilities", i, "requestParams"],
            message: "Enter a JSON object of up to 30 names with short text, number or true/false values.",
          });
        }
      }
    });
  });
export type ProviderFormValues = z.infer<typeof providerFormSchema>;

/** Form values -> config object for upsert_provider_config (validated again there). */
export function providerConfigPayload(v: ProviderFormValues): Record<string, unknown> {
  const rate = (s: string) => (s === "" ? 0 : Number(s));
  return {
    key: v.key,
    kind: v.kind,
    name: v.name,
    priority: Number(v.priority),
    base_url: v.kind === "http" ? v.baseUrl : null,
    auth_type: v.kind === "http" ? v.authType : "none",
    auth_param_name: v.kind === "http" && v.authParamName ? v.authParamName : null,
    timeout_ms: Number(v.timeoutMs),
    rate_limit_per_minute: Number(v.rateLimitPerMinute),
    rate_limit_per_day: Number(v.rateLimitPerDay),
    max_concurrency: Number(v.maxConcurrency),
    currency: v.currency,
    fx_rate_to_aud: v.currency === "AUD" ? 1 : Number(v.fxRateToAud),
    daily_limit_micros: audToMicros(v.dailyLimitAud),
    monthly_limit_micros: audToMicros(v.monthlyLimitAud),
    store_place_ids: v.storePlaceIds,
    notes: v.notes || null,
    mock_settings:
      v.kind === "mock"
        ? {
            seed: Number(v.mock.seed),
            businesses_per_segment: Number(v.mock.businessesPerSegment),
            failure_rate: rate(v.mock.failureRate),
            rate_limit_rate: rate(v.mock.rateLimitRate),
            latency_ms: Number(v.mock.latencyMs),
            duplicate_rate: rate(v.mock.duplicateRate),
            missing_review_rate: rate(v.mock.missingReviewRate),
            downtime: v.mock.downtime,
          }
        : undefined,
    capabilities: v.capabilities.map((c) => ({
      capability: c.capability,
      is_enabled: c.isEnabled,
      endpoint_path: v.kind === "http" && c.endpointPath ? c.endpointPath : null,
      http_method: c.httpMethod,
      pagination: c.pagination,
      cost_micros_per_request: c.costPerRequest ? audToMicros(c.costPerRequest) : 0,
      permitted_uses: c.permittedUses,
      may_store: c.mayStore,
      retention_days: c.retentionDays ? Number(c.retentionDays) : null,
      freshness_seconds: c.freshnessHours ? Math.round(Number(c.freshnessHours) * 3600) : 0,
      response_mapping: v.kind === "http" && c.responseMapping ? (JSON.parse(c.responseMapping) as unknown) : {},
      request_params: v.kind === "http" && c.requestParams ? (JSON.parse(c.requestParams) as unknown) : {},
      pagination_params: v.kind === "http" && c.paginationParams ? (JSON.parse(c.paginationParams) as unknown) : {},
    })),
  };
}

export const setProviderStatusSchema = z
  .object({
    providerConfigId: z.uuid(),
    status: z.enum(["draft", "approved", "suspended", "retired"]),
    reason: optionalNote,
  })
  .refine((v) => !["suspended", "retired"].includes(v.status) || (v.reason?.length ?? 0) >= REASON_MIN, {
    path: ["reason"],
    message: `Give a reason of at least ${REASON_MIN} characters.`,
  });

export const setProviderCredentialSchema = z.object({
  providerConfigId: z.uuid(),
  secret: z
    .string()
    .min(8, "Credentials are at least 8 characters.")
    .max(4096)
    .regex(/^[\x20-\x7e]+$/, "Use printable characters only."),
});

export const setAllowedHostSchema = z.object({
  organisationId: z.uuid(),
  host: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, "Enter a hostname such as api.provider.com (no https://, port or path)."),
  allowed: z.boolean(),
  note: optionalNote,
});

// Review intelligence and opportunities (Phase 3) -------------------------------

/** Decisions that change a case or a lead need a fuller explanation than routine reasons. */
export const DECISION_MIN = 10;
export const DECISION_MAX = 1000;
const decision = z
  .string()
  .trim()
  .min(DECISION_MIN, `Explain the decision in at least ${DECISION_MIN} characters.`)
  .max(DECISION_MAX, `Keep it under ${DECISION_MAX} characters.`);
const optionalDecisionNote = z.string().trim().max(DECISION_MAX, `Keep it under ${DECISION_MAX} characters.`).optional();

export const requestReviewAnalysisSchema = z.object({
  businessId: z.uuid(),
  ignoreFreshness: z.boolean().default(false),
});

export const REVIEW_ANALYSIS_BULK_MAX = 200;
export const requestReviewAnalysisBulkSchema = z.object({
  organisationId: z.uuid(),
  state: z.enum(STATE_CODES).optional(),
  industryKey: z.enum(INDUSTRY_KEYS).optional(),
  minReviews: z.coerce.number().int("Use a whole number.").min(0).max(100_000),
  onlyUnanalysed: z.boolean(),
  limit: z.coerce.number().int("Use a whole number.").min(1).max(REVIEW_ANALYSIS_BULK_MAX, `At most ${REVIEW_ANALYSIS_BULK_MAX} at a time.`),
});
export type RequestReviewAnalysisBulkValues = z.input<typeof requestReviewAnalysisBulkSchema>;

export const verifyAssessmentSchema = z
  .object({
    assessmentId: z.uuid(),
    decision: z.enum(["confirm", "correct"]),
    classification: z.enum(CLASSIFICATIONS).optional(),
    note: optionalDecisionNote,
  })
  .superRefine((v, ctx) => {
    if (v.decision !== "correct") return;
    if (!v.classification) ctx.addIssue({ code: "custom", path: ["classification"], message: "Choose the correct classification." });
    if ((v.note?.length ?? 0) < DECISION_MIN) {
      ctx.addIssue({ code: "custom", path: ["note"], message: `Explain the correction in at least ${DECISION_MIN} characters.` });
    }
  });
export type VerifyAssessmentValues = z.input<typeof verifyAssessmentSchema>;

export const opportunityIdSchema = z.object({ opportunityId: z.uuid() });

export const qualifyOpportunitySchema = z.object({ opportunityId: z.uuid(), note: optionalDecisionNote });

export const DISQUALIFICATION_CODES = [
  "not_a_fit",
  "no_legitimate_cases",
  "compliance",
  "duplicate",
  "business_closed",
  "other",
] as const;
export const disqualifyOpportunitySchema = z.object({
  opportunityId: z.uuid(),
  code: z.enum(DISQUALIFICATION_CODES, "Choose a reason."),
  reason: decision,
});

export const reopenOpportunitySchema = z.object({ opportunityId: z.uuid(), reason: decision });

export const updateLeadSchema = z.object({
  opportunityId: z.uuid(),
  ownerId: z.uuid().nullable(),
  nextAction: z.string().trim().max(300, "Keep it under 300 characters."),
  /** ISO timestamp, or empty to clear. */
  nextActionDueAt: z
    .string()
    .trim()
    .refine((v) => v === "" || !Number.isNaN(Date.parse(v)), "Enter a valid date and time."),
});

export const addOpportunityNoteSchema = z.object({
  opportunityId: z.uuid(),
  body: z.string().trim().min(1, "Write a note.").max(2000, "Keep it under 2000 characters."),
});

export const organisationIdSchema = z.object({ organisationId: z.uuid() });

export const scoringModelSchema = z.object({
  organisationId: z.uuid(),
  modelId: z.uuid().optional(),
  name: z.string().trim().min(3, "At least 3 characters.").max(120),
  description: z.string().trim().max(1000).optional(),
  config: scoringConfigSchema,
});

export const activateScoringModelSchema = z.object({ modelId: z.uuid(), reason: decision });

export const assessmentFiltersSchema = z.object({
  queue: z.enum(["all", "verification"]).optional().catch(undefined),
  classification: z.enum(CLASSIFICATIONS).optional().catch(undefined),
  eligibility: z.enum(["potentially_eligible", "needs_review", "not_eligible"]).optional().catch(undefined),
  verification: z.enum(["all", "unverified", "confirmed", "corrected"]).optional().catch(undefined),
  synthetic: z.enum(["all", "synthetic", "real"]).optional().catch(undefined),
  dir: sortDirSchema,
  cursor: z.string().max(200).optional().catch(undefined),
});

export const opportunityFiltersSchema = z.object({
  status: z.enum(["open", "all", "identified", "assessed", "qualified", "disqualified"]).optional().catch(undefined),
  compliance: z.enum(["all", "eligible", "needs_review", "ineligible"]).optional().catch(undefined),
  sort: z.enum(["score", "value", "recent", "due"]).optional().catch(undefined),
  state: z.enum(STATE_CODES).optional().catch(undefined),
  industry_key: z.enum(INDUSTRY_KEYS).optional().catch(undefined),
  owner: z.union([z.literal("me"), z.uuid()]).optional().catch(undefined),
  synthetic: z.enum(["all", "synthetic", "real"]).optional().catch(undefined),
  cursor: z.string().max(200).optional().catch(undefined),
});

// Outreach (Phase 4) -------------------------------------------------------------

export const CONSENT_BASES = ["express", "inferred_existing_relationship", "inferred_conspicuous_publication", "none"] as const;
export const EXPRESS_EVIDENCE_KINDS = ["form_submission", "email", "written", "recorded_call", "agreement"] as const;

export const addContactSchema = z.object({
  businessId: z.uuid(),
  kind: z.enum(["email", "phone"]),
  value: z.string().trim().min(3, "Enter the address or number.").max(254),
  displayName: z.string().trim().max(200).optional(),
  roleTitle: z.string().trim().max(120).optional(),
  source: z.enum(["staff_entry", "customer_supplied"]),
  sourceDetail: z.string().trim().min(5, "Say where the contact came from (at least 5 characters).").max(500),
});
export type AddContactValues = z.input<typeof addContactSchema>;

export const recordConsentSchema = z
  .object({
    contactId: z.uuid(),
    basis: z.enum(CONSENT_BASES),
    evidenceKind: z.string().trim().max(40).optional(),
    reference: z.string().trim().max(300).optional(),
    url: z.string().trim().max(2000).optional(),
    capturedAt: z.string().trim().optional(),
    note: z.string().trim().max(1000).optional(),
    noOptOutStatement: z.boolean().optional(),
    relevantToRole: z.boolean().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.basis === "none") return;
    if (!v.reference || v.reference.length < 3) ctx.addIssue({ code: "custom", path: ["reference"], message: "Reference the evidence." });
    if (!v.capturedAt || Number.isNaN(Date.parse(v.capturedAt))) {
      ctx.addIssue({ code: "custom", path: ["capturedAt"], message: "When was the evidence captured?" });
    } else if (Date.parse(v.capturedAt) > Date.now() + 5 * 60_000) {
      ctx.addIssue({ code: "custom", path: ["capturedAt"], message: "The date cannot be in the future." });
    }
    if (v.basis === "express" && !(EXPRESS_EVIDENCE_KINDS as readonly string[]).includes(v.evidenceKind ?? "")) {
      ctx.addIssue({ code: "custom", path: ["evidenceKind"], message: "Choose the kind of evidence." });
    }
    if (v.basis === "inferred_conspicuous_publication") {
      if (!v.url || !/^https?:\/\//.test(v.url)) ctx.addIssue({ code: "custom", path: ["url"], message: "Give the address where it is published." });
      if (!v.noOptOutStatement || !v.relevantToRole) {
        ctx.addIssue({ code: "custom", path: ["relevantToRole"], message: "Both confirmations are required." });
      }
    }
  });
export type RecordConsentValues = z.input<typeof recordConsentSchema>;

/** Form values -> the evidence object record_marketing_consent validates again. */
export function consentEvidence(v: z.output<typeof recordConsentSchema>): { basis: string; evidence: Record<string, unknown> } {
  if (v.basis === "none") return { basis: "none", evidence: v.note ? { note: v.note } : {} };
  const evidence: Record<string, unknown> = {
    kind:
      v.basis === "express" ? v.evidenceKind : v.basis === "inferred_existing_relationship" ? "existing_relationship" : "publication",
    reference: v.reference,
    captured_at: v.capturedAt ? new Date(v.capturedAt).toISOString() : undefined,
  };
  if (v.note) evidence.note = v.note;
  if (v.basis === "inferred_conspicuous_publication") {
    evidence.url = v.url;
    evidence.no_opt_out_statement = v.noOptOutStatement === true;
    evidence.relevant_to_role = v.relevantToRole === true;
  }
  return { basis: v.basis, evidence };
}

export const consentDecisionSchema = z.object({ consentId: z.uuid(), note: z.string().trim().min(5).max(500) });
export const contactIdSchema = z.object({ contactId: z.uuid() });
export const updateContactSchema = z.object({
  contactId: z.uuid(),
  status: z.enum(["active", "invalid", "removed"]).optional(),
  statusReason: z.string().trim().max(300).optional(),
  isHarvested: z.boolean().optional(),
});

export const addSuppressionSchema = z.object({
  organisationId: z.uuid(),
  kind: z.enum(["address", "domain"]),
  value: z.string().trim().min(3, "Enter an address or domain.").max(254),
  reason: z.enum(["declined", "staff", "legal_request"]),
  note: z.string().trim().max(500).optional(),
});
export const removeSuppressionSchema = z.object({
  suppressionId: z.uuid(),
  reason: decision,
  consentId: z.uuid().optional(),
});
export const outreachPolicyFormSchema = z
  .object({
    organisationId: z.uuid(),
    allow: z.boolean(),
    legalReviewReference: z.string().trim().max(300).optional(),
    reason: decision,
  })
  .refine((v) => !v.allow || (v.legalReviewReference?.length ?? 0) >= 5, {
    path: ["legalReviewReference"],
    message: "Reference the legal review (at least 5 characters).",
  });
export const contactFetchSchema = z.object({ businessId: z.uuid() });

/** Website email lookups (owner decision of 2026-12-15). */
export const emailLookupSchema = z.object({ businessId: z.uuid() });
export const emailLookupsSchema = z.object({ organisationId: z.uuid(), limit: z.number().int().min(1).max(200).default(100) });
export const websiteLookupPolicySchema = z.object({ organisationId: z.uuid(), enabled: z.boolean(), reason: decision });

const audSchema = z.coerce.number().int("Whole numbers only.");
export const sendingIdentitySchema = z.object({
  organisationId: z.uuid(),
  identityId: z.uuid().optional(),
  label: z.string().trim().min(2).max(120),
  fromName: z.string().trim().min(1).max(120),
  fromAddress: z.email("Enter a valid address.").trim().toLowerCase(),
  replyDomain: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, "Enter a domain such as reply.outreach.example."),
  providerKey: z.enum(["simulated", "mailersend", "resend"]),
  companyName: z.string().trim().min(2).max(200),
  companyAbn: z.string().trim().max(20).optional(),
  postalAddress: z.string().trim().min(10, "Give a postal address (at least 10 characters).").max(300),
  dailyLimit: audSchema.min(1).max(10000),
  perMinuteLimit: audSchema.min(1).max(120),
  costPerEmail: z.string().trim().refine((v) => audToMicros(v) !== null, "Enter an amount such as 0.001."),
});
export type SendingIdentityValues = z.input<typeof sendingIdentitySchema>;
export const identityStatusSchema = z.object({
  identityId: z.uuid(),
  status: z.enum(["approved", "suspended", "retired"]),
  reason: optionalNote,
});

/** Outreach phase 1 (owner decision of 2026-12-16): where test campaigns deliver, and whether for real. */
export const testInboxSchema = z
  .object({
    organisationId: z.uuid(),
    address: z.union([z.literal(""), z.email("Enter a valid address.")]).transform((v) => v.trim().toLowerCase()),
    live: z.boolean(),
    reason: decision,
  })
  .refine((v) => !v.live || v.address !== "", { path: ["address"], message: "Set the test inbox before sending real test email." });
export type TestInboxValues = z.input<typeof testInboxSchema>;

export const identityTrackingSchema = z.object({
  identityId: z.uuid(),
  trackOpens: z.boolean(),
  trackClicks: z.boolean(),
  reason: z.string().trim().min(10, "Give a reason of at least 10 characters.").max(500, "Keep it under 500 characters."),
});

export const publicHolidaySchema = z.object({
  organisationId: z.uuid(),
  date: z.iso.date("Choose a date."),
  state: z.union([z.literal(""), z.enum(STATE_CODES)]).default(""),
  name: z.string().trim().min(2, "At least 2 characters.").max(80, "Keep it under 80 characters."),
});
export type PublicHolidayValues = z.input<typeof publicHolidaySchema>;
export const removePublicHolidaySchema = z.object({ holidayId: z.uuid() });

export const identityDnsCheckSchema = z.object({ identityId: z.uuid() });
const dnsName = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9_]([a-z0-9_-]{0,62}\.)*[a-z0-9_-]{1,63}$/, "Enter a DNS name such as ms1._domainkey.example.com.au.");
export const identityDeliverabilitySchema = z.object({
  identityId: z.uuid(),
  warmupEnabled: z.boolean(),
  minGapSeconds: z.coerce.number().int("Whole seconds.").min(0).max(3600),
  perDomainHourlyLimit: z.coerce.number().int("A whole number.").min(1).max(1000),
  spfInclude: dnsName,
  dkimRecords: z.string().max(1100),
  returnPathHost: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/, "One label, such as mta."),
  inboundMxHost: dnsName,
  reason: z.string().trim().max(1000).optional(),
});
export type IdentityDeliverabilityValues = z.input<typeof identityDeliverabilitySchema>;

export const emailTemplateSchema = z.object({
  organisationId: z.uuid(),
  templateId: z.uuid().optional(),
  category: z.string().trim().max(40),
  name: z.string().trim().min(3, "At least 3 characters.").max(120),
  description: z.string().trim().max(500).optional(),
  isCommercial: z.boolean().default(true),
});
export const templateVersionSchema = z.object({
  templateId: z.uuid(),
  versionId: z.uuid().optional(),
  subject: z.string().trim().min(1, "Write a subject.").max(300),
  textBody: z.string().min(1, "Write the plain-text version.").max(50000),
  htmlBody: z.string().max(200000).optional(),
  requiredVariables: z.array(z.string()).max(21).default([]),
  lockedClaims: z.array(z.string().trim().min(3).max(500)).max(20).default([]),
});
export type TemplateVersionValues = z.input<typeof templateVersionSchema>;
export const templateActionSchema = z.object({
  versionId: z.uuid(),
  action: z.enum(["submit", "approve", "reject", "retire"]),
  note: optionalNote,
});
export const testEmailSchema = z.object({ versionId: z.uuid(), identityId: z.uuid() });

export const emailCampaignFormSchema = z
  .object({
    organisationId: z.uuid(),
    campaignId: z.uuid().optional(),
    name: z.string().trim().min(3, "At least 3 characters.").max(120),
    description: z.string().trim().max(1000).optional(),
    sendingIdentityId: z.uuid("Choose a sending identity."),
    states: z.array(z.enum(STATE_CODES)).default([]),
    industryKeys: z.array(z.enum(INDUSTRY_KEYS)).default([]),
    minScore: z.string().trim().optional(),
    dailySendLimit: audSchema.min(1).max(5000),
    maxRecipients: audSchema.min(1).max(100000),
    budgetAud: z.string().trim().refine((v) => audToMicros(v) !== null, "Enter an amount such as 20."),
    windowStart: audSchema.min(0).max(23),
    windowEnd: audSchema.min(1).max(24),
    sendDays: z.array(z.coerce.number().int().min(1).max(7)).min(1, "Choose at least one day."),
    skipPublicHolidays: z.boolean().default(true),
    steps: z
      .array(z.object({ templateVersionId: z.uuid("Choose a template version."), delayDays: audSchema.min(0).max(60) }))
      .min(1, "Add at least one step.")
      .max(5),
  })
  .superRefine((v, ctx) => {
    if (v.windowEnd <= v.windowStart) ctx.addIssue({ code: "custom", path: ["windowEnd"], message: "The window must end after it starts." });
    if (v.minScore && !/^\d{1,3}$/.test(v.minScore)) ctx.addIssue({ code: "custom", path: ["minScore"], message: "0–100." });
    v.steps.forEach((s, i) => {
      if (i > 0 && s.delayDays < 1) ctx.addIssue({ code: "custom", path: ["steps", i, "delayDays"], message: "Follow-ups wait 1–60 business days." });
    });
  });
export type EmailCampaignFormValues = z.input<typeof emailCampaignFormSchema>;

export function emailCampaignPayload(v: z.output<typeof emailCampaignFormSchema>): Record<string, unknown> {
  return {
    name: v.name,
    description: v.description || null,
    sending_identity_id: v.sendingIdentityId,
    audience: { states: v.states, industry_keys: v.industryKeys, min_score: v.minScore ? Number(v.minScore) : null },
    daily_send_limit: v.dailySendLimit,
    max_recipients: v.maxRecipients,
    budget_micros: audToMicros(v.budgetAud),
    send_window_start: v.windowStart,
    send_window_end: v.windowEnd,
    send_days: v.sendDays,
    skip_public_holidays: v.skipPublicHolidays,
    // Outreach phase 1: every campaign saved from the app is a test campaign.
    // Its email goes only to the organisation's test inbox.
    test_mode: true,
    steps: v.steps.map((s, i) => ({ template_version_id: s.templateVersionId, delay_days: i === 0 ? 0 : s.delayDays })),
  };
}

export const campaignActionSchema = z.object({
  campaignId: z.uuid(),
  action: z.enum(["submit", "approve", "reject", "activate", "pause", "resume", "cancel"]),
  reason: optionalNote,
});
export const messageActionSchema = z.object({ messageId: z.uuid(), action: z.enum(["retry", "cancel"]), reason: reason });

export const conversationActionSchema = z.object({
  conversationId: z.uuid(),
  action: z.enum(["mark_read", "take_over", "resume", "close", "reopen", "needs_attention"]),
  reason: optionalNote,
});
export const conversationReplySchema = z.object({
  conversationId: z.uuid(),
  body: z.string().trim().min(1, "Write a reply.").max(20000),
});

// -----------------------------------------------------------------------------
// Phase 5: pricing, terms, AI settings, negotiations, quotes, agreements
// -----------------------------------------------------------------------------
const dollars = z.string().trim().refine((v) => audToCents(v) !== null, "Enter an amount such as 250 or 250.50.");
const percent = z
  .string()
  .trim()
  .refine((v) => /^\d{1,2}(?:\.\d{1,2})?$/.test(v), "Enter a percentage such as 10 or 7.5.");

/** "7.5" -> 750 basis points, from the decimal string (no floating point). */
export function percentToBps(value: string): number {
  const [whole = "0", fraction = ""] = value.trim().split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0").slice(0, 2));
}

export function bpsToPercent(bps: number): string {
  const whole = Math.floor(bps / 100);
  const fraction = String(bps % 100).padStart(2, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : String(whole);
}

export const pricingFormSchema = z
  .object({
    versionId: z.uuid().nullable(),
    name: z.string().trim().min(3, "Give the version a name.").max(120),
    standardPrice: dollars,
    minimumPrice: dollars,
    maxAutoDiscountPct: percent,
    minMarginPct: percent,
    minimumOrder: dollars,
    quoteValidityDays: z.coerce.number().int().min(1, "1–90 days.").max(90, "1–90 days."),
    paymentTermsDays: z.coerce.number().int().min(1, "1–90 days.").max(90, "1–90 days."),
    gstRegistered: z.boolean(),
    gstRatePct: percent,
    industryOverrides: z.array(z.object({ industryKey: z.enum(INDUSTRY_KEYS), price: dollars })).max(50),
    volumeTiers: z.array(z.object({ minQty: z.coerce.number().int().min(2, "2 or more.").max(1000), discountPct: percent })).max(10),
    packages: z
      .array(
        z.object({
          key: z.string().trim().regex(/^[a-z][a-z0-9_]{1,29}$/, "Lower case letters, digits and underscores."),
          name: z.string().trim().min(2).max(80),
          qty: z.coerce.number().int().min(1).max(1000),
          price: dollars,
        }),
      )
      .max(10),
    notes: z.string().trim().max(1000).optional(),
  })
  .superRefine((v, ctx) => {
    const std = audToCents(v.standardPrice);
    const min = audToCents(v.minimumPrice);
    if (std !== null && min !== null && min > std) {
      ctx.addIssue({ code: "custom", path: ["minimumPrice"], message: "The floor cannot be above the standard price." });
    }
    if (percentToBps(v.maxAutoDiscountPct) > 5000) ctx.addIssue({ code: "custom", path: ["maxAutoDiscountPct"], message: "At most 50%." });
    const keys = new Set<string>();
    v.industryOverrides.forEach((o, i) => {
      if (keys.has(o.industryKey)) ctx.addIssue({ code: "custom", path: ["industryOverrides", i, "industryKey"], message: "Listed twice." });
      keys.add(o.industryKey);
    });
  });
export type PricingFormValues = z.input<typeof pricingFormSchema>;

export function pricingPayload(v: z.output<typeof pricingFormSchema>): PricingConfig {
  const cents = (x: string) => audToCents(x) ?? 0;
  return {
    name: v.name,
    standard_unit_price_cents: cents(v.standardPrice),
    minimum_unit_price_cents: cents(v.minimumPrice),
    max_auto_discount_bps: percentToBps(v.maxAutoDiscountPct),
    min_contribution_margin_bps: percentToBps(v.minMarginPct),
    minimum_order_cents: cents(v.minimumOrder),
    quote_validity_days: v.quoteValidityDays,
    payment_terms_days: v.paymentTermsDays,
    industry_overrides: Object.fromEntries(v.industryOverrides.map((o) => [o.industryKey, cents(o.price)])),
    volume_tiers: v.volumeTiers.map((t) => ({ min_qty: t.minQty, discount_bps: percentToBps(t.discountPct) })),
    packages: v.packages.map((p) => ({ key: p.key, name: p.name, qty: p.qty, price_cents: cents(p.price) })),
    gst_registered: v.gstRegistered,
    gst_rate_bps: percentToBps(v.gstRatePct),
    notes: v.notes || null,
  };
}

export const pricingActivateSchema = z.object({ versionId: z.uuid(), reason: z.string().trim().min(10, "At least 10 characters.").max(500) });

export const termsFormSchema = z.object({
  termsId: z.uuid().nullable(),
  title: z.string().trim().min(3, "Give the terms a title.").max(200),
  body: z.string().trim().min(20, "At least 20 characters.").max(100000),
});
export const termsActionSchema = z.object({
  termsId: z.uuid(),
  action: z.enum(["approve", "retire"]),
  reference: z.string().trim().max(300).optional(),
});

export const UNATTENDED_INTENT_CHOICES = [
  "answer_question",
  "explain_process",
  "provide_assessment",
  "respond_to_objection",
  "request_evidence",
  "send_quote",
  "offer_discount",
  "request_agreement",
  "request_authorisation",
] as const;

export const aiSettingsFormSchema = z.object({
  autonomyMode: z.enum(["manual", "supervised", "controlled"]),
  unattendedIntents: z.array(z.enum(UNATTENDED_INTENT_CHOICES)).max(UNATTENDED_INTENT_CHOICES.length),
  confidenceThreshold: z.coerce.number().min(0.5, "Between 0.5 and 1.").max(1, "Between 0.5 and 1."),
  effort: z.enum(["low", "medium", "high", "xhigh", "max"]),
  reason: z.string().trim().min(10, "At least 10 characters.").max(500),
});

export const serviceFactFormSchema = z.object({
  key: z.string().trim().regex(/^[a-z][a-z0-9_]{1,59}$/, "Lower case letters, digits and underscores."),
  title: z.string().trim().min(3).max(200),
  body: z.string().trim().min(5).max(2000),
});

export const negotiationActionSchema = z.object({
  negotiationId: z.uuid(),
  action: z.enum(["resolve", "decline", "reopen"]),
  reason: z.string().trim().min(5, "At least 5 characters.").max(500),
});

export const approveDecisionSchema = z.object({ decisionId: z.uuid(), text: z.string().trim().max(15000).optional() });
export const rejectDecisionSchema = z.object({ decisionId: z.uuid(), reason: z.string().trim().min(5, "At least 5 characters.").max(1000) });

export const staffQuoteSchema = z
  .object({
    negotiationId: z.uuid(),
    mode: z.enum(["ladder", "special"]),
    optionId: z.string().trim().max(40).optional(),
    quantity: z.coerce.number().int().min(1).max(1000).optional(),
    unitPrice: z.string().trim().optional(),
    reason: z.string().trim().max(1000).optional(),
    message: z.string().trim().max(10000).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.mode === "ladder" && !v.optionId) ctx.addIssue({ code: "custom", path: ["optionId"], message: "Choose a price option." });
    if (v.mode === "special") {
      if (!v.quantity) ctx.addIssue({ code: "custom", path: ["quantity"], message: "Enter a quantity." });
      if (!v.unitPrice || audToCents(v.unitPrice) === null) ctx.addIssue({ code: "custom", path: ["unitPrice"], message: "Enter a unit price." });
      if (!v.reason || v.reason.length < 10) ctx.addIssue({ code: "custom", path: ["reason"], message: "Explain the special price (10+ characters)." });
    }
  });

export const createAgreementSchema = z.object({
  quotationId: z.uuid(),
  contactId: z.uuid("Choose a contact."),
  scope: z.string().trim().max(2000).optional(),
});
export const verifyAuthoritySchema = z.object({
  agreementId: z.uuid(),
  decision: z.enum(["verified", "rejected"]),
  note: z.string().trim().min(10, "Describe the check (10+ characters).").max(1000),
});
export const terminateAgreementSchema = z.object({ agreementId: z.uuid(), reason: z.string().trim().min(10, "At least 10 characters.").max(1000) });

export const acceptAgreementSchema = z.object({
  token: z.string().regex(/^[A-Za-z0-9]{32,128}$/),
  name: z.string().trim().min(2, "Type your full name.").max(200),
  confirmsAuthority: z.literal(true, "Confirm that you are authorised to act for the business."),
  authorisesAction: z.literal(true, "Confirm that you authorise us to act on the listed reviews."),
});

/** Route parameters are untrusted: check ids before querying (an invalid uuid would be a database error). */
export function isUuid(value: string): boolean {
  return z.uuid().safeParse(value).success;
}

// ---------------------------------------------------------------------------
// Phase 6: review cases
// ---------------------------------------------------------------------------
export const STAFF_EVIDENCE_KINDS = ["policy_reference", "screenshot", "customer_statement", "other"] as const;
export const CASE_CHANNELS = ["google_business_profile", "google_maps", "google_support_form"] as const;
export const CASE_ACTIONS = ["submit_for_verification", "approve", "return_for_evidence", "not_eligible", "appeal_eligible", "close", "request_check"] as const;

export const addCaseEvidenceSchema = z.object({
  caseId: z.uuid(),
  kind: z.enum(STAFF_EVIDENCE_KINDS),
  description: z.string().trim().min(3, "Describe the evidence.").max(4000),
  reference: z.string().trim().max(1000).optional().default(""),
});

export const reviewCaseEvidenceSchema = z
  .object({
    evidenceId: z.uuid(),
    decision: z.enum(["verified", "rejected"]),
    note: z.string().trim().max(1000).optional().default(""),
  })
  .refine((v) => v.decision === "verified" || v.note.length >= 5, { message: "Say why the evidence is rejected.", path: ["note"] });

export const caseJustificationSchema = z.object({
  caseId: z.uuid(),
  justification: z.string().trim().min(30, "Explain the policy breach in at least 30 characters.").max(4000),
});

export const advanceCaseSchema = z
  .object({ caseId: z.uuid(), action: z.enum(CASE_ACTIONS), reason: z.string().trim().max(1000).optional().default("") })
  .refine((v) => ["submit_for_verification", "approve", "request_check"].includes(v.action) || v.reason.length >= 5, {
    message: "Give a reason of at least 5 characters.",
    path: ["reason"],
  });

export const confirmCaseSubmissionSchema = z.object({
  caseId: z.uuid(),
  kind: z.enum(["report", "appeal"]),
  channel: z.enum(CASE_CHANNELS),
  reference: z.string().trim().max(300).optional().default(""),
  confirmed: z.literal(true, "Confirm that you submitted this yourself through Google's official channel."),
});

export const recordCaseDecisionSchema = z.object({
  caseId: z.uuid(),
  decision: z.enum(["removed", "rejected"]),
  description: z.string().trim().min(10, "Describe the decision and where it came from.").max(4000),
  reference: z.string().trim().max(1000).optional().default(""),
});

export const verifyCaseRemovalSchema = z.object({
  caseId: z.uuid(),
  note: z.string().trim().min(10, "Describe what you checked.").max(1000),
});

// ---------------------------------------------------------------------------
// Phase 7: banking, invoices and payments
// ---------------------------------------------------------------------------
const digits = (v: string) => v.replace(/\D/g, "");

export const bankingProposalSchema = z.object({
  bankName: z.string().trim().min(2, "Enter the bank's name.").max(120),
  accountName: z.string().trim().min(2, "Enter the account name.").max(200),
  bsb: z.string().trim().refine((v) => /^\d{6}$/.test(digits(v)), "A BSB is six digits."),
  accountNumber: z.string().trim().refine((v) => /^\d{5,10}$/.test(digits(v)), "An account number is 5 to 10 digits."),
  businessName: z.string().trim().min(2, "Enter the business name shown on invoices.").max(200),
  abn: z.string().trim().refine((v) => isValidAbn(v), "Enter a valid ABN."),
  businessAddress: z.string().trim().max(400).optional().default(""),
  paymentInstructions: z.string().trim().max(1000).optional().default(""),
  paymentTermsDays: z.coerce.number().int().min(1, "Between 1 and 90 days.").max(90, "Between 1 and 90 days."),
  reason: z.string().trim().min(10, "Say why the details are changing (10+ characters).").max(1000),
});

export const bankingDecisionSchema = z
  .object({ id: z.uuid(), decision: z.enum(["approve", "reject", "cancel"]), note: z.string().trim().max(1000).optional().default("") })
  .refine((v) => v.decision === "approve" || v.note.length >= 5, { message: "Give a reason of at least 5 characters.", path: ["note"] });

export const INVOICE_ACTIONS = [
  "issue", "send", "dispute", "resolve_dispute", "pause_reminders", "resume_reminders", "record_arrangement", "clear_arrangement", "cancel", "write_off",
] as const;
const INVOICE_ACTIONS_NEEDING_REASON = new Set(["dispute", "resolve_dispute", "pause_reminders", "record_arrangement", "cancel", "write_off"]);

export const invoiceActionSchema = z
  .object({ invoiceId: z.uuid(), action: z.enum(INVOICE_ACTIONS), reason: z.string().trim().max(1000).optional().default("") })
  .refine((v) => !INVOICE_ACTIONS_NEEDING_REASON.has(v.action) || v.reason.length >= 5, {
    message: "Give a reason of at least 5 characters.",
    path: ["reason"],
  });

export const createInvoiceSchema = z.object({ agreementId: z.uuid() });

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.");

export const manualPaymentSchema = z.object({
  invoiceId: z.uuid("Choose an invoice."),
  amount: z.string().trim().refine((v) => (audToCents(v) ?? 0) > 0, "Enter an amount in dollars, e.g. 250.00."),
  date: isoDate,
  evidenceReference: z.string().trim().min(5, "Identify the bank statement line (5+ characters).").max(300),
  note: z.string().trim().max(1000).optional().default(""),
});

export const resolveTransactionSchema = z
  .object({
    transactionId: z.uuid(),
    action: z.enum(["allocate", "settle", "dismiss"]),
    invoiceId: z.union([z.uuid(), z.literal("")]).optional().default(""),
    amount: z.string().trim().optional().default(""),
    note: z.string().trim().max(1000).optional().default(""),
  })
  .superRefine((v, ctx) => {
    if (v.action === "allocate" && !v.invoiceId) ctx.addIssue({ code: "custom", path: ["invoiceId"], message: "Choose an invoice." });
    if (v.action === "allocate" && v.amount && audToCents(v.amount.replace(/^-/, "")) === null) {
      ctx.addIssue({ code: "custom", path: ["amount"], message: "Enter an amount in dollars, or leave it empty for the full amount." });
    }
    if (v.action !== "allocate" && v.note.length < 5) ctx.addIssue({ code: "custom", path: ["note"], message: "Give a reason of at least 5 characters." });
  });

export const statementRowSchema = z.object({
  date: isoDate,
  amount_cents: z.number().int().refine((v) => v !== 0),
  description: z.string().max(500).nullable(),
  reference: z.string().max(200).nullable(),
  payer_name: z.string().max(200).nullable(),
  bank_transaction_id: z.string().max(200).nullable(),
});

// -----------------------------------------------------------------------------
// Phase 8: experiments and forecasts (STATISTICAL_MODELS.md §8, §9)
// -----------------------------------------------------------------------------
const rateText = (label: string) =>
  z
    .string()
    .trim()
    .refine((v) => /^\d+(\.\d+)?$/.test(v) && Number(v) > 0 && Number(v) < 100, `${label} is a percentage between 0 and 100.`);

export const experimentArmInputSchema = z.object({
  label: z.string().trim().min(1, "Name the arm.").max(80),
  templateVersionId: z.uuid("Choose an approved template version."),
  weight: z.coerce.number().int().min(1, "Weights are whole numbers from 1 to 100.").max(100, "Weights are whole numbers from 1 to 100."),
});

export const createExperimentSchema = z
  .object({
    name: z.string().trim().min(3, "Name the experiment (3+ characters).").max(120),
    campaignId: z.uuid("Choose a campaign."),
    hypothesis: z.string().trim().min(10, "State the hypothesis (10+ characters).").max(2000),
    primaryMetric: z.enum(["reply", "positive_reply", "agreement"]),
    secondaryMetrics: z.array(z.enum(["reply", "positive_reply", "agreement"])).max(3).default([]),
    baselineRate: rateText("The baseline rate"),
    minimumDetectableEffect: rateText("The minimum detectable effect"),
    alpha: z.enum(["0.01", "0.05", "0.1"]),
    power: z.enum(["0.8", "0.9"]),
    minDurationDays: z.coerce.number().int().min(7, "Run for at least 7 days.").max(180),
    arms: z.array(experimentArmInputSchema).min(2, "Add at least two arms.").max(4, "Use at most four arms."),
  })
  .refine((v) => Number(v.baselineRate) + Number(v.minimumDetectableEffect) < 100, {
    message: "The baseline plus the effect must stay below 100%.",
    path: ["minimumDetectableEffect"],
  })
  .refine((v) => new Set(v.arms.map((a) => a.templateVersionId)).size === v.arms.length, {
    message: "Each arm tests a different template version.",
    path: ["arms"],
  });
export type CreateExperimentInput = z.input<typeof createExperimentSchema>;

export const EXPERIMENT_ACTIONS = ["start", "complete", "stop", "cancel"] as const;
export const experimentActionSchema = z
  .object({ experimentId: z.uuid(), action: z.enum(EXPERIMENT_ACTIONS), reason: z.string().trim().max(1000).optional().default("") })
  .refine((v) => !(v.action === "stop" || v.action === "cancel") || v.reason.length >= 5, {
    message: "Give a reason of at least 5 characters.",
    path: ["reason"],
  });

export const requestForecastSchema = z.object({
  name: z.string().trim().min(3, "Name the forecast (3+ characters).").max(120),
  discovered: z.coerce.number().int("Enter a whole number.").min(1, "At least 1 business.").max(1_000_000, "At most 1,000,000 businesses."),
  scenario: z.enum(["baseline", "conservative", "optimistic"]),
  iterations: z.coerce.number().int().min(100, "At least 100 iterations.").max(50_000, "At most 50,000 iterations."),
  seed: z
    .string()
    .trim()
    .refine((v) => v === "" || (/^\d{1,16}$/.test(v) && Number(v) <= Number.MAX_SAFE_INTEGER), "A seed is a whole number below 2^53, or blank for a random one."),
  target: z
    .string()
    .trim()
    .refine((v) => v === "" || audToCents(v) !== null, "Enter a target contribution in dollars, or leave it blank."),
});

// ---------------------------------------------------------------------------
// Perth data POC: open-data imports, Google place links, market map
// ---------------------------------------------------------------------------
export const startBusinessImportSchema = z.object({
  organisationId: z.uuid(),
  dataset: z.enum(DATASET_KEYS),
  regionLabel: z.string().trim().min(1, "Name the region, such as Perth.").max(80),
  fileName: z.string().trim().max(200).optional().default(""),
  isSynthetic: z.boolean(),
});

export const importBusinessBatchSchema = z.object({
  importId: z.uuid(),
  seq: z.number().int().min(1).max(100_000),
  items: z.array(z.record(z.string(), z.unknown())).min(1).max(250),
});

export const finishBusinessImportSchema = z.object({
  importId: z.uuid(),
  status: z.enum(["completed", "cancelled", "failed"]),
  reason: z.string().trim().max(500).optional().default(""),
});

export const PLACE_LINK_BULK_MAX = 500;
const postcodeOrBlank = z
  .string()
  .trim()
  .refine((v) => v === "" || /^\d{4}$/.test(v), "A four-digit postcode, or blank.");
export const requestPlaceLinksSchema = z.object({
  organisationId: z.uuid(),
  state: z.enum(STATE_CODES).optional(),
  industryKey: z.enum(INDUSTRY_KEYS).optional(),
  postcodeFrom: postcodeOrBlank,
  postcodeTo: postcodeOrBlank,
  synthetic: z.boolean(),
  retryUnmatched: z.boolean(),
  limit: z.coerce.number().int("Use a whole number.").min(1).max(PLACE_LINK_BULK_MAX, `At most ${PLACE_LINK_BULK_MAX} at a time.`),
});
export type RequestPlaceLinksValues = z.input<typeof requestPlaceLinksSchema>;

export const requestPlaceLinkSchema = z.object({ businessId: z.uuid(), relink: z.boolean().default(false) });

export const resolvePlaceLinkSchema = z
  .object({ businessId: z.uuid(), decision: z.enum(["confirm", "reject"]), note: z.string().trim().max(500).optional().default("") })
  .refine((v) => v.decision !== "reject" || v.note.length >= 5, { message: "Say why the match is wrong (5+ characters).", path: ["note"] });

export const liveListingSchemaInput = z.object({ businessId: z.uuid() });

export const startMarketMapSchema = z.object({
  organisationId: z.uuid(),
  providerConfigId: z.uuid({ message: "Choose a provider." }),
  areaKeys: z.array(z.string().regex(/^[a-z][a-z0-9_]{1,39}$/)).min(1, "Choose an area.").max(20),
  industryKeys: z.array(z.enum(INDUSTRY_KEYS)).min(1, "Choose at least one industry."),
  budget: z
    .string()
    .trim()
    .refine((v) => {
      const c = audToCents(v);
      return c !== null && c >= 1 && c <= 1_000_000;
    }, "Enter a budget between A$0.01 and A$10,000."),
  recount: z.boolean(),
});
export type StartMarketMapValues = z.input<typeof startMarketMapSchema>;

export const cancelMarketMapSchema = z.object({
  runId: z.uuid(),
  reason: z.string().trim().min(5, "Give a reason of at least 5 characters.").max(500),
});

// Place-ID sweeps and the low-rated finder
export const PLACE_SWEEP_KINDS = ["ids", "rated"] as const;

export const startPlaceSweepSchema = z
  .object({
    organisationId: z.uuid(),
    providerConfigId: z.uuid({ message: "Choose a provider." }),
    kind: z.enum(PLACE_SWEEP_KINDS),
    areaKey: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/, "Choose an area."),
    industryKeys: z.array(z.enum(INDUSTRY_KEYS)).min(1, "Choose at least one industry."),
    maxRating: z.string().trim(),
    budget: z
      .string()
      .trim()
      .refine((v) => {
        const c = audToCents(v);
        return c !== null && c >= 1 && c <= 1_000_000;
      }, "Enter a budget between A$0.01 and A$10,000."),
  })
  .refine((v) => v.kind !== "rated" || /^[1-4](\.[0-9])?$/.test(v.maxRating), {
    message: "Enter a rating threshold between 1.0 and 4.9.",
    path: ["maxRating"],
  });
export type StartPlaceSweepValues = z.input<typeof startPlaceSweepSchema>;

export const cancelPlaceSweepSchema = z.object({
  runId: z.uuid(),
  reason: z.string().trim().min(5, "Give a reason of at least 5 characters.").max(500),
});

export const placeLiveSchemaInput = z.object({
  organisationId: z.uuid(),
  placeId: z.string().regex(/^[A-Za-z0-9_-]{1,300}$/, "That is not a place ID."),
});

/* -------------------------------------------------------------------------- */
/* Website orders (owner decision of 2026-12-16)                               */
/* -------------------------------------------------------------------------- */

/** The website's address: scheme and host only (https, or http on localhost for testing). */
export const ORDER_SITE_URL_PATTERN = /^(https:\/\/[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+|http:\/\/(localhost|127\.0\.0\.1)(:[0-9]{2,5})?)$/;

export const orderPageSchema = z
  .object({
    organisationId: z.uuid(),
    enabled: z.boolean(),
    baseUrl: z
      .string()
      .trim()
      .transform((v) => v.toLowerCase().replace(/\/+$/, ""))
      .refine((v) => v === "" || ORDER_SITE_URL_PATTERN.test(v), "Enter the website's address only, such as https://www.example.com.au."),
    reason: decision,
  })
  .refine((v) => !v.enabled || v.baseUrl !== "", { path: ["baseUrl"], message: "Set the website's address before turning the order page on." });
export type OrderPageValues = z.input<typeof orderPageSchema>;

export const orderItemDecisionSchema = z
  .object({
    itemId: z.uuid(),
    decision: z.enum(["pending", "accepted", "declined"]),
    reason: z.string().trim().max(500, "Keep it under 500 characters.").optional(),
  })
  .refine((v) => v.decision !== "declined" || (v.reason?.length ?? 0) >= 3, { path: ["reason"], message: "Say why the review is declined." });

export const closeOrderSchema = z
  .object({
    orderId: z.uuid(),
    action: z.enum(["accept", "decline", "cancel"]),
    reason: z
      .string()
      .trim()
      .max(1000, "Keep it under 1,000 characters.")
      .optional()
      .refine((v) => !v || v.length >= DECISION_MIN, `Give at least ${DECISION_MIN} characters, or leave it empty.`),
  })
  .refine((v) => v.action === "accept" || (v.reason?.length ?? 0) >= DECISION_MIN, {
    path: ["reason"],
    message: `Give a reason of at least ${DECISION_MIN} characters.`,
  });
