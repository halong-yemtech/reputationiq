import { describe, expect, it } from "vitest";
import { computeHealthSignals, formatSeconds, worstLevel } from "@/lib/control-centre/health";
import type { ControlCentreSnapshot } from "@/lib/control-centre/snapshot";

const NOW = Date.parse("2026-12-11T00:10:00Z");

function snapshot(overrides: Partial<ControlCentreSnapshot> = {}): ControlCentreSnapshot {
  return {
    generated_at: new Date(NOW).toISOString(),
    execution_mode: "simulation",
    controls: [],
    jobs: { queued: 0, running: 0, retry_scheduled: 0, deferred: 0, ready: 0, oldest_ready_seconds: null },
    last_24h: { succeeded: 0, dead_lettered: 0 },
    queues: [],
    outbox: { pending: 0, failed: 0, oldest_pending_seconds: null },
    dead_letters_open: 0,
    exceptions_open: { critical: 0, error: 0, warning: 0, info: 0 },
    circuit_breakers: [],
    worker: { last_started_at: null, last_completed_at: null, runs_last_hour: 0, failed_last_hour: 0 },
    self_tests: [],
    thresholds: { outbox_lag_warning_seconds: 60, queue_age_warning_seconds: 300, worker_silence_warning_seconds: 120 },
    ...overrides,
  };
}

const level = (s: ControlCentreSnapshot, key: string) => computeHealthSignals(s, NOW).find((x) => x.key === key)?.level;

describe("health signals", () => {
  it("an idle system is healthy even if no worker has ever run", () => {
    expect(worstLevel(computeHealthSignals(snapshot(), NOW))).toBe("ok");
  });

  it("flags outbox lag and failures against the configured threshold", () => {
    expect(level(snapshot({ outbox: { pending: 3, failed: 0, oldest_pending_seconds: 59 } }), "outbox")).toBe("ok");
    expect(level(snapshot({ outbox: { pending: 3, failed: 0, oldest_pending_seconds: 61 } }), "outbox")).toBe("warning");
    expect(level(snapshot({ outbox: { pending: 0, failed: 1, oldest_pending_seconds: null } }), "outbox")).toBe("warning");
  });

  it("is critical when work is waiting and the worker is silent", () => {
    const waiting = { queued: 2, running: 0, retry_scheduled: 0, deferred: 0, ready: 2, oldest_ready_seconds: 30 };
    expect(level(snapshot({ jobs: waiting }), "worker")).toBe("critical");
    const recent = new Date(NOW - 30_000).toISOString();
    expect(
      level(snapshot({ jobs: waiting, worker: { last_started_at: recent, last_completed_at: recent, runs_last_hour: 9, failed_last_hour: 0 } }), "worker"),
    ).toBe("ok");
    const stale = new Date(NOW - 600_000).toISOString();
    expect(
      level(snapshot({ jobs: waiting, worker: { last_started_at: stale, last_completed_at: stale, runs_last_hour: 1, failed_last_hour: 0 } }), "worker"),
    ).toBe("critical");
  });

  it("escalates exceptions by severity and reports open circuits", () => {
    expect(level(snapshot({ exceptions_open: { critical: 1, error: 0, warning: 0, info: 0 } }), "exceptions")).toBe("critical");
    expect(level(snapshot({ exceptions_open: { critical: 0, error: 2, warning: 0, info: 0 } }), "exceptions")).toBe("warning");
    expect(
      level(
        snapshot({
          circuit_breakers: [
            {
              dependency_key: "email:sandbox",
              status: "open",
              consecutive_failures: 5,
              failure_threshold: 5,
              opened_at: null,
              last_failure_at: null,
              last_error: null,
            },
          ],
        }),
        "circuits",
      ),
    ).toBe("warning");
  });

  it("formats durations", () => {
    expect(formatSeconds(null)).toBe("n/a");
    expect(formatSeconds(42)).toBe("42s");
    expect(formatSeconds(125)).toBe("2m 5s");
    expect(formatSeconds(7_260)).toBe("2h 1m");
  });
});
