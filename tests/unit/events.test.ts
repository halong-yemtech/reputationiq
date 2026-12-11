import { describe, expect, it } from "vitest";
import { describeEventType, EVENT_CATALOG, EVENT_TYPES, isEventType, parseEventMetadata } from "@/lib/events/catalog";
import { eventBroadcastSchema, orgEventTopic } from "@/lib/events/envelope";

describe("event catalogue", () => {
  it("uses dotted lower-case names matching the database check", () => {
    for (const type of EVENT_TYPES) expect(type).toMatch(/^[a-z][a-z_]*\.[a-z][a-z_]*$/);
  });

  it("rejects unknown metadata keys (no accidental personal data in the event log)", () => {
    expect(() => parseEventMetadata("organisation.created", { slug: "acme", email: "x@example.com" })).toThrow();
    expect(parseEventMetadata("organisation.created", { slug: "acme" })).toEqual({ slug: "acme" });
  });

  it("bounds simulated self-test failures", () => {
    expect(() => parseEventMetadata("system.self_test_requested", { simulated_failures: 6 })).toThrow();
    expect(parseEventMetadata("system.self_test_requested", { simulated_failures: 0 }).simulated_failures).toBe(0);
  });

  it("guards and describes types", () => {
    expect(isEventType("job.replayed")).toBe(true);
    expect(isEventType("toString")).toBe(false);
    expect(isEventType("never.catalogued")).toBe(false);
    expect(describeEventType("system.self_test_requested")).toBe("System · self test requested");
    expect(describeEventType("odd")).toBe("Odd");
    expect(Object.keys(EVENT_CATALOG)).toEqual(EVENT_TYPES);
  });

  it("builds organisation topics and validates broadcasts", () => {
    expect(orgEventTopic("abc")).toBe("org:abc:events");
    expect(
      eventBroadcastSchema.safeParse({
        id: "00000000-0000-4000-8000-000000000001",
        seq: 1,
        event_type: "job.replayed",
        entity_type: "background_job",
        entity_id: "00000000-0000-4000-8000-000000000002",
        actor_type: "user",
        source: "control_centre",
        recorded_at: "2026-12-11T00:00:00Z",
        correlation_id: "00000000-0000-4000-8000-000000000003",
        is_synthetic: false,
      }).success,
    ).toBe(true);
  });
});
