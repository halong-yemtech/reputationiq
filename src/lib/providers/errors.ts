/**
 * Provider failures, as adapters report them. Handlers translate each kind
 * into a provider_requests outcome (for cost, usage and the provider's
 * circuit breaker) and a job disposition.
 */
export const PROVIDER_ERROR_KINDS = [
  "rate_limited",
  "unavailable",
  "timeout",
  "unauthorised",
  "invalid_response",
  "invalid_request",
  "not_supported",
] as const;
export type ProviderErrorKind = (typeof PROVIDER_ERROR_KINDS)[number];

export class ProviderError extends Error {
  constructor(
    readonly kind: ProviderErrorKind,
    message: string,
    readonly options: { retryAfterSeconds?: number; httpStatus?: number; latencyMs?: number } = {},
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

/** Outcome recorded by public.finish_provider_request for a failed call. */
export type FailedCallOutcome = "rate_limited" | "error" | "timeout" | "auth_failed" | "invalid_response" | "not_sent";

export function outcomeForProviderError(kind: ProviderErrorKind): FailedCallOutcome {
  switch (kind) {
    case "rate_limited":
      return "rate_limited";
    case "timeout":
      return "timeout";
    case "unauthorised":
      return "auth_failed";
    case "invalid_response":
      return "invalid_response";
    case "invalid_request":
    case "not_supported":
      return "not_sent";
    case "unavailable":
      return "error";
  }
}

/** Kinds that will not get better by retrying the same request. */
export function isPermanentProviderError(kind: ProviderErrorKind): boolean {
  return kind === "unauthorised" || kind === "invalid_request" || kind === "not_supported";
}
