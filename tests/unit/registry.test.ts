import { describe, expect, it } from "vitest";
import { isEventType } from "@/lib/events/catalog";
import { handlerRegistry, JOB_HANDLERS } from "@/lib/jobs/registry";

describe("job handler registry", () => {
  it("has unique keys", () => {
    expect(handlerRegistry.size).toBe(JOB_HANDLERS.length);
  });

  it.each(JOB_HANDLERS.map((h) => [h.key, h] as const))("%s obeys the engine invariants", (_key, h) => {
    const c = h.config;
    // A handler must always finish (or be timed out) before its lease expires.
    expect(c.timeoutMs + 2_000).toBeLessThan(c.leaseSeconds * 1000);
    // ...and must fit in one worker invocation (default budget 45 s, 2 s margin).
    expect(c.timeoutMs + 2_000).toBeLessThanOrEqual(45_000);
    expect(c.backoffMaxSeconds).toBeGreaterThanOrEqual(c.backoffBaseSeconds);
    expect(c.maxAttempts).toBeGreaterThanOrEqual(1);
    if (c.category === "business") expect(c.controlKeys).toContain("all_automation");
    for (const t of c.subscribesTo) expect(isEventType(t), t).toBe(true);
  });
});
