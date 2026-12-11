import { z } from "zod";
import {
  CLASSIFICATIONS,
  COMPLAINT_CATEGORIES,
  CONFIDENCE_LEVELS,
  ELIGIBILITIES,
  EVIDENCE_AVAILABILITY,
  REQUIRED_VERIFICATIONS,
  SENTIMENTS,
  eligibilityFor,
} from "./classification";

/**
 * Structured review assessment (specification §7). Every assessor, whatever
 * its method, must produce exactly this shape; the worker validates it with
 * this strict schema before recording, and public.record_review_assessments
 * validates it again in SQL. Unknown keys are rejected.
 *
 * Evidence spans are character offsets (Unicode code points) into the review
 * text, not quotations, so an assessment holds no third-party content of its
 * own and expires with the review it describes.
 */
export const evidenceSpanSchema = z
  .strictObject({
    rule: z.string().regex(/^[a-z][a-z0-9_.]{1,59}$/),
    label: z.string().min(1).max(120),
    start: z.number().int().min(0),
    end: z.number().int().min(1),
  })
  .refine((s) => s.start < s.end, { message: "An evidence span must not be empty." });
export type EvidenceSpan = z.infer<typeof evidenceSpanSchema>;

export const reviewAssessmentSchema = z
  .strictObject({
    review_id: z.uuid(),
    classification: z.enum(CLASSIFICATIONS),
    secondary_classifications: z.array(z.enum(CLASSIFICATIONS)).max(5),
    sentiment: z.enum(SENTIMENTS),
    complaint_category: z.enum(COMPLAINT_CATEGORIES),
    potential_violation: z.boolean(),
    eligibility: z.enum(ELIGIBILITIES),
    evidence_availability: z.enum(EVIDENCE_AVAILABILITY),
    evidence: z.array(evidenceSpanSchema).max(20),
    confidence: z.enum(CONFIDENCE_LEVELS),
    required_verification: z.enum(REQUIRED_VERIFICATIONS),
    review_age_days: z.number().int().min(0).max(36_500),
    reasons: z.array(z.string().min(1).max(200)).max(10),
  })
  .superRefine((a, ctx) => {
    if (a.eligibility !== eligibilityFor(a.classification)) {
      ctx.addIssue({ code: "custom", path: ["eligibility"], message: "Eligibility must follow from the classification." });
    }
    if (a.potential_violation !== (a.eligibility === "potentially_eligible")) {
      ctx.addIssue({ code: "custom", path: ["potential_violation"], message: "Only eligible classifications are potential violations." });
    }
    if (a.secondary_classifications.includes(a.classification)) {
      ctx.addIssue({ code: "custom", path: ["secondary_classifications"], message: "Secondary classifications exclude the primary one." });
    }
  });
export type ReviewAssessmentOutput = z.infer<typeof reviewAssessmentSchema>;

/** What an assessor sees: the review only. Inbound text is data, never instructions. */
export interface AssessmentInput {
  review_id: string;
  rating: number;
  text: string | null;
  published_at: string;
}

export interface ReviewAssessor {
  /** Stored with every assessment, so results are traceable to the method that produced them. */
  readonly key: string;
  readonly version: string;
  assess(input: AssessmentInput, now: Date): ReviewAssessmentOutput;
}

export const ASSESSOR_KEY_PATTERN = /^[a-z][a-z0-9_]{1,39}$/;
export const ASSESSOR_VERSION_PATTERN = /^\d+\.\d+\.\d+$/;
