import { z } from "zod";
import { parseEventMetadata } from "@/lib/events/catalog";
import { lookupWebsiteEmails, simulatedLookup, type LookupResult } from "@/lib/website/email-lookup";
import { pageFetcher, type PageFetcher } from "@/lib/website/fetcher";
import { PermanentError } from "../errors";
import { defineHandler } from "../types";

const beginSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("skip"), reason: z.string() }),
  z.object({ action: z.literal("stop"), reason: z.string() }),
  z.object({ action: z.literal("simulate"), business_id: z.uuid(), domain: z.string() }),
  z.object({ action: z.literal("fetch"), business_id: z.uuid(), domain: z.string() }),
]);

const recordSchema = z.object({ duplicate: z.boolean(), outcome: z.string() }).loose();

/** Time the lookup itself may take; the rest of the attempt's limit (timeoutMs) covers the RPCs. */
const LOOKUP_BUDGET_MS = 28_000;

export interface WebsiteLookupDeps {
  fetcher: () => PageFetcher | null;
}

/**
 * website.find_emails: reads a business's own website for the email addresses
 * it publishes, when staff ask (business.email_lookup_requested). The
 * database decides whether the site may be read (an owner must have turned
 * website lookups on; test businesses get a simulated result and no request)
 * and stores what is found as contacts without consent.
 */
export function createWebsiteFindEmailsHandler(deps: WebsiteLookupDeps = { fetcher: pageFetcher }) {
  return defineHandler({
    key: "website.find_emails",
    description: "Reads a business's own website (robots.txt permitting) for the email addresses it publishes.",
    config: {
      category: "business",
      queue: "jobs_bulk",
      maxAttempts: 3,
      backoffBaseSeconds: 30,
      backoffMaxSeconds: 900,
      leaseSeconds: 90,
      // Reading stops within LOOKUP_BUDGET_MS (28 s: robots.txt up to 8 s per
      // scheme, pages up to 10 s, src/lib/website/email-lookup.ts), leaving at
      // least 4 s for the two RPCs. The worker starts a job only with
      // timeoutMs + 2 s of its 45 s budget left, so 40 s left 3 s for the
      // run's setup and lookups were deferred whenever setup was slower.
      timeoutMs: 32_000,
      controlKeys: ["all_automation"],
      dependencyKey: null,
      subscribesTo: ["business.email_lookup_requested"],
    },
    payloadSchema: z.object({ event_id: z.uuid() }),
    async run(ctx, payload) {
      const event = ctx.job.event;
      if (!event || event.id !== payload.event_id || event.event_type !== "business.email_lookup_requested") {
        throw new PermanentError("Email lookup job is not linked to its triggering event.");
      }
      parseEventMetadata("business.email_lookup_requested", event.metadata);
      const begin = await ctx.rpc.call(
        "email_lookup_begin",
        { p_business_id: event.entity_id, p_job_id: ctx.job.jobId, p_lease_token: ctx.job.leaseToken },
        beginSchema,
      );
      if (begin.action === "skip") return { result: { skipped: begin.reason } };
      if (begin.action === "stop") return { result: { stopped: begin.reason } };

      let result: LookupResult;
      if (begin.action === "simulate") {
        result = simulatedLookup(begin.domain);
      } else {
        const fetcher = deps.fetcher();
        if (!fetcher) throw new PermanentError("No website page fetcher is installed in this worker.");
        result = await lookupWebsiteEmails(begin.domain, { fetchPage: fetcher, signal: ctx.signal, budgetMs: LOOKUP_BUDGET_MS });
      }

      const recorded = await ctx.rpc.call(
        "email_lookup_record",
        {
          p_business_id: begin.business_id,
          p_job_id: ctx.job.jobId,
          p_lease_token: ctx.job.leaseToken,
          p_outcome: result.outcome,
          p_pages: result.pages,
          // Addresses are data from the site; they carry no consent.
          p_items: result.items.map((i) => ({ email: i.email, url: i.url })),
          p_no_marketing_notice: result.noMarketingNotice,
          p_detail: result.detail,
          p_is_simulated: begin.action === "simulate",
        },
        recordSchema,
      );
      return { result: { ...recorded, pages: result.pages } };
    },
  });
}

export const websiteFindEmailsHandler = createWebsiteFindEmailsHandler();
