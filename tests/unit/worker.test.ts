import { describe, expect, it } from "vitest";
import { z } from "zod";
import { DeferJob, DependencyError, PermanentError } from "@/lib/jobs/errors";
import { mapWithConcurrency, runWorker, withTimeout } from "@/lib/jobs/worker";
import {
  defineHandler,
  type ClaimedJob,
  type FailOutcome,
  type JobHandler,
  type JobStore,
  type QueueName,
  type RpcClient,
} from "@/lib/jobs/types";

type Mode = "ok" | "permanent" | "dependency" | "defer" | "hang" | "throw";

const handler = defineHandler({
  key: "test.unit",
  description: "unit",
  config: {
    category: "business",
    queue: "jobs_default",
    maxAttempts: 2,
    backoffBaseSeconds: 1,
    backoffMaxSeconds: 5,
    leaseSeconds: 30,
    timeoutMs: 50,
    controlKeys: ["all_automation"],
    dependencyKey: null,
    subscribesTo: [],
  },
  payloadSchema: z.object({ mode: z.enum(["ok", "permanent", "dependency", "defer", "hang", "throw"]) }),
  async run(_ctx, payload) {
    switch (payload.mode as Mode) {
      case "ok":
        return { result: { done: true } };
      case "permanent":
        throw new PermanentError("nope");
      case "dependency":
        throw new DependencyError("provider down", 15);
      case "defer":
        throw new DeferJob("lock_busy", 7);
      case "hang":
        await new Promise((r) => setTimeout(r, 500));
        return {};
      case "throw":
        throw new Error("boom");
    }
  },
});

const registry: ReadonlyMap<string, JobHandler<unknown>> = new Map([[handler.key, handler as JobHandler<unknown>]]);
const rpc: RpcClient = { call: async () => Promise.reject(new Error("not used")) };

let seq = 0;
function job(queue: QueueName, payload: Record<string, unknown>, handlerKey = handler.key): ClaimedJob {
  seq += 1;
  return {
    jobId: `job-${seq}`,
    organisationId: "org",
    handlerKey,
    queueName: queue,
    payload,
    attempt: 1,
    maxAttempts: 2,
    leaseToken: `lease-${seq}`,
    leaseExpiresAt: new Date(Date.now() + 30_000),
    leaseSeconds: 30,
    correlationId: "corr",
    workflowExecutionId: null,
    isSynthetic: true,
    event: null,
  };
}

class FakeStore implements JobStore {
  queues: Record<QueueName, ClaimedJob[]> = { jobs_critical: [], jobs_default: [], jobs_bulk: [] };
  log: string[] = [];
  lostLeases = new Set<string>();
  failOutcome: FailOutcome = "retry_scheduled";
  claimError: Error | null = null;
  outboxBatches: number[] = [];
  finished: { status: string; error?: string } | null = null;

  async dispatchOutbox(): Promise<number> {
    return this.outboxBatches.shift() ?? 0;
  }
  async claimJobs(queue: QueueName, batchSize: number): Promise<ClaimedJob[]> {
    if (this.claimError) throw this.claimError;
    const taken = this.queues[queue].splice(0, batchSize);
    if (taken.length) this.log.push(`claim:${queue}:${taken.length}`);
    return taken;
  }
  async completeJob(jobId: string, leaseToken: string): Promise<boolean> {
    this.log.push(`complete:${jobId}`);
    return !this.lostLeases.has(leaseToken);
  }
  async failJob(jobId: string, leaseToken: string, _e: string, errorClass: string, retryAfter?: number) {
    this.log.push(`fail:${jobId}:${errorClass}${retryAfter ? `:${retryAfter}` : ""}`);
    return this.lostLeases.has(leaseToken) ? ("lease_lost" as const) : this.failOutcome;
  }
  async deferJob(jobId: string, _l: string, delay: number, reason: string): Promise<boolean> {
    this.log.push(`defer:${jobId}:${delay}:${reason}`);
    return true;
  }
  async startRun(): Promise<string> {
    return "run-1";
  }
  async finishRun(_id: string, status: "completed" | "failed", _s: unknown, error?: string): Promise<void> {
    this.finished = { status, error };
  }
}

function run(store: FakeStore, extra: Partial<Parameters<typeof runWorker>[0]> = {}) {
  return runWorker({ store, rpc, registry, workerId: "w", trigger: "dev", budgetMs: 10_000, ...extra });
}

