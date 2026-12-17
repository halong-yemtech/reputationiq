"use server";

import { refresh } from "next/cache";
import { fail, ok, type ActionResult } from "@/lib/errors/action-result";
import { programmePreviewSchema, type ProgrammePreview } from "@/lib/data/queries";
import {
  exclusionRuleActiveSchema,
  exclusionRuleSchema,
  fieldErrors,
  outreachProgrammeFormSchema,
  outreachProgrammePayload,
  programmePreviewInputSchema,
} from "@/lib/validation/schemas";
import { callAsUser } from "./rpc";

/*
 * Outreach programme (docs/OUTREACH_PROGRAMME.md): programmes are campaigns of
 * kind 'programme' (campaigns.manage to save, the usual two-person approval to
 * run), and the organisation's exclusion rules (campaigns.manage to change).
 * The database validates everything again and refuses real (non-test) programmes.
 */

const done = <T>(result: ActionResult<T>) => {
  if (result.ok) refresh();
  return result;
};

export async function saveOutreachProgramme(input: unknown): Promise<ActionResult<string>> {
  const parsed = outreachProgrammeFormSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  return done(
    await callAsUser<string>("upsert_email_campaign", {
      p_organisation_id: parsed.data.organisationId,
      p_campaign_id: parsed.data.campaignId ?? null,
      p_campaign: outreachProgrammePayload(parsed.data),
    }),
  );
}

/** The planner: audience size, skipped businesses by reason and the projected cycle length. Reads only. */
export async function previewOutreachProgramme(input: unknown): Promise<ActionResult<ProgrammePreview>> {
  const parsed = programmePreviewInputSchema.safeParse(input);
  if (!parsed.success) return fail("Check the audience and the ceiling.", fieldErrors(parsed.error));
  const v = parsed.data;
  const r = await callAsUser<unknown>("preview_outreach_programme", {
    p_organisation_id: v.organisationId,
    p_audience: { states: v.states, industry_keys: v.industryKeys },
    p_daily_send_limit: v.ceiling,
    p_sending_identity_id: v.sendingIdentityId ?? null,
  });
  if (!r.ok) return r;
  const preview = programmePreviewSchema.safeParse(r.data);
  return preview.success ? ok(preview.data) : fail("The plan could not be read. Please try again.");
}

export async function addOutreachExclusionRule(input: unknown): Promise<ActionResult<string>> {
  const parsed = exclusionRuleSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  return done(
    await callAsUser<string>("add_outreach_exclusion_rule", {
      p_organisation_id: v.organisationId,
      p_rule: { kind: v.kind, value: v.value, reason_key: v.reasonKey, label: v.label },
    }),
  );
}

export async function setOutreachExclusionRuleActive(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = exclusionRuleActiveSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  return done(
    await callAsUser("set_outreach_exclusion_rule_active", { p_rule_id: v.ruleId, p_active: v.active, p_reason: v.reason ?? null }),
  );
}
