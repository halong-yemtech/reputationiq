/**
 * State-machine definitions. The database enforces these through
 * private.enforce_state_machine(); this module mirrors them for the UI
 * (e.g. which actions to offer) and for pure tests. A DB parity test
 * (tests/db/parity.test.ts) fails if the two ever diverge.
 */
export interface StateMachineDefinition<S extends string = string> {
  key: string;
  initial: readonly S[];
  terminal: readonly S[];
  transitions: readonly (readonly [S, S])[];
}

function define<const S extends string>(def: StateMachineDefinition<S>): StateMachineDefinition<S> {
  return def;
}

export const backgroundJobMachine = define({
  key: "background_job",
  initial: ["queued"],
  terminal: ["succeeded", "cancelled"],
  transitions: [
    ["queued", "running"], ["queued", "deferred"], ["queued", "cancelled"], ["queued", "dead_lettered"],
    ["running", "succeeded"], ["running", "retry_scheduled"], ["running", "deferred"],
    ["running", "dead_lettered"], ["running", "cancelled"],
    ["retry_scheduled", "running"], ["retry_scheduled", "deferred"], ["retry_scheduled", "cancelled"],
    ["retry_scheduled", "dead_lettered"],
    ["deferred", "running"], ["deferred", "cancelled"], ["deferred", "dead_lettered"],
    ["dead_lettered", "queued"],
  ],
});

export const workflowExecutionMachine = define({
  key: "workflow_execution",
  initial: ["pending", "running"],
  terminal: ["succeeded", "cancelled"],
  transitions: [
    ["pending", "running"], ["pending", "waiting"], ["pending", "cancelled"], ["pending", "failed"],
    ["running", "waiting"], ["running", "succeeded"], ["running", "failed"], ["running", "cancelled"],
    ["waiting", "running"], ["waiting", "succeeded"], ["waiting", "failed"], ["waiting", "cancelled"],
    ["failed", "pending"], ["failed", "running"],
  ],
});

export const exceptionRecordMachine = define({
  key: "exception_record",
  initial: ["open"],
  terminal: ["resolved", "dismissed"],
  transitions: [
    ["open", "acknowledged"], ["open", "resolved"], ["open", "dismissed"],
    ["acknowledged", "resolved"], ["acknowledged", "dismissed"], ["acknowledged", "open"],
  ],
});

export const deadLetterMachine = define({
  key: "dead_letter",
  initial: ["open"],
  terminal: ["replayed", "discarded"],
  transitions: [["open", "replayed"], ["open", "discarded"]],
});

export const circuitBreakerMachine = define({
  key: "circuit_breaker",
  initial: ["closed"],
  terminal: [],
  transitions: [
    ["closed", "open"], ["open", "half_open"], ["open", "closed"],
    ["half_open", "closed"], ["half_open", "open"],
  ],
});

export const providerConfigMachine = define({
  key: "provider_config",
  initial: ["draft"],
  terminal: ["retired"],
  transitions: [
    ["draft", "approved"], ["draft", "retired"],
    ["approved", "suspended"], ["approved", "draft"],
    ["suspended", "approved"], ["suspended", "draft"], ["suspended", "retired"],
  ],
});

export const businessMachine = define({
  key: "business",
  initial: ["active"],
  terminal: ["merged"],
  transitions: [["active", "merged"], ["active", "archived"], ["archived", "active"]],
});

export const businessMatchCandidateMachine = define({
  key: "business_match_candidate",
  initial: ["pending"],
  terminal: ["merged", "distinct", "superseded"],
  transitions: [["pending", "merged"], ["pending", "distinct"], ["pending", "superseded"]],
});

export const discoveryCampaignMachine = define({
  key: "discovery_campaign",
  initial: ["draft"],
  terminal: ["archived"],
  transitions: [
    ["draft", "active"], ["draft", "archived"],
    ["active", "paused"], ["active", "archived"],
    ["paused", "active"], ["paused", "archived"],
  ],
});

export const discoveryRunMachine = define({
  key: "discovery_run",
  initial: ["queued"],
  terminal: ["completed", "cancelled"],
  transitions: [
    ["queued", "running"], ["queued", "paused"], ["queued", "failed"], ["queued", "cancelled"],
    ["running", "paused"], ["running", "completed"], ["running", "failed"], ["running", "cancelled"],
    ["paused", "running"], ["paused", "cancelled"],
    ["failed", "running"], ["failed", "cancelled"],
  ],
});

export const reviewRetrievalMachine = define({
  key: "review_retrieval",
  initial: ["queued"],
  terminal: ["completed", "failed", "cancelled"],
  transitions: [
    ["queued", "running"], ["queued", "failed"], ["queued", "cancelled"],
    ["running", "completed"], ["running", "failed"], ["running", "cancelled"],
  ],
});

