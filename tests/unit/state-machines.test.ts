import { describe, expect, it } from "vitest";
import {
  assertTransition,
  backgroundJobMachine,
  canTransition,
  exceptionRecordMachine,
  InvalidTransitionError,
  nextStates,
  STATE_MACHINES,
  statesOf,
} from "@/lib/state-machines/definitions";

describe("state machine definitions", () => {
  it.each(STATE_MACHINES.map((m) => [m.key, m] as const))("%s is well formed", (_key, machine) => {
    const states = statesOf(machine);
    // Terminal states have no outgoing transitions.
    for (const terminal of machine.terminal) {
      expect(nextStates(machine, terminal), `${machine.key}:${terminal}`).toEqual([]);
    }
    // No self-loops and no duplicate transitions.
    const seen = new Set<string>();
    for (const [from, to] of machine.transitions) {
      expect(from).not.toBe(to);
      const id = `${from}->${to}`;
      expect(seen.has(id), id).toBe(false);
      seen.add(id);
    }
    // Every state is reachable from an initial state.
    const reachable = new Set<string>(machine.initial);
    let grew = true;
    while (grew) {
      grew = false;
      for (const [from, to] of machine.transitions) {
        if (reachable.has(from) && !reachable.has(to)) {
          reachable.add(to);
          grew = true;
        }
      }
    }
    expect([...reachable].sort()).toEqual(states);
  });

  it("answers transition queries", () => {
    expect(canTransition(backgroundJobMachine, "queued", "running")).toBe(true);
    expect(canTransition(backgroundJobMachine, "queued", "succeeded")).toBe(false);
    expect(nextStates(exceptionRecordMachine, "acknowledged").sort()).toEqual(["dismissed", "open", "resolved"]);
  });

  it("assertTransition throws for invalid moves and allows no-ops", () => {
    expect(() => assertTransition(exceptionRecordMachine, "resolved", "open")).toThrow(InvalidTransitionError);
    expect(() => assertTransition(exceptionRecordMachine, "resolved", "resolved")).not.toThrow();
    expect(() => assertTransition(exceptionRecordMachine, "open", "acknowledged")).not.toThrow();
  });
});
