import { z } from "zod";
import { dnsLookup, runDnsChecks, simulatedDnsChecks, type DnsExpectations, type DnsLookup } from "@/lib/email/dns-check";
import { parseEventMetadata } from "@/lib/events/catalog";
import { PermanentError } from "../errors";
import { defineHandler } from "../types";

const beginSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("skip"), reason: z.string() }),
  z.object({
    action: z.enum(["check", "simulate"]),
    from_domain: z.string(),
    reply_domain: z.string(),
    spf_include: z.string(),
    dkim_records: z.array(z.string()),
    return_path_host: z.string(),
    inbound_mx_host: z.string(),
  }),
]);

const recordSchema = z.object({ recorded: z.boolean() }).loose();

export interface EmailDnsDeps {
  lookup: () => DnsLookup | null;
}

/**
 * email.check_dns: checks a sending identity's SPF, DKIM, DMARC, reply MX and
 * return-path records when staff ask (email.dns_check_requested), and records
 * the verified flags approval needs. Simulated identities get a passing
 * result without any lookup.
 */
export function createEmailCheckDnsHandler(deps: EmailDnsDeps = { lookup: dnsLookup }) {
  return defineHandler({
    key: "email.check_dns",
    description: "Checks a sending identity's SPF, DKIM, DMARC, MX and return-path DNS records.",
    config: {
      category: "business",
      queue: "jobs_default",
      maxAttempts: 3,
      backoffBaseSeconds: 30,
      backoffMaxSeconds: 600,
      leaseSeconds: 60,
      timeoutMs: 30_000,
      controlKeys: ["all_automation"],
      dependencyKey: null,
      subscribesTo: ["email.dns_check_requested"],
    },
    payloadSchema: z.object({ event_id: z.uuid() }),
    async run(ctx, payload) {
      const event = ctx.job.event;
      if (!event || event.id !== payload.event_id || event.event_type !== "email.dns_check_requested") {
        throw new PermanentError("DNS check job is not linked to its triggering event.");
      }
      parseEventMetadata("email.dns_check_requested", event.metadata);
      const lease = { p_job_id: ctx.job.jobId, p_lease_token: ctx.job.leaseToken };
      const begin = await ctx.rpc.call("email_dns_begin", { p_identity_id: event.entity_id, ...lease }, beginSchema);
      if (begin.action === "skip") return { result: { skipped: begin.reason } };

      const expectations: DnsExpectations = {
        fromDomain: begin.from_domain,
        replyDomain: begin.reply_domain,
        spfInclude: begin.spf_include,
        dkimRecords: begin.dkim_records,
        returnPathHost: begin.return_path_host,
        inboundMxHost: begin.inbound_mx_host,
      };
      let results;
      if (begin.action === "simulate") {
        results = simulatedDnsChecks(expectations);
      } else {
        const lookup = deps.lookup();
        if (!lookup) throw new PermanentError("No DNS lookup is installed in this worker.");
        results = await runDnsChecks(lookup, expectations);
      }
      const recorded = await ctx.rpc.call(
        "email_dns_record",
        { p_identity_id: event.entity_id, ...lease, p_results: results },
        recordSchema,
      );
      return { result: { ...recorded, checks: Object.fromEntries(results.map((r) => [r.key, r.status])) } };
    },
  });
}

export const emailCheckDnsHandler = createEmailCheckDnsHandler();
