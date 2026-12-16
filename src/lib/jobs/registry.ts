import { aiClassifyInboundHandler } from "./handlers/ai-classify-inbound";
import { billingSendReminderHandler } from "./handlers/billing-send-reminder";
import { experimentsCheckGuardrailsHandler } from "./handlers/experiments-check-guardrails";
import { forecastRunHandler } from "./handlers/forecast-run";
import { businessRefreshHandler } from "./handlers/business-refresh";
import { caseCheckStatusHandler } from "./handlers/case-check-status";
import { casesOpenForAgreementHandler } from "./handlers/cases-open-for-agreement";
import { contactsFetchHandler } from "./handlers/contacts-fetch";
import { emailCheckDnsHandler } from "./handlers/email-check-dns";
import { emailProcessInboundHandler } from "./handlers/email-process-inbound";
import { emailSendHandler } from "./handlers/email-send";
import { emailSimulateEventsHandler } from "./handlers/email-simulate-events";
import { discoveryFetchPageHandler } from "./handlers/discovery-fetch-page";
import { negotiationRespondHandler } from "./handlers/negotiation-respond";
import { invoiceCreateForOutcomesHandler } from "./handlers/invoice-create-for-outcomes";
import { marketCountCellHandler } from "./handlers/market-count-cell";
import { placeSweepCellHandler } from "./handlers/place-sweep-cell";
import { paymentsReconcileHandler } from "./handlers/payments-reconcile";
import { placeLinkBusinessHandler } from "./handlers/place-link-business";
import { opportunityRescoreSweepHandler } from "./handlers/opportunity-rescore-sweep";
import { opportunityScoreHandler } from "./handlers/opportunity-score";
import { reviewAssessHandler } from "./handlers/review-assess";
import { reviewFetchPageHandler } from "./handlers/review-fetch-page";
import { selfTestHandler } from "./handlers/self-test";
import { statisticsRefreshHandler } from "./handlers/statistics-refresh";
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
  statisticsRefreshHandler as JobHandler<unknown>,
  contactsFetchHandler as JobHandler<unknown>,
  emailSendHandler as JobHandler<unknown>,
  emailSimulateEventsHandler as JobHandler<unknown>,
  emailProcessInboundHandler as JobHandler<unknown>,
  aiClassifyInboundHandler as JobHandler<unknown>,
  negotiationRespondHandler as JobHandler<unknown>,
  casesOpenForAgreementHandler as JobHandler<unknown>,
  caseCheckStatusHandler as JobHandler<unknown>,
  invoiceCreateForOutcomesHandler as JobHandler<unknown>,
  paymentsReconcileHandler as JobHandler<unknown>,
  billingSendReminderHandler as JobHandler<unknown>,
  experimentsCheckGuardrailsHandler as JobHandler<unknown>,
  forecastRunHandler as JobHandler<unknown>,
  placeLinkBusinessHandler as JobHandler<unknown>,
  marketCountCellHandler as JobHandler<unknown>,
  placeSweepCellHandler as JobHandler<unknown>,
  websiteFindEmailsHandler as JobHandler<unknown>,
  emailCheckDnsHandler as JobHandler<unknown>,
];

export const handlerRegistry: ReadonlyMap<string, JobHandler<unknown>> = new Map(
  JOB_HANDLERS.map((handler) => [handler.key, handler]),
);
