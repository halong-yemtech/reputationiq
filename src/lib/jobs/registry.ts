import { businessRefreshHandler } from "./handlers/business-refresh";
import { discoveryFetchPageHandler } from "./handlers/discovery-fetch-page";
import { opportunityRescoreSweepHandler } from "./handlers/opportunity-rescore-sweep";
import { opportunityScoreHandler } from "./handlers/opportunity-score";
import { reviewAssessHandler } from "./handlers/review-assess";
import { reviewFetchPageHandler } from "./handlers/review-fetch-page";
import { selfTestHandler } from "./handlers/self-test";
import { statisticsRefreshHandler } from "./handlers/statistics-refresh";
import type { JobHandler } from "./types";

/**
 * Every job handler the worker can execute. Adding a handler requires a
 * migration that inserts the matching public.job_handlers row and
 * public.event_subscriptions rows; tests/db/parity.test.ts enforces this.
 */
export const JOB_HANDLERS: readonly JobHandler<unknown>[] = [
  selfTestHandler as JobHandler<unknown>,
  discoveryFetchPageHandler as JobHandler<unknown>,
  businessRefreshHandler as JobHandler<unknown>,
  reviewFetchPageHandler as JobHandler<unknown>,
  reviewAssessHandler as JobHandler<unknown>,
  opportunityScoreHandler as JobHandler<unknown>,
  opportunityRescoreSweepHandler as JobHandler<unknown>,
  statisticsRefreshHandler as JobHandler<unknown>,
];

export const handlerRegistry: ReadonlyMap<string, JobHandler<unknown>> = new Map(
  JOB_HANDLERS.map((handler) => [handler.key, handler]),
);
