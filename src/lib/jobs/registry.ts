import { billingSendReminderHandler } from "./handlers/billing-send-reminder";
import { businessRefreshHandler } from "./handlers/business-refresh";
import { contactsFetchHandler } from "./handlers/contacts-fetch";
import { emailCheckDnsHandler } from "./handlers/email-check-dns";
import { emailProcessInboundHandler } from "./handlers/email-process-inbound";
import { emailSendHandler } from "./handlers/email-send";
import { emailSimulateEventsHandler } from "./handlers/email-simulate-events";
import { discoveryFetchPageHandler } from "./handlers/discovery-fetch-page";
import { paymentsReconcileHandler } from "./handlers/payments-reconcile";
import { placeLinkBusinessHandler } from "./handlers/place-link-business";
import { opportunityRescoreSweepHandler } from "./handlers/opportunity-rescore-sweep";
import { opportunityScoreHandler } from "./handlers/opportunity-score";
import { orderCreateAuthorisationHandler } from "./handlers/order-create-authorisation";
import { reviewAssessHandler } from "./handlers/review-assess";
import { reviewFetchPageHandler } from "./handlers/review-fetch-page";
import { selfTestHandler } from "./handlers/self-test";
import { websiteFindEmailsHandler } from "./handlers/website-find-emails";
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
  contactsFetchHandler as JobHandler<unknown>,
  emailSendHandler as JobHandler<unknown>,
  emailSimulateEventsHandler as JobHandler<unknown>,
  emailProcessInboundHandler as JobHandler<unknown>,
  paymentsReconcileHandler as JobHandler<unknown>,
  billingSendReminderHandler as JobHandler<unknown>,
  placeLinkBusinessHandler as JobHandler<unknown>,
  websiteFindEmailsHandler as JobHandler<unknown>,
  emailCheckDnsHandler as JobHandler<unknown>,
  orderCreateAuthorisationHandler as JobHandler<unknown>,
];

export const handlerRegistry: ReadonlyMap<string, JobHandler<unknown>> = new Map(
  JOB_HANDLERS.map((handler) => [handler.key, handler]),
);
