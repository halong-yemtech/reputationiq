"use server";

import { refresh } from "next/cache";
import { fail, type ActionResult } from "@/lib/errors/action-result";
import {
  fieldErrors,
  requestReviewAnalysisBulkSchema,
  requestReviewAnalysisSchema,
  verifyAssessmentSchema,
} from "@/lib/validation/schemas";
import { callAsUser } from "./rpc";

/*
 * Review intelligence: retrieval requests (reviews.analyse) and human
 * verification of assessments (reviews.verify). The database checks the
 * provider's licence for analysis and storage before anything is fetched.
 */

export interface AnalysisRequestResult {
  outcome: "queued" | "already_running" | "fresh";
  retrieval_id?: string;
}

export async function requestReviewAnalysis(input: unknown): Promise<ActionResult<AnalysisRequestResult>> {
  const parsed = requestReviewAnalysisSchema.safeParse(input);
  if (!parsed.success) return fail("The analysis request was not valid.");
  const result = await callAsUser<AnalysisRequestResult>("request_review_analysis", {
    p_business_id: parsed.data.businessId,
    p_provider_key: null,
    p_ignore_freshness: parsed.data.ignoreFreshness,
  });
  if (result.ok) refresh();
  return result;
}

export interface BulkAnalysisResult {
  considered: number;
  queued: number;
  already_running: number;
  fresh: number;
  unavailable: number;
}

export async function requestReviewAnalysisBulk(input: unknown): Promise<ActionResult<BulkAnalysisResult>> {
  const parsed = requestReviewAnalysisBulkSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  const result = await callAsUser<BulkAnalysisResult>("request_review_analysis_bulk", {
    p_organisation_id: v.organisationId,
    p_filters: {
      state: v.state ?? null,
      industry_key: v.industryKey ?? null,
      min_reviews: v.minReviews,
      only_unanalysed: v.onlyUnanalysed,
    },
    p_limit: v.limit,
  });
  if (result.ok) refresh();
  return result;
}

export async function verifyAssessment(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = verifyAssessmentSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  const result = await callAsUser("verify_review_assessment", {
    p_assessment_id: v.assessmentId,
    p_decision: v.decision,
    p_classification: v.decision === "correct" ? (v.classification ?? null) : null,
    p_note: v.note || null,
  });
  if (result.ok) refresh();
  return result;
}
