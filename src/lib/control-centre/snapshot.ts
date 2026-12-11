import { z } from "zod";
import { AUTOMATION_CONTROL_KEYS, QUEUES } from "@/lib/jobs/types";

/** Shape of public.get_control_centre_snapshot(); parsed on every read. */
const count = z.number().int().nonnegative();
const seconds = z.number().nullable();
const timestamp = z.string().nullable();

export const controlSchema = z.object({
  key: z.enum(AUTOMATION_CONTROL_KEYS),
  name: z.string(),
  description: z.string(),
  is_paused: z.boolean(),
  reason: z.string().nullable(),
  changed_at: timestamp,
  changed_by_name: z.string().nullable(),
});

export const circuitSchema = z.object({
  dependency_key: z.string(),
  status: z.enum(["closed", "open", "half_open"]),
  consecutive_failures: count,
  failure_threshold: count,
  opened_at: timestamp,
  last_failure_at: timestamp,
  last_error: z.string().nullable(),
});

export const selfTestSchema = z.object({
  id: z.uuid(),
  status: z.string(),
  created_at: z.string(),
  completed_at: timestamp,
  duration_ms: z.number().nullable(),
  retry_count: count,
  failure_reason: z.string().nullable(),
  waiting_reason: z.string().nullable(),
  sla_due_at: timestamp,
});

export const controlCentreSnapshotSchema = z.object({
  generated_at: z.string(),
  execution_mode: z.enum(["simulation", "live"]),
  controls: z.array(controlSchema),
  jobs: z.object({
    queued: count,
    running: count,
    retry_scheduled: count,
    deferred: count,
    ready: count,
    oldest_ready_seconds: seconds,
  }),
  last_24h: z.object({ succeeded: count, dead_lettered: count }),
  queues: z.array(z.object({ queue_name: z.enum(QUEUES), ready: count, scheduled: count, running: count })),
  outbox: z.object({ pending: count, failed: count, oldest_pending_seconds: seconds }),
  dead_letters_open: count,
  exceptions_open: z.object({ critical: count, error: count, warning: count, info: count }),
  circuit_breakers: z.array(circuitSchema),
  worker: z.object({
    last_started_at: timestamp,
    last_completed_at: timestamp,
    runs_last_hour: count,
    failed_last_hour: count,
  }),
  self_tests: z.array(selfTestSchema),
  thresholds: z.object({
    outbox_lag_warning_seconds: z.number().positive(),
    queue_age_warning_seconds: z.number().positive(),
    worker_silence_warning_seconds: z.number().positive(),
  }),
});

export type ControlCentreSnapshot = z.infer<typeof controlCentreSnapshotSchema>;
export type AutomationControl = z.infer<typeof controlSchema>;
export type CircuitBreaker = z.infer<typeof circuitSchema>;
export type SelfTestRun = z.infer<typeof selfTestSchema>;