/** Human verification of a review assessment (column verification_status). */
export const reviewVerificationMachine = define({
  key: "review_verification",
  initial: ["unverified"],
  terminal: [],
  transitions: [["unverified", "confirmed"], ["unverified", "corrected"], ["confirmed", "corrected"]],
});

export const scoringModelMachine = define({
  key: "scoring_model",
  initial: ["draft"],
  terminal: ["retired"],
  transitions: [["draft", "active"], ["draft", "retired"], ["active", "retired"]],
});

/**
 * "qualified" additionally requires compliance_status = 'eligible' (check
 * constraint); a qualified lead that loses eligibility returns to "assessed".
 */
export const opportunityMachine = define({
  key: "opportunity",
  initial: ["identified"],
  terminal: [],
  transitions: [
    ["identified", "assessed"], ["identified", "disqualified"],
    ["assessed", "qualified"], ["assessed", "disqualified"],
    ["qualified", "assessed"], ["qualified", "disqualified"],
    ["disqualified", "assessed"],
  ],
});

export const sendingIdentityMachine = define({
  key: "sending_identity",
  initial: ["pending_verification"],
  terminal: ["retired"],
  transitions: [
    ["pending_verification", "approved"], ["pending_verification", "retired"],
    ["approved", "suspended"], ["approved", "retired"],
    ["suspended", "approved"], ["suspended", "retired"],
  ],
});

export const emailTemplateVersionMachine = define({
  key: "email_template_version",
  initial: ["draft"],
  terminal: ["retired"],
  transitions: [
    ["draft", "in_review"], ["draft", "retired"],
    ["in_review", "draft"], ["in_review", "approved"], ["in_review", "retired"],
    ["approved", "retired"],
  ],
});

export const conversationMachine = define({
  key: "conversation",
  initial: ["open"],
  terminal: [],
  transitions: [
    ["open", "needs_attention"], ["open", "closed"],
    ["needs_attention", "open"], ["needs_attention", "closed"],
    ["closed", "open"], ["closed", "needs_attention"],
  ],
});

export const emailCampaignMachine = define({
  key: "email_campaign",
  initial: ["draft"],
  terminal: ["completed", "cancelled"],
  transitions: [
    ["draft", "pending_approval"], ["draft", "cancelled"],
    ["pending_approval", "draft"], ["pending_approval", "approved"], ["pending_approval", "cancelled"],
    ["approved", "active"], ["approved", "pending_approval"], ["approved", "cancelled"],
    ["active", "paused"], ["active", "completed"], ["active", "cancelled"],
    ["paused", "active"], ["paused", "pending_approval"], ["paused", "cancelled"], ["paused", "completed"],
  ],
});

export const campaignEnrolmentMachine = define({
  key: "campaign_enrolment",
  initial: ["active"],
  terminal: ["completed", "stopped"],
  transitions: [["active", "completed"], ["active", "stopped"]],
});

export const emailMessageMachine = define({
  key: "email_message",
  initial: ["queued"],
  terminal: ["cancelled"],
  transitions: [
    ["queued", "sending"], ["queued", "blocked"], ["queued", "cancelled"],
    ["sending", "sent"], ["sending", "queued"], ["sending", "blocked"], ["sending", "failed"],
    ["sent", "delivered"], ["sent", "bounced"], ["sent", "complained"],
    ["delivered", "complained"], ["delivered", "bounced"],
    ["blocked", "queued"], ["blocked", "cancelled"],
    ["failed", "queued"], ["failed", "cancelled"],
  ],
});

export const pricingVersionMachine = define({
  key: "pricing_version",
  initial: ["draft"],
  terminal: ["retired"],
  transitions: [["draft", "active"], ["draft", "retired"], ["active", "retired"]],
});

export const termsVersionMachine = define({
  key: "terms_version",
  initial: ["draft"],
  terminal: ["retired"],
  transitions: [["draft", "approved"], ["draft", "retired"], ["approved", "retired"]],
});

export const negotiationMachine = define({
  key: "negotiation",
  initial: ["active"],
  terminal: ["accepted", "declined"],
  transitions: [
    ["active", "quote_sent"], ["active", "escalated"], ["active", "declined"],
    ["quote_sent", "counter_offer"], ["quote_sent", "accepted"], ["quote_sent", "declined"], ["quote_sent", "expired"],
    ["quote_sent", "escalated"],
    ["counter_offer", "quote_sent"], ["counter_offer", "escalated"], ["counter_offer", "declined"],
    ["escalated", "active"], ["escalated", "quote_sent"], ["escalated", "declined"],
    ["expired", "active"], ["expired", "quote_sent"], ["expired", "declined"],
    ["active", "accepted"], ["counter_offer", "accepted"], ["escalated", "accepted"], ["expired", "accepted"],
  ],
});

