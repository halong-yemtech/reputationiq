import { z } from "zod";
import { domainEventEnvelopeSchema, type DomainEventEnvelope } from "@/lib/events/envelope";
import type { EventType } from "@/lib/events/catalog";

export const QUEUES = ["jobs_critical", "jobs_default", "jobs_bulk"] as const;
export type QueueName = (typeof QUEUES)[number];

export const AUTOMATION_CONTROL_KEYS = [
  "all_automation",
  "outbound_email",
  "ai_replies",
  "provider_calls",
  "payment_reminders",
] as const;
export type AutomationControlKey = (typeof AUTOMATION_CONTROL_KEYS)[number];

/** Row returned by public.claim_jobs(). */
export const claimedJobRowSchema = z.object({
  job_id: z.uuid(),
  organisation_id: z.uuid(),
  handler_key: z.string(),
  queue_name: z.enum(QUEUES),
  payload: z.record(z.string(), z.unknown()),
  attempt: z.number().int().min(1),
  max_attempts: z.number().int().min(1),
  lease_token: z.uuid(),
  lease_expires_at: z.union([z.string(), z.date()]),
  lease_seconds: z.number().int().positive(),
  correlation_id: z.uuid(),
  workflow_execution_id: z.uuid().nullable(),
  is_synthetic: z.boolean(),
  event: domainEventEnvelopeSchema.nullable(),
});

export interface ClaimedJob {
  jobId: string;
  organisationId: string;
  handlerKey: string;
  queueName: QueueName;
  payload: Record<string, unknown>;
  attempt: number;
  maxAttempts: number;
  leaseToken: string;
  leaseExpiresAt: Date;
  leaseSeconds: number;
  correlationId: string;
  workflowExecutionId: string | null;
  isSynthetic: boolean;
  event: DomainEventEnvelope | null;
}

export function toClaimedJob(row: unknown): ClaimedJob {
  const r = claimedJobRowSchema.parse(row);
  return {
    jobId: r.job_id,
    organisationId: r.organisation_id,
    handlerKey: r.handler_key,
    queueName: r.queue_name,
    payload: r.payload,
    attempt: r.attempt,
    maxAttempts: r.max_attempts,
    leaseToken: r.lease_token,
    leaseExpiresAt: new Date(r.lease_expires_at),
    leaseSeconds: r.lease_seconds,
    correlationId: r.correlation_id,
    workflowExecutionId: r.workflow_execution_id,
    isSynthetic: r.is_synthetic,
    event: r.event,
  };
}

export type FailOutcome = "retry_scheduled" | "dead_lettered" | "lease_lost";

export interface WorkerRunStats {
  eventsDispatched: number;
  jobsClaimed: number;
  jobsSucceeded: number;
  jobsRetried: number;
  jobsDeadLettered: number;
  jobsDeferred: number;
  leasesLost: number;
}

/**
 * Persistence boundary for the worker. Implemented over Supabase RPC in
 * production (src/server/jobs/supabase-job-store.ts) and directly over SQL in
 * the PGlite integration tests; both call the same database functions.
 */
export interface JobStore {
  dispatchOutbox(batchSize: number): Promise<number>;
  claimJobs(queue: QueueName, batchSize: number, workerId: string): Promise<ClaimedJob[]>;
  completeJob(jobId: string, leaseToken: string, result: Record<string, unknown> | null): Promise<boolean>;
  failJob(
    jobId: string,
    leaseToken: string,
    error: string,
    errorClass: "retryable" | "permanent" | "dependency" | "timeout",
    retryAfterSeconds?: number,
  ): Promise<FailOutcome>;
  deferJob(jobId: string, leaseToken: string, delaySeconds: number, reason: string): Promise<boolean>;
  startRun(workerId: string, trigger: "cron" | "manual" | "dev"): Promise<string>;
  finishRun(runId: string, status: "completed" | "failed", stats: WorkerRunStats, error?: string): Promise<void>;
}

/** Generic, schema-validated RPC used by handlers for their domain writes. */
export interface RpcClient {
  call<T>(fn: string, args: Record<string, unknown>, schema: z.ZodType<T>): Promise<T>;
}

export interface HandlerLogger {
  info(message: string, data?: Record<string, unknown>): void;
  warn(message: string, data?: Record<string, unknown>): void;
}

export interface HandlerContext {
  job: ClaimedJob;
  signal: AbortSignal;
  rpc: RpcClient;
  workerId: string;
  log: HandlerLogger;
}

export interface HandlerResult {
  result?: Record<string, unknown>;
}

/**
 * Static configuration of a handler. Mirrored in public.job_handlers and
 * public.event_subscriptions by migrations; the parity test enforces equality.
 */
export interface HandlerConfig {
  category: "system" | "business";
  queue: QueueName;
  maxAttempts: number;
  backoffBaseSeconds: number;
  backoffMaxSeconds: number;
  leaseSeconds: number;
  /** Wall-clock limit per attempt; must be shorter than the lease. */
  timeoutMs: number;
  controlKeys: readonly AutomationControlKey[];
  dependencyKey: string | null;
  subscribesTo: readonly EventType[];
}

export interface JobHandler<P = unknown> {
  key: string;
  description: string;
  config: HandlerConfig;
  payloadSchema: z.ZodType<P>;
  run(ctx: HandlerContext, payload: P): Promise<HandlerResult | void>;
}

export function defineHandler<P>(handler: JobHandler<P>): JobHandler<P> {
  return handler;
}
