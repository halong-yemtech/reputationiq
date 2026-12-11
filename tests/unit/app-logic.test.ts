import { describe, expect, it } from "vitest";
import {
  NAVIGATION,
  sectionForPath,
  sectionHref,
  sectionPhase,
  visibleNavigation,
} from "@/components/app-shell/navigation";
import { toUserMessage } from "@/lib/errors/database-errors";
import { resolveExecutionMode } from "@/lib/safety/live-mode";
import { verifyBearer } from "@/lib/security/bearer";
import {
  safeNextPath,
  setAutomationControlSchema,
  updateExceptionStatusSchema,
} from "@/lib/validation/schemas";

const ORG = "00000000-0000-4000-8000-000000000001";

describe("live-mode gate", () => {
  it("is live only when organisation and deployment both say so", () => {
    expect(resolveExecutionMode("live", true).mode).toBe("live");
    expect(resolveExecutionMode("live", false).mode).toBe("simulation");
    expect(resolveExecutionMode("simulation", true).mode).toBe("simulation");
    expect(resolveExecutionMode(undefined, true).mode).toBe("simulation");
    expect(resolveExecutionMode("LIVE", true).mode).toBe("simulation");
    expect(resolveExecutionMode("live", null).mode).toBe("simulation");
  });
});

describe("database error messages", () => {
  it("passes through messages our RPCs raise for users", () => {
    expect(toUserMessage({ code: "22023", message: "A reason of at least 5 characters is required to resume automation." })).toBe(
      "A reason of at least 5 characters is required to resume automation.",
    );
    expect(toUserMessage({ code: "42501", message: "Permission automation.resume is required for this action." })).toMatch(
      /automation\.resume/,
    );
  });

  it("hides Postgres internals and unknown errors", () => {
    expect(toUserMessage({ code: "23505", message: 'duplicate key value violates unique constraint "x_key"' })).toBe(
      "That already exists.",
    );
    expect(toUserMessage({ code: "XX000", message: "internal error at foo.c:12" })).toMatch(/Something went wrong/);
    expect(toUserMessage(null)).toMatch(/Something went wrong/);
    expect(toUserMessage({ code: "RQ001", message: "Invalid exception_record transition: resolved -> open" })).toMatch(
      /not allowed from the record's current state/,
    );
  });
});

describe("worker bearer authentication", () => {
  const secret = "s".repeat(40);
  it("accepts only the exact secret", () => {
    expect(verifyBearer(`Bearer ${secret}`, secret)).toBe(true);
    expect(verifyBearer(`bearer ${secret}`, secret)).toBe(true);
    expect(verifyBearer(`Bearer ${secret}x`, secret)).toBe(false);
    expect(verifyBearer(secret, secret)).toBe(false);
    expect(verifyBearer("Bearer ", secret)).toBe(false);
    expect(verifyBearer(null, secret)).toBe(false);
    expect(verifyBearer(`Bearer ${secret}`, "")).toBe(false);
  });
});

describe("redirect safety", () => {
  it.each([
    ["/automation", "/automation"],
    ["/exceptions?tab=all", "/exceptions?tab=all"],
    ["//evil.example", "/"],
    ["/\\evil.example", "/"],
    ["https://evil.example", "/"],
    ["javascript:alert(1)", "/"],
    ["", "/"],
    [undefined, "/"],
  ])("%j -> %j", (input, expected) => {
    expect(safeNextPath(input)).toBe(expected);
  });
});

describe("input schemas", () => {
  it("requires a reason to resume but not to pause", () => {
    expect(setAutomationControlSchema.safeParse({ organisationId: ORG, controlKey: "outbound_email", paused: true }).success).toBe(true);
    expect(setAutomationControlSchema.safeParse({ organisationId: ORG, controlKey: "outbound_email", paused: false }).success).toBe(false);
    expect(
      setAutomationControlSchema.safeParse({ organisationId: ORG, controlKey: "outbound_email", paused: false, reason: "  ok  " })
        .success,
    ).toBe(false);
    expect(
      setAutomationControlSchema.safeParse({
        organisationId: ORG,
        controlKey: "outbound_email",
        paused: false,
        reason: "Templates approved by compliance",
      }).success,
    ).toBe(true);
    expect(setAutomationControlSchema.safeParse({ organisationId: ORG, controlKey: "nuke", paused: true }).success).toBe(false);
  });

  it("requires a note to resolve or dismiss exceptions", () => {
    const id = ORG;
    expect(updateExceptionStatusSchema.safeParse({ exceptionId: id, status: "acknowledged" }).success).toBe(true);
    expect(updateExceptionStatusSchema.safeParse({ exceptionId: id, status: "resolved" }).success).toBe(false);
    expect(updateExceptionStatusSchema.safeParse({ exceptionId: id, status: "resolved", note: "Fixed" }).success).toBe(true);
  });
});