export const quotationMachine = define({
  key: "quotation",
  initial: ["draft", "sent"],
  terminal: ["accepted", "declined", "expired", "superseded"],
  transitions: [
    ["draft", "sent"], ["draft", "superseded"],
    ["sent", "accepted"], ["sent", "declined"], ["sent", "expired"], ["sent", "superseded"],
  ],
});

export const agreementMachine = define({
  key: "agreement",
  initial: ["draft"],
  terminal: ["completed", "terminated", "expired", "declined"],
  transitions: [
    ["draft", "sent"], ["draft", "terminated"],
    ["sent", "accepted"], ["sent", "expired"], ["sent", "declined"], ["sent", "terminated"],
    ["accepted", "active"], ["accepted", "terminated"],
    ["active", "completed"], ["active", "terminated"],
  ],
});

export const STATE_MACHINES = [
  backgroundJobMachine,
  workflowExecutionMachine,
  exceptionRecordMachine,
  deadLetterMachine,
  circuitBreakerMachine,
  providerConfigMachine,
  businessMachine,
  businessMatchCandidateMachine,
  discoveryCampaignMachine,
  discoveryRunMachine,
  reviewRetrievalMachine,
  reviewVerificationMachine,
  scoringModelMachine,
  opportunityMachine,
  sendingIdentityMachine,
  emailTemplateVersionMachine,
  conversationMachine,
  emailCampaignMachine,
  campaignEnrolmentMachine,
  emailMessageMachine,
  pricingVersionMachine,
  termsVersionMachine,
  negotiationMachine,
  quotationMachine,
  agreementMachine,
] as const;

export type BackgroundJobStatus = (typeof backgroundJobMachine.transitions)[number][number];
export type WorkflowExecutionStatus = (typeof workflowExecutionMachine.transitions)[number][number];
export type ExceptionStatus = (typeof exceptionRecordMachine.transitions)[number][number];
export type DeadLetterStatus = (typeof deadLetterMachine.transitions)[number][number];
export type CircuitBreakerStatus = (typeof circuitBreakerMachine.transitions)[number][number];
export type ProviderConfigStatus = (typeof providerConfigMachine.transitions)[number][number];
export type BusinessStatus = (typeof businessMachine.transitions)[number][number];
export type MatchCandidateStatus = (typeof businessMatchCandidateMachine.transitions)[number][number];
export type DiscoveryCampaignStatus = (typeof discoveryCampaignMachine.transitions)[number][number];
export type DiscoveryRunStatus = (typeof discoveryRunMachine.transitions)[number][number];
export type ReviewRetrievalStatus = (typeof reviewRetrievalMachine.transitions)[number][number];
export type ReviewVerificationStatus = (typeof reviewVerificationMachine.transitions)[number][number];
export type ScoringModelStatus = (typeof scoringModelMachine.transitions)[number][number];
export type OpportunityStatus = (typeof opportunityMachine.transitions)[number][number];
export type EmailCampaignStatus = (typeof emailCampaignMachine.transitions)[number][number];
export type EmailMessageStatus = (typeof emailMessageMachine.transitions)[number][number];
export type ConversationStatus = (typeof conversationMachine.transitions)[number][number];
export type NegotiationStatus = (typeof negotiationMachine.transitions)[number][number];
export type QuotationStatus = (typeof quotationMachine.transitions)[number][number];
export type AgreementStatus = (typeof agreementMachine.transitions)[number][number];

export function statesOf<S extends string>(machine: StateMachineDefinition<S>): S[] {
  const states = new Set<S>([...machine.initial, ...machine.terminal]);
  for (const [from, to] of machine.transitions) {
    states.add(from);
    states.add(to);
  }
  return [...states].sort();
}

export function canTransition<S extends string>(machine: StateMachineDefinition<S>, from: S, to: S): boolean {
  return machine.transitions.some(([f, t]) => f === from && t === to);
}

export function nextStates<S extends string>(machine: StateMachineDefinition<S>, from: S): S[] {
  return machine.transitions.filter(([f]) => f === from).map(([, t]) => t);
}

export class InvalidTransitionError extends Error {
  constructor(
    readonly machine: string,
    readonly from: string,
    readonly to: string,
  ) {
    super(`Invalid ${machine} transition: ${from} -> ${to}`);
    this.name = "InvalidTransitionError";
  }
}

export function assertTransition<S extends string>(machine: StateMachineDefinition<S>, from: S, to: S): void {
  if (from !== to && !canTransition(machine, from, to)) {
    throw new InvalidTransitionError(machine.key, from, to);
  }
}
