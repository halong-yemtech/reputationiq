import type { ControlCentreSnapshot } from "./snapshot";

export type SignalLevel = "ok" | "info" | "warning" | "critical";

export interface HealthSignal {
  key: string;
  label: string;
  level: SignalLevel;
  value: string;
  detail: string;
}

const LEVEL_ORDER: Record<SignalLevel, number> = { ok: 0, info: 1, warning: 2, critical: 3 };

export function worstLevel(signals: readonly HealthSignal[]): SignalLevel {
  return signals.reduce<SignalLevel>((worst, s) => (LEVEL_ORDER[s.level] > LEVEL_ORDER[worst] ? s.level : worst), "ok");
}

export function formatSeconds(totalSeconds: number | null): string {
  if (totalSeconds === null) return "n/a";
  const s = Math.max(0, Math.round(totalSeconds));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  const h = Math.floor(s / 3600);
  return `${h}h ${Math.floor((s % 3600) / 60)}m`;
}

function secondsSince(iso: string | null, nowMs: number): number | null {
  if (!iso) return null;
  return (nowMs - new Date(iso).getTime()) / 1000;
}

/**
 * Turns a snapshot into operator-facing signals. Thresholds come from the
 * organisation's settings (monitoring.*). Pure: tested in tests/unit.
 */
export function computeHealthSignals(snapshot: ControlCentreSnapshot, nowMs: number): HealthSignal[] {
  const t = snapshot.thresholds;
  const signals: HealthSignal[] = [];

  const lag = snapshot.outbox.oldest_pending_seconds;
  signals.push({
    key: "outbox",
    label: "Event dispatch",
    level:
      snapshot.outbox.failed > 0 ? "warning" : lag !== null && lag > t.outbox_lag_warning_seconds ? "warning" : "ok",
    value: `${snapshot.outbox.pending} pending`,
    detail:
      snapshot.outbox.failed > 0
        ? `${snapshot.outbox.failed} event(s) failed to dispatch and are being retried.`
        : lag === null
          ? "No events waiting."
          : `Oldest waiting ${formatSeconds(lag)} (warning above ${formatSeconds(t.outbox_lag_warning_seconds)}).`,
  });

  const age = snapshot.jobs.oldest_ready_seconds;
  signals.push({
    key: "queue",
    label: "Job queue",
    level: age !== null && age > t.queue_age_warning_seconds ? "warning" : "ok",
    value: `${snapshot.jobs.ready} ready · ${snapshot.jobs.running} running`,
    detail:
      age === null
        ? "No jobs waiting to run."
        : `Oldest ready job waiting ${formatSeconds(age)} (warning above ${formatSeconds(t.queue_age_warning_seconds)}).`,
  });

  const silence = secondsSince(snapshot.worker.last_completed_at, nowMs);
  const hasWork = snapshot.jobs.ready > 0;
  let workerLevel: SignalLevel = "ok";
  if (snapshot.worker.failed_last_hour > 0) workerLevel = "warning";
  if (hasWork && (silence === null || silence > t.worker_silence_warning_seconds)) workerLevel = "critical";
  signals.push({
    key: "worker",
    label: "Worker",
    level: workerLevel,
    value: silence === null ? "No completed runs" : `Last run ${formatSeconds(silence)} ago`,
    detail:
      workerLevel === "critical"
        ? "Jobs are waiting but no worker has completed recently. Check the worker trigger in System Health."
        : snapshot.worker.failed_last_hour > 0
          ? `${snapshot.worker.failed_last_hour} worker run(s) failed in the last hour.`
          : `${snapshot.worker.runs_last_hour} run(s) in the last hour.`,
  });

  signals.push({
    key: "dead_letters",
    label: "Dead letters",
    level: snapshot.dead_letters_open > 0 ? "warning" : "ok",
    value: String(snapshot.dead_letters_open),
    detail:
      snapshot.dead_letters_open > 0 ? "Jobs need an operator decision: replay or discard." : "No jobs need attention.",
  });

  const exc = snapshot.exceptions_open;
  signals.push({
    key: "exceptions",
    label: "Open exceptions",
    level: exc.critical > 0 ? "critical" : exc.error > 0 ? "warning" : exc.warning > 0 ? "info" : "ok",
    value: String(exc.critical + exc.error + exc.warning + exc.info),
    detail: `${exc.critical} critical · ${exc.error} error · ${exc.warning} warning · ${exc.info} info`,
  });

  const open = snapshot.circuit_breakers.filter((c) => c.status !== "closed");
  signals.push({
    key: "circuits",
    label: "Dependencies",
    level: open.length > 0 ? "warning" : "ok",
    value: open.length > 0 ? `${open.length} circuit(s) open` : "All closed",
    detail:
      open.length > 0
        ? `Calls paused to: ${open.map((c) => c.dependency_key).join(", ")}.`
        : "No dependency is being short-circuited.",
  });

  return signals;
}
