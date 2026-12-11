import type { z } from "zod";
import {
  toClaimedJob,
  type FailOutcome,
  type JobStore,
  type RpcClient,
  type WorkerRunStats,
} from "@/lib/jobs/types";
import { asService, type Db } from "./harness";

const FN_NAME = /^[a-z_][a-z0-9_]*$/;

/**
 * JobStore over PGlite that calls exactly the SQL functions the production
 * Supabase store calls through PostgREST, as the service_role.
 */
export function createPgliteJobStore(db: Db): JobStore {
  return {
    async dispatchOutbox(batchSize) {
      return asService(db, async (tx) => {
        const r = await tx.query<{ n: number }>("select public.dispatch_outbox($1) as n", [batchSize]);
        return r.rows[0]!.n;
      });
    },
    async claimJobs(queue, batchSize, workerId) {
      return asService(db, async (tx) => {
        const r = await tx.query("select * from public.claim_jobs($1, $2, $3)", [queue, batchSize, workerId]);
        return r.rows.map(toClaimedJob);
      });
    },
    async completeJob(jobId, leaseToken, result) {
      return asService(db, async (tx) => {
        const r = await tx.query<{ ok: boolean }>("select public.complete_job($1, $2, $3::jsonb) as ok", [
          jobId,
          leaseToken,
          result === null ? null : JSON.stringify(result),
        ]);
        return r.rows[0]!.ok;
      });
    },
    async failJob(jobId, leaseToken, error, errorClass, retryAfterSeconds) {
      return asService(db, async (tx) => {
        const r = await tx.query<{ outcome: FailOutcome }>(
          "select public.fail_job($1, $2, $3, $4, $5) as outcome",
          [jobId, leaseToken, error, errorClass, retryAfterSeconds ?? null],
        );
        return r.rows[0]!.outcome;
      });
    },
    async deferJob(jobId, leaseToken, delaySeconds, reason) {
      return asService(db, async (tx) => {
        const r = await tx.query<{ ok: boolean }>("select public.defer_job($1, $2, $3, $4) as ok", [
          jobId,
          leaseToken,
          delaySeconds,
          reason,
        ]);
        return r.rows[0]!.ok;
      });
    },
    async startRun(workerId, trigger) {
      return asService(db, async (tx) => {
        const r = await tx.query<{ id: string }>("select public.start_worker_run($1, $2) as id", [workerId, trigger]);
        return r.rows[0]!.id;
      });
    },
    async finishRun(runId, status, stats: WorkerRunStats, error) {
      await asService(db, async (tx) => {
        await tx.query("select public.finish_worker_run($1, $2, $3, $4, $5, $6, $7, $8, $9)", [
          runId,
          status,
          stats.eventsDispatched,
          stats.jobsClaimed,
          stats.jobsSucceeded,
          stats.jobsRetried,
          stats.jobsDeadLettered,
          stats.jobsDeferred,
          error ?? null,
        ]);
      });
    },
  };
}

export function createPgliteRpc(db: Db): RpcClient {
  return {
    async call<T>(fn: string, args: Record<string, unknown>, schema: z.ZodType<T>): Promise<T> {
      if (!FN_NAME.test(fn)) throw new Error(`Invalid function name: ${fn}`);
      const keys = Object.keys(args);
      keys.forEach((k) => {
        if (!FN_NAME.test(k)) throw new Error(`Invalid argument name: ${k}`);
      });
      const params = keys.map((k) => {
        const v = args[k];
        return v !== null && typeof v === "object" ? JSON.stringify(v) : v;
      });
      const named = keys.map((k, i) => `${k} => $${i + 1}`).join(", ");
      return asService(db, async (tx) => {
        const r = await tx.query<{ value: unknown }>(`select to_jsonb(public.${fn}(${named})) as value`, params);
        return schema.parse(r.rows[0]?.value);
      });
    },
  };
}
