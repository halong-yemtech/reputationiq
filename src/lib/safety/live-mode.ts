/**
 * Live-mode gate. Real-world side effects (sending email, calling paid
 * providers, submitting anything to a third party) are allowed only when BOTH
 *   1. the organisation's execution_mode is "live" (changed only by an
 *      audited administrator action), and
 *   2. the deployment flag LIVE_SIDE_EFFECTS_ENABLED is true.
 * Anything else, including unknown or missing values, resolves to simulation.
 * Kill switches and compliance checks still apply on top of this gate.
 */
export type ExecutionMode = "simulation" | "live";

export interface ExecutionDecision {
  mode: ExecutionMode;
  reason: string;
}

export function resolveExecutionMode(
  organisationMode: string | null | undefined,
  deploymentLiveEnabled: boolean | null | undefined,
): ExecutionDecision {
  if (organisationMode !== "live") {
    return { mode: "simulation", reason: "The organisation is in simulation mode." };
  }
  if (deploymentLiveEnabled !== true) {
    return { mode: "simulation", reason: "Live side effects are disabled for this deployment." };
  }
  return { mode: "live", reason: "Organisation and deployment are both live." };
}

/**
 * The deployment flag LIVE_SIDE_EFFECTS_ENABLED (strict: only the exact
 * string "true" enables it). Pure, so job handlers can read it without a
 * server-only import; in a browser bundle the variable is absent and this
 * returns false (fail closed).
 */
export function deploymentLiveFlag(env: Record<string, string | undefined> = process.env): boolean {
  return env.LIVE_SIDE_EFFECTS_ENABLED === "true";
}
