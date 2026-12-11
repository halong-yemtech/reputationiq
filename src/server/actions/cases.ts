"use server";

import { refresh } from "next/cache";
import { fail, type ActionResult } from "@/lib/errors/action-result";
import {
  addCaseEvidenceSchema,
  advanceCaseSchema,
  caseJustificationSchema,
  confirmCaseSubmissionSchema,
  fieldErrors,
  recordCaseDecisionSchema,
  reviewCaseEvidenceSchema,
  verifyCaseRemovalSchema,
} from "@/lib/validation/schemas";
import { callAsUser } from "./rpc";

/*
 * Review cases (cases.manage / cases.verify / cases.approve). Every step is a
 * separate, audited database decision: evidence is verified by someone other
 * than the person who added it, a case is approved by someone other than its
 * preparer, and reports are submitted by hand, one case at a time, through
 * Google's official channels. Nothing here infers a removal.
 */

const done = <T>(result: ActionResult<T>) => {
  if (result.ok) refresh();
  return result;
};

const invalid = (error: Parameters<typeof fieldErrors>[0]) => fail("Check the highlighted fields.", fieldErrors(error));

export async function addCaseEvidence(input: unknown): Promise<ActionResult<string>> {
  const parsed = addCaseEvidenceSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const v = parsed.data;
  return done(
    await callAsUser<string>("add_case_evidence", {
      p_case_id: v.caseId,
      p_kind: v.kind,
      p_description: v.description,
      p_reference: v.reference || null,
    }),
  );
}

export async function reviewCaseEvidence(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = reviewCaseEvidenceSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const v = parsed.data;
  return done(await callAsUser("review_case_evidence", { p_evidence_id: v.evidenceId, p_decision: v.decision, p_note: v.note || null }));
}

export async function saveCaseJustification(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = caseJustificationSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  return done(await callAsUser("save_case_justification", { p_case_id: parsed.data.caseId, p_justification: parsed.data.justification }));
}

export async function advanceCase(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = advanceCaseSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const v = parsed.data;
  return done(await callAsUser("advance_review_case", { p_case_id: v.caseId, p_action: v.action, p_reason: v.reason || null }));
}

export async function confirmCaseSubmission(input: unknown): Promise<ActionResult<string>> {
  const parsed = confirmCaseSubmissionSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const v = parsed.data;
  return done(
    await callAsUser<string>("confirm_case_submission", {
      p_case_id: v.caseId,
      p_kind: v.kind,
      p_channel: v.channel,
      p_reference: v.reference || null,
      p_confirmed: v.confirmed,
    }),
  );
}

export async function recordCaseDecision(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = recordCaseDecisionSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const v = parsed.data;
  return done(
    await callAsUser("record_case_decision", {
      p_case_id: v.caseId,
      p_decision: v.decision,
      p_description: v.description,
      p_reference: v.reference || null,
    }),
  );
}

export async function verifyCaseRemoval(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = verifyCaseRemovalSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  return done(await callAsUser("verify_case_removal", { p_case_id: parsed.data.caseId, p_note: parsed.data.note }));
}
