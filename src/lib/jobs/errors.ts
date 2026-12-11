/**
 * Handler error taxonomy. Handlers throw these to tell the worker what to do;
 * anything else is treated as a transient (retryable) failure.
 *
 *   RetryableError   -> retry with exponential backoff (counts as an attempt)
 *   PermanentError   -> dead-letter immediately (bad input, invariant broken)
 *   DependencyError  -> retry, and count a failure on the dependency's circuit breaker
 *   JobTimeoutError  -> retry (the attempt exceeded its time limit)
 *   DeferJob         -> not a failure: reschedule without consuming an attempt
 *                       (lock busy, provider rate limit, outside sending window)
 */
export class RetryableError extends Error {
  constructor(
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "RetryableError";
  }
}

export class PermanentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PermanentError";
  }
}

export class DependencyError extends Error {
  constructor(
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "DependencyError";
  }
}

export class JobTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`Job attempt exceeded its ${timeoutMs} ms time limit.`);
    this.name = "JobTimeoutError";
  }
}

export class DeferJob extends Error {
  constructor(
    readonly reason: string,
    readonly delaySeconds: number,
  ) {
    super(`Deferred: ${reason}`);
    this.name = "DeferJob";
  }
}

export type FailureClass = "retryable" | "permanent" | "dependency" | "timeout";

export type ErrorDisposition =
  | { kind: "defer"; reason: string; delaySeconds: number }
  | { kind: "fail"; errorClass: FailureClass; message: string; retryAfterSeconds?: number };

const MAX_ERROR_LENGTH = 2000;

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

/** Pure mapping from a thrown value to the worker's next action. */
export function classifyError(error: unknown): ErrorDisposition {
  if (error instanceof DeferJob) {
    return { kind: "defer", reason: error.reason, delaySeconds: Math.max(1, Math.round(error.delaySeconds)) };
  }
  const message = messageOf(error).slice(0, MAX_ERROR_LENGTH);
  if (error instanceof PermanentError) return { kind: "fail", errorClass: "permanent", message };
  if (error instanceof JobTimeoutError) return { kind: "fail", errorClass: "timeout", message };
  if (error instanceof DependencyError) {
    return { kind: "fail", errorClass: "dependency", message, retryAfterSeconds: error.retryAfterSeconds };
  }
  if (error instanceof RetryableError) {
    return { kind: "fail", errorClass: "retryable", message, retryAfterSeconds: error.retryAfterSeconds };
  }
  return { kind: "fail", errorClass: "retryable", message };
}
