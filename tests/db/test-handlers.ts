import { z } from "zod";
import { DeferJob, DependencyError, PermanentError, RetryableError } from "@/lib/jobs/errors";
import { aiClassifyInboundHandler } from "@/lib/jobs/handlers/ai-classify-inbound";
import { billingSendReminderHandler } from "@/lib/jobs/handlers/billing-send-reminder";
import { experimentsCheckGuardrailsHandler } from "@/lib/jobs/handlers/experiments-check-guardrails";
import { forecastRunHandler } from "@/lib/jobs/handlers/forecast-run";
import { marketCountCellHandler } from "@/lib/jobs/handlers/market-count-cell";
import { placeSweepCellHandler } from "@/lib/jobs/handlers/place-sweep-cell";
import { placeLinkBusinessHandler } from "@/lib/jobs/handlers/place-link-business";
import { businessRefreshHandler } from "@/lib/jobs/handlers/business-refresh";
import { caseCheckStatusHandler } from "@/lib/jobs/handlers/case-check-status";
import { casesOpenForAgreementHandler } from "@/lib/jobs/handlers/cases-open-for-agreement";
import { contactsFetchHandler } from "@/lib/jobs/handlers/contacts-fetch";
import { emailCheckDnsHandler } from "@/lib/jobs/handlers/email-check-dns";
import { emailProcessInboundHandler } from "@/lib/jobs/handlers/email-process-inbound";
import { emailSendHandler } from "@/lib/jobs/handlers/email-send";
import { emailSimulateEventsHandler } from "@/lib/jobs/handlers/email-simulate-events";
import { discoveryFetchPageHandler } from "@/lib/jobs/handlers/discovery-fetch-page";
import { negotiationRespondHandler } from "@/lib/jobs/handlers/negotiation-respond";
import { invoiceCreateForOutcomesHandler } from "@/lib/jobs/handlers/invoice-create-for-outcomes";
import { paymentsReconcileHandler } from "@/lib/jobs/handlers/payments-reconcile";
import { opportunityRescoreSweepHandler } from "@/lib/jobs/handlers/opportunity-rescore-sweep";
import { opportunityScoreHandler } from "@/lib/jobs/handlers/opportunity-score";
import { reviewAssessHandler } from "@/lib/jobs/handlers/review-assess";
import { reviewFetchPageHandler } from "@/lib/jobs/handlers/review-fetch-page";
import { selfTestHandler } from "@/lib/jobs/handlers/self-test";
import { statisticsRefreshHandler } from "@/lib/jobs/handlers/statistics-refresh";
import { websiteFindEmailsHandler } from "@/lib/jobs/handlers/website-find-emails";
import { defineHandler, type JobHandler } from "@/lib/jobs/types";
import type { Db } from "./harness";

export type EchoMode = "ok" | "retryable" | "dependency" | "permanent" | "defer" | "hang";

/** Mutable override so a test can change behaviour between attempts (e.g. before replay). */
export const echoBehaviour: { override: EchoMode | null; calls: number } = { override: null, calls: 0 };

/** Test-only business handler: respects kill switches and a circuit breaker. */
export const businessEchoHandler = defineHandler({
  key: "test.business_echo",
  description: "Test-only business handler",
  config: {
    category: "business",
    queue: "jobs_default",
    maxAttempts: 3,
    backoffBaseSeconds: 1,
    backoffMaxSeconds: 5,
    leaseSeconds: 30,
    timeoutMs: 300,
    controlKeys: ["all_automation", "outbound_email"],
    dependencyKey: "email:sandbox",
    subscribesTo: [],
  },
  payloadSchema: z.object({ mode: z.enum(["ok", "retryable", "dependency", "permanent", "defer", "hang"]) }),
  async run(ctx, payload) {
    echoBehaviour.calls += 1;
    const mode = echoBehaviour.override ?? payload.mode;
    switch (mode) {
      case "ok":
        return { result: { echoed: true, attempt: ctx.job.attempt } };
      case "retryable":
        throw new RetryableError("transient failure");
      case "dependency":
        throw new DependencyError("sandbox mailbox unavailable");
      case "permanent":
        throw new PermanentError("invalid recipient");
      case "defer":
        throw new DeferJob("rate_limited", 42);
      case "hang":
        await new Promise((resolve) => setTimeout(resolve, 5_000));
        return {};
    }
  },
});

