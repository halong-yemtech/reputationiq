/**
 * Review case lifecycle for display: the case state machine
 * (src/lib/state-machines/definitions.ts, reviewCaseMachine) grouped into the
 * stages a person thinks in. Display only; the database enforces transitions.
 */

/** The five steps every successful case passes through, in order. */
export const CASE_PHASES = [
  { key: "agreement", label: "Agreement", description: "Assessed and agreed with the customer" },
  { key: "preparation", label: "Preparation", description: "Authority, evidence and a second person's check" },
  { key: "approval", label: "Approval", description: "Approved by someone other than the preparer" },
  { key: "decision", label: "Google decision", description: "Submitted by hand, then monitored" },
  { key: "outcome", label: "Outcome", description: "Removal verified by a person" },
] as const;

export type CasePhaseKey = (typeof CASE_PHASES)[number]["key"];

/** Board columns: the phases, with appeals split from the first decision. */
export const CASE_STAGES = [
  { key: "agreement", label: "Agreement" },
  { key: "preparation", label: "Preparation" },
  { key: "approval", label: "Approval" },
  { key: "decision", label: "Google decision" },
  { key: "appeal", label: "Appeal" },
  { key: "outcome", label: "Verified" },
] as const;

export type CaseStageKey = (typeof CASE_STAGES)[number]["key"];

const STAGE_OF: Record<string, CaseStageKey> = {
  discovered: "agreement",
  awaiting_assessment: "agreement",
  potentially_eligible: "agreement",
  offered_to_customer: "agreement",
  customer_agreed: "agreement",
  awaiting_authorisation: "preparation",
  awaiting_evidence: "preparation",
  under_verification: "preparation",
  approved_for_reporting: "approval",
  ready_for_submission: "approval",
  submitted: "decision",
  awaiting_google_decision: "decision",
  temporarily_unavailable: "decision",
  still_visible: "decision",
  removal_suspected: "decision",
  rejected: "appeal",
  appeal_eligible: "appeal",
  appeal_submitted: "appeal",
  appeal_resolved: "appeal",
  removal_verified: "outcome",
  closed_successful: "outcome",
};

/** The board column for a status; undefined for closed-unsuccessful and ineligible cases (and unknown statuses). */
export function caseStage(status: string): CaseStageKey | undefined {
  return STAGE_OF[status];
}

export type CaseProgressState = "active" | "attention" | "done" | "stopped";

export interface CaseProgress {
  /** Index into CASE_PHASES of the step the case is on (or stopped at). */
  index: number;
  state: CaseProgressState;
}

const PHASE_INDEX: Record<CaseStageKey, number> = {
  agreement: 0,
  preparation: 1,
  approval: 2,
  decision: 3,
  appeal: 3,
  outcome: 4,
};

/**
 * Where a case is in its lifecycle. A closed-unsuccessful or ineligible case
 * stopped at the furthest step it reached, read from who prepared, approved
 * and submitted it. Appeals and cases Google declined need attention at the
 * decision step. Unknown statuses show as stopped at the start: never as
 * progress the case has not made.
 */
export function caseProgress(
  status: string,
  reached: { prepared: boolean; approved: boolean; submitted: boolean },
): CaseProgress {
  if (status === "closed_successful") return { index: 4, state: "done" };
  const stage = caseStage(status);
  if (stage) return { index: PHASE_INDEX[stage], state: stage === "appeal" || status === "still_visible" ? "attention" : "active" };
  const index = reached.submitted ? 3 : reached.approved ? 2 : reached.prepared ? 1 : 0;
  return { index, state: "stopped" };
}
