import { describe, expect, it } from "vitest";
import {
  activeItem,
  NAV_AREAS,
  NAVIGATION,
  sectionForPath,
  sectionHref,
  sectionPhase,
  splitSection,
  visibleNavigation,
} from "@/components/app-shell/navigation";
import { caseProgress, caseStage } from "@/lib/cases/lifecycle";
import { reviewCaseMachine } from "@/lib/state-machines/definitions";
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
  it("groups the sections into areas and links only to implemented pages", () => {
    expect(NAVIGATION.map((g) => g.title)).toEqual([
      "Home",
      "Inbox",
      "Prospects",
      "Opportunities",
      "Outreach",
      "Pipeline",
      "Cases",
      "Finance",
      "Analytics",
      "Automation",
      "Settings",
    ]);
    const areas = NAV_AREAS.map((a) => a.key);
    // Sections appear in area order, so the sidebar can render them in one pass.
    const order = NAVIGATION.map((g) => areas.indexOf(g.area));
    expect(order.every((v, i) => v >= 0 && (i === 0 || v >= order[i - 1]!))).toBe(true);
    for (const item of NAVIGATION.flatMap((g) => g.items)) {
      // Either a real page (with a permission gate) or a planned item with a phase.
      expect(Boolean(item.href) !== Boolean(item.phase), item.title).toBe(true);
      if (item.href) expect(item.permission, item.title).toBeDefined();
    }
  });

  it("keeps the sidebar short: a few essential pages per section, every page reachable once", () => {
    for (const group of NAVIGATION) {
      const essential = group.items.filter((i) => i.essential);
      expect(essential.length, group.title).toBeGreaterThan(0);
      expect(essential.length, group.title).toBeLessThanOrEqual(4);
    }
    const hrefs = NAVIGATION.flatMap((g) => g.items.map((i) => i.href)).filter(Boolean);
    expect(new Set(hrefs).size).toBe(hrefs.length);
    // Saved views of one list are the page's own tabs, not navigation items.
    expect(hrefs.some((h) => h!.includes("?"))).toBe(false);
  });

  it("hides linked items the member cannot use", () => {
    const viewer = visibleNavigation(["members.read", "events.read"]);
    const items = viewer.flatMap((g) => g.items.map((i) => i.title));
    expect(items).toContain("Live activity");
    expect(items).not.toContain("Control centre");
    expect(items).not.toContain("Audit logs");
    expect(items).not.toContain("Invoices");
    expect(items).not.toContain("Profitability");
    expect(visibleNavigation(["analytics.read"]).flatMap((g) => g.items.map((i) => i.title))).toContain("Profitability");
  });

  it("gives every section a unique key and icon for the rail", () => {
    const keys = NAVIGATION.map((g) => g.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const group of NAVIGATION) expect(group.icon, group.title).toBeDefined();
  });

  it("resolves the current section from the path, most specific page first", () => {
    const groups = visibleNavigation(["events.read", "automation.read", "members.read", "audit.read", "inbox.read", "negotiations.read"]);
    expect(sectionForPath(groups, "/automation")?.key).toBe("automation");
    expect(sectionForPath(groups, "/admin/system-health")?.key).toBe("automation");
    expect(sectionForPath(groups, "/admin/audit-logs")?.key).toBe("settings");
    expect(sectionForPath(groups, "/admin/staff/123")?.key).toBe("settings");
    // AI decisions sit under Inbox although their path is below /negotiations.
    expect(sectionForPath(groups, "/negotiations/decisions")?.key).toBe("inbox");
    expect(sectionForPath(groups, "/negotiations/abc")?.key).toBe("pipeline");
    expect(sectionForPath(groups, "/automationx")).toBeUndefined();
    expect(sectionForPath(groups, "/login")).toBeUndefined();
  });

  it("sends a section click to the first page the member can open", () => {
    const home = (perms: string[]) => visibleNavigation(perms).find((g) => g.key === "home")!;
    expect(sectionHref(home(["analytics.read", "events.read"]))).toBe("/dashboard");
    expect(sectionHref(home(["events.read"]))).toBe("/activity");
    // Every section is built: without finance permissions the Finance section is hidden, not shown as planned.
    expect(visibleNavigation(["members.read"]).find((g) => g.key === "finance")).toBeUndefined();
    expect(NAVIGATION.map(sectionPhase).filter((p) => p !== undefined)).toEqual([]);
    expect(sectionHref(NAVIGATION.find((g) => g.key === "finance")!)).toBe("/invoices");
    expect(sectionHref(visibleNavigation(["payments.read"]).find((g) => g.key === "finance")!)).toBe("/payments");
  });

  it("splits a section into essential pages and the rest, always showing the current page", () => {
    const prospects = NAVIGATION.find((g) => g.key === "prospects")!;
    const { primary, more } = splitSection(prospects);
    expect(primary.map((i) => i.title)).toEqual(["Businesses", "Discovery", "Market map", "Place sweeps"]);
    expect(more.map((i) => i.title)).toContain("Industries");
    const industries = prospects.items.find((i) => i.title === "Industries")!;
    const withCurrent = splitSection(prospects, industries);
    expect(withCurrent.primary).toContain(industries);
    expect(withCurrent.more).not.toContain(industries);
    expect(activeItem([prospects], "/industries/retail")?.item).toBe(industries);
  });

  it("links the prospect pages by permission", () => {
    const prospects = (perms: string[]) => visibleNavigation(perms).find((g) => g.key === "prospects");
    expect(sectionHref(prospects(["discovery.read", "businesses.read"])!)).toBe("/businesses");
    expect(sectionHref(prospects(["discovery.read"])!)).toBe("/discovery");
    expect(prospects([])).toBeUndefined();
    const groups = visibleNavigation(["discovery.read", "businesses.read", "providers.manage"]);
    expect(sectionForPath(groups, "/discovery/runs/abc")?.key).toBe("prospects");
    expect(sectionForPath(groups, "/businesses/duplicates")?.key).toBe("prospects");
    expect(sectionForPath(groups, "/admin/integrations/new")?.key).toBe("settings");
    const settings = visibleNavigation(["discovery.read"]).find((g) => g.key === "settings");
    expect(settings?.items.map((i) => i.title) ?? []).not.toContain("Integrations");
  });
});

describe("case lifecycle display", () => {
  const none = { prepared: false, approved: false, submitted: false };

  it("places every case status in a stage, except the unsuccessful endings", () => {
    const statuses = [...new Set(reviewCaseMachine.transitions.flat())];
    const unplaced = statuses.filter((s) => caseStage(s) === undefined).sort();
    expect(unplaced).toEqual(["closed_unsuccessful", "not_eligible"]);
  });

  it("shows progress, attention and where a closed case stopped", () => {
    expect(caseProgress("awaiting_evidence", none)).toEqual({ index: 1, state: "active" });
    expect(caseProgress("appeal_submitted", none)).toEqual({ index: 3, state: "attention" });
    expect(caseProgress("still_visible", none)).toEqual({ index: 3, state: "attention" });
    expect(caseProgress("closed_successful", none)).toEqual({ index: 4, state: "done" });
    expect(caseProgress("closed_unsuccessful", { prepared: true, approved: true, submitted: false })).toEqual({ index: 2, state: "stopped" });
    expect(caseProgress("not_eligible", none)).toEqual({ index: 0, state: "stopped" });
    // Unknown statuses never show as progress.
    expect(caseProgress("something_new", { prepared: true, approved: true, submitted: true }).state).toBe("stopped");
  });
});
