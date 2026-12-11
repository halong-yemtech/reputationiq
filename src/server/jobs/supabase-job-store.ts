import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { z } from "zod";
import {
  toClaimedJob,
  type FailOutcome,
  type JobStore,
  type RpcClient,
  type WorkerRunStats,
} from "@/lib/jobs/types";

/** Thrown when an RPC fails at the infrastructure level; aborts the worker run. */
export class StoreError extends Error {
  constructor(fn: string, readonly code: string | undefined, message: string) {
    super(`${fn} failed${code ? ` (${code})` : ""}: ${message}`);
    this.name = "StoreError";
  }
}

async function call<T>(client: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await client.rpc(fn, args);
  if (error) throw new StoreError(fn, error.code, error.message);
  return data as T;
}

/**
 * JobStore over Supabase RPC using the service client. Calls exactly the SQL
 * functions exercised by tests/db (via tests/db/pglite-job-store.ts).
 */
export function createSupabaseJobStore(client: SupabaseClient): JobStore {
  return {
    dispatchOutbox: (batchSize) => call<number>(client, "dispatch_outbox", { p_batch_size: batchSize }),
    async claimJobs(queue, batchSize, workerId) {
      const rows = await call<unknown[]>(client, "claim_jobs", {
        p_queue_name: queue,
        p_batch_size: batchSize,
        p_worker_id: workerId,
      });
      return (rows ?? []).map(toClaimedJob);
    },
    completeJob: (jobId, leaseToken, result) =>
      call<boolean>(client, "complete_job", { p_job_id: jobId, p_lease_token: leaseToken, p_result: result }),
    failJob: (jobId, leaseToken, error, errorClass, retryAfterSeconds) =>
      call<FailOutcome>(client, "fail_job", {
        p_job_id: jobId,
        p_lease_token: leaseToken,
        p_error: error,
        p_error_class: errorClass,
        p_retry_after_seconds: retryAfterSeconds ?? null,
      }),
    deferJob: (jobId, leaseToken, delaySeconds, reason) =>
      call<boolean>(client, "defer_job", {
        p_job_id: jobId,
        p_lease_token: leaseToken,
        p_delay_seconds: delaySeconds,
        p_reason: reason,
      }),
    startRun: (workerId, trigger) => call<string>(client, "start_worker_run", { p_worker_id: workerId, p_trigger: trigger }),
    async finishRun(runId, status, stats: WorkerRunStats, error) {
      await call<null>(client, "finish_worker_run", {
        p_run_id: runId,
        p_status: status,
        p_events_dispatched: stats.eventsDispatched,
        p_jobs_claimed: stats.jobsClaimed,
        p_jobs_succeeded: stats.jobsSucceeded,
        p_jobs_retried: stats.jobsRetried,
        p_jobs_dead_lettered: stats.jobsDeadLettered,
        p_jobs_deferred: stats.jobsDeferred,
        p_error: error ?? null,
      });
    },
  };
}

const FN_NAME = /^[a-z_][a-z0-9_]*$/;

/** Schema-validated RPC for handlers' domain writes (service identity). */
export function createSupabaseRpc(client: SupabaseClient): RpcClient {
  return {
    async call<T>(fn: string, args: Record<string, unknown>, schema: z.ZodType<T>): Promise<T> {
      if (!FN_NAME.test(fn)) throw new Error(`Invalid function name: ${fn}`);
      return schema.parse(await call<unknown>(client, fn, args));
    },
  };
}