describe("navigation", () => {
  it("covers every section-34 group and links only to implemented pages", () => {
    expect(NAVIGATION.map((g) => g.title)).toEqual([
      "Overview",
      "Business Intelligence",
      "Review Intelligence",
      "Customer Acquisition",
      "Communication",
      "Commercial",
      "Service Operations",
      "Finance",
      "Quantitative Analytics",
      "Administration",
    ]);
    for (const item of NAVIGATION.flatMap((g) => g.items)) {
      // Either a real page (with a permission gate) or a planned item with a phase.
      expect(Boolean(item.href) !== Boolean(item.phase), item.title).toBe(true);
      if (item.href) expect(item.permission, item.title).toBeDefined();
    }
  });

  it("hides linked items the member cannot use", () => {
    const viewer = visibleNavigation(["members.read", "events.read"]);
    const items = viewer.flatMap((g) => g.items.map((i) => i.title));
    expect(items).toContain("Live Activity");
    expect(items).not.toContain("Automation Control Centre");
    expect(items).not.toContain("Audit Logs");
    expect(items).not.toContain("Invoices");
    expect(items).not.toContain("Profitability");
    expect(visibleNavigation(["analytics.read"]).flatMap((g) => g.items.map((i) => i.title))).toContain("Profitability");
  });

  it("gives every section a unique key and icon for the rail", () => {
    const keys = NAVIGATION.map((g) => g.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const group of NAVIGATION) expect(group.icon, group.title).toBeDefined();
  });

  it("resolves the current section from the path, including nested pages", () => {
    const groups = visibleNavigation(["events.read", "automation.read", "members.read", "audit.read"]);
    expect(sectionForPath(groups, "/automation")?.key).toBe("overview");
    expect(sectionForPath(groups, "/admin/audit-logs")?.key).toBe("admin");
    expect(sectionForPath(groups, "/admin/staff/123")?.key).toBe("admin");
    expect(sectionForPath(groups, "/automationx")).toBeUndefined();
    expect(sectionForPath(groups, "/login")).toBeUndefined();
  });

  it("sends a rail click to the first page the member can open, or reports the planned phase", () => {
    const overview = (perms: string[]) => visibleNavigation(perms).find((g) => g.key === "overview")!;
    expect(sectionHref(overview(["events.read", "automation.read"]))).toBe("/activity");
    expect(sectionHref(overview(["automation.read"]))).toBe("/automation");
    // Every section is built: without finance permissions the Finance section is hidden, not shown as planned.
    expect(visibleNavigation(["members.read"]).find((g) => g.key === "finance")).toBeUndefined();
    expect(NAVIGATION.map(sectionPhase).filter((p) => p !== undefined)).toEqual([]);
    expect(sectionHref(NAVIGATION.find((g) => g.key === "finance")!)).toBe("/outcomes");
    expect(sectionHref(visibleNavigation(["payments.read"]).find((g) => g.key === "finance")!)).toBe("/payments");
  });

  it("links the business intelligence pages by permission (phase 2)", () => {
    const business = (perms: string[]) => visibleNavigation(perms).find((g) => g.key === "business");
    expect(sectionHref(business(["discovery.read", "businesses.read"])!)).toBe("/discovery");
    expect(sectionHref(business(["businesses.read"])!)).toBe("/businesses");
    expect(business([])).toBeUndefined();
    const groups = visibleNavigation(["discovery.read", "businesses.read", "providers.manage"]);
    expect(sectionForPath(groups, "/discovery/runs/abc")?.key).toBe("business");
    expect(sectionForPath(groups, "/businesses/duplicates")?.key).toBe("business");
    expect(sectionForPath(groups, "/admin/integrations/new")?.key).toBe("admin");
    const admin = visibleNavigation(["discovery.read"]).find((g) => g.key === "admin");
    expect(admin?.items.map((i) => i.title) ?? []).not.toContain("Integration Settings");
  });
});
