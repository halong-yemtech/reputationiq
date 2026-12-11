"use server";

import { refresh } from "next/cache";
import { fail, type ActionResult } from "@/lib/errors/action-result";
import {
  activateScoringModelSchema,
  addOpportunityNoteSchema,
  disqualifyOpportunitySchema,
  fieldErrors,
  opportunityIdSchema,
  organisationIdSchema,
  qualifyOpportunitySchema,
  reopenOpportunitySchema,
  scoringModelSchema,
  updateLeadSchema,
} from "@/lib/validation/schemas";
import { callAsUser } from "./rpc";

/*
 * Opportunities and leads (opportunities.manage), scoring models
 * (scoring.manage) and statistics refreshes (analytics.read). Qualification
 * is decided by the database: only a human-confirmed case makes an
 * opportunity compliance-eligible, and no score or expected value overrides
 * that (spec §8).
 */

export async function qualifyOpportunity(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = qualifyOpportunitySchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const result = await callAsUser("qualify_opportunity", {
    p_opportunity_id: parsed.data.opportunityId,
    p_note: parsed.data.note || null,
  });
  if (result.ok) refresh();
  return result;
}

export async function disqualifyOpportunity(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = disqualifyOpportunitySchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const result = await callAsUser("disqualify_opportunity", {
    p_opportunity_id: parsed.data.opportunityId,
    p_code: parsed.data.code,
    p_reason: parsed.data.reason,
  });
  if (result.ok) refresh();
  return result;
}

export async function reopenOpportunity(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = reopenOpportunitySchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const result = await callAsUser("reopen_opportunity", {
    p_opportunity_id: parsed.data.opportunityId,
    p_reason: parsed.data.reason,
  });
  if (result.ok) refresh();
  return result;
}

export async function updateLead(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = updateLeadSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  const result = await callAsUser("update_lead", {
    p_opportunity_id: v.opportunityId,
    p_changes: {
      owner_id: v.ownerId,
      next_action: v.nextAction || null,
      next_action_due_at: v.nextActionDueAt ? new Date(v.nextActionDueAt).toISOString() : null,
    },
  });
  if (result.ok) refresh();
  return result;
}

export async function addOpportunityNote(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = addOpportunityNoteSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const result = await callAsUser("add_opportunity_note", {
    p_opportunity_id: parsed.data.opportunityId,
    p_body: parsed.data.body,
  });
  if (result.ok) refresh();
  return result;
}

export async function requestOpportunityRescore(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = opportunityIdSchema.safeParse(input);
  if (!parsed.success) return fail("The rescore request was not valid.");
  const result = await callAsUser("request_opportunity_rescore", { p_opportunity_id: parsed.data.opportunityId });
  if (result.ok) refresh();
  return result;
}

export async function requestStatisticsRefresh(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = organisationIdSchema.safeParse(input);
  if (!parsed.success) return fail("The refresh request was not valid.");
  const result = await callAsUser("request_statistics_refresh", { p_organisation_id: parsed.data.organisationId });
  if (result.ok) refresh();
  return result;
}

export async function saveScoringModel(input: unknown): Promise<ActionResult<string>> {
  const parsed = scoringModelSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  const result = await callAsUser<string>("upsert_scoring_model", {
    p_organisation_id: v.organisationId,
    p_model_id: v.modelId ?? null,
    p_model: { name: v.name, description: v.description || null, config: v.config },
  });
  if (result.ok) refresh();
  return result;
}

export async function activateScoringModel(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = activateScoringModelSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const result = await callAsUser("activate_scoring_model", {
    p_model_id: parsed.data.modelId,
    p_reason: parsed.data.reason,
  });
  if (result.ok) refresh();
  return result;
}
