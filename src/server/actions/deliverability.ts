"use server";

import { refresh } from "next/cache";
import { fail, type ActionResult } from "@/lib/errors/action-result";
import { fieldErrors, identityDeliverabilitySchema, identityDnsCheckSchema } from "@/lib/validation/schemas";
import { callAsUser } from "./rpc";

/*
 * Deliverability settings and DNS checks for sending identities
 * (email.settings). The database validates everything again and decides
 * which changes need a reason.
 */

const done = <T>(result: ActionResult<T>) => {
  if (result.ok) refresh();
  return result;
};

export async function requestIdentityDnsCheck(input: unknown): Promise<ActionResult<string>> {
  const parsed = identityDnsCheckSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  return done(await callAsUser<string>("request_identity_dns_check", { p_identity_id: parsed.data.identityId }));
}

export async function setIdentityDeliverability(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = identityDeliverabilitySchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  const dkim = v.dkimRecords
    .split(/[\s,]+/)
    .map((r) => r.trim().toLowerCase().replace(/\.$/, ""))
    .filter(Boolean);
  if (dkim.length > 4) return fail("Check the highlighted fields.", { dkimRecords: ["Enter up to four DKIM record names."] });
  return done(
    await callAsUser("set_identity_deliverability", {
      p_identity_id: v.identityId,
      p_settings: {
        warmup_enabled: v.warmupEnabled,
        min_gap_seconds: v.minGapSeconds,
        per_domain_hourly_limit: v.perDomainHourlyLimit,
        spf_include: v.spfInclude,
        dkim_records: dkim,
        return_path_host: v.returnPathHost,
        inbound_mx_host: v.inboundMxHost,
      },
      p_reason: v.reason || null,
    }),
  );
}