export const testRegistry: ReadonlyMap<string, JobHandler<unknown>> = new Map([
  [selfTestHandler.key, selfTestHandler as JobHandler<unknown>],
  [businessEchoHandler.key, businessEchoHandler as JobHandler<unknown>],
  [discoveryFetchPageHandler.key, discoveryFetchPageHandler as JobHandler<unknown>],
  [businessRefreshHandler.key, businessRefreshHandler as JobHandler<unknown>],
  [reviewFetchPageHandler.key, reviewFetchPageHandler as JobHandler<unknown>],
  [reviewAssessHandler.key, reviewAssessHandler as JobHandler<unknown>],
  [opportunityScoreHandler.key, opportunityScoreHandler as JobHandler<unknown>],
  [opportunityRescoreSweepHandler.key, opportunityRescoreSweepHandler as JobHandler<unknown>],
  [statisticsRefreshHandler.key, statisticsRefreshHandler as JobHandler<unknown>],
  [contactsFetchHandler.key, contactsFetchHandler as JobHandler<unknown>],
  [emailSendHandler.key, emailSendHandler as JobHandler<unknown>],
  [emailSimulateEventsHandler.key, emailSimulateEventsHandler as JobHandler<unknown>],
  [emailProcessInboundHandler.key, emailProcessInboundHandler as JobHandler<unknown>],
  [aiClassifyInboundHandler.key, aiClassifyInboundHandler as JobHandler<unknown>],
  [negotiationRespondHandler.key, negotiationRespondHandler as JobHandler<unknown>],
  [casesOpenForAgreementHandler.key, casesOpenForAgreementHandler as JobHandler<unknown>],
  [caseCheckStatusHandler.key, caseCheckStatusHandler as JobHandler<unknown>],
  [invoiceCreateForOutcomesHandler.key, invoiceCreateForOutcomesHandler as JobHandler<unknown>],
  [paymentsReconcileHandler.key, paymentsReconcileHandler as JobHandler<unknown>],
  [billingSendReminderHandler.key, billingSendReminderHandler as JobHandler<unknown>],
  [experimentsCheckGuardrailsHandler.key, experimentsCheckGuardrailsHandler as JobHandler<unknown>],
  [forecastRunHandler.key, forecastRunHandler as JobHandler<unknown>],
  [placeLinkBusinessHandler.key, placeLinkBusinessHandler as JobHandler<unknown>],
  [marketCountCellHandler.key, marketCountCellHandler as JobHandler<unknown>],
  [placeSweepCellHandler.key, placeSweepCellHandler as JobHandler<unknown>],
  [websiteFindEmailsHandler.key, websiteFindEmailsHandler as JobHandler<unknown>],
  [emailCheckDnsHandler.key, emailCheckDnsHandler as JobHandler<unknown>],
]);

export async function registerTestHandlers(db: Db): Promise<void> {
  const c = businessEchoHandler.config;
  await db.query(
    `insert into public.job_handlers (key, description, category, queue_name, max_attempts,
       backoff_base_seconds, backoff_max_seconds, lease_seconds, control_keys, dependency_key)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      businessEchoHandler.key,
      businessEchoHandler.description,
      c.category,
      c.queue,
      c.maxAttempts,
      c.backoffBaseSeconds,
      c.backoffMaxSeconds,
      c.leaseSeconds,
      c.controlKeys,
      c.dependencyKey,
    ],
  );
  // A handler the database knows about but the TypeScript registry does not.
  await db.query(
    `insert into public.job_handlers (key, description, category, queue_name, control_keys)
     values ('test.unregistered', 'Exists only in SQL', 'system', 'jobs_bulk', '{}')`,
  );
}
