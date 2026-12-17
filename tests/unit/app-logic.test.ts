import { describe, expect, it } from "vitest";
import {
  activeItem,
  NAV_AREAS,
  NAVIGATION,
  sectionForPath,
  sectionHref,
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
    expect(NAVIGATION.map((g) => g.title)).toEqual(["Today", "Search", "Orders", "Call list", "Finance", "Sales", "Settings"]);
    const areas = NAV_AREAS.map((a) => a.key);
    // Sections appear in area order, so the sidebar can render them in one pass.
    const order = NAVIGATION.map((g) => areas.indexOf(g.area));
    expect(order.every((v, i) => v >= 0 && (i === 0 || v >= order[i - 1]!))).toBe(true);
    for (const t of NAVIGATION.flatMap((g) => g.items.flatMap((i) => i.tabs))) expect(t.permission, t.title).toBeDefined();
  });

  it("keeps the sidebar to a few items, each page in one place", () => {
    for (const group of NAVIGATION) {
      expect(group.items.length, group.title).toBeGreaterThan(0);
      expect(group.items.length, group.title).toBeLessThanOrEqual(4);
      for (const item of group.items) expect(item.tabs.length, item.title).toBeGreaterThan(0);
    }
    const hrefs = NAVIGATION.flatMap((g) => g.items.flatMap((i) => i.tabs.map((t) => t.href)));
    expect(new Set(hrefs).size).toBe(hrefs.length);
    // Saved views of one list are the page's own tabs, not navigation.
    expect(hrefs.some((h) => h.includes("?"))).toBe(false);
  });

  it("hides tabs, items and sections the member cannot use", () => {
    const viewer = visibleNavigation(["members.read", "businesses.read"]);
    const items = viewer.flatMap((g) => g.items.map((i) => i.title));
    // Imports need only businesses.read, so Find leads shows with that one tab.
    expect(items).toEqual(["Search", "Find leads", "Staff"]);
    expect(viewer.flatMap((g) => g.items.flatMap((i) => i.tabs.map((t) => t.title)))).not.toContain("Audit logs");
    const orders = visibleNavigation(["orders.read"]);
    expect(orders.flatMap((g) => g.items.flatMap((i) => i.tabs.map((t) => t.title)))).toEqual([
      "Today",
      "Orders",
      "Google emails",
    ]);
  });

  it("shows the red counts on the Orders section and its Orders and Google emails tabs", () => {
    const cases = NAVIGATION.find((g) => g.key === "cases")!;
    expect(cases.items[0]!.badge).toBe("orders");
    expect(cases.items[0]!.tabs.map((t) => [t.href, t.badge ?? null])).toEqual([
      ["/cases", "new_orders"],
      ["/cases/google-emails", "google_emails"],
    ]);
    // The Google emails tab, not the Orders tab, is the page shown at its address.
    expect(activeItem(NAVIGATION, "/cases/google-emails")?.tab.title).toBe("Google emails");
    expect(activeItem(NAVIGATION, "/cases")?.tab.title).toBe("Orders");
  });

  it("gives every section a unique key and icon for the rail", () => {
    const keys = NAVIGATION.map((g) => g.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const group of NAVIGATION) expect(group.icon, group.title).toBeDefined();
  });

  it("resolves the section, item and tab from the path, most specific page first", () => {
    const groups = visibleNavigation(["automation.read", "members.read", "audit.read", "invoices.read", "opportunities.read", "campaigns.read"]);
    expect(sectionForPath(groups, "/automation")?.key).toBe("settings");
    expect(activeItem(groups, "/admin/system-health")?.item.title).toBe("Automation");
    expect(sectionForPath(groups, "/admin/staff/123")?.key).toBe("settings");
    expect(activeItem(groups, "/admin/audit-logs")?.item.title).toBe("Staff");
    expect(sectionForPath(groups, "/invoices/abc")?.key).toBe("finance");
    expect(activeItem(groups, "/finance/follow-up")?.item.title).toBe("Invoices");
    expect(activeItem(groups, "/sales/order-link")?.item.title).toBe("Leads");
    expect(activeItem(groups, "/sales")?.tab.title).toBe("Offers");
    expect(activeItem(groups, "/email/campaigns/abc")?.tab.title).toBe("Campaigns");
    expect(sectionForPath(groups, "/automationx")).toBeUndefined();
    expect(sectionForPath(groups, "/login")).toBeUndefined();
  });

  it("opens a section or item on the first page the member can use", () => {
    const finance = (perms: string[]) => visibleNavigation(perms).find((g) => g.key === "finance");
    expect(sectionHref(finance(["invoices.read", "payments.read"])!)).toBe("/invoices");
    expect(sectionHref(finance(["payments.read"])!)).toBe("/payments");
    expect(finance(["members.read"])).toBeUndefined();
    const today = (perms: string[]) => visibleNavigation(perms).find((g) => g.key === "today");
    expect(sectionHref(today(["analytics.read"])!)).toBe("/analytics");
  });

  it("finds leads and runs campaigns from the Sales section", () => {
    const sales = (perms: string[]) => visibleNavigation(perms).find((g) => g.key === "sales");
    expect(sectionHref(sales(["opportunities.read", "campaigns.read"])!)).toBe("/opportunities");
    expect(sectionHref(sales(["discovery.read"])!)).toBe("/discovery");
    expect(sales([])).toBeUndefined();
    const groups = visibleNavigation(["discovery.read", "businesses.read", "providers.manage", "campaigns.read", "templates.read"]);
    expect(activeItem(groups, "/discovery/runs/abc")?.item.title).toBe("Find leads");
    expect(activeItem(groups, "/data-sources")?.item.title).toBe("Find leads");
    expect(activeItem(groups, "/admin/integrations/new")?.item.title).toBe("Find leads");
    expect(activeItem(groups, "/email/templates/abc")?.item.title).toBe("Campaigns");
    expect(activeItem(groups, "/businesses/abc")?.item.title).toBe("Search");
    expect(activeItem(groups, "/businesses/duplicates")?.tab.title).toBe("All businesses");
  });
});
