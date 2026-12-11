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