describe("runWorker", () => {
  it("processes the highest-priority queue first and returns to it after every batch", async () => {
    const store = new FakeStore();
    store.queues.jobs_bulk.push(job("jobs_bulk", { mode: "ok" }));
    store.queues.jobs_default.push(job("jobs_default", { mode: "ok" }), job("jobs_default", { mode: "ok" }));
    store.queues.jobs_critical.push(job("jobs_critical", { mode: "ok" }));
    const summary = await run(store, { batchSize: 1 });
    expect(store.log.filter((l) => l.startsWith("claim"))).toEqual([
      "claim:jobs_critical:1",
      "claim:jobs_default:1",
      "claim:jobs_default:1",
      "claim:jobs_bulk:1",
    ]);
    expect(summary.stats).toMatchObject({ jobsClaimed: 4, jobsSucceeded: 4 });
    expect(summary.stoppedBecause).toBe("idle");
    expect(store.finished).toEqual({ status: "completed", error: undefined });
  });

  it("maps handler outcomes to store calls and stats", async () => {
    const store = new FakeStore();
    const jobs = (["permanent", "dependency", "defer", "throw"] as const).map((mode) => job("jobs_default", { mode }));
    store.queues.jobs_default.push(...jobs);
    const summary = await run(store);
    expect(store.log).toContain(`fail:${jobs[0]!.jobId}:permanent`);
    expect(store.log).toContain(`fail:${jobs[1]!.jobId}:dependency:15`);
    expect(store.log).toContain(`defer:${jobs[2]!.jobId}:7:lock_busy`);
    expect(store.log).toContain(`fail:${jobs[3]!.jobId}:retryable`);
    expect(summary.stats).toMatchObject({ jobsRetried: 3, jobsDeferred: 1, jobsSucceeded: 0 });
  });

  it("times out hung handlers and reports them as timeouts", async () => {
    const store = new FakeStore();
    const j = job("jobs_default", { mode: "hang" });
    store.queues.jobs_default.push(j);
    await run(store);
    expect(store.log).toContain(`fail:${j.jobId}:timeout`);
  });

  it("dead-letters invalid payloads and unknown handlers as permanent failures", async () => {
    const store = new FakeStore();
    store.failOutcome = "dead_lettered";
    const bad = job("jobs_default", { mode: "explode" });
    const orphan = job("jobs_default", { mode: "ok" }, "test.missing");
    store.queues.jobs_default.push(bad, orphan);
    const summary = await run(store);
    expect(store.log).toContain(`fail:${bad.jobId}:permanent`);
    expect(store.log).toContain(`fail:${orphan.jobId}:permanent`);
    expect(summary.stats.jobsDeadLettered).toBe(2);
  });

  it("counts lost leases instead of claiming success", async () => {
    const store = new FakeStore();
    const j = job("jobs_default", { mode: "ok" });
    store.lostLeases.add(j.leaseToken);
    store.queues.jobs_default.push(j);
    const summary = await run(store);
    expect(summary.stats).toMatchObject({ jobsSucceeded: 0, leasesLost: 1 });
  });

  it("defers rather than starts a job it cannot finish within the budget", async () => {
    const store = new FakeStore();
    const j = job("jobs_default", { mode: "ok" });
    store.queues.jobs_default.push(j);
    // Frozen clock, 2,049 ms budget: the loop guard passes (0 < deadline - 2 s margin), but the
    // job needs its 50 ms timeout plus the 2 s margin, so it is deferred instead of started.
    const summary = await run(store, { budgetMs: 2_049, now: () => 0 });
    expect(store.log).toContain(`defer:${j.jobId}:1:worker_budget_exhausted`);
    expect(summary.stats.jobsDeferred).toBe(1);
  });

  it("stops when the budget is spent", async () => {
    const store = new FakeStore();
    store.queues.jobs_default.push(job("jobs_default", { mode: "ok" }));
    const summary = await run(store, { budgetMs: 1_000, now: () => 0 });
    expect(summary.stoppedBecause).toBe("budget");
    expect(summary.stats.jobsClaimed).toBe(0);
  });

  it("dispatches follow-up events when idle before stopping", async () => {
    const store = new FakeStore();
    store.outboxBatches = [3, 2, 0];
    const summary = await run(store);
    expect(summary.stats.eventsDispatched).toBe(5);
  });

  it("records a failed run and rethrows on infrastructure errors", async () => {
    const store = new FakeStore();
    store.claimError = new Error("database unreachable");
    await expect(run(store)).rejects.toThrow("database unreachable");
    expect(store.finished).toEqual({ status: "failed", error: "database unreachable" });
  });
});

describe("worker utilities", () => {
  it("withTimeout aborts the signal and rejects", async () => {
    let aborted = false;
    await expect(
      withTimeout(
        (signal) =>
          new Promise((resolve) => {
            signal.addEventListener("abort", () => {
              aborted = true;
            });
            setTimeout(resolve, 200);
          }),
        10,
      ),
    ).rejects.toThrow(/10 ms/);
    expect(aborted).toBe(true);
  });

  it("mapWithConcurrency never exceeds the limit and processes everything", async () => {
    let inFlight = 0;
    let peak = 0;
    const done: number[] = [];
    await mapWithConcurrency([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      done.push(n);
      inFlight -= 1;
    });
    expect(peak).toBe(3);
    expect(done.sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });
});
