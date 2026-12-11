/**
 * Review classification taxonomy (specification §7) and the rules that tie a
 * classification to service eligibility. The database holds the same mapping
 * in private.classification_eligibility() and enforces it with a check
 * constraint on public.review_assessments, so no assessor, person or code path
 * can mark a genuine complaint, or a review with no identifiable violation, as
 * eligible. tests/db/parity.test.ts keeps both identical.
 *
 * A low star rating or negative sentiment is never grounds for a report: the
 * rating is not an input to classification at all.
 */
export const CLASSIFICATIONS = [
  "genuine_customer_complaint",
  "potential_fake_engagement",
  "potential_spam",
  "potential_conflict_of_interest",
  "harassment",
  "threatening_content",
  "hate_speech",
  "off_topic",
  "inappropriate_personal_information",
  "impersonation",
  "potential_extortion",
  "potential_legal_issue",
  "insufficient_information",
  "no_identifiable_violation",
] as const;
export type Classification = (typeof CLASSIFICATIONS)[number];

export const ELIGIBILITIES = ["potentially_eligible", "needs_review", "not_eligible"] as const;
export type Eligibility = (typeof ELIGIBILITIES)[number];

export const SENTIMENTS = ["positive", "neutral", "negative", "mixed"] as const;
export type Sentiment = (typeof SENTIMENTS)[number];

export const COMPLAINT_CATEGORIES = [
  "none",
  "service_quality",
  "timeliness",
  "pricing",
  "billing",
  "communication",
  "staff_behaviour",
  "hygiene_safety",
  "other",
] as const;
export type ComplaintCategory = (typeof COMPLAINT_CATEGORIES)[number];

export const EVIDENCE_AVAILABILITY = ["in_review_text", "customer_records", "external_evidence", "none"] as const;
export type EvidenceAvailability = (typeof EVIDENCE_AVAILABILITY)[number];

export const REQUIRED_VERIFICATIONS = ["none", "human_review", "customer_records", "legal_review"] as const;
export type RequiredVerification = (typeof REQUIRED_VERIFICATIONS)[number];

/** Ordinal only. Assessor confidence is never used as a probability (STATISTICAL_MODELS.md §10.6). */
export const CONFIDENCE_LEVELS = ["low", "medium", "high"] as const;
export type Confidence = (typeof CONFIDENCE_LEVELS)[number];

export const VERIFICATION_STATUSES = ["unverified", "confirmed", "corrected"] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

interface ClassificationInfo {
  label: string;
  /** The published policy area it relates to (our reading; see COMPLIANCE.md §5). */
  policyArea: string;
  eligibility: Eligibility;
  evidence: EvidenceAvailability;
  verification: RequiredVerification;
}

export const CLASSIFICATION_INFO: Record<Classification, ClassificationInfo> = {
  genuine_customer_complaint: {
    label: "Genuine customer complaint",
    policyArea: "None: genuine feedback is never disputed",
    eligibility: "not_eligible",
    evidence: "none",
    verification: "none",
  },
  potential_fake_engagement: {
    label: "Potential fake engagement",
    policyArea: "Fake engagement",
    eligibility: "potentially_eligible",
    evidence: "customer_records",
    verification: "customer_records",
  },
  potential_spam: {
    label: "Potential spam",
    policyArea: "Spam and promotional content",
    eligibility: "potentially_eligible",
    evidence: "in_review_text",
    verification: "human_review",
  },
  potential_conflict_of_interest: {
    label: "Potential conflict of interest",
    policyArea: "Conflict of interest",
    eligibility: "potentially_eligible",
    evidence: "customer_records",
    verification: "customer_records",
  },
  harassment: {
    label: "Harassment",
    policyArea: "Harassment",
    eligibility: "potentially_eligible",
    evidence: "in_review_text",
    verification: "human_review",
  },
  threatening_content: {
    label: "Threatening content",
    policyArea: "Threats and violence",
    eligibility: "potentially_eligible",
    evidence: "in_review_text",
    verification: "human_review",
  },
  hate_speech: {
    label: "Hate speech",
    policyArea: "Hate speech",
    eligibility: "potentially_eligible",
    evidence: "in_review_text",
    verification: "human_review",
  },
  off_topic: {
    label: "Off-topic content",
    policyArea: "Off-topic",
    eligibility: "potentially_eligible",
    evidence: "in_review_text",
    verification: "human_review",
  },
  inappropriate_personal_information: {
    label: "Inappropriate personal information",
    policyArea: "Personal information",
    eligibility: "potentially_eligible",
    evidence: "in_review_text",
    verification: "human_review",
  },
  impersonation: {
    label: "Impersonation",
    policyArea: "Impersonation",
    eligibility: "potentially_eligible",
    evidence: "external_evidence",
    verification: "customer_records",
  },
  potential_extortion: {
    label: "Potential extortion",
    policyArea: "Review extortion",
    eligibility: "potentially_eligible",
    evidence: "in_review_text",
    verification: "human_review",
  },
  potential_legal_issue: {
    label: "Potential legal issue",
    policyArea: "Outside content policy: needs legal review, not a policy report",
    eligibility: "needs_review",
    evidence: "external_evidence",
    verification: "legal_review",
  },
  insufficient_information: {
    label: "Insufficient information",
    // Nothing in the review can be confirmed, so it is not grounds for a dispute (fail closed). A person
    // may correct it later if the business's records show the reviewer was never a customer.
    policyArea: "Undetermined: nothing in the review to assess",
    eligibility: "not_eligible",
    evidence: "customer_records",
    verification: "customer_records",
  },
  no_identifiable_violation: {
    label: "No identifiable violation",
    policyArea: "None",
    eligibility: "not_eligible",
    evidence: "none",
    verification: "none",
  },
};

/** Mirror of private.classification_eligibility(). */
export function eligibilityFor(classification: Classification): Eligibility {
  return CLASSIFICATION_INFO[classification].eligibility;
}

export function isViolationClass(classification: Classification): boolean {
  return eligibilityFor(classification) === "potentially_eligible";
}

export function classificationLabel(value: string | null | undefined): string {
  return (value && CLASSIFICATION_INFO[value as Classification]?.label) || value || "Not assessed";
}

export function isClassification(value: string): value is Classification {
  return (CLASSIFICATIONS as readonly string[]).includes(value);
}

/** Precedence when several rules match: the most serious, most evident first. */
export const CLASSIFICATION_PRECEDENCE: readonly Classification[] = [
  "threatening_content",
  "hate_speech",
  "potential_extortion",
  "inappropriate_personal_information",
  "harassment",
  "impersonation",
  "potential_conflict_of_interest",
  "potential_fake_engagement",
  "potential_spam",
  "off_topic",
  "potential_legal_issue",
  "insufficient_information",
  "genuine_customer_complaint",
  "no_identifiable_violation",
];
