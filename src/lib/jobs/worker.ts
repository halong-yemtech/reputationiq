import { classifyError, JobTimeoutError, PermanentError } from "./errors";
import {
  QUEUES,
  type ClaimedJob,
  type HandlerLogger,
  type JobHandler,
  type JobStore,
  type QueueName,
  type RpcClient,
  type WorkerRunStats,
} from "./types";

/** Never start an attempt with less than this much budget left after its timeout. */
const SAFETY_MARGIN_MS = 2_000;

export interface WorkerOptions {
  store: JobStore;
  rpc: RpcClient;
  registry: ReadonlyMap<string, JobHandler<unknown>>;
  workerId: string;
  trigger: "cron" | "manual" | "dev";
  /** Total wall-clock budget for this run (keep below the platform's function limit). */
  budgetMs: number;
  batchSize?: number;
  concurrency?: number;
  dispatchBatchSize?: number;
  /** Queues in priority order. */
  queues?: readonly QueueName[];
  now?: () => number;
  log?: HandlerLogger;
}

export interface WorkerRunSummary {
  runId: string;
  stats: WorkerRunStats;
  durationMs: number;
  stoppedBecause: "idle" | "budget";
}

export const silentLogger: HandlerLogger = { info: () => {}, warn: () => {} };

export function emptyStats(): WorkerRunStats {
  return {
    eventsDispatched: 0,
    jobsClaimed: 0,
    jobsSucceeded: 0,
    jobsRetried: 0,
    jobsDeadLettered: 0,
    jobsDeferred: 0,
    leasesLost: 0,
  };
}

/** Runs `fn` with an abort signal and rejects with JobTimeoutError after `ms`. */
export async function withTimeout<T>(fn: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new JobTimeoutError(ms);
      controller.abort(error);
      reject(error);
    }, ms);
  });
  try {
    return await Promise.race([fn(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Processes items with at most `limit` in flight; rejects on the first error. */
export async function mapWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      await fn(item as T);
    }
  });
  await Promise.all(workers);
}

/**
 * One bounded worker run: dispatch the outbox, then repeatedly claim and
 * execute jobs from the highest-priority non-empty queue until idle or out of
 * budget. Safe to run concurrently with other workers (leases + SKIP LOCKED).
 *
 * Infrastructure errors (database unreachable) abort the run; unfinished jobs
 * recover automatically when their leases expire.
 */
export async function runWorker(options: WorkerOptions): Promise<WorkerRunSummary> {
  const {
    store,
    rpc,
    registry,
    workerId,
    trigger,
    budgetMs,
    batchSize = 10,
    concurrency = 4,
    dispatchBatchSize = 500,
    queues = QUEUES,
    now = Date.now,
    log = silentLogger,
  } = options;

  const startedAt = now();
  const deadline = startedAt + budgetMs;
  const stats = emptyStats();
  const runId = await store.startRun(workerId, trigger);
  let stoppedBecause: WorkerRunSummary["stoppedBecause"] = "idle";

  async function execute(job: ClaimedJob): Promise<void> {
    const handler = registry.get(job.handlerKey);
    try {
      if (!handler) {
        throw new PermanentError(`No handler is registered for "${job.handlerKey}".`);
      }
      const remaining = deadline - now();
      if (remaining < handler.config.timeoutMs + SAFETY_MARGIN_MS) {
        // Not enough budget left to give this attempt its full time limit.
        const deferred = await store.deferJob(job.jobId, job.leaseToken, 1, "worker_budget_exhausted");
        if (deferred) stats.jobsDeferred += 1;
        else stats.leasesLost += 1;
        return;
      }
      const parsed = handler.payloadSchema.safeParse(job.payload);
      if (!parsed.success) {
        throw new PermanentError(`Invalid payload for ${job.handlerKey}: ${parsed.error.message}`);
      }
      const output = await withTimeout(
        (signal) => handler.run({ job, signal, rpc, workerId, log }, parsed.data),
        handler.config.timeoutMs,
      );
      const completed = await store.completeJob(job.jobId, job.leaseToken, output?.result ?? null);
      if (completed) stats.jobsSucceeded += 1;
      else stats.leasesLost += 1;
    } catch (error) {
      const disposition = classifyError(error);
      if (disposition.kind === "defer") {
        const deferred = await store.deferJob(job.jobId, job.leaseToken, disposition.delaySeconds, disposition.reason);
        if (deferred) stats.jobsDeferred += 1;
        else stats.leasesLost += 1;
        return;
      }
      log.warn("job attempt failed", {
        jobId: job.jobId,
        handler: job.handlerKey,
        attempt: job.attempt,
        errorClass: disposition.errorClass,
        error: disposition.message,
      });
      const outcome = await store.failJob(
        job.jobId,
        job.leaseToken,
        disposition.message,
        disposition.errorClass,
        disposition.retryAfterSeconds,
      );
      if (outcome === "retry_scheduled") stats.jobsRetried += 1;
      else if (outcome === "dead_lettered") stats.jobsDeadLettered += 1;
      else stats.leasesLost += 1;
    }
  }

  try {
    stats.eventsDispatched += await store.dispatchOutbox(dispatchBatchSize);

    outer: while (true) {
      if (now() >= deadline - SAFETY_MARGIN_MS) {
        stoppedBecause = "budget";
        break;
      }
      for (const queue of queues) {
        const jobs = await store.claimJobs(queue, batchSize, workerId);
        if (jobs.length === 0) continue;
        stats.jobsClaimed += jobs.length;
        await mapWithConcurrency(jobs, concurrency, execute);
        continue outer; // always return to the highest-priority queue
      }
      // Idle: handlers may have published follow-up events; dispatch once more.
      const dispatched = await store.dispatchOutbox(dispatchBatchSize);
      stats.eventsDispatched += dispatched;
      if (dispatched === 0) break;
    }

    await store.finishRun(runId, "completed", stats);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await store.finishRun(runId, "failed", stats, message).catch(() => undefined);
    throw error;
  }

  log.info("worker run finished", { runId, ...stats });
  return { runId, stats, durationMs: now() - startedAt, stoppedBecause };
}
