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
  it("follows the order flow: today, customers, business, settings", () => {
    expect(NAVIGATION.map((g) => g.title)).toEqual([
      "Today",
      "Analytics",
      "Search",
      "Cases",
      "Google authorisations",
      "Call list",
      "Finance",
      "Sales",
      "Settings",
    ]);
    const areas = NAV_AREAS.map((a) => a.key);
    // Sections appear in area order, so the sidebar can render them in one pass.
    const order = NAVIGATION.map((g) => areas.indexOf(g.area));
    expect(order.every((v, i) => v >= 0 && (i === 0 || v >= order[i - 1]!))).toBe(true);
    for (const item of NAVIGATION.flatMap((g) => g.items)) {
      expect(item.href, item.title).toBeDefined();
      expect(item.permission, item.title).toBeDefined();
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
    const viewer = visibleNavigation(["members.read", "businesses.read"]);
    const items = viewer.flatMap((g) => g.items.map((i) => i.title));
    expect(items).toContain("Search");
    expect(items).toContain("Staff");
    expect(items).not.toContain("Today");
    expect(items).not.toContain("Invoices");
    expect(items).not.toContain("Audit logs");
    expect(visibleNavigation(["orders.read"]).flatMap((g) => g.items.map((i) => i.title))).toEqual(
      expect.arrayContaining(["Today", "Cases", "Google authorisations"]),
    );
  });

  it("gives every section a unique key and icon for the rail", () => {
    const keys = NAVIGATION.map((g) => g.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const group of NAVIGATION) expect(group.icon, group.title).toBeDefined();
  });

  it("resolves the current section from the path, most specific page first", () => {
    const groups = visibleNavigation(["automation.read", "members.read", "audit.read", "invoices.read", "opportunities.read", "campaigns.read"]);
    expect(sectionForPath(groups, "/automation")?.key).toBe("settings");
    expect(sectionForPath(groups, "/admin/system-health")?.key).toBe("settings");
    expect(sectionForPath(groups, "/admin/staff/123")?.key).toBe("settings");
    expect(sectionForPath(groups, "/invoices/abc")?.key).toBe("finance");
    expect(sectionForPath(groups, "/finance/follow-up")?.key).toBe("finance");
    expect(sectionForPath(groups, "/sales/order-link")?.key).toBe("sales");
    expect(sectionForPath(groups, "/email/campaigns/abc")?.key).toBe("sales");
    expect(sectionForPath(groups, "/automationx")).toBeUndefined();
    expect(sectionForPath(groups, "/login")).toBeUndefined();
  });

  it("sends a section click to the first page the member can open", () => {
    const finance = (perms: string[]) => visibleNavigation(perms).find((g) => g.key === "finance");
    expect(sectionHref(finance(["invoices.read", "payments.read"])!)).toBe("/invoices");
    expect(sectionHref(finance(["payments.read"])!)).toBe("/payments");
    // Every section is built: without finance permissions the Finance section is hidden, not shown as planned.
    expect(finance(["members.read"])).toBeUndefined();
    expect(NAVIGATION.map(sectionPhase).filter((p) => p !== undefined)).toEqual([]);
  });

  it("splits a section into essential pages and the rest, always showing the current page", () => {
    const sales = NAVIGATION.find((g) => g.key === "sales")!;
    const { primary, more } = splitSection(sales);
    expect(primary.map((i) => i.title)).toEqual(["Offers", "Campaigns", "Replies", "Find leads"]);
    expect(more.map((i) => i.title)).toContain("Order link");
    const imports = sales.items.find((i) => i.title === "Imports")!;
    const withCurrent = splitSection(sales, imports);
    expect(withCurrent.primary).toContain(imports);
    expect(withCurrent.more).not.toContain(imports);
    expect(activeItem([sales], "/data-sources/abc")?.item).toBe(imports);
  });

  it("finds leads and runs campaigns from the Sales section", () => {
    const sales = (perms: string[]) => visibleNavigation(perms).find((g) => g.key === "sales");
    expect(sectionHref(sales(["opportunities.read", "campaigns.read"])!)).toBe("/sales");
    expect(sectionHref(sales(["discovery.read"])!)).toBe("/discovery");
    expect(sales([])).toBeUndefined();
    const groups = visibleNavigation(["discovery.read", "businesses.read", "providers.manage", "campaigns.read"]);
    expect(sectionForPath(groups, "/discovery/runs/abc")?.key).toBe("sales");
    expect(sectionForPath(groups, "/businesses/duplicates")?.key).toBe("sales");
    expect(sectionForPath(groups, "/email/campaigns/new")?.key).toBe("sales");
    expect(sectionForPath(groups, "/admin/integrations/new")?.key).toBe("settings");
  });
});
